import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Types } from 'mongoose';
import { ServiceUnavailableException } from '@nestjs/common';
import { PaymentWebhookController } from './payment-webhook.controller';
import { MainOrderRepo } from '../../models/order/main-order.repository';
import { PaymentRepo } from '../../models/payment/payment.repository';
import { EntityOrderRepo } from '../../models/order/entity-order.repository';
import { IdempotencyService } from '../../shared/payment/services/idempotency.service';
import { PaymobService } from './paymob.service';
import { PaymentWebhookReceiptRepo } from '../../models/payment/payment-webhook-receipt.repository';
import { WebhookReceiptStatusEnum } from '../../models/payment/payment-webhook-receipt.schema';
import { PaymentStatusEnum } from '../../common/enums/payment-status.enum';
import { MainOrderStatusEnum } from '../../common/enums/main-order-status.enum';
import { EntityOrderStatusEnum } from '../../common/enums/entity-order-status.enum';
import { getConnectionToken } from '@nestjs/mongoose';
import { PaymentOutboxService } from './payment-outbox.service';
import { StockReservationRepo } from '../../models/inventory/stock-reservation.repository';
import { InventoryRepo } from '../../models/inventory/inventory.repository';
import { PaymentAttemptRepo } from '../../models/payment/payment-attempt.repository';

