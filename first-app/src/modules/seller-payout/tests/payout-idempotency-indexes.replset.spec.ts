import { ConflictException } from '@nestjs/common';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import mongoose, { Connection, Model, Types } from 'mongoose';
import { SellerPayoutService } from '../seller-payout.service';
import {
  PayoutRequest,
  PayoutRequestSchema,
  PayoutRequestStatusEnum,
  TPayoutRequest,
} from '../../../models/payout/payout-request.schema';
import {
  LedgerEntry,
  LedgerEntrySchema,
  LedgerEntryStatusEnum,
  LedgerMovementTypeEnum,
  TLedgerEntry,
} from '../../../models/ledger/ledger-entry.schema';
import { LedgerRepo } from '../../../models/ledger/ledger.repository';
import { LedgerAccountEnum } from '../../../common/enums/ledger-account.enum';
import {
  preflightCheckPayoutIndexes,
  up as migrateUp,
  down as migrateDown,
} from '../../../scripts/migrations/payout-idempotency-indexes.migration';

describe('Phase 4.2: PAY-OUT-05, 06, 12, 13 (Replica Set + Partial Unique Indexes)', () => {
  let replSet: MongoMemoryReplSet;
  let connection: Connection;
  let payoutModel: Model<TPayoutRequest>;
  let ledgerModel: Model<TLedgerEntry>;
  let ledgerRepo: LedgerRepo;

  beforeAll(async () => {
    replSet = await MongoMemoryReplSet.create({
      replSet: { count: 1 },
      instanceOpts: [{ launchTimeout: 30000 }],
    });
    connection = await mongoose.createConnection(replSet.getUri()).asPromise();
    payoutModel = connection.model<TPayoutRequest>(PayoutRequest.name, PayoutRequestSchema);
    ledgerModel = connection.model<TLedgerEntry>(LedgerEntry.name, LedgerEntrySchema);
    await payoutModel.createCollection();
    await ledgerModel.createCollection();
    await payoutModel.syncIndexes();
    ledgerRepo = new LedgerRepo(ledgerModel as any);
  }, 60000);

  afterAll(async () => {
    if (connection) await connection.close();
    if (replSet) await replSet.stop();
  });

  beforeEach(async () => {
    await payoutModel.deleteMany({});
    await ledgerModel.deleteMany({});
  });

  const makeService = (methodDoc: any) => {
    const payoutRequestRepo: any = {
      model: payoutModel,
      getOne: (filter: any) => payoutModel.findOne(filter).exec(),
      create: (doc: any, opts?: any) => payoutModel.create([doc], opts).then((r) => r[0]),
    };
    const payoutMethodRepo: any = {
      getOne: jest.fn().mockResolvedValue(methodDoc),
    };
    const sellingEntityRepo: any = {
      getOne: jest.fn().mockResolvedValue({ _id: new Types.ObjectId() }),
      model: {
        updateOne: jest.fn().mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
      },
    };
    const svc = new SellerPayoutService(
      {} as any,
      payoutMethodRepo,
      payoutRequestRepo,
      ledgerRepo,
      sellingEntityRepo,
      {} as any,
      {} as any,
      undefined,
    );
    (svc as any).connection = connection;
    jest.spyOn(svc, 'getWalletBalance').mockResolvedValue({
      availableBalance: 5000,
    } as any);
    return svc;
  };

  it('PAY-OUT-05: same key + same payload replays; different amount/method throws ConflictException', async () => {
    const entityId = new Types.ObjectId();
    const methodId = new Types.ObjectId();
    const methodDoc = {
      _id: methodId,
      sellingEntityId: entityId,
      type: 'BANK_ACCOUNT',
      details: { iban: 'EG380019000500000000263180002' },
    };
    const svc = makeService(methodDoc);

    const first = await svc.requestPayout(
      entityId,
      { amount: 500, payoutMethodId: methodId.toString(), idempotencyKey: 'idem-1' },
      new Types.ObjectId().toString(),
    );
    expect(first.success).toBe(true);

    // Same key + same payload -> replays
    const replay = await svc.requestPayout(
      entityId,
      { amount: 500, payoutMethodId: methodId.toString(), idempotencyKey: 'idem-1' },
      new Types.ObjectId().toString(),
    );
    expect(replay.payoutRequest._id.toString()).toBe(first.payoutRequest._id.toString());

    // Same key + different amount -> 409 ConflictException
    await expect(
      svc.requestPayout(
        entityId,
        { amount: 600, payoutMethodId: methodId.toString(), idempotencyKey: 'idem-1' },
        new Types.ObjectId().toString(),
      ),
    ).rejects.toThrow(ConflictException);
  });

  it('PAY-OUT-06: multiple payouts without idempotencyKey (null/missing) succeed for same seller', async () => {
    const entityId = new Types.ObjectId();
    const methodId = new Types.ObjectId();
    const svc = makeService({
      _id: methodId,
      sellingEntityId: entityId,
      type: 'VODAFONE_CASH',
      details: { walletNumber: '01000000000' },
    });

    const p1 = await svc.requestPayout(entityId, {
      amount: 500,
      payoutMethodId: methodId.toString(),
    });
    await payoutModel.updateOne({ _id: p1.payoutRequest._id }, { $set: { status: PayoutRequestStatusEnum.COMPLETED } });
    const p2 = await svc.requestPayout(entityId, {
      amount: 500,
      payoutMethodId: methodId.toString(),
    });
    expect(p1.payoutRequest._id.toString()).not.toBe(p2.payoutRequest._id.toString());
  });

  it('PAY-OUT-12 & 13: partial unique indexes reject duplicate clientReferenceId and providerTransactionId', async () => {
    const entityId = new Types.ObjectId();
    const methodId = new Types.ObjectId();

    await payoutModel.create({
      sellingEntityId: entityId,
      payoutMethodId: methodId,
      amount: 500,
      status: PayoutRequestStatusEnum.PENDING,
      clientReferenceId: 'CREF-UNIQ-1',
      providerTransactionId: null,
    });

    // Second null providerTransactionId is allowed
    await expect(
      payoutModel.create({
        sellingEntityId: entityId,
        payoutMethodId: methodId,
        amount: 500,
        status: PayoutRequestStatusEnum.PENDING,
        clientReferenceId: 'CREF-UNIQ-2',
        providerTransactionId: null,
      }),
    ).resolves.toBeDefined();

    // Duplicate clientReferenceId is rejected with E11000
    await expect(
      payoutModel.create({
        sellingEntityId: entityId,
        payoutMethodId: methodId,
        amount: 500,
        status: PayoutRequestStatusEnum.PENDING,
        clientReferenceId: 'CREF-UNIQ-1',
      }),
    ).rejects.toThrow(/E11000/);

    // Duplicate non-empty providerTransactionId is rejected with E11000
    await payoutModel.create({
      sellingEntityId: entityId,
      payoutMethodId: methodId,
      amount: 500,
      status: PayoutRequestStatusEnum.COMPLETED,
      clientReferenceId: 'CREF-UNIQ-3',
      providerTransactionId: 'PTX-UNIQ-1',
    });
    await expect(
      payoutModel.create({
        sellingEntityId: entityId,
        payoutMethodId: methodId,
        amount: 500,
        status: PayoutRequestStatusEnum.COMPLETED,
        clientReferenceId: 'CREF-UNIQ-4',
        providerTransactionId: 'PTX-UNIQ-1',
      }),
    ).rejects.toThrow(/E11000/);
  });

  it('Migration preflight, up(), and down() work starting from legacy indexes', async () => {
    const coll = connection.collection('payoutrequests');
    // Reset to legacy indexes
    await migrateDown(coll as any);
    const legacyIdxs = await coll.indexes();
    expect(legacyIdxs.some((i) => i.name === 'sellingEntityId_1_idempotencyKey_1')).toBe(true);

    const report = await preflightCheckPayoutIndexes(coll as any);
    expect(report.safeToMigrate).toBe(true);

    await migrateUp(coll as any);
    const afterUp = await coll.indexes();
    expect(afterUp.some((i) => i.name === 'idx_payout_entity_idempotency_partial')).toBe(true);
    expect(afterUp.some((i) => i.name === 'idx_payout_client_ref_unique')).toBe(true);
    expect(afterUp.some((i) => i.name === 'idx_payout_provider_tx_unique')).toBe(true);
    expect(afterUp.some((i) => i.name === 'sellingEntityId_1_idempotencyKey_1')).toBe(false);

    await migrateDown(coll as any);
    const afterDown = await coll.indexes();
    expect(afterDown.some((i) => i.name === 'idx_payout_entity_idempotency_partial')).toBe(false);
    expect(afterDown.some((i) => i.name === 'sellingEntityId_1_idempotencyKey_1')).toBe(true);
    await payoutModel.syncIndexes();
  });

  it('PAY-OUT-05 concurrent: same key + same payload creates 1 payout and replays; different payload throws 409', async () => {
    const entityId = new Types.ObjectId();
    const methodId = new Types.ObjectId();
    const svc = makeService({
      _id: methodId,
      sellingEntityId: entityId,
      type: 'BANK_ACCOUNT',
      details: { iban: 'EG380019000500000000263180002' },
    });

    const [r1, r2] = await Promise.all([
      svc.requestPayout(entityId, { amount: 500, payoutMethodId: methodId.toString(), idempotencyKey: 'conc-idem-1' }),
      svc.requestPayout(entityId, { amount: 500, payoutMethodId: methodId.toString(), idempotencyKey: 'conc-idem-1' }),
    ]);

    expect(r1.payoutRequest._id.toString()).toBe(r2.payoutRequest._id.toString());
    const count = await payoutModel.countDocuments({ sellingEntityId: entityId, idempotencyKey: 'conc-idem-1' });
    expect(count).toBe(1);

    await expect(
      svc.requestPayout(entityId, { amount: 750, payoutMethodId: methodId.toString(), idempotencyKey: 'conc-idem-1' }),
    ).rejects.toThrow(ConflictException);
  });
});
