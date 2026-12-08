import { ConflictException } from '@nestjs/common';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import mongoose, { Connection, Model, Types } from 'mongoose';
import { NotificationService } from '../../notification/notification.service';
import { NotificationListener } from '../../notification/listeners/notification.listener';
import { EscrowReleasedEvent } from '../../notification/events/notification.events';
import {
  Notification,
  NotificationSchema,
  TNotification,
} from '../../../models/notification/notification.schema';
import { NotificationRepo } from '../../../models/notification/notification.repository';
import { PaymentReconciliationService } from '../payment-reconciliation.service';
import { PaymentOutboxService } from '../payment-outbox.service';
import {
  PaymentAttempt,
  PaymentAttemptSchema,
  PaymentAttemptStatusEnum,
  TPaymentAttempt,
} from '../../../models/payment/payment-attempt.schema';
import { PaymentAttemptRepo } from '../../../models/payment/payment-attempt.repository';
import { Payment, PaymentSchema, TPayment } from '../../../models/payment/payment.schema';
import { PaymentRepo } from '../../../models/payment/payment.repository';
import {
  PaymentOutbox,
  PaymentOutboxSchema,
  TPaymentOutbox,
} from '../../../models/payment/payment-outbox.schema';
import { PaymentOutboxRepo } from '../../../models/payment/payment-outbox.repository';
import { MainOrder, MainOrderSchema, TMainOrder } from '../../../models/order/main-order.schema';
import { MainOrderRepo } from '../../../models/order/main-order.repository';
import { MainOrderStatusEnum } from '../../../common/enums/main-order-status.enum';
import { PaymentMethodEnum } from '../../../common/enums/payment-method.enum';
import { PaymentStatusEnum } from '../../../common/enums/payment-status.enum';