describe('PaymentWebhookController - Distributed Idempotency & Replay Protection (SEC-04)', () => {
  let controller: PaymentWebhookController;
  let idempotencyService: IdempotencyService;
  let mockConfigService: any;
  let mockMainOrderRepo: any;
  let mockPaymentRepo: any;
  let mockEntityOrderRepo: any;
  let mockStockReservationRepo: any;
  let mockInventoryRepo: any;
  let mockEventEmitter: any;
  let mockPaymobService: any;
  let mockWebhookReceiptRepo: any;
  let mockConnection: any;
  let mockOutboxService: any;

  const validOrderId = new Types.ObjectId('6aee50000000000000000001');
  const validPaymentId = new Types.ObjectId('6aee50000000000000000002');
  const validVendorId = new Types.ObjectId('6aee50000000000000000003');
  const validEntityOrderId = new Types.ObjectId('6aee50000000000000000004');
  const orderNumber = 'ORD-IDEMP-TEST';
  const expectedAmountCents = 25000; // 250.00 EGP

  let storedReceipts = new Map<string, any>();

  beforeEach(async () => {
    storedReceipts.clear();

    mockConfigService = {
      get: jest.fn().mockImplementation((key: string) => {
        if (key === 'paymob.integrationIdCard' || key === 'PAYMOB_INTEGRATION_ID_CARD') {
          return '6040856';
        }
        if (key === 'paymob.integrationIdWallet' || key === 'PAYMOB_INTEGRATION_ID_WALLET') {
          return '6040857';
        }
        if (key === 'paymob.hmacSecret' || key === 'PAYMOB_HMAC_SECRET') {
          return 'mock_secret_for_spec';
        }
        return null;
      }),
    };

    mockMainOrderRepo = {
      getOne: jest.fn().mockResolvedValue({
        _id: validOrderId,
        orderNumber,
        customerId: new Types.ObjectId(),
        totalAmount: 250,
        status: MainOrderStatusEnum.PENDING_PAYMENT,
      }),
      updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
      model: {
        updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
      },
    };

    mockPaymentRepo = {
      getOne: jest.fn().mockResolvedValue({
        _id: validPaymentId,
        mainOrderId: validOrderId,
        amount: 250,
        currency: 'EGP',
        status: PaymentStatusEnum.PENDING,
        transactionId: '',
      }),
      create: jest.fn().mockImplementation((doc: any) => Promise.resolve({ ...doc, _id: validPaymentId })),
      updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
      model: {
        updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
      },
    };

    mockEntityOrderRepo = {
      getAll: jest.fn().mockResolvedValue([
        {
          _id: validEntityOrderId,
          mainOrderId: validOrderId,
          sellingEntityId: validVendorId,
          status: EntityOrderStatusEnum.PENDING,
        },
      ]),
      updateMany: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
      model: {
        updateMany: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
      },
    };

    mockEventEmitter = {
      emit: jest.fn(),
    };

    mockPaymobService = {
      verifyWebhookHmac: jest.fn().mockReturnValue(true),
      verifyRedirectHmac: jest.fn().mockReturnValue(true),
    };

    mockWebhookReceiptRepo = {
      registerReceipt: jest.fn().mockImplementation((params: any) => {
        const key = `${params.gateway}:${params.transactionId}`;
        if (storedReceipts.has(key)) {
          const existing = storedReceipts.get(key);
          existing.attempts += 1;
          return Promise.resolve({ isFirstAttempt: false, receipt: existing });
        }
        const created = {
          _id: new Types.ObjectId(),
          gateway: params.gateway,
          transactionId: params.transactionId,
          orderIdentifier: params.orderIdentifier,
          amountCents: params.amountCents,
          currency: params.currency,
          payloadFingerprint: params.payloadFingerprint,
          lockOwnerToken: params.lockOwnerToken,
          leaseOwnerToken: params.lockOwnerToken,
          fencingToken: 1,
          leaseExpiresAt: new Date(Date.now() + 60000),
          status: WebhookReceiptStatusEnum.PROCESSING,
          firstReceivedAt: new Date(),
          attempts: 1,
        };
        storedReceipts.set(key, created);
        return Promise.resolve({ isFirstAttempt: true, receipt: created });
      }),
      getOne: jest.fn().mockImplementation((query: any) => {
        const key = `${query.gateway}:${query.transactionId}`;
        return Promise.resolve(storedReceipts.get(key) || null);
      }),
      assertActiveLease: jest.fn().mockImplementation((receiptId: any, fencingToken: number, leaseOwnerToken: string) => {
        for (const [k, r] of storedReceipts.entries()) {
          if (String(r._id) === String(receiptId)) {
            return Promise.resolve(
              r.status === WebhookReceiptStatusEnum.PROCESSING &&
              r.fencingToken === fencingToken &&
              r.leaseOwnerToken === leaseOwnerToken,
            );
          }
        }
        return Promise.resolve(true);
      }),
      takeoverStaleLease: jest.fn().mockImplementation((receiptId: any, currentFencing: number, newOwnerToken: string) => {
        for (const [k, r] of storedReceipts.entries()) {
          if (String(r._id) === String(receiptId)) {
            r.leaseOwnerToken = newOwnerToken;
            r.lockOwnerToken = newOwnerToken;
            r.fencingToken = (r.fencingToken || 1) + 1;
            r.leaseExpiresAt = new Date(Date.now() + 60000);
            return Promise.resolve(r);
          }
        }
        return Promise.resolve(null);
      }),
      markSuccess: jest.fn().mockImplementation((receiptId: any, fencingToken?: number, leaseOwnerToken?: string, mainOrderId?: any, paymentId?: any) => {
        for (const [k, r] of storedReceipts.entries()) {
          if (String(r._id) === String(receiptId)) {
            if (fencingToken !== undefined && r.fencingToken !== fencingToken) {
              return Promise.resolve(false);
            }
            r.status = WebhookReceiptStatusEnum.PROCESSED_SUCCESS;
            r.mainOrderId = mainOrderId;
            r.paymentId = paymentId;
            r.processedAt = new Date();
            return Promise.resolve(true);
          }
        }
        return Promise.resolve(true);
      }),
      markFailed: jest.fn().mockImplementation((receiptId: any, reason: string, isRecon: boolean, fencingToken?: number, leaseOwnerToken?: string) => {
        for (const [k, r] of storedReceipts.entries()) {
          if (String(r._id) === String(receiptId)) {
            if (fencingToken !== undefined && r.fencingToken !== fencingToken) {
              return Promise.resolve(false);
            }
            r.status = isRecon
              ? WebhookReceiptStatusEnum.RECONCILIATION_FAILED
              : WebhookReceiptStatusEnum.PROCESSED_FAILED;
            r.failureReason = reason;
            return Promise.resolve(true);
          }
        }
        return Promise.resolve(true);
      }),
      markConflict: jest.fn().mockImplementation((receiptId: any, reason: string) => {
        for (const [k, r] of storedReceipts.entries()) {
          if (String(r._id) === String(receiptId)) {
            r.status = WebhookReceiptStatusEnum.CONFLICT_DETECTED;
            r.failureReason = reason;
          }
        }
        return Promise.resolve();
      }),
    };

    mockConnection = {
      client: {
        topology: {
          description: {
            type: 'Single',
            servers: new Map([['localhost:27017', { type: 'Standalone' }]]),
          },
        },
      },
      startSession: jest.fn().mockResolvedValue({
        startTransaction: jest.fn(),
        commitTransaction: jest.fn(),
        abortTransaction: jest.fn(),
        endSession: jest.fn(),
        inTransaction: jest.fn().mockReturnValue(false),
      }),
    };

    let pendingOutbox: any[] = [];
    mockOutboxService = {
      enqueue: jest.fn().mockImplementation((eventType: string, aggregateId: string, payload: any) => {
        pendingOutbox.push({ eventType, payload });
        return Promise.resolve({ eventId: 'mock-uuid', eventType, aggregateId, payload });
      }),
      dispatchPending: jest.fn().mockImplementation(() => {
        while (pendingOutbox.length > 0) {
          const evt = pendingOutbox.shift();
          mockEventEmitter.emit(evt.eventType, evt.payload);
        }
        return Promise.resolve({ dispatched: 1, failed: 0 });
      }),
    };

    mockStockReservationRepo = {
      findActiveByOrderId: jest.fn().mockImplementation(async (orderId) => {
        const eos = await mockEntityOrderRepo.getAll({ mainOrderId: orderId });
        const reservations: any[] = [];
        let idx = 1;
        for (const eo of eos || []) {
          for (const item of eo.items || []) {
            reservations.push({
              _id: new Types.ObjectId(),
              orderId,
              reservationId: `RES-MOCK-${idx++}`,
              sku: item.sku,
              quantity: item.quantity,
              status: 'RESERVED',
            });
          }
        }
        return reservations;
      }),
      commitReservationAtomic: jest.fn().mockResolvedValue({ status: 'COMMITTED' }),
      releaseReservationAtomic: jest.fn().mockResolvedValue(true),
      create: jest.fn(),
    };

    mockInventoryRepo = {
      commitStockAtomic: jest.fn().mockResolvedValue(true),
      releaseStockAtomic: jest.fn().mockResolvedValue(true),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [PaymentWebhookController],
      providers: [
        { provide: ConfigService, useValue: mockConfigService },
        {
          provide: IdempotencyService,
          useClass: IdempotencyService,
        },
        {
          provide: 'CACHE_MANAGER',
          useValue: {
            get: jest.fn().mockResolvedValue(null),
            set: jest.fn().mockResolvedValue(undefined),
            del: jest.fn().mockResolvedValue(undefined),
          },
        },
        { provide: MainOrderRepo, useValue: mockMainOrderRepo },
        { provide: PaymentRepo, useValue: mockPaymentRepo },
        { provide: EntityOrderRepo, useValue: mockEntityOrderRepo },
        { provide: StockReservationRepo, useValue: mockStockReservationRepo },
        { provide: InventoryRepo, useValue: mockInventoryRepo },
        {
          provide: PaymentAttemptRepo,
          useValue: {
            findByProviderTransactionId: jest.fn(),
            findByMerchantReference: jest.fn(),
            findByProviderOrderId: jest.fn(),
            updateOne: jest.fn().mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
          },
        },
        { provide: EventEmitter2, useValue: mockEventEmitter },
        { provide: PaymobService, useValue: mockPaymobService },
        { provide: PaymentWebhookReceiptRepo, useValue: mockWebhookReceiptRepo },
        { provide: getConnectionToken(), useValue: mockConnection },
        { provide: PaymentOutboxService, useValue: mockOutboxService },
      ],
    }).compile();

    controller = module.get<PaymentWebhookController>(PaymentWebhookController);
    idempotencyService = module.get<IdempotencyService>(IdempotencyService);
  });

  const createPayload = (txnId = 888001, overrides: Record<string, any> = {}) => ({
    type: 'TRANSACTION',
    obj: {
      id: txnId,
      amount_cents: expectedAmountCents,
      currency: 'EGP',
      success: true,
      pending: false,
      error_occured: false,
      integration_id: 6040856,
      order: {
        id: 999901,
        merchant_order_id: `${orderNumber}_1730999999999`,
        amount_cents: expectedAmountCents,
      },
      ...overrides,
    },
  });

  // =========================================================================
  // GROUP A: ATOMIC LOCK UNIT TESTS
  // =========================================================================
  describe('Group A: Atomic Lock Protection', () => {
    it('A1: Two concurrent requests to acquireLock -> exactly one succeeds', async () => {
      const key = 'test:lock:concurrent';
      const [res1, res2] = await Promise.all([
        idempotencyService.acquireLock(key, 10),
        idempotencyService.acquireLock(key, 10),
      ]);

      expect([res1.acquired, res2.acquired]).toContain(true);
      expect([res1.acquired, res2.acquired]).toContain(false);
      expect(res1.acquired !== res2.acquired).toBe(true);

      // Cleanup
      const winner = res1.acquired ? res1 : res2;
      await idempotencyService.releaseLock(key, winner.ownerToken);
    });

    it('A2: Lock Owner A cannot release Lock Owner B\'s lock', async () => {
      const key = 'test:lock:ownership';
      const { acquired, ownerToken: ownerA } = await idempotencyService.acquireLock(key, 10);
      expect(acquired).toBe(true);

      // Impostor Worker B attempts to release with different token
      const impostorToken = 'impostor-worker-token-xyz';
      const released = await idempotencyService.releaseLock(key, impostorToken);
      expect(released).toBe(false);

      // Lock must STILL be active
      const secondAcquire = await idempotencyService.acquireLock(key, 10);
      expect(secondAcquire.acquired).toBe(false);

      // Legitimate owner A releases successfully
      const legitReleased = await idempotencyService.releaseLock(key, ownerA);
      expect(legitReleased).toBe(true);
    });

    it('A3: Expired lock can be acquired by a new worker', async () => {
      const key = 'test:lock:expiry';
      // 1-second TTL
      const { acquired, ownerToken } = await idempotencyService.acquireLock(key, 1);
      expect(acquired).toBe(true);

      // Wait 1.1s for expiration
      await new Promise((r) => setTimeout(r, 1100));

      // Worker 2 attempts acquisition
      const worker2 = await idempotencyService.acquireLock(key, 5);
      expect(worker2.acquired).toBe(true);

      // Old Worker 1 attempts to release expired lock now held by Worker 2
      const oldRelease = await idempotencyService.releaseLock(key, ownerToken);
      expect(oldRelease).toBe(false);

      // Worker 2's lock is still intact
      const worker3 = await idempotencyService.acquireLock(key, 5);
      expect(worker3.acquired).toBe(false);

      await idempotencyService.releaseLock(key, worker2.ownerToken);
    });
  });

  // =========================================================================
  // GROUP B: DATABASE-LEVEL IDEMPOTENCY TESTS
  // =========================================================================
  describe('Group B: Database-Level Durable Idempotency', () => {
    it('B1: Multiple registration attempts for same transaction -> only one firstAttempt receipt', async () => {
      const params = {
        gateway: 'paymob',
        transactionId: '7771234',
        orderIdentifier: orderNumber,
        amountCents: expectedAmountCents,
        currency: 'EGP',
        payloadFingerprint: 'mock_fingerprint_hash_abc',
      };

      const [r1, r2] = await Promise.all([
        mockWebhookReceiptRepo.registerReceipt(params),
        mockWebhookReceiptRepo.registerReceipt(params),
      ]);

      const firstAttempts = [r1.isFirstAttempt, r2.isFirstAttempt].filter(Boolean);
      expect(firstAttempts.length).toBe(1);
    });

    it('B2: Previously processed transaction returns PROCESSED_SUCCESS without re-running updates', async () => {
      const payload = createPayload(888100);
      const query = { hmac: 'a'.repeat(128) };

      // First webhook execution: captures payment
      const res1 = await controller.handleWebhook('paymob', payload, query, { hmac: query.hmac });
      expect(res1.success).toBe(true);
      expect(res1.status).toBe('PROCESSED_SUCCESS');

      // Reset mock update counters
      mockPaymentRepo.updateOne.mockClear();
      mockMainOrderRepo.updateOne.mockClear();
      mockEventEmitter.emit.mockClear();

      // Second webhook execution (replay)
      const res2 = await controller.handleWebhook('paymob', payload, query, { hmac: query.hmac });
      expect(res2.success).toBe(true);
      expect(res2.status).toBe('PROCESSED_SUCCESS');
      expect((res2 as any).isDuplicate).toBe(true);

      // ZERO mutations on replay
      expect(mockPaymentRepo.updateOne).not.toHaveBeenCalled();
      expect(mockMainOrderRepo.updateOne).not.toHaveBeenCalled();
      expect(mockEventEmitter.emit).not.toHaveBeenCalled();
    });

    it('B3: Conflicting financial payload for existing transactionId is rejected with CONFLICT_DETECTED', async () => {
      const payloadOriginal = createPayload(888200, { amount_cents: 25000 });
      const query = { hmac: 'a'.repeat(128) };

      // Process original valid transaction
      const res1 = await controller.handleWebhook('paymob', payloadOriginal, query, { hmac: query.hmac });
      expect(res1.status).toBe('PROCESSED_SUCCESS');

      // Tampered payload with DIFFERENT amount arriving with SAME transaction ID
      const payloadTampered = createPayload(888200, { amount_cents: 50000 });
      const res2 = await controller.handleWebhook('paymob', payloadTampered, query, { hmac: query.hmac });

      expect(res2.success).toBe(false);
      expect(res2.status).toBe('CONFLICT_DETECTED');
      expect((res2 as any).message).toContain('Conflicting');
    });
  });

  // =========================================================================
  // GROUP C: FINANCIAL SIDE EFFECT IDEMPOTENCY TESTS
  // =========================================================================
  describe('Group C: Financial Side-Effect Protection', () => {
    it('C1: Emits payment.received exactly once across duplicate webhook deliveries', async () => {
      const payload = createPayload(888300);
      const query = { hmac: 'a'.repeat(128) };

      // Run 3 consecutive identical webhooks
      await controller.handleWebhook('paymob', payload, query, { hmac: query.hmac });
      await controller.handleWebhook('paymob', payload, query, { hmac: query.hmac });
      await controller.handleWebhook('paymob', payload, query, { hmac: query.hmac });

      // Exactly ONE event emission
      expect(mockEventEmitter.emit).toHaveBeenCalledTimes(1);
      expect(mockEventEmitter.emit).toHaveBeenCalledWith(
        'payment.received',
        expect.objectContaining({
          transactionId: '888300',
          amount: 250,
        }),
      );
    });

    it('C2: Stalled worker crash recovery: resumes processing after timeout', async () => {
      const txnId = '888400';
      const key = `paymob:${txnId}`;

      // Simulate a receipt left in PROCESSING status 70 seconds ago (worker crashed)
      const crashedReceipt = {
        _id: new Types.ObjectId(),
        gateway: 'paymob',
        transactionId: txnId,
        orderIdentifier: orderNumber,
        amountCents: expectedAmountCents,
        currency: 'EGP',
        payloadFingerprint: 'mock_fingerprint_stalled',
        status: WebhookReceiptStatusEnum.PROCESSING,
        firstReceivedAt: new Date(Date.now() - 70000),
        updatedAt: new Date(Date.now() - 70000),
        attempts: 1,
      };
      storedReceipts.set(key, crashedReceipt);

      const payload = createPayload(Number(txnId));
      const query = { hmac: 'a'.repeat(128) };

      // New webhook arrival detects timeout and recovers
      const res = await controller.handleWebhook('paymob', payload, query, { hmac: query.hmac });
      expect(res.success).toBe(true);
      expect(res.status).toBe('PROCESSED_SUCCESS');

      // Receipt is now PROCESSED_SUCCESS
      expect(crashedReceipt.status).toBe(WebhookReceiptStatusEnum.PROCESSED_SUCCESS);
    });
  });
});
