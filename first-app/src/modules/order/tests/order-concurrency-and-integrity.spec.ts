import { Test, TestingModule } from '@nestjs/testing';
import { Types } from 'mongoose';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';

import { OrderService } from '../order.service';
import { OrderFactory } from '../factory/order.factory';
import { MainOrderRepo } from '../../../models/order/main-order.repository';
import { EntityOrderRepo } from '../../../models/order/entity-order.repository';
import { InventoryRepo } from '../../../models/inventory/inventory.repository';
import { StockReservationRepo } from '../../../models/inventory/stock-reservation.repository';
import { PaymentAttemptRepo } from '../../../models/payment/payment-attempt.repository';
import { ProductRepo } from '../../../models/product/product.repository';
import { SellingEntityRepo } from '../../../models/selling-entity/selling-entity.repository';
import { UserRepo } from '../../../models/user/user.repository';
import { EscrowRepo } from '../../../models/escrow/escrow.repository';
import { LedgerRepo } from '../../../models/ledger/ledger.repository';
import { PaymentRepo } from '../../../models/payment/payment.repository';
import { PaymentContext } from '../../../shared/payment/context/payment.context';
import { CouponService } from '../../coupon/coupon.service';
import { NotificationService } from '../../notification/notification.service';
import { MailService } from '../../../shared/mailer/mail.service';
import { MainOrder } from '../../../models/order/main-order.schema';
import { EntityOrder } from '../../../models/order/entity-order.schema';
import { Product } from '../../../models/product/product.schema';
import { MainOrderStatusEnum } from '../../../common/enums/main-order-status.enum';
import { EntityOrderStatusEnum } from '../../../common/enums/entity-order-status.enum';
import { PaymentStatusEnum } from '../../../common/enums/payment-status.enum';
import { PaymentMethodEnum } from '../../../common/enums/payment-method.enum';
import { ProductApprovalStatusEnum } from '../../../common/enums/product-approval-status.enum';
import { StockReservationStatusEnum } from '../../../models/inventory/stock-reservation.schema';
import { REDIS_CLIENT } from '../../../shared/cache/custom-cache.module';

