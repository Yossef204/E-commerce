import { BadRequestException, ConflictException } from '@nestjs/common';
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
import { LedgerAccountEnum } from '../../../common/enums/ledger-account.enum';
import { LedgerEntryTypeEnum } from '../../../common/enums/ledger-entry-type.enum';
import { LedgerRepo } from '../../../models/ledger/ledger.repository';

describe('Phase 1: Payout State Machine (Replica Set Concurrency)', () => {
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
    const uri = replSet.getUri();
    connection = await mongoose.createConnection(uri).asPromise();
    payoutModel = connection.model<TPayoutRequest>(PayoutRequest.name, PayoutRequestSchema);
    ledgerModel = connection.model<TLedgerEntry>(LedgerEntry.name, LedgerEntrySchema);
    await payoutModel.createCollection();
    await ledgerModel.createCollection();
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

  const makeService = (payoutProvider?: any) => {
    const payoutRequestRepo: any = {
      model: payoutModel,
      getOne: (filter: any) => payoutModel.findOne(filter).exec(),
    };
    const svc = new SellerPayoutService(
      {} as any, // payoutRepo
      {} as any, // payoutMethodRepo
      payoutRequestRepo,
      ledgerRepo,
      {} as any, // sellingEntityRepo
      {} as any, // escrowRepo
      {} as any, // mainOrderRepo
      {} as any, // merchantEligibilityService
      payoutProvider,
    );
    (svc as any).connection = connection;
    return svc;
  };

  it('Test #3: concurrent approvals by two admins -> only one wins and calls disburse once', async () => {
    const entityId = new Types.ObjectId();
    const ref = `PAYOUT-${Date.now()}`;
    const payout = await payoutModel.create({
      sellingEntityId: entityId,
      payoutMethodId: new Types.ObjectId(),
      amount: 500,
      status: PayoutRequestStatusEnum.PENDING,
      clientReferenceId: ref,
    });
    await ledgerModel.create({
      sellingEntityId: entityId,
      entryType: LedgerMovementTypeEnum.PAYOUT_DEBIT,
      account: LedgerAccountEnum.VENDOR_PAYABLE,
      type: 'DEBIT' as any,
      amount: 500,
      currency: 'EGP',
      status: LedgerEntryStatusEnum.HELD_ESCROW,
      reference: ref,
      description: 'test payout debit',
    });

    const disburse = jest.fn().mockResolvedValue({
      success: true,
      status: 'COMPLETED',
      providerTransactionId: 'TX-123',
    });
    const svc = makeService({ disburse });

    const results = await Promise.allSettled([
      svc.processPayout(payout._id.toString(), 'APPROVE', new Types.ObjectId().toString()),
      svc.processPayout(payout._id.toString(), 'APPROVE', new Types.ObjectId().toString()),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    if (fulfilled.length !== 1) {
      console.error('Test #3 rejected reasons:', rejected.map((r: any) => r.reason?.message));
    }
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(disburse).toHaveBeenCalledTimes(1);

    const updatedPayout = await payoutModel.findById(payout._id);
    expect(updatedPayout?.status).toBe(PayoutRequestStatusEnum.COMPLETED);
  });

  it('Test #4: rejecting a PROCESSING payout is blocked', async () => {
    const entityId = new Types.ObjectId();
    const ref = `PAYOUT-PROC-${Date.now()}`;
    const payout = await payoutModel.create({
      sellingEntityId: entityId,
      payoutMethodId: new Types.ObjectId(),
      amount: 500,
      status: PayoutRequestStatusEnum.PROCESSING,
      clientReferenceId: ref,
    });

    const svc = makeService();
    await expect(
      svc.processPayout(payout._id.toString(), 'REJECT', new Types.ObjectId().toString(), 'nope'),
    ).rejects.toThrow(BadRequestException);

    const after = await payoutModel.findById(payout._id);
    expect(after?.status).toBe(PayoutRequestStatusEnum.PROCESSING);
  });

  it('Test #11: failure callback concurrently with admin action -> single reversal, no double refund', async () => {
    const entityId = new Types.ObjectId();
    const ref = `PAYOUT-CB-${Date.now()}`;
    const payout = await payoutModel.create({
      sellingEntityId: entityId,
      payoutMethodId: new Types.ObjectId(),
      amount: 500,
      status: PayoutRequestStatusEnum.PROCESSING,
      clientReferenceId: ref,
    });
    await ledgerModel.create({
      sellingEntityId: entityId,
      entryType: LedgerMovementTypeEnum.PAYOUT_DEBIT,
      account: LedgerAccountEnum.VENDOR_PAYABLE,
      type: 'DEBIT' as any,
      amount: 500,
      currency: 'EGP',
      status: LedgerEntryStatusEnum.HELD_ESCROW,
      reference: ref,
      description: 'test payout debit',
    });

    const svc = makeService({ verifyCallbackSignature: () => true });
    const results = await Promise.allSettled([
      svc.handleProviderCallback({ client_reference_id: ref, status: 'FAILED' }, 'valid-sig'),
      svc.handleProviderCallback({ client_reference_id: ref, status: 'FAILED' }, 'valid-sig'),
    ]);

    expect(results.some((r) => r.status === 'fulfilled')).toBe(true);
    const cancelledEntries = await ledgerModel.find({ reference: ref, status: LedgerEntryStatusEnum.CANCELLED });
    expect(cancelledEntries).toHaveLength(1);
    const revEntries = await ledgerModel.find({ reference: `REV-${payout._id.toString()}` });
    expect(revEntries).toHaveLength(0);
  });

  it('Test #20: disbursement is outside runSafeTransaction (not re-executed on tx retry)', async () => {
    const entityId = new Types.ObjectId();
    const ref = `PAYOUT-TX-${Date.now()}`;
    const payout = await payoutModel.create({
      sellingEntityId: entityId,
      payoutMethodId: new Types.ObjectId(),
      amount: 500,
      status: PayoutRequestStatusEnum.PENDING,
      clientReferenceId: ref,
    });
    await ledgerModel.create({
      sellingEntityId: entityId,
      entryType: LedgerMovementTypeEnum.PAYOUT_DEBIT,
      account: LedgerAccountEnum.VENDOR_PAYABLE,
      type: 'DEBIT' as any,
      amount: 500,
      currency: 'EGP',
      status: LedgerEntryStatusEnum.HELD_ESCROW,
      reference: ref,
      description: 'test payout debit',
    });

    const disburse = jest.fn().mockResolvedValue({
      success: true,
      status: 'COMPLETED',
      providerTransactionId: 'TX-999',
    });
    const svc = makeService({ disburse });

    // Simulate a transient error on the first commit/update inside the completion transaction
    let attempts = 0;
    const origUpdateOne = payoutModel.updateOne.bind(payoutModel);
    jest.spyOn(payoutModel, 'updateOne').mockImplementation((...args: any[]) => {
      attempts++;
      if (attempts === 2) {
        const err: any = new Error('Transient');
        err.errorLabels = ['TransientTransactionError'];
        err.hasErrorLabel = (label: string) => label === 'TransientTransactionError';
        throw err;
      }
      return origUpdateOne(...args);
    });

    const res = await svc.processPayout(payout._id.toString(), 'APPROVE');
    expect(res.success).toBe(true);
    expect(disburse).toHaveBeenCalledTimes(1);
    jest.restoreAllMocks();
  });

  it('PAY-OUT-11: unknown callback status keeps PROCESSING and does not refund balance', async () => {
    const entityId = new Types.ObjectId();
    const ref = `PAYOUT-UNK-${Date.now()}`;
    const payout = await payoutModel.create({
      sellingEntityId: entityId,
      payoutMethodId: new Types.ObjectId(),
      amount: 500,
      status: PayoutRequestStatusEnum.PROCESSING,
      clientReferenceId: ref,
    });

    const svc = makeService({ verifyCallbackSignature: () => true });
    const res = await svc.handleProviderCallback({
      client_reference_id: ref,
      status: 'WEIRD_INTERMEDIATE_STATUS',
    }, 'valid-sig');
    expect(res.success).toBe(true);

    const after = await payoutModel.findById(payout._id);
    expect(after?.status).toBe(PayoutRequestStatusEnum.PROCESSING);
    const revEntries = await ledgerModel.find({ reference: `REV-${payout._id.toString()}` });
    expect(revEntries).toHaveLength(0);
  });

  it('Phase 1 gap: disburse() throws -> stays PROCESSING and no reversal', async () => {
    const entityId = new Types.ObjectId();
    const ref = `PAYOUT-THROW-${Date.now()}`;
    const payout = await payoutModel.create({
      sellingEntityId: entityId,
      payoutMethodId: new Types.ObjectId(),
      amount: 500,
      status: PayoutRequestStatusEnum.PENDING,
      clientReferenceId: ref,
    });
    await ledgerModel.create({
      sellingEntityId: entityId,
      entryType: LedgerMovementTypeEnum.PAYOUT_DEBIT,
      account: LedgerAccountEnum.VENDOR_PAYABLE,
      type: 'DEBIT' as any,
      amount: 500,
      currency: 'EGP',
      status: LedgerEntryStatusEnum.HELD_ESCROW,
      reference: ref,
      description: 'test payout debit',
    });

    const disburse = jest.fn().mockRejectedValue(new Error('ETIMEDOUT'));
    const svc = makeService({ disburse });

    const res = await svc.processPayout(payout._id.toString(), 'APPROVE');
    expect(res.success).toBe(true);

    const after = await payoutModel.findById(payout._id);
    expect(after?.status).toBe(PayoutRequestStatusEnum.PROCESSING);
    const revEntries = await ledgerModel.find({ reference: `REV-${payout._id.toString()}` });
    expect(revEntries).toHaveLength(0);
  });

  it('Phase 1 gap: crash after PENDING->PROCESSING -> reconcileStaleProcessingPayouts recovers via inquire', async () => {
    const entityId = new Types.ObjectId();
    const ref = `PAYOUT-CRASH-${Date.now()}`;
    const payout = await payoutModel.create({
      sellingEntityId: entityId,
      payoutMethodId: new Types.ObjectId(),
      amount: 500,
      status: PayoutRequestStatusEnum.PROCESSING,
      clientReferenceId: ref,
      approvedAt: new Date(Date.now() - 20 * 60 * 1000),
    });
    await ledgerModel.create({
      sellingEntityId: entityId,
      entryType: LedgerMovementTypeEnum.PAYOUT_DEBIT,
      account: LedgerAccountEnum.VENDOR_PAYABLE,
      type: 'DEBIT' as any,
      amount: 500,
      currency: 'EGP',
      status: LedgerEntryStatusEnum.HELD_ESCROW,
      reference: ref,
      description: 'test payout debit',
    });

    const inquire = jest.fn().mockResolvedValue({
      status: 'COMPLETED',
      providerTransactionId: 'TX-RECOVERED',
    });
    const svc = makeService({ inquire });

    const stats = await svc.reconcileStaleProcessingPayouts(10);
    expect(stats.completed).toBe(1);
    expect(inquire).toHaveBeenCalledWith('', ref);

    const after = await payoutModel.findById(payout._id);
    expect(after?.status).toBe(PayoutRequestStatusEnum.COMPLETED);
    expect(after?.providerTransactionId).toBe('TX-RECOVERED');
  });

  it('Phase 1 gap: duplicate failure from callback + inquiry job concurrently -> exactly one reversal', async () => {
    const entityId = new Types.ObjectId();
    const ref = `PAYOUT-DUPFAIL-${Date.now()}`;
    const payout = await payoutModel.create({
      sellingEntityId: entityId,
      payoutMethodId: new Types.ObjectId(),
      amount: 500,
      status: PayoutRequestStatusEnum.PROCESSING,
      clientReferenceId: ref,
      approvedAt: new Date(Date.now() - 20 * 60 * 1000),
    });
    await ledgerModel.create({
      sellingEntityId: entityId,
      entryType: LedgerMovementTypeEnum.PAYOUT_DEBIT,
      account: LedgerAccountEnum.VENDOR_PAYABLE,
      type: 'DEBIT' as any,
      amount: 500,
      currency: 'EGP',
      status: LedgerEntryStatusEnum.HELD_ESCROW,
      reference: ref,
      description: 'test payout debit',
    });

    const inquire = jest.fn().mockResolvedValue({
      status: 'FAILED',
      errorMessage: 'Insufficient funds',
    });
    const svc = makeService({ inquire, verifyCallbackSignature: () => true });

    await Promise.allSettled([
      svc.handleProviderCallback({ client_reference_id: ref, status: 'FAILED' }, 'valid-sig'),
      svc.reconcileStaleProcessingPayouts(10),
    ]);

    const cancelledEntries = await ledgerModel.find({ reference: ref, status: LedgerEntryStatusEnum.CANCELLED });
    expect(cancelledEntries).toHaveLength(1);
    const revEntries = await ledgerModel.find({ reference: `REV-${payout._id.toString()}` });
    expect(revEntries).toHaveLength(0);
  });

  it('Deterministic barrier race: stale Worker A cannot commit after Worker B claims generation N+1', async () => {
    const entityId = new Types.ObjectId();
    const ref = `PAYOUT-FENCE-${Date.now()}`;
    const payout = await payoutModel.create({
      sellingEntityId: entityId,
      payoutMethodId: new Types.ObjectId(),
      amount: 500,
      status: PayoutRequestStatusEnum.PROCESSING,
      clientReferenceId: ref,
      approvedAt: new Date(Date.now() - 20 * 60 * 1000),
    });
    await ledgerModel.create({
      sellingEntityId: entityId,
      entryType: LedgerMovementTypeEnum.PAYOUT_DEBIT,
      account: LedgerAccountEnum.VENDOR_PAYABLE,
      type: 'DEBIT' as any,
      amount: 500,
      currency: 'EGP',
      status: LedgerEntryStatusEnum.HELD_ESCROW,
      reference: ref,
      description: 'test payout debit',
    });

    let releaseWorkerA!: () => void;
    const workerABarrier = new Promise<void>((r) => {
      releaseWorkerA = r;
    });
    let workerAEnteredInquire!: () => void;
    const workerAAtBarrier = new Promise<void>((r) => {
      workerAEnteredInquire = r;
    });

    // Worker A's inquire pauses at barrier after A claimed generation 1 and passed shouldAbort()
    const inquireA = jest.fn().mockImplementation(async () => {
      workerAEnteredInquire();
      await workerABarrier;
      return { status: 'FAILED', errorMessage: 'Stale Worker A failure' };
    });
    const svcA = makeService({ inquire: inquireA });

    // Start Worker A (claims generation 1, pauses at barrier)
    const workerAPromise = svcA.reconcileStaleProcessingPayouts(10, 50, () => false);
    await workerAAtBarrier;

    // Worker B acquires lock and claims generation 2 (stays PROCESSING, e.g. inquiry pending)
    const inquireB = jest.fn().mockResolvedValue({ status: 'PROCESSING' });
    const svcB = makeService({ inquire: inquireB });
    await svcB.reconcileStaleProcessingPayouts(10, 50, () => false);

    const midPayout = await payoutModel.findById(payout._id);
    expect(midPayout?.reconciliationGeneration).toBe(2);
    expect(midPayout?.status).toBe(PayoutRequestStatusEnum.PROCESSING);

    // Resume Worker A: A's DB write must be rejected by reconciliationGeneration=1 != 2
    releaseWorkerA();
    await workerAPromise;

    const finalPayout = await payoutModel.findById(payout._id);
    expect(finalPayout?.status).toBe(PayoutRequestStatusEnum.PROCESSING);
    const ledger = await ledgerModel.findOne({ reference: ref });
    expect(ledger?.status).toBe(LedgerEntryStatusEnum.HELD_ESCROW);
    const revEntries = await ledgerModel.find({ reference: `REV-${payout._id.toString()}` });
    expect(revEntries).toHaveLength(0);
  });

  it('Case A: Worker B establishes durable MongoDB generation N+1 before inquiry -> stale Worker A rejected in tx', async () => {
    const entityId = new Types.ObjectId();
    const ref = `PAYOUT-CASEA-${Date.now()}`;
    const payout = await payoutModel.create({
      sellingEntityId: entityId,
      payoutMethodId: new Types.ObjectId(),
      amount: 500,
      status: PayoutRequestStatusEnum.PROCESSING,
      clientReferenceId: ref,
      approvedAt: new Date(Date.now() - 20 * 60 * 1000),
    });
    await ledgerModel.create({
      sellingEntityId: entityId,
      entryType: LedgerMovementTypeEnum.PAYOUT_DEBIT,
      account: LedgerAccountEnum.VENDOR_PAYABLE,
      type: 'DEBIT' as any,
      amount: 500,
      currency: 'EGP',
      status: LedgerEntryStatusEnum.HELD_ESCROW,
      reference: ref,
      description: 'test payout debit',
    });

    // Worker A establishes durable generation 1
    await connection.collection('reconciliation_leases').updateOne(
      { _id: 'payout-reconciliation' as any },
      { $set: { generation: 1, ownerToken: 'owner-A', updatedAt: new Date() } },
      { upsert: true },
    );

    let releaseA!: () => void;
    const barrierA = new Promise<void>((r) => {
      releaseA = r;
    });
    let enteredA!: () => void;
    const atBarrierA = new Promise<void>((r) => {
      enteredA = r;
    });

    const svcA = makeService({
      inquire: jest.fn().mockImplementation(async () => {
        enteredA();
        await barrierA;
        return { status: 'FAILED', errorMessage: 'Stale A' };
      }),
    });

    const runA = svcA.reconcileStaleProcessingPayouts(10, 50, () => false, {
      generation: 1,
      ownerToken: 'owner-A',
    });
    await atBarrierA;

    // Worker B acquires Redis and advances durable MongoDB generation to 2 BEFORE starting inquiry
    await connection.collection('reconciliation_leases').updateOne(
      { _id: 'payout-reconciliation' as any },
      { $inc: { generation: 1 }, $set: { ownerToken: 'owner-B', updatedAt: new Date() } },
    );

    // Resume Worker A: A's transaction must throw ConflictException (matchedCount=0) and abort
    releaseA();
    await expect(runA).rejects.toThrow(ConflictException);

    const afterPayout = await payoutModel.findById(payout._id);
    expect(afterPayout?.status).toBe(PayoutRequestStatusEnum.PROCESSING);
    const ledger = await ledgerModel.findOne({ reference: ref });
    expect(ledger?.status).toBe(LedgerEntryStatusEnum.HELD_ESCROW);
    const revEntries = await ledgerModel.find({ reference: `REV-${payout._id.toString()}` });
    expect(revEntries).toHaveLength(0);
  });

  it('Case B: Worker A commits before B advances durable generation -> B safely skips already-finalized payout', async () => {
    const entityId = new Types.ObjectId();
    const ref = `PAYOUT-CASEB-${Date.now()}`;
    const payout = await payoutModel.create({
      sellingEntityId: entityId,
      payoutMethodId: new Types.ObjectId(),
      amount: 500,
      status: PayoutRequestStatusEnum.PROCESSING,
      clientReferenceId: ref,
      approvedAt: new Date(Date.now() - 20 * 60 * 1000),
    });
    await ledgerModel.create({
      sellingEntityId: entityId,
      entryType: LedgerMovementTypeEnum.PAYOUT_DEBIT,
      account: LedgerAccountEnum.VENDOR_PAYABLE,
      type: 'DEBIT' as any,
      amount: 500,
      currency: 'EGP',
      status: LedgerEntryStatusEnum.HELD_ESCROW,
      reference: ref,
      description: 'test payout debit',
    });

    await connection.collection('reconciliation_leases').updateOne(
      { _id: 'payout-reconciliation' as any },
      { $set: { generation: 1, ownerToken: 'owner-A', updatedAt: new Date() } },
      { upsert: true },
    );

    // Worker A commits before Worker B advances durable generation
    const svcA = makeService({
      inquire: jest.fn().mockResolvedValue({ status: 'FAILED', errorMessage: 'Final failure' }),
    });
    await svcA.reconcileStaleProcessingPayouts(10, 50, () => false, {
      generation: 1,
      ownerToken: 'owner-A',
    });

    // Worker B now advances durable generation to 2 and runs reconciliation
    await connection.collection('reconciliation_leases').updateOne(
      { _id: 'payout-reconciliation' as any },
      { $inc: { generation: 1 }, $set: { ownerToken: 'owner-B', updatedAt: new Date() } },
    );
    const inquireB = jest.fn();
    const svcB = makeService({ inquire: inquireB });
    const resB = await svcB.reconcileStaleProcessingPayouts(10, 50, () => false, {
      generation: 2,
      ownerToken: 'owner-B',
    });

    expect(resB.checked).toBe(0);
    expect(inquireB).not.toHaveBeenCalled();
    const cancelledEntries = await ledgerModel.find({ reference: ref, status: LedgerEntryStatusEnum.CANCELLED });
    expect(cancelledEntries).toHaveLength(1);
    const revEntries = await ledgerModel.find({ reference: `REV-${payout._id.toString()}` });
    expect(revEntries).toHaveLength(0);
  });

  it('Test C (Retry Safety): transient tx error reruns assertDurableLeaseOwnership and rejects stale retry', async () => {
    const entityId = new Types.ObjectId();
    const ref = `PAYOUT-RETRY-${Date.now()}`;
    const payout = await payoutModel.create({
      sellingEntityId: entityId,
      payoutMethodId: new Types.ObjectId(),
      amount: 500,
      status: PayoutRequestStatusEnum.PROCESSING,
      clientReferenceId: ref,
      approvedAt: new Date(Date.now() - 20 * 60 * 1000),
    });
    await ledgerModel.create({
      sellingEntityId: entityId,
      entryType: LedgerMovementTypeEnum.PAYOUT_DEBIT,
      account: LedgerAccountEnum.VENDOR_PAYABLE,
      type: 'DEBIT' as any,
      amount: 500,
      currency: 'EGP',
      status: LedgerEntryStatusEnum.HELD_ESCROW,
      reference: ref,
      description: 'test payout debit',
    });

    await connection.collection('reconciliation_leases').updateOne(
      { _id: 'payout-reconciliation' as any },
      { $set: { generation: 1, ownerToken: 'owner-A', updatedAt: new Date() } },
      { upsert: true },
    );

    const svcA = makeService({
      inquire: jest.fn().mockResolvedValue({ status: 'FAILED', errorMessage: 'Final fail' }),
    });

    // Inject a TransientTransactionError on the first payoutModel.updateOne inside the tx;
    // once tx1 aborts, advance durable generation to 2 before the retry's assertDurableLeaseOwnership
    let calls = 0;
    const origUpdateOne = payoutModel.updateOne.bind(payoutModel);
    jest.spyOn(payoutModel, 'updateOne').mockImplementation((...args: any[]) => {
      calls++;
      if (calls === 1) {
        setTimeout(() => {
          void connection
            .collection('reconciliation_leases')
            .updateOne(
              { _id: 'payout-reconciliation' as any },
              { $inc: { generation: 1 }, $set: { ownerToken: 'owner-B' } },
            );
        }, 20);
        const err: any = new Error('Transient');
        err.errorLabels = ['TransientTransactionError'];
        err.hasErrorLabel = (l: string) => l === 'TransientTransactionError';
        throw err;
      }
      return origUpdateOne(...args);
    });

    await expect(
      svcA.reconcileStaleProcessingPayouts(10, 50, () => false, {
        generation: 1,
        ownerToken: 'owner-A',
      }),
    ).rejects.toThrow(ConflictException);

    jest.restoreAllMocks();
    const afterPayout = await payoutModel.findById(payout._id);
    expect(afterPayout?.status).toBe(PayoutRequestStatusEnum.PROCESSING);
    const revEntries = await ledgerModel.find({ reference: `REV-${payout._id.toString()}` });
    expect(revEntries).toHaveLength(0);
  });

  it('In-flight transaction race: Worker A open tx pauses before assertDurableLeaseOwnership, B commits gen 2, A fails', async () => {
    const entityId = new Types.ObjectId();
    const ref = `PAYOUT-INFLIGHT-${Date.now()}`;
    const payout = await payoutModel.create({
      sellingEntityId: entityId,
      payoutMethodId: new Types.ObjectId(),
      amount: 500,
      status: PayoutRequestStatusEnum.PROCESSING,
      clientReferenceId: ref,
      approvedAt: new Date(Date.now() - 20 * 60 * 1000),
    });
    await ledgerModel.create({
      sellingEntityId: entityId,
      entryType: LedgerMovementTypeEnum.PAYOUT_DEBIT,
      account: LedgerAccountEnum.VENDOR_PAYABLE,
      type: 'DEBIT' as any,
      amount: 500,
      currency: 'EGP',
      status: LedgerEntryStatusEnum.HELD_ESCROW,
      reference: ref,
      description: 'test payout debit',
    });

    await connection.collection('reconciliation_leases').updateOne(
      { _id: 'payout-reconciliation' as any },
      { $set: { generation: 1, ownerToken: 'owner-A', updatedAt: new Date() } },
      { upsert: true },
    );

    const svcA = makeService({
      inquire: jest.fn().mockResolvedValue({ status: 'FAILED', errorMessage: 'Stale A' }),
    });

    let releaseA!: () => void;
    const barrierA = new Promise<void>((r) => {
      releaseA = r;
    });
    let enteredTxA!: () => void;
    const atTxBarrierA = new Promise<void>((r) => {
      enteredTxA = r;
    });

    const origAssert = (svcA as any).assertDurableLeaseOwnership.bind(svcA);
    jest
      .spyOn(svcA as any, 'assertDurableLeaseOwnership')
      .mockImplementationOnce(async (ctx: any, session: any) => {
        // Worker A's MongoDB transaction is already open here
        expect(session?.inTransaction()).toBe(true);
        enteredTxA();
        await barrierA;
        return origAssert(ctx, session);
      });

    const runA = svcA.reconcileStaleProcessingPayouts(10, 50, () => false, {
      generation: 1,
      ownerToken: 'owner-A',
    });
    await atTxBarrierA;

    // While A's transaction is open, Worker B commits generation 2 with owner-B
    await connection.collection('reconciliation_leases').updateOne(
      { _id: 'payout-reconciliation' as any },
      { $inc: { generation: 1 }, $set: { ownerToken: 'owner-B', updatedAt: new Date() } },
    );

    releaseA();
    await expect(runA).rejects.toThrow(ConflictException);

    const finalPayout = await payoutModel.findById(payout._id);
    expect(finalPayout?.status).toBe(PayoutRequestStatusEnum.PROCESSING);
    const ledger = await ledgerModel.findOne({ reference: ref });
    expect(ledger?.status).toBe(LedgerEntryStatusEnum.HELD_ESCROW);
    const revEntries = await ledgerModel.find({ reference: `REV-${payout._id.toString()}` });
    expect(revEntries).toHaveLength(0);
    const lease = await connection
      .collection('reconciliation_leases')
      .findOne({ _id: 'payout-reconciliation' as any });
    expect(lease?.generation).toBe(2);
    expect(lease?.ownerToken).toBe('owner-B');
  });

  it('Pre-established snapshot write-conflict: A reads gen 1 in tx, B commits gen 2, A hits WriteConflict/ConflictException', async () => {
    const entityId = new Types.ObjectId();
    const ref = `PAYOUT-SNAP-${Date.now()}`;
    const payout = await payoutModel.create({
      sellingEntityId: entityId,
      payoutMethodId: new Types.ObjectId(),
      amount: 500,
      status: PayoutRequestStatusEnum.PROCESSING,
      clientReferenceId: ref,
      approvedAt: new Date(Date.now() - 20 * 60 * 1000),
    });
    await ledgerModel.create({
      sellingEntityId: entityId,
      entryType: LedgerMovementTypeEnum.PAYOUT_DEBIT,
      account: LedgerAccountEnum.VENDOR_PAYABLE,
      type: 'DEBIT' as any,
      amount: 500,
      currency: 'EGP',
      status: LedgerEntryStatusEnum.HELD_ESCROW,
      reference: ref,
      description: 'test payout debit',
    });

    await connection.collection('reconciliation_leases').updateOne(
      { _id: 'payout-reconciliation' as any },
      { $set: { generation: 1, ownerToken: 'owner-A', updatedAt: new Date() } },
      { upsert: true },
    );

    const svcA = makeService({
      inquire: jest.fn().mockResolvedValue({ status: 'FAILED', errorMessage: 'Stale A' }),
    });

    let releaseA!: () => void;
    const barrierA = new Promise<void>((r) => {
      releaseA = r;
    });
    let enteredSnapA!: () => void;
    const atSnapBarrierA = new Promise<void>((r) => {
      enteredSnapA = r;
    });

    const origAssert = (svcA as any).assertDurableLeaseOwnership.bind(svcA);
    jest
      .spyOn(svcA as any, 'assertDurableLeaseOwnership')
      .mockImplementationOnce(async (ctx: any, session: any) => {
        expect(session?.inTransaction()).toBe(true);
        // Real read inside A's transaction to establish WiredTiger snapshot at generation 1
        const snap = await connection
          .collection('reconciliation_leases')
          .findOne({ _id: 'payout-reconciliation' as any }, { session });
        expect(snap?.generation).toBe(1);
        expect(snap?.ownerToken).toBe('owner-A');
        enteredSnapA();
        await barrierA;
        return origAssert(ctx, session);
      });

    const runA = svcA.reconcileStaleProcessingPayouts(10, 50, () => false, {
      generation: 1,
      ownerToken: 'owner-A',
    });
    await atSnapBarrierA;

    // Worker B commits generation 2 using a separate session/transaction
    const sessionB = await connection.startSession();
    await sessionB.withTransaction(async () => {
      await connection.collection('reconciliation_leases').updateOne(
        { _id: 'payout-reconciliation' as any },
        { $inc: { generation: 1 }, $set: { ownerToken: 'owner-B', updatedAt: new Date() } },
        { session: sessionB },
      );
    });
    await sessionB.endSession();

    releaseA();
    await expect(runA).rejects.toThrow(ConflictException);

    const finalPayout = await payoutModel.findById(payout._id);
    expect(finalPayout?.status).toBe(PayoutRequestStatusEnum.PROCESSING);
    const ledger = await ledgerModel.findOne({ reference: ref });
    expect(ledger?.status).toBe(LedgerEntryStatusEnum.HELD_ESCROW);
    const revEntries = await ledgerModel.find({ reference: `REV-${payout._id.toString()}` });
    expect(revEntries).toHaveLength(0);
    const lease = await connection
      .collection('reconciliation_leases')
      .findOne({ _id: 'payout-reconciliation' as any });
    expect(lease?.generation).toBe(2);
    expect(lease?.ownerToken).toBe('owner-B');
  });

  it('Phase 2 concurrency A: two concurrent valid SUCCESS callbacks -> only one settles (deterministic barrier)', async () => {
    const entityId = new Types.ObjectId();
    const ref = `PAYOUT-SUCC2-${Date.now()}`;
    const payout = await payoutModel.create({
      sellingEntityId: entityId,
      payoutMethodId: new Types.ObjectId(),
      amount: 500,
      status: PayoutRequestStatusEnum.PROCESSING,
      clientReferenceId: ref,
    });
    await ledgerModel.create({
      sellingEntityId: entityId,
      entryType: LedgerMovementTypeEnum.PAYOUT_DEBIT,
      account: LedgerAccountEnum.VENDOR_PAYABLE,
      type: 'DEBIT' as any,
      amount: 500,
      currency: 'EGP',
      status: LedgerEntryStatusEnum.HELD_ESCROW,
      reference: ref,
      description: 'test payout debit',
    });

    let arrived = 0;
    let releaseBoth!: () => void;
    const bothEnteredTx = new Promise<void>((r) => {
      releaseBoth = r;
    });
    const origUpdateOne = payoutModel.updateOne.bind(payoutModel);
    jest.spyOn(payoutModel, 'updateOne').mockImplementation((...args: any[]) => {
      arrived++;
      if (arrived <= 2) {
        if (arrived === 2) releaseBoth();
        return bothEnteredTx.then(() => origUpdateOne(...args)) as any;
      }
      return origUpdateOne(...args);
    });

    const svc = makeService({ verifyCallbackSignature: () => true });
    const p1 = svc.handleProviderCallback({ client_reference_id: ref, transaction_id: 'TX-S1', status: 'SUCCESS' }, 'sig');
    const p2 = svc.handleProviderCallback({ client_reference_id: ref, transaction_id: 'TX-S1', status: 'SUCCESS' }, 'sig');
    const results = await Promise.allSettled([p1, p2]);
    jest.restoreAllMocks();

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const afterPayout = await payoutModel.findById(payout._id);
    expect(afterPayout?.status).toBe(PayoutRequestStatusEnum.COMPLETED);
    expect(await ledgerModel.find({ reference: ref, status: LedgerEntryStatusEnum.SETTLED })).toHaveLength(1);
    expect(await ledgerModel.find({ reference: ref, status: LedgerEntryStatusEnum.CANCELLED })).toHaveLength(0);
    expect(await ledgerModel.find({ reference: `REV-${payout._id.toString()}` })).toHaveLength(0);
  });

  it('Phase 2 concurrency B: concurrent SUCCESS and FAILED callbacks -> exactly one wins (deterministic barrier)', async () => {
    const entityId = new Types.ObjectId();
    const ref = `PAYOUT-MIX-${Date.now()}`;
    const payout = await payoutModel.create({
      sellingEntityId: entityId,
      payoutMethodId: new Types.ObjectId(),
      amount: 500,
      status: PayoutRequestStatusEnum.PROCESSING,
      clientReferenceId: ref,
    });
    await ledgerModel.create({
      sellingEntityId: entityId,
      entryType: LedgerMovementTypeEnum.PAYOUT_DEBIT,
      account: LedgerAccountEnum.VENDOR_PAYABLE,
      type: 'DEBIT' as any,
      amount: 500,
      currency: 'EGP',
      status: LedgerEntryStatusEnum.HELD_ESCROW,
      reference: ref,
      description: 'test payout debit',
    });

    let arrived = 0;
    let releaseBoth!: () => void;
    const bothEnteredTx = new Promise<void>((r) => {
      releaseBoth = r;
    });
    const origUpdateOne = payoutModel.updateOne.bind(payoutModel);
    jest.spyOn(payoutModel, 'updateOne').mockImplementation((...args: any[]) => {
      arrived++;
      if (arrived <= 2) {
        if (arrived === 2) releaseBoth();
        return bothEnteredTx.then(() => origUpdateOne(...args)) as any;
      }
      return origUpdateOne(...args);
    });

    const svc = makeService({ verifyCallbackSignature: () => true });
    const p1 = svc.handleProviderCallback({ client_reference_id: ref, transaction_id: 'TX-M1', status: 'SUCCESS' }, 'sig');
    const p2 = svc.handleProviderCallback({ client_reference_id: ref, transaction_id: 'TX-M1', status: 'FAILED' }, 'sig');
    const results = await Promise.allSettled([p1, p2]);
    jest.restoreAllMocks();

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const afterPayout = await payoutModel.findById(payout._id);
    const settled = await ledgerModel.find({ reference: ref, status: LedgerEntryStatusEnum.SETTLED });
    const cancelled = await ledgerModel.find({ reference: ref, status: LedgerEntryStatusEnum.CANCELLED });
    const revEntries = await ledgerModel.find({ reference: `REV-${payout._id.toString()}` });

    if (afterPayout?.status === PayoutRequestStatusEnum.COMPLETED) {
      expect(settled).toHaveLength(1);
      expect(cancelled).toHaveLength(0);
      expect(revEntries).toHaveLength(0);
    } else {
      expect(afterPayout?.status).toBe(PayoutRequestStatusEnum.FAILED);
      expect(cancelled).toHaveLength(1);
      expect(settled).toHaveLength(0);
      expect(revEntries).toHaveLength(0);
    }
  });

  describe('WP-1: Ledger Reference Matching & Accounting Restoration Invariants', () => {
    it('matches PAYOUT-REQ-${id} fallback when clientReferenceId differs and restores balance once without REV-', async () => {
      const entityId = new Types.ObjectId();
      const clientRef = `PAYOUT-CLIENT-${Date.now()}`;
      const payout = await payoutModel.create({
        sellingEntityId: entityId,
        payoutMethodId: new Types.ObjectId(),
        amount: 500,
        status: PayoutRequestStatusEnum.PROCESSING,
        clientReferenceId: clientRef,
        approvedAt: new Date(Date.now() - 20 * 60_000),
      });
      await ledgerModel.create({
        sellingEntityId: entityId,
        entryType: LedgerMovementTypeEnum.ORDER_CREDIT,
        account: LedgerAccountEnum.VENDOR_PAYABLE,
        type: LedgerEntryTypeEnum.CREDIT,
        amount: 1000,
        currency: 'EGP',
        status: LedgerEntryStatusEnum.AVAILABLE,
        reference: `ORD-${Date.now()}`,
        description: 'order credit',
      });
      await ledgerModel.create({
        sellingEntityId: entityId,
        entryType: LedgerMovementTypeEnum.PAYOUT_DEBIT,
        account: LedgerAccountEnum.VENDOR_PAYABLE,
        type: LedgerEntryTypeEnum.DEBIT,
        amount: 500,
        currency: 'EGP',
        status: LedgerEntryStatusEnum.HELD_ESCROW,
        reference: `PAYOUT-REQ-${payout._id.toString()}`,
        description: 'legacy ref payout debit',
      });

      const svc = makeService({
        inquire: async () => ({ success: false, status: 'FAILED', errorMessage: 'Rejected by bank' }),
      });

      const beforeBal = await svc.getWalletBalance(entityId);
      expect(beforeBal.availableBalance).toBe(500);
      expect(beforeBal.reservedBalance).toBe(500);

      const res = await svc.reconcileStaleProcessingPayouts(10);
      expect(res.failed).toBe(1);

      const afterBal = await svc.getWalletBalance(entityId);
      expect(afterBal.availableBalance).toBe(1000);
      expect(afterBal.reservedBalance).toBe(0);
      expect(await ledgerModel.find({ reference: `REV-${payout._id.toString()}` })).toHaveLength(0);
    });

    it('aborts reconcileStaleProcessingPayouts FAILED transaction if no HELD_ESCROW entry matches (transitioned: false)', async () => {
      const entityId = new Types.ObjectId();
      const ref = `PAYOUT-MISSING-${Date.now()}`;
      const payout = await payoutModel.create({
        sellingEntityId: entityId,
        payoutMethodId: new Types.ObjectId(),
        amount: 500,
        status: PayoutRequestStatusEnum.PROCESSING,
        clientReferenceId: ref,
        approvedAt: new Date(Date.now() - 20 * 60_000),
      });
      const otherPayout = await payoutModel.create({
        sellingEntityId: entityId,
        payoutMethodId: new Types.ObjectId(),
        amount: 500,
        status: PayoutRequestStatusEnum.PROCESSING,
        clientReferenceId: `PAYOUT-OTHER-${Date.now()}`,
      });
      await ledgerModel.create({
        sellingEntityId: entityId,
        entryType: LedgerMovementTypeEnum.PAYOUT_DEBIT,
        account: LedgerAccountEnum.VENDOR_PAYABLE,
        type: LedgerEntryTypeEnum.DEBIT,
        amount: 500,
        currency: 'EGP',
        status: LedgerEntryStatusEnum.HELD_ESCROW,
        reference: `PAYOUT-REQ-${otherPayout._id.toString()}`,
        description: 'unrelated payout debit',
      });

      const svc = makeService({
        inquire: async () => ({ success: false, status: 'FAILED', errorMessage: 'Bank failed' }),
      });

      await expect(svc.reconcileStaleProcessingPayouts(10)).rejects.toThrow(ConflictException);
      const afterPayout = await payoutModel.findById(payout._id);
      expect(afterPayout?.status).toBe(PayoutRequestStatusEnum.PROCESSING);
      const otherDebit = await ledgerModel.findOne({ reference: `PAYOUT-REQ-${otherPayout._id.toString()}` });
      expect(otherDebit?.status).toBe(LedgerEntryStatusEnum.HELD_ESCROW);
    });

    it('aborts safely when multiple HELD_ESCROW ledger entries match candidate references', async () => {
      const entityId = new Types.ObjectId();
      const ref = `PAYOUT-DUP-${Date.now()}`;
      const payout = await payoutModel.create({
        sellingEntityId: entityId,
        payoutMethodId: new Types.ObjectId(),
        amount: 500,
        status: PayoutRequestStatusEnum.PROCESSING,
        clientReferenceId: ref,
        approvedAt: new Date(Date.now() - 20 * 60_000),
      });
      await ledgerModel.create({
        sellingEntityId: entityId,
        entryType: LedgerMovementTypeEnum.PAYOUT_DEBIT,
        account: LedgerAccountEnum.VENDOR_PAYABLE,
        type: LedgerEntryTypeEnum.DEBIT,
        amount: 500,
        currency: 'EGP',
        status: LedgerEntryStatusEnum.HELD_ESCROW,
        reference: ref,
        description: 'dup 1',
      });
      await ledgerModel.create({
        sellingEntityId: entityId,
        entryType: LedgerMovementTypeEnum.PAYOUT_DEBIT,
        account: LedgerAccountEnum.VENDOR_PAYABLE,
        type: LedgerEntryTypeEnum.DEBIT,
        amount: 500,
        currency: 'EGP',
        status: LedgerEntryStatusEnum.HELD_ESCROW,
        reference: `PAYOUT-REQ-${payout._id.toString()}`,
        description: 'dup 2',
      });

      const svc = makeService({
        inquire: async () => ({ success: false, status: 'FAILED', errorMessage: 'Bank failed' }),
      });

      await expect(svc.reconcileStaleProcessingPayouts(10)).rejects.toThrow(ConflictException);
      const afterPayout = await payoutModel.findById(payout._id);
      expect(afterPayout?.status).toBe(PayoutRequestStatusEnum.PROCESSING);
      const heldEntries = await ledgerModel.find({
        sellingEntityId: entityId,
        status: LedgerEntryStatusEnum.HELD_ESCROW,
      });
      expect(heldEntries).toHaveLength(2);
    });

    it('WP1.1-02: scopes transitionEscrowEntryStatus to sellingEntityId so same reference on another tenant cannot be transitioned', async () => {
      const entityA = new Types.ObjectId();
      const entityB = new Types.ObjectId();
      const sharedRef = `PAYOUT-SHARED-${Date.now()}`;

      await ledgerModel.create({
        sellingEntityId: entityB,
        entryType: LedgerMovementTypeEnum.PAYOUT_DEBIT,
        account: LedgerAccountEnum.VENDOR_PAYABLE,
        type: LedgerEntryTypeEnum.DEBIT,
        amount: 500,
        currency: 'EGP',
        status: LedgerEntryStatusEnum.HELD_ESCROW,
        reference: sharedRef,
        description: 'entity B reservation',
      });

      const wrongTenantRes = await ledgerRepo.transitionEscrowEntryStatus(
        [sharedRef],
        LedgerMovementTypeEnum.PAYOUT_DEBIT,
        LedgerEntryStatusEnum.HELD_ESCROW,
        LedgerEntryStatusEnum.CANCELLED,
        {},
        undefined,
        entityA,
      );
      expect(wrongTenantRes.transitioned).toBe(false);
      const bAfterWrong = await ledgerModel.findOne({ sellingEntityId: entityB, reference: sharedRef });
      expect(bAfterWrong?.status).toBe(LedgerEntryStatusEnum.HELD_ESCROW);

      const rightTenantRes = await ledgerRepo.transitionEscrowEntryStatus(
        [sharedRef],
        LedgerMovementTypeEnum.PAYOUT_DEBIT,
        LedgerEntryStatusEnum.HELD_ESCROW,
        LedgerEntryStatusEnum.CANCELLED,
        {},
        undefined,
        entityB,
      );
      expect(rightTenantRes.transitioned).toBe(true);
      const bAfterRight = await ledgerModel.findOne({ sellingEntityId: entityB, reference: sharedRef });
      expect(bAfterRight?.status).toBe(LedgerEntryStatusEnum.CANCELLED);
    });

    it('WP1.1-03: single-string reference branch throws ConflictException when multiple HELD_ESCROW entries match', async () => {
      const entityA = new Types.ObjectId();
      const entityB = new Types.ObjectId();
      const dupRef = `PAYOUT-STR-DUP-${Date.now()}`;

      await ledgerModel.create({
        sellingEntityId: entityA,
        entryType: LedgerMovementTypeEnum.PAYOUT_DEBIT,
        account: LedgerAccountEnum.VENDOR_PAYABLE,
        type: LedgerEntryTypeEnum.DEBIT,
        amount: 300,
        currency: 'EGP',
        status: LedgerEntryStatusEnum.HELD_ESCROW,
        reference: dupRef,
        description: 'dup A',
      });
      await ledgerModel.create({
        sellingEntityId: entityB,
        entryType: LedgerMovementTypeEnum.PAYOUT_DEBIT,
        account: LedgerAccountEnum.VENDOR_PAYABLE,
        type: LedgerEntryTypeEnum.DEBIT,
        amount: 400,
        currency: 'EGP',
        status: LedgerEntryStatusEnum.HELD_ESCROW,
        reference: dupRef,
        description: 'dup B',
      });

      await expect(
        ledgerRepo.transitionEscrowEntryStatus(
          dupRef,
          LedgerMovementTypeEnum.PAYOUT_DEBIT,
          LedgerEntryStatusEnum.HELD_ESCROW,
          LedgerEntryStatusEnum.CANCELLED,
        ),
      ).rejects.toThrow(ConflictException);

      const stillHeld = await ledgerModel.find({
        reference: dupRef,
        status: LedgerEntryStatusEnum.HELD_ESCROW,
      });
      expect(stillHeld).toHaveLength(2);
    });
  });
});