describe('Phase 5 Final Verification: Durable Notification Dedupe & Reconciliation Fencing (Replica Set)', () => {
  let replSet: MongoMemoryReplSet;
  let connection: Connection;
  let notificationModel: Model<TNotification>;
  let attemptModel: Model<TPaymentAttempt>;
  let paymentModel: Model<TPayment>;
  let mainOrderModel: Model<TMainOrder>;
  let outboxModel: Model<TPaymentOutbox>;

  beforeAll(async () => {
    replSet = await MongoMemoryReplSet.create({
      replSet: { count: 1 },
      instanceOpts: [{ launchTimeout: 30000 }],
    });
    connection = await mongoose.createConnection(replSet.getUri()).asPromise();
    notificationModel = connection.model<TNotification>(Notification.name, NotificationSchema);
    attemptModel = connection.model<TPaymentAttempt>(PaymentAttempt.name, PaymentAttemptSchema);
    paymentModel = connection.model<TPayment>(Payment.name, PaymentSchema);
    mainOrderModel = connection.model<TMainOrder>(MainOrder.name, MainOrderSchema);
    outboxModel = connection.model<TPaymentOutbox>(PaymentOutbox.name, PaymentOutboxSchema);

    await Promise.all([
      notificationModel.createCollection(),
      attemptModel.createCollection(),
      paymentModel.createCollection(),
      mainOrderModel.createCollection(),
      outboxModel.createCollection(),
    ]);
    await notificationModel.syncIndexes();
  }, 60000);

  afterAll(async () => {
    if (connection) await connection.close();
    if (replSet) await replSet.stop();
  });

  beforeEach(async () => {
    await Promise.all([
      notificationModel.deleteMany({}),
      attemptModel.deleteMany({}),
      paymentModel.deleteMany({}),
      mainOrderModel.deleteMany({}),
      outboxModel.deleteMany({}),
    ]);
  });

  it('Check 2: NotificationListener durably deduplicates across separate service instances and concurrent deliveries', async () => {
    const repoA = new NotificationRepo(notificationModel as any);
    const repoB = new NotificationRepo(notificationModel as any);
    const serviceA = new NotificationService(repoA);
    const serviceB = new NotificationService(repoB);
    const providerA = { send: jest.fn().mockResolvedValue(undefined) };
    const providerB = { send: jest.fn().mockResolvedValue(undefined) };

    const listenerA = new NotificationListener(serviceA, providerA as any);
    const listenerB = new NotificationListener(serviceB, providerB as any);

    const vendorOwnerId = new Types.ObjectId().toString();
    const entityOrderId = new Types.ObjectId().toString();
    const event = Object.assign(
      new EscrowReleasedEvent(entityOrderId, new Types.ObjectId().toString(), vendorOwnerId, 450),
      { eventId: `escrow-released-${new Types.ObjectId().toString()}` },
    );

    // Concurrent delivery across two separate listener/service instances
    await Promise.all([
      listenerA.handleEscrowReleased(event),
      listenerB.handleEscrowReleased(event),
    ]);

    // Simulated restart / third redelivery on a fresh instance
    const listenerC = new NotificationListener(
      new NotificationService(new NotificationRepo(notificationModel as any)),
      providerB as any,
    );
    await listenerC.handleEscrowReleased(event);

    const docs = await notificationModel.find({ eventId: event.eventId }).lean();
    expect(docs).toHaveLength(1);
    expect(providerA.send.mock.calls.length + providerB.send.mock.calls.length).toBe(1);
  });

  it('Check 3: Stale reconciliation Worker A is rejected after lease expiry and Worker B commit without mutating financial state', async () => {
    const customerId = new Types.ObjectId();
    const mainOrder = await mainOrderModel.create({
      customerId,
      orderNumber: `ORD-${Date.now()}`,
      totalAmount: 150,
      status: MainOrderStatusEnum.PENDING_PAYMENT,
      idempotencyKey: `idem-${Date.now()}`,
      shippingAddress: '123 Nile St, Cairo',
    });
    const payment = await paymentModel.create({
      mainOrderId: mainOrder._id,
      customerId,
      amount: 150,
      currency: 'EGP',
      paymentMethod: PaymentMethodEnum.CARD,
      status: PaymentStatusEnum.PENDING,
      transactionId: `TX-${Date.now()}`,
      idempotencyKey: `pay-idem-${Date.now()}`,
      providerOrderId: 'PO-FENCE-1',
    });
    const attemptId = `ATT-FENCE-${Date.now()}`;
    const attempt = await attemptModel.create({
      attemptId,
      orderId: mainOrder._id,
      paymentId: payment._id,
      provider: 'PAYMOB',
      providerOrderId: 'PO-FENCE-1',
      merchantOrderReference: 'MO-FENCE-1',
      amountCents: 15000,
      currency: 'EGP',
      integrationId: 123,
      status: PaymentAttemptStatusEnum.PENDING,
    });

    const attemptRepo = new PaymentAttemptRepo(attemptModel as any);
    const paymentRepo = new PaymentRepo(paymentModel as any);
    const mainOrderRepo = new MainOrderRepo(mainOrderModel as any);
    const entityOrderRepo: any = { getAll: jest.fn().mockResolvedValue([]) };
    const stockReservationRepo: any = { findActiveByOrderId: jest.fn().mockResolvedValue([]) };
    const outboxRepo = new PaymentOutboxRepo(outboxModel as any);
    const outboxService = new PaymentOutboxService(outboxRepo, { emitAsync: jest.fn() } as any);
    const configService: any = {
      get: jest.fn((key: string) => (key === 'paymob.integrationIdCard' ? '123' : undefined)),
    };

    // Gate Worker A right after it acquires its claim & fetches from Paymob,
    // so Worker A's lease can expire and Worker B can claim and commit first.
    let releaseWorkerA!: () => void;
    const workerAGate = new Promise<void>((resolve) => {
      releaseWorkerA = resolve;
    });
    let workerAClaimed!: () => void;
    const workerAClaimedPromise = new Promise<void>((resolve) => {
      workerAClaimed = resolve;
    });

    const paymobProviderA: any = {
      inquireOrderTransactions: jest.fn(async () => {
        workerAClaimed();
        await workerAGate;
        // Stale Worker A tries to mark FAILED (or stale outcome) after waking up
        return [
          {
            id: 7771,
            success: false,
            is_voided: false,
            is_refunded: false,
            amount_cents: 15000,
            currency: 'EGP',
            integration_id: 123,
            order: { id: 'PO-FENCE-1', merchant_order_id: 'MO-FENCE-1' },
          },
        ];
      }),
    };

    const paymobProviderB: any = {
      inquireOrderTransactions: jest.fn().mockResolvedValue([
        {
          id: 8882,
          success: true,
          is_voided: false,
          is_refunded: false,
          amount_cents: 15000,
          currency: 'EGP',
          integration_id: 123,
          order: { id: 'PO-FENCE-1', merchant_order_id: 'MO-FENCE-1' },
        },
      ]),
    };

    const reconServiceA = new PaymentReconciliationService(
      connection,
      attemptRepo,
      paymentRepo,
      mainOrderRepo,
      entityOrderRepo,
      stockReservationRepo,
      {} as any,
      outboxService,
      paymobProviderA,
      configService,
    );

    const reconServiceB = new PaymentReconciliationService(
      connection,
      attemptRepo,
      paymentRepo,
      mainOrderRepo,
      entityOrderRepo,
      stockReservationRepo,
      {} as any,
      outboxService,
      paymobProviderB,
      configService,
    );

    // 1. Worker A claims the attempt and pauses during external inquiry
    const workerAPromise = reconServiceA.reconcileAttempt({ attemptId }, 'worker-A');
    await workerAClaimedPromise;

    // 2. Worker A's lease expires
    await attemptModel.updateOne(
      { _id: attempt._id },
      { $set: { 'providerMetadata.reconciliationLeaseExpiresAt': new Date(Date.now() - 1000) } },
    );

    // 3. Worker B claims the same attempt and 4. commits CAPTURED_AND_PAID
    const outcomeB = await reconServiceB.reconcileAttempt({ attemptId }, 'worker-B');
    expect(outcomeB.success).toBe(true);
    expect(outcomeB.status).toBe('CAPTURED_AND_PAID');

    // 5. Worker A resumes and attempts to commit its stale result -> 6. must be rejected
    releaseWorkerA();
    await expect(workerAPromise).rejects.toThrow(ConflictException);

    // Verify Worker B's committed financial state is completely intact
    const finalAttempt = await attemptModel.findById(attempt._id).lean();
    const finalPayment = await paymentModel.findById(payment._id).lean();
    const finalOrder = await mainOrderModel.findById(mainOrder._id).lean();
    const outboxCount = await outboxModel.countDocuments({ eventType: 'payment.captured' });

    expect(finalAttempt?.status).toBe(PaymentAttemptStatusEnum.SUCCESS);
    expect(finalAttempt?.providerTransactionId).toBe('8882');
    expect(finalPayment?.status).toBe(PaymentStatusEnum.CAPTURED);
    expect(finalOrder?.status).toBe(MainOrderStatusEnum.PAID);
    expect(outboxCount).toBe(1);
  });
});