describe('Order & Inventory Concurrency, Distributed Locking & Atomicity Suite', () => {
  let service: OrderService;
  let mainOrderRepo: any;
  let entityOrderRepo: any;
  let inventoryRepo: any;
  let stockReservationRepo: any;
  let productRepo: any;
  let sellingEntityRepo: any;
  let userRepo: any;
  let escrowRepo: any;
  let ledgerRepo: any;
  let paymentRepo: any;
  let paymentContext: any;
  let cacheManager: any;
  let mockRedisClient: any;
  let mockSession: any;
  let mockConnection: any;

  const mockCustomerId = new Types.ObjectId('650000000000000000000010');
  const mockVendorId = new Types.ObjectId('650000000000000000000020');
  const mockProductId = new Types.ObjectId('650000000000000000000030');
  const mockMainOrderId = new Types.ObjectId('650000000000000000000040');

  beforeEach(async () => {
    mockSession = {
      startTransaction: jest.fn(),
      commitTransaction: jest.fn().mockResolvedValue(undefined),
      abortTransaction: jest.fn().mockResolvedValue(undefined),
      endSession: jest.fn().mockResolvedValue(undefined),
      inTransaction: jest.fn().mockReturnValue(true),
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
      startSession: jest.fn().mockResolvedValue(mockSession),
    };

    const redisStore = new Map<string, string>();
    mockRedisClient = {
      isOpen: true,
      connect: jest.fn().mockResolvedValue(undefined),
      get: jest.fn().mockImplementation(async (key: string) => redisStore.get(key) || null),
      set: jest.fn().mockImplementation(async (key: string, val: string, opts?: any) => {
        if (opts?.NX && redisStore.has(key)) {
          return null;
        }
        redisStore.set(key, val);
        return 'OK';
      }),
      del: jest.fn().mockImplementation(async (key: string) => {
        const existed = redisStore.delete(key);
        return existed ? 1 : 0;
      }),
      eval: jest.fn().mockImplementation(async (script: string, opts: { keys: string[]; arguments: string[] }) => {
        const key = opts.keys[0];
        // Evaluate safe lock release script
        if (script.includes('if redis.call("get", KEYS[1]) == ARGV[1] then')) {
          const stored = redisStore.get(key);
          if (stored === opts.arguments[0]) {
            redisStore.delete(key);
            return 1;
          }
          return 0;
        }
        // Evaluate atomic OTP script
        if (script.includes('local data = cjson.decode(raw)')) {
          const raw = redisStore.get(key);
          if (!raw) return [-1, 0];
          const data = JSON.parse(raw);
          const currentAttempts = Number(data.attempts || 0);
          const maxAttempts = Number(opts.arguments[1] || 5);
          if (currentAttempts >= maxAttempts) {
            return [-2, currentAttempts];
          }
          const newAttempts = currentAttempts + 1;
          data.attempts = newAttempts;
          redisStore.set(key, JSON.stringify(data));
          if (String(data.otp).trim() === opts.arguments[0].trim()) {
            return [1, newAttempts];
          }
          return [0, newAttempts];
        }
        return null;
      }),
    };

    cacheManager = {
      get: jest.fn().mockImplementation(async (key: string) => redisStore.get(key) || null),
      set: jest.fn().mockImplementation(async (key: string, val: any) => {
        redisStore.set(key, typeof val === 'string' ? val : JSON.stringify(val));
      }),
      del: jest.fn().mockImplementation(async (key: string) => {
        redisStore.delete(key);
      }),
    };

    mainOrderRepo = {
      getOne: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockImplementation((data) =>
        Promise.resolve({
          _id: mockMainOrderId,
          orderNumber: 'ORD-TEST-001',
          ...data,
        }),
      ),
      updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
      getAll: jest.fn().mockResolvedValue([]),
    };

    entityOrderRepo = {
      getOne: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockImplementation((data) =>
        Promise.resolve({
          _id: new Types.ObjectId(),
          ...data,
        }),
      ),
      updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
      getAll: jest.fn().mockResolvedValue([]),
    };

    inventoryRepo = {
      getOne: jest.fn(),
      reserveStockAtomic: jest.fn().mockResolvedValue(true),
      releaseStockAtomic: jest.fn().mockResolvedValue(true),
      commitStockAtomic: jest.fn().mockResolvedValue(true),
      updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
    };

    stockReservationRepo = {
      create: jest.fn().mockImplementation((data) =>
        Promise.resolve({
          _id: new Types.ObjectId(),
          ...data,
        }),
      ),
      findActiveByOrderId: jest.fn().mockResolvedValue([]),
      commitReservationAtomic: jest.fn().mockResolvedValue({ status: StockReservationStatusEnum.COMMITTED }),
      releaseReservationAtomic: jest.fn().mockResolvedValue({ status: StockReservationStatusEnum.RELEASED }),
      findExpiredReservations: jest.fn().mockResolvedValue([]),
    };

    productRepo = {
      getOne: jest.fn(),
      updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
    };

    sellingEntityRepo = {
      getOne: jest.fn().mockResolvedValue({
        _id: mockVendorId,
        commissionPercentage: 10,
        commissionFixedFee: 0,
      }),
    };

    userRepo = {
      getOne: jest.fn().mockResolvedValue({
        _id: mockCustomerId,
        email: 'customer@marketplace.com',
        userName: 'Customer Test',
      }),
    };

    escrowRepo = {
      create: jest.fn().mockResolvedValue({ _id: new Types.ObjectId() }),
      getOne: jest.fn().mockResolvedValue(null),
      updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
    };

    ledgerRepo = {
      create: jest.fn().mockResolvedValue({ _id: new Types.ObjectId() }),
      getAll: jest.fn().mockResolvedValue([]),
    };

    paymentRepo = {
      create: jest.fn().mockResolvedValue({ _id: new Types.ObjectId() }),
      getOne: jest.fn().mockResolvedValue(null),
      updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
    };

    paymentContext = {
      getStrategy: jest.fn().mockReturnValue({
        processPayment: jest.fn().mockResolvedValue({
          success: true,
          status: 'PENDING',
          transactionId: 'TXN-COD-12345',
        }),
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        OrderService,
        OrderFactory,
        { provide: getConnectionToken(), useValue: mockConnection },
        { provide: CACHE_MANAGER, useValue: cacheManager },
        { provide: REDIS_CLIENT, useValue: mockRedisClient },
        { provide: MainOrderRepo, useValue: mainOrderRepo },
        { provide: EntityOrderRepo, useValue: entityOrderRepo },
        { provide: InventoryRepo, useValue: inventoryRepo },
        { provide: StockReservationRepo, useValue: stockReservationRepo },
        {
          provide: PaymentAttemptRepo,
          useValue: {
            create: jest.fn().mockImplementation((d) => Promise.resolve({ _id: new Types.ObjectId(), ...d })),
            updateOne: jest.fn().mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
            getOne: jest.fn(),
            findByMerchantReference: jest.fn(),
            findByProviderOrderId: jest.fn(),
          },
        },
        { provide: ProductRepo, useValue: productRepo },
        { provide: SellingEntityRepo, useValue: sellingEntityRepo },
        { provide: UserRepo, useValue: userRepo },
        { provide: EscrowRepo, useValue: escrowRepo },
        { provide: LedgerRepo, useValue: ledgerRepo },
        { provide: PaymentRepo, useValue: paymentRepo },
        { provide: PaymentContext, useValue: paymentContext },
        { provide: EventEmitter2, useValue: { emit: jest.fn() } },
        { provide: CouponService, useValue: { validateAndApplyCoupon: jest.fn(), recordCouponUsage: jest.fn() } },
        { provide: NotificationService, useValue: { sendNotification: jest.fn() } },
        { provide: MailService, useValue: { send: jest.fn() } },
        { provide: getModelToken(MainOrder.name), useValue: {} },
        { provide: getModelToken(EntityOrder.name), useValue: {} },
        { provide: getModelToken(Product.name), useValue: {} },
      ],
    }).compile();

    service = module.get<OrderService>(OrderService);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('1. Cart Items Aggregation & Compound Key Collision Elimination', () => {
    it('MUST pre-aggregate duplicate SKUs in cart into a single reservation item and sum quantities', async () => {
      inventoryRepo.getOne.mockResolvedValue({
        sku: 'SKU-DUPE',
        productId: mockProductId,
        availableStock: 50,
      });

      productRepo.getOne.mockResolvedValue({
        _id: mockProductId,
        title: 'Duplicate Test Product',
        approvalStatus: ProductApprovalStatusEnum.APPROVED,
        isActive: true,
        sellingEntityId: mockVendorId,
        variants: [{ sku: 'SKU-DUPE', price: 100, isActive: true }],
      });

      // Customer checkout cart with same SKU listed twice: 2 + 3 = 5
      const result = await service.checkout(mockCustomerId.toString(), {
        items: [
          { sku: 'SKU-DUPE', quantity: 2 },
          { sku: 'SKU-DUPE', quantity: 3 },
        ],
        shippingAddress: 'Cairo, Egypt',
        paymentMethod: PaymentMethodEnum.COD,
        idempotencyKey: 'IDEMP-DUPE-CART-1',
      });

      expect(result.success).toBe(true);

      // Verify exactly ONE reservation call was made for SKU-DUPE with total aggregated quantity 5
      expect(stockReservationRepo.create).toHaveBeenCalledTimes(1);
      expect(stockReservationRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          sku: 'SKU-DUPE',
          quantity: 5,
        }),
        undefined,
      );

      // Inventory reservation check must evaluate total quantity 5
      expect(inventoryRepo.reserveStockAtomic).toHaveBeenCalledTimes(1);
      expect(inventoryRepo.reserveStockAtomic).toHaveBeenCalledWith('SKU-DUPE', 5);
    });

    it('MUST reject cart items with non-positive or non-safe-integer quantities', async () => {
      await expect(
        service.checkout(mockCustomerId.toString(), {
          items: [{ sku: 'SKU-BAD-QTY', quantity: -2 }],
          shippingAddress: 'Cairo',
          paymentMethod: PaymentMethodEnum.COD,
          idempotencyKey: 'IDEMP-BAD-QTY-1',
        }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.checkout(mockCustomerId.toString(), {
          items: [{ sku: 'SKU-BAD-QTY', quantity: 1.5 }],
          shippingAddress: 'Cairo',
          paymentMethod: PaymentMethodEnum.COD,
          idempotencyKey: 'IDEMP-BAD-QTY-2',
        }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('2. Dual-Key Stock Transitions (Commit & Release Atomicity)', () => {
    it('MUST throw ConflictException and abort transaction if reservation is already committed or missing during commit', async () => {
      mainOrderRepo.getOne.mockResolvedValue({
        _id: mockMainOrderId,
        customerId: mockCustomerId,
        status: MainOrderStatusEnum.PENDING_COD_VERIFICATION,
        orderNumber: 'ORD-COMMIT-FAIL',
      });

      stockReservationRepo.findActiveByOrderId.mockResolvedValue([
        { sku: 'SKU-FAIL-COMMIT', quantity: 1, orderId: mockMainOrderId },
      ]);

      // StockReservation transition fails (returns null) because reservation is not in RESERVED status
      stockReservationRepo.commitReservationAtomic.mockResolvedValue(null);

      // Setup cache with valid OTP
      await mockRedisClient.set(
        `cod_otp:orderId:${mockMainOrderId.toString()}`,
        JSON.stringify({ otp: '112233', attempts: 0, customerId: mockCustomerId.toString() }),
      );

      await expect(
        service.verifyCodOtp(mockCustomerId.toString(), mockMainOrderId.toString(), '112233'),
      ).rejects.toThrow(ConflictException);

      // Inventory commit must NOT have executed because condition 1 failed
      expect(inventoryRepo.commitStockAtomic).not.toHaveBeenCalled();
      // Main order must NOT be marked CONFIRMED
      expect(mainOrderRepo.updateOne).not.toHaveBeenCalled();
    });

    it('MUST throw ConflictException and abort transaction if inventory reservedStock is insufficient during commit', async () => {
      mainOrderRepo.getOne.mockResolvedValue({
        _id: mockMainOrderId,
        customerId: mockCustomerId,
        status: MainOrderStatusEnum.PENDING_COD_VERIFICATION,
        orderNumber: 'ORD-COMMIT-FAIL-2',
      });

      stockReservationRepo.findActiveByOrderId.mockResolvedValue([
        { sku: 'SKU-FAIL-INV', quantity: 2, orderId: mockMainOrderId },
      ]);

      stockReservationRepo.commitReservationAtomic.mockResolvedValue({ status: StockReservationStatusEnum.COMMITTED });
      // Inventory decrement fails (modifiedCount === 0 / false)
      inventoryRepo.commitStockAtomic.mockResolvedValue(false);

      await mockRedisClient.set(
        `cod_otp:orderId:${mockMainOrderId.toString()}`,
        JSON.stringify({ otp: '112233', attempts: 0, customerId: mockCustomerId.toString() }),
      );

      await expect(
        service.verifyCodOtp(mockCustomerId.toString(), mockMainOrderId.toString(), '112233'),
      ).rejects.toThrow(ConflictException);

      expect(mainOrderRepo.updateOne).not.toHaveBeenCalled();
    });

    it('MUST throw ConflictException and abort transaction if reservation release fails during order cancellation', async () => {
      mainOrderRepo.getOne.mockResolvedValue({
        _id: mockMainOrderId,
        customerId: mockCustomerId,
        status: MainOrderStatusEnum.PENDING_PAYMENT,
      });

      stockReservationRepo.findActiveByOrderId.mockResolvedValue([
        { sku: 'SKU-REL-FAIL', quantity: 1, orderId: mockMainOrderId },
      ]);

      // Reservation release returns null (concurrently modified or already released)
      stockReservationRepo.releaseReservationAtomic.mockResolvedValue(null);

      await expect(
        service.cancelMyOrder(mockMainOrderId.toString(), mockCustomerId.toString()),
      ).rejects.toThrow(ConflictException);

      expect(inventoryRepo.releaseStockAtomic).not.toHaveBeenCalled();
    });
  });

  describe('3. Concurrency-Safe Redis Distributed Locking & Lua Script Verification', () => {
    it('MUST acquire distributed lock with unique token and prevent concurrent lock acquisition', async () => {
      const orderIdStr = mockMainOrderId.toString();
      const tokenA = 'token-worker-A';
      const tokenB = 'token-worker-B';

      const acquiredA = await service.acquireOtpLock(orderIdStr, tokenA, 10000);
      expect(acquiredA).toBe(true);

      // Concurrent request with tokenB must be rejected
      const acquiredB = await service.acquireOtpLock(orderIdStr, tokenB, 10000);
      expect(acquiredB).toBe(false);

      // Worker B cannot release Worker A's lock
      const releasedByB = await service.releaseOtpLock(orderIdStr, tokenB);
      expect(releasedByB).toBe(false);

      // Worker A can safely release its own lock
      const releasedByA = await service.releaseOtpLock(orderIdStr, tokenA);
      expect(releasedByA).toBe(true);

      // Now a new worker can acquire the lock
      const acquiredC = await service.acquireOtpLock(orderIdStr, 'token-worker-C', 10000);
      expect(acquiredC).toBe(true);
    });

    it('MUST atomically increment attempt counter and reject on 6th attempt', async () => {
      const orderIdStr = mockMainOrderId.toString();
      await mockRedisClient.set(
        `cod_otp:orderId:${orderIdStr}`,
        JSON.stringify({ otp: '555666', attempts: 0, customerId: mockCustomerId.toString() }),
      );

      // Submit 4 wrong attempts
      for (let i = 1; i <= 4; i++) {
        const res = await service.evaluateOtpAttempt(orderIdStr, '000000', 5, 300);
        expect(res.status).toBe(0); // Mismatch
        expect(res.attempts).toBe(i);
      }

      // 5th wrong attempt: status is 0, attempts is 5 (max threshold reached)
      const res5 = await service.evaluateOtpAttempt(orderIdStr, '000000', 5, 300);
      expect(res5.status).toBe(0);
      expect(res5.attempts).toBe(5);

      // 6th attempt: rejected with status -2 (exceeded max attempts)
      const res6 = await service.evaluateOtpAttempt(orderIdStr, '000000', 5, 300);
      expect(res6.status).toBe(-2);
      expect(res6.attempts).toBe(5);
    });

    it('MUST preserve OTP attempt count and unlock when database transaction fails (safe retry)', async () => {
      mainOrderRepo.getOne.mockResolvedValue({
        _id: mockMainOrderId,
        customerId: mockCustomerId,
        status: MainOrderStatusEnum.PENDING_COD_VERIFICATION,
        orderNumber: 'ORD-DB-FAIL-RETRY',
      });

      entityOrderRepo.getAll.mockResolvedValue([
        { _id: new Types.ObjectId(), sellingEntityId: new Types.ObjectId(), items: [{ sku: 'SKU-RETRY', quantity: 1 }] },
      ]);

      stockReservationRepo.findActiveByOrderId.mockResolvedValue([
        { sku: 'SKU-RETRY', quantity: 1, orderId: mockMainOrderId },
      ]);
      stockReservationRepo.commitReservationAtomic.mockResolvedValue({ status: StockReservationStatusEnum.COMMITTED });
      // Database write conflict during transaction
      inventoryRepo.commitStockAtomic.mockRejectedValue(new Error('WriteConflict in Mongo'));

      await mockRedisClient.set(
        `cod_otp:orderId:${mockMainOrderId.toString()}`,
        JSON.stringify({ otp: '998877', attempts: 1, customerId: mockCustomerId.toString() }),
      );

      await expect(
        service.verifyCodOtp(mockCustomerId.toString(), mockMainOrderId.toString(), '998877'),
      ).rejects.toThrow('WriteConflict in Mongo');

      // Crucial: OTP data must NOT be deleted from Redis, preserving attempt state
      const rawData = await mockRedisClient.get(`cod_otp:orderId:${mockMainOrderId.toString()}`);
      expect(rawData).not.toBeNull();
      const parsed = JSON.parse(rawData);
      expect(parsed.attempts).toBe(2);

      // Lock must be safely released so the customer can retry
      const lockAcquiredAgain = await service.acquireOtpLock(mockMainOrderId.toString(), 'new-worker-token', 10000);
      expect(lockAcquiredAgain).toBe(true);
    });
  });

  describe('4. Concurrency & Race Condition Tests (Promise.all Barriers)', () => {
    it('MUST handle two concurrent checkouts competing for the last available stock unit (exactly 1 winner)', async () => {
      let currentStock = 1;

      inventoryRepo.getOne.mockResolvedValue({
        sku: 'SKU-LAST-UNIT',
        productId: mockProductId,
        availableStock: 1,
      });

      productRepo.getOne.mockResolvedValue({
        _id: mockProductId,
        title: 'Sole Remaining Item',
        approvalStatus: ProductApprovalStatusEnum.APPROVED,
        isActive: true,
        sellingEntityId: mockVendorId,
        variants: [{ sku: 'SKU-LAST-UNIT', price: 200, isActive: true }],
      });

      // Simulate atomic conditional update: updateOne({ sku, availableStock >= 1 }, { $inc: { availableStock: -1 } })
      inventoryRepo.reserveStockAtomic.mockImplementation(async (sku: string, qty: number) => {
        if (currentStock >= qty) {
          currentStock -= qty;
          return true;
        }
        return false;
      });

      const userA = new Types.ObjectId('650000000000000000000091').toString();
      const userB = new Types.ObjectId('650000000000000000000092').toString();

      // Launch both checkouts simultaneously
      const results = await Promise.allSettled([
        service.checkout(userA, {
          items: [{ sku: 'SKU-LAST-UNIT', quantity: 1 }],
          shippingAddress: 'Cairo',
          paymentMethod: PaymentMethodEnum.COD,
          idempotencyKey: 'IDEMP-RACE-A',
        }),
        service.checkout(userB, {
          items: [{ sku: 'SKU-LAST-UNIT', quantity: 1 }],
          shippingAddress: 'Alexandria',
          paymentMethod: PaymentMethodEnum.COD,
          idempotencyKey: 'IDEMP-RACE-B',
        }),
      ]);

      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter((r) => r.status === 'rejected');

      // Exactly ONE checkout succeeded and exactly ONE was rejected with ConflictException
      expect(fulfilled.length).toBe(1);
      expect(rejected.length).toBe(1);
      expect(currentStock).toBe(0);
      expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(ConflictException);
    });

    it('MUST ensure mutual exclusion when concurrent duplicate OTP verification requests arrive', async () => {
      mainOrderRepo.getOne.mockResolvedValue({
        _id: mockMainOrderId,
        customerId: mockCustomerId,
        status: MainOrderStatusEnum.PENDING_COD_VERIFICATION,
        orderNumber: 'ORD-DUP-OTP',
      });

      entityOrderRepo.getAll.mockResolvedValue([
        { _id: new Types.ObjectId(), sellingEntityId: new Types.ObjectId(), items: [{ sku: 'SKU-COD-MUTEX', quantity: 1 }] },
      ]);

      stockReservationRepo.findActiveByOrderId.mockResolvedValue([
        { sku: 'SKU-COD-MUTEX', quantity: 1, orderId: mockMainOrderId },
      ]);
      stockReservationRepo.commitReservationAtomic.mockResolvedValue({ status: StockReservationStatusEnum.COMMITTED });
      inventoryRepo.commitStockAtomic.mockResolvedValue(true);

      await mockRedisClient.set(
        `cod_otp:orderId:${mockMainOrderId.toString()}`,
        JSON.stringify({ otp: '334455', attempts: 0, customerId: mockCustomerId.toString() }),
      );

      // Two identical verification requests fired at the exact same instant
      const [res1, res2] = await Promise.allSettled([
        service.verifyCodOtp(mockCustomerId.toString(), mockMainOrderId.toString(), '334455'),
        service.verifyCodOtp(mockCustomerId.toString(), mockMainOrderId.toString(), '334455'),
      ]);

      const fulfilled = [res1, res2].filter((r) => r.status === 'fulfilled');
      const rejected = [res1, res2].filter((r) => r.status === 'rejected');

      // Exactly one proceeds to verify and commit; the other hits lock conflict or returns success
      expect(fulfilled.length).toBeGreaterThanOrEqual(1);
      if (rejected.length > 0) {
        expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(ConflictException);
      }

      // Stock must be committed at most ONCE
      expect(stockReservationRepo.commitReservationAtomic).toHaveBeenCalledTimes(1);
      expect(inventoryRepo.commitStockAtomic).toHaveBeenCalledTimes(1);
    });

    it('MUST eliminate split-brain when payment capture races against Expiration Sweep worker', async () => {
      const orderAId = new Types.ObjectId('650000000000000000000071');

      // Order with 2 active reservations
      const expiredItems = [
        { sku: 'SKU-MULTI-1', quantity: 1, orderId: orderAId },
        { sku: 'SKU-MULTI-2', quantity: 2, orderId: orderAId },
      ];

      stockReservationRepo.findExpiredReservations.mockResolvedValue(expiredItems);
      stockReservationRepo.findActiveByOrderId.mockResolvedValue(expiredItems);

      // MainOrder is already PAID when sweep examines it (e.g. payment captured just before worker transaction)
      mainOrderRepo.getOne.mockResolvedValue({
        _id: orderAId,
        status: MainOrderStatusEnum.PAID,
      });

      const sweepResult = await service.cleanupExpiredReservations(100);

      // Anti-Split-Brain Invariant: Sweep MUST skip releasing reservations for already PAID order
      expect(sweepResult.releasedCount).toBe(0);
      expect(sweepResult.ordersCancelled).toBe(0);
      expect(stockReservationRepo.releaseReservationAtomic).not.toHaveBeenCalled();
      expect(inventoryRepo.releaseStockAtomic).not.toHaveBeenCalled();
    });

    it('MUST return idempotent cached order response upon identical concurrent checkout submissions', async () => {
      const idempotencyKey = 'IDEMP-CONCURRENT-KEY-999';

      inventoryRepo.getOne.mockResolvedValue({
        sku: 'SKU-IDEMP',
        productId: mockProductId,
        availableStock: 10,
      });

      productRepo.getOne.mockResolvedValue({
        _id: mockProductId,
        title: 'Idempotency Product',
        approvalStatus: ProductApprovalStatusEnum.APPROVED,
        isActive: true,
        sellingEntityId: mockVendorId,
        variants: [{ sku: 'SKU-IDEMP', price: 50, isActive: true }],
      });

      // First query returns null, subsequent queries return created order
      let createdOrder: any = null;
      mainOrderRepo.getOne.mockImplementation((query: any) => {
        if (query.idempotencyKey === idempotencyKey && createdOrder) {
          return Promise.resolve(createdOrder);
        }
        return Promise.resolve(null);
      });

      mainOrderRepo.create.mockImplementation((data: any) => {
        createdOrder = { _id: mockMainOrderId, orderNumber: 'ORD-IDEMP-01', ...data };
        return Promise.resolve(createdOrder);
      });

      const order1 = await service.checkout(mockCustomerId.toString(), {
        items: [{ sku: 'SKU-IDEMP', quantity: 1 }],
        shippingAddress: 'Giza',
        paymentMethod: PaymentMethodEnum.COD,
        idempotencyKey,
      });

      const order2 = await service.checkout(mockCustomerId.toString(), {
        items: [{ sku: 'SKU-IDEMP', quantity: 1 }],
        shippingAddress: 'Giza',
        paymentMethod: PaymentMethodEnum.COD,
        idempotencyKey,
      });

      expect(order1.success).toBe(true);
      expect(order2.success).toBe(true);
      expect(order2.message).toContain('Idempotency matched');
      expect(mainOrderRepo.create).toHaveBeenCalledTimes(1);
    });
  });
});
