import { MongoMemoryReplSet } from 'mongodb-memory-server';
import mongoose, { Connection, Model, Types } from 'mongoose';
import { PaymentService } from '../payment.service';
import { PaymentOutboxService } from '../payment-outbox.service';
import { EscrowLedger, EscrowLedgerSchema, TEscrow } from '../../../models/escrow/escrow.schema';
import { EscrowRepo } from '../../../models/escrow/escrow.repository';
import {
  PaymentOutbox,
  PaymentOutboxSchema,
  OutboxStatusEnum,
  TPaymentOutbox,
} from '../../../models/payment/payment-outbox.schema';
import { PaymentOutboxRepo } from '../../../models/payment/payment-outbox.repository';
import { EscrowStatusEnum } from '../../../common/enums/escrow-status.enum';

describe('Phase 5: PAY-04 & PAY-06 Atomic Escrow Release + Outbox (Replica Set)', () => {
  let replSet: MongoMemoryReplSet;
  let connection: Connection;
  let escrowModel: Model<TEscrow>;
  let outboxModel: Model<TPaymentOutbox>;
  let escrowRepo: EscrowRepo;
  let outboxRepo: PaymentOutboxRepo;

  beforeAll(async () => {
    replSet = await MongoMemoryReplSet.create({
      replSet: { count: 1 },
      instanceOpts: [{ launchTimeout: 30000 }],
    });
    connection = await mongoose.createConnection(replSet.getUri()).asPromise();
    escrowModel = connection.model<TEscrow>(EscrowLedger.name, EscrowLedgerSchema);
    outboxModel = connection.model<TPaymentOutbox>(PaymentOutbox.name, PaymentOutboxSchema);
    await escrowModel.createCollection();
    await outboxModel.createCollection();
    escrowRepo = new EscrowRepo(escrowModel as any);
    outboxRepo = new PaymentOutboxRepo(outboxModel as any);
  }, 60000);

  afterAll(async () => {
    if (connection) await connection.close();
    if (replSet) await replSet.stop();
  });

  beforeEach(async () => {
    await escrowModel.deleteMany({});
    await outboxModel.deleteMany({});
  });

  function makePaymentService(
    eventEmitter: { emit: jest.Mock },
    customOutboxRepo: PaymentOutboxRepo = outboxRepo,
  ) {
    const merchantEligibilityService: any = {
      assertEntityEligible: jest.fn().mockResolvedValue(undefined),
    };
    const sellingEntityRepo: any = {
      getOne: jest.fn().mockResolvedValue({
        primaryOwnerId: new Types.ObjectId(),
      }),
    };
    return new PaymentService(
      {} as any,
      escrowRepo,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      sellingEntityRepo,
      {} as any,
      {} as any,
      {} as any,
      eventEmitter as any,
      connection,
      undefined,
      undefined,
      merchantEligibilityService,
      customOutboxRepo,
    );
  }

  it('PAY-04 + PAY-06: atomically commits HELD -> RELEASED and PaymentOutbox, then dispatches once', async () => {
    const entityOrderId = new Types.ObjectId();
    const sellingEntityId = new Types.ObjectId();
    const escrow = await escrowModel.create({
      entityOrderId,
      sellingEntityId,
      grossAmount: 500,
      platformFee: 50,
      netAmount: 450,
      status: EscrowStatusEnum.HELD,
    });

    const eventEmitter = { emit: jest.fn(), emitAsync: jest.fn().mockResolvedValue([]) };
    const svc = makePaymentService(eventEmitter);

    const updated = await svc.releaseEscrow({ entityOrderId: entityOrderId.toString() });
    expect(updated?.escrow?.status).toBe(EscrowStatusEnum.RELEASED);

    const persistedEscrow = await escrowModel.findById(escrow._id).lean();
    expect(persistedEscrow?.status).toBe(EscrowStatusEnum.RELEASED);

    const expectedEventId = `escrow-released-${escrow._id.toString()}`;
    const outboxDoc = await outboxModel.findOne({ eventId: expectedEventId }).lean();
    expect(outboxDoc).toBeTruthy();
    expect(outboxDoc?.eventType).toBe('escrow.released');
    expect(outboxDoc?.status).toBe(OutboxStatusEnum.PENDING);
    expect(outboxDoc?.payload).toMatchObject({
      entityOrderId: entityOrderId.toString(),
      sellingEntityId: sellingEntityId.toString(),
      amount: 450,
    });
    // Must NOT emit directly when durable outbox is wired (prevents duplicate emission)
    expect(eventEmitter.emit).not.toHaveBeenCalled();

    // Crash-recovery / outbox dispatch delivers once and marks PUBLISHED
    const outboxService = new PaymentOutboxService(outboxRepo, eventEmitter as any);
    const firstRun = await outboxService.dispatchPending(10);
    expect(firstRun).toEqual({ dispatched: 1, failed: 0 });

    const publishedDoc = await outboxModel.findOne({ eventId: expectedEventId }).lean();
    expect(publishedDoc?.status).toBe(OutboxStatusEnum.PUBLISHED);
    expect(publishedDoc?.publishedAt).toBeInstanceOf(Date);

    // Idempotent second run does not redeliver
    const secondRun = await outboxService.dispatchPending(10);
    expect(secondRun).toEqual({ dispatched: 0, failed: 0 });
    expect(eventEmitter.emitAsync).toHaveBeenCalledTimes(1);
  });

  it('PAY-04: rolls back escrow HELD -> RELEASED if PaymentOutbox enqueue fails inside transaction', async () => {
    const entityOrderId = new Types.ObjectId();
    const sellingEntityId = new Types.ObjectId();
    const escrow = await escrowModel.create({
      entityOrderId,
      sellingEntityId,
      grossAmount: 300,
      platformFee: 30,
      netAmount: 270,
      status: EscrowStatusEnum.HELD,
    });

    const failingOutboxRepo = {
      enqueue: jest.fn().mockRejectedValue(new Error('Simulated outbox write failure')),
    } as unknown as PaymentOutboxRepo;

    const eventEmitter = { emit: jest.fn() };
    const svc = makePaymentService(eventEmitter, failingOutboxRepo);

    await expect(
      svc.releaseEscrow({ entityOrderId: entityOrderId.toString() }),
    ).rejects.toThrow('Simulated outbox write failure');

    const persistedEscrow = await escrowModel.findById(escrow._id).lean();
    expect(persistedEscrow?.status).toBe(EscrowStatusEnum.HELD);
    expect(await outboxModel.countDocuments({})).toBe(0);
    expect(eventEmitter.emit).not.toHaveBeenCalled();
  });

  it('PAY-06: rejects stale fencingToken finalization and dead-letters poison-pill after maxRetries', async () => {
    const doc = await outboxRepo.enqueue({
      eventId: 'evt-fence-1',
      eventType: 'escrow.released',
      aggregateId: 'agg-1',
      payload: { amount: 100 },
    });
    expect(doc.status).toBe(OutboxStatusEnum.PENDING);

    // Worker 1 claims with short 10ms lease
    const claim1 = await outboxRepo.claimNext('worker-1', 10, 2);
    expect(claim1?.claimOwner).toBe('worker-1');
    expect(claim1?.fencingToken).toBe(1);

    // Wait for lease to expire
    await new Promise((r) => setTimeout(r, 25));

    // Worker 2 reclaims expired lease -> retryCount becomes 1, fencingToken becomes 2
    const claim2 = await outboxRepo.claimNext('worker-2', 30000, 2);
    expect(claim2?.claimOwner).toBe('worker-2');
    expect(claim2?.fencingToken).toBe(2);
    expect(claim2?.retryCount).toBe(1);

    // Stale Worker 1 cannot markPublished with fencingToken 1
    const stalePublish = await outboxRepo.markPublished(doc._id, undefined, 'worker-1', 1);
    expect(stalePublish).toBe(false);

    // Wait for Worker 2 lease to expire too (simulating poison-pill crash)
    await outboxModel.updateOne({ _id: doc._id }, { $set: { leaseExpiresAt: new Date(Date.now() - 10) } });
    const claim3 = await outboxRepo.claimNext('worker-3', 30000, 2);
    expect(claim3).toBeNull();

    const finalDoc = await outboxModel.findById(doc._id).lean();
    expect(finalDoc?.status).toBe(OutboxStatusEnum.FAILED);
    expect(finalDoc?.lastError).toBe('LEASE_EXPIRED_MAX_RETRIES_EXCEEDED');
  });
});
