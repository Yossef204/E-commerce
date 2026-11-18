import { RedisMemoryServer } from 'redis-memory-server';
import { createClient } from 'redis';
import { Types } from 'mongoose';
import {
  BadRequestException,
  ConflictException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { OrderService } from '../order.service';
import { MainOrderStatusEnum } from '../../../common/enums/main-order-status.enum';
import { EntityOrderStatusEnum } from '../../../common/enums/entity-order-status.enum';
import { StockReservationStatusEnum } from '../../../models/inventory/stock-reservation.schema';

describe('Real Redis Distributed Integrity Suite (F-01, F-02, F-03, F-04)', () => {
  let redisServer: RedisMemoryServer;
  let redisClient: any;
  let service: OrderService;

  let mockMainOrderRepo: any;
  let mockEntityOrderRepo: any;
  let mockInventoryRepo: any;
  let mockStockReservationRepo: any;
  let mockUserRepo: any;
  let mockPaymentRepo: any;
  let mockPaymentAttemptRepo: any;
  let mockConnection: any;
  let mockEventEmitter: any;
  let mockCouponService: any;
  let mockNotificationService: any;

  const mockCustomerId = new Types.ObjectId('650000000000000000000010');
  const mockOrderId = new Types.ObjectId('650000000000000000000020');
  const mockOrderNumber = 'ORD-REAL-REDIS-001';

  beforeAll(async () => {
    // 1. Spin up a real in-memory Redis instance on an ephemeral port
    redisServer = new RedisMemoryServer();
    const host = await redisServer.getHost();
    const port = await redisServer.getPort();

    redisClient = createClient({ url: `redis://${host}:${port}` });
    await redisClient.connect();

    // 2. Mock DB repositories & session for OrderService
    mockConnection = {
      client: {
        topology: {
          description: {
            type: 'ReplicaSetWithPrimary',
            setName: 'rs0',
            servers: new Map([['localhost:27017', { type: 'RSPrimary' }]]),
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

    mockMainOrderRepo = {
      getOne: jest.fn(),
      updateOne: jest.fn(),
    };

    mockEntityOrderRepo = {
      getAll: jest.fn(),
      updateOne: jest.fn(),
    };

    mockInventoryRepo = {
      reserveStockAtomic: jest.fn(),
      releaseStockAtomic: jest.fn().mockResolvedValue(true),
      commitStockAtomic: jest.fn().mockResolvedValue(true),
    };

    mockStockReservationRepo = {
      create: jest.fn(),
      findActiveByOrderId: jest.fn(),
      releaseReservationAtomic: jest.fn().mockResolvedValue(true),
      commitReservationAtomic: jest.fn().mockResolvedValue(true),
    };

    mockUserRepo = {
      getOne: jest.fn().mockResolvedValue({
        email: 'customer@test.com',
        userName: 'Customer Test',
        phoneNumber: '01012345678',
      }),
    };

    mockPaymentRepo = {
      updateOne: jest.fn(),
    };

    mockPaymentAttemptRepo = {
      updateOne: jest.fn(),
    };

    mockEventEmitter = {
      emit: jest.fn(),
    };

    mockCouponService = {
      recordCouponUsage: jest.fn(),
    };

    mockNotificationService = {
      send: jest.fn(),
    };

    service = new OrderService(
      mockConnection,
      mockMainOrderRepo,
      mockEntityOrderRepo,
      mockInventoryRepo,
      {} as any, // productRepo
      {} as any, // sellingEntityRepo
      mockUserRepo,
      {} as any, // escrowRepo
      {} as any, // ledgerRepo
      mockPaymentRepo,
      {} as any, // paymentContext
      {} as any, // orderFactory
      mockEventEmitter,
      mockCouponService,
      mockNotificationService,
      mockPaymentAttemptRepo,
      mockStockReservationRepo,
      undefined, // cacheService
      undefined, // cacheManagerInstance
      undefined, // mailerService
      undefined, // mailServiceInstance
      undefined, // paymentOutboxRepo
      redisClient,
    );
  }, 60000);

  afterAll(async () => {
    if (redisClient && redisClient.isOpen) {
      await redisClient.disconnect();
    }
    if (redisServer) {
      await redisServer.stop();
    }
  });

  beforeEach(async () => {
    // Clear Redis keys between tests
    await redisClient.flushAll();
    jest.clearAllMocks();
  });

  describe('1. Real Redis Lua Script OTP Attempt Tracking & Expiration (F-02)', () => {
    it('MUST execute real Lua script in Redis, record attempts, and return match on correct OTP', async () => {
      const orderIdStr = mockOrderId.toString();
      await service.storeCodOtpStrict(
        orderIdStr,
        {
          otp: '456789',
          attempts: 0,
          customerId: mockCustomerId.toString(),
          orderId: orderIdStr,
          issuedAt: Date.now(),
        },
        300,
      );

      // Attempt 1: Wrong OTP
      const res1 = await service.evaluateOtpAttempt(orderIdStr, '000000', 5, 300);
      expect(res1.status).toBe(0);
      expect(res1.attempts).toBe(1);

      // Inspect real Redis payload
      const rawInRedis = await redisClient.get(`cod_otp:orderId:${orderIdStr}`);
      const parsed = JSON.parse(rawInRedis);
      expect(parsed.attempts).toBe(1);

      // Attempt 2: Correct OTP
      const res2 = await service.evaluateOtpAttempt(orderIdStr, '456789', 5, 300);
      expect(res2.status).toBe(1);
      expect(res2.attempts).toBe(2);
    });

    it('MUST preserve sub-second TTL via PTTL and NOT extend key expiration on failed attempts (F-02)', async () => {
      const orderIdStr = mockOrderId.toString();
      // Store with short TTL = 3 seconds
      await service.storeCodOtpStrict(
        orderIdStr,
        {
          otp: '789123',
          attempts: 0,
          customerId: mockCustomerId.toString(),
          orderId: orderIdStr,
          issuedAt: Date.now(),
        },
        3,
      );

      // Wait 1.2 seconds
      await new Promise((resolve) => setTimeout(resolve, 1200));

      // Attempt with wrong OTP
      const res = await service.evaluateOtpAttempt(orderIdStr, '111111', 5, 3);
      expect(res.status).toBe(0);
      expect(res.attempts).toBe(1);

      // Verify remaining TTL in real Redis is strictly less than 2000ms (and never reset back to 3000ms)
      const pttl = await redisClient.pTTL(`cod_otp:orderId:${orderIdStr}`);
      expect(pttl).toBeGreaterThan(0);
      expect(pttl).toBeLessThanOrEqual(2000);
    });

    it('MUST return status -1 when OTP key does not exist or has expired in Redis', async () => {
      const nonExistentOrderId = new Types.ObjectId().toString();
      const res = await service.evaluateOtpAttempt(nonExistentOrderId, '123456', 5, 300);
      expect(res.status).toBe(-1);
      expect(res.attempts).toBe(0);
    });

    it('MUST reject persistent keys (PTTL = -1) and return status -1 without modifying attempts (F-02)', async () => {
      const orderIdStr = mockOrderId.toString();
      await service.storeCodOtpStrict(
        orderIdStr,
        {
          otp: '998877',
          attempts: 0,
          customerId: mockCustomerId.toString(),
          orderId: orderIdStr,
          issuedAt: Date.now(),
        },
        300,
      );

      // Explicitly persist key to remove TTL (PTTL becomes -1)
      await redisClient.persist(`cod_otp:orderId:${orderIdStr}`);
      const pttl = await redisClient.pTTL(`cod_otp:orderId:${orderIdStr}`);
      expect(pttl).toBe(-1);

      // Lua script MUST reject persistent key to enforce security boundaries
      const res = await service.evaluateOtpAttempt(orderIdStr, '998877', 5, 300);
      expect(res.status).toBe(-1);
      expect(res.attempts).toBe(0);
    });

    it('MUST preserve exact sub-second millisecond TTL (< 1000ms) without rounding up or extending (F-02)', async () => {
      const orderIdStr = mockOrderId.toString();
      // Store with 1 second TTL
      await service.storeCodOtpStrict(
        orderIdStr,
        {
          otp: '123987',
          attempts: 0,
          customerId: mockCustomerId.toString(),
          orderId: orderIdStr,
          issuedAt: Date.now(),
        },
        1,
      );

      // Wait 350ms so remaining TTL is strictly sub-second (< 1000ms)
      await new Promise((r) => setTimeout(r, 350));
      const pttlBefore = await redisClient.pTTL(`cod_otp:orderId:${orderIdStr}`);
      expect(pttlBefore).toBeGreaterThan(0);
      expect(pttlBefore).toBeLessThan(1000);

      // Perform evaluation with wrong OTP
      const res = await service.evaluateOtpAttempt(orderIdStr, '000000', 5, 1);
      expect(res.status).toBe(0);
      expect(res.attempts).toBe(1);

      // Assert pttl in Redis was preserved with millisecond precision and not reset to 1000ms
      const pttlAfter = await redisClient.pTTL(`cod_otp:orderId:${orderIdStr}`);
      expect(pttlAfter).toBeGreaterThan(0);
      expect(pttlAfter).toBeLessThanOrEqual(pttlBefore);
    });
  });

  describe('2. Real Redis Distributed Lock (acquireOtpLock & releaseOtpLock)', () => {
    it('MUST acquire lock with NX PX and reject concurrent acquisition for same order', async () => {
      const orderIdStr = mockOrderId.toString();
      const token1 = 'token-worker-1';
      const token2 = 'token-worker-2';

      const acquired1 = await service.acquireOtpLock(orderIdStr, token1, 5000);
      expect(acquired1).toBe(true);

      // Worker 2 cannot acquire while Worker 1 holds the lock
      const acquired2 = await service.acquireOtpLock(orderIdStr, token2, 5000);
      expect(acquired2).toBe(false);

      // Check lock key in real Redis
      const currentToken = await redisClient.get(`lock:otp:${orderIdStr}`);
      expect(currentToken).toBe(token1);
    });

    it('MUST handle 10 concurrent racing workers with Promise.all and permit exactly 1 winner', async () => {
      const orderIdStr = mockOrderId.toString();
      const workerCount = 10;
      const workers = Array.from({ length: workerCount }, (_, i) => `worker-race-token-${i}`);

      const results = await Promise.all(
        workers.map((token) => service.acquireOtpLock(orderIdStr, token, 10000)),
      );

      const winners = results.filter((won) => won === true);
      const losers = results.filter((won) => won === false);

      expect(winners).toHaveLength(1);
      expect(losers).toHaveLength(workerCount - 1);

      // Verify the winning token in Redis
      const winnerIndex = results.findIndex((won) => won === true);
      const activeToken = await redisClient.get(`lock:otp:${orderIdStr}`);
      expect(activeToken).toBe(workers[winnerIndex]);

      // Release lock
      await service.releaseOtpLock(orderIdStr, workers[winnerIndex]);
    });

    it('MUST NOT allow Worker 2 to release Worker 1 lock via atomic Lua token verification', async () => {
      const orderIdStr = mockOrderId.toString();
      const token1 = 'token-worker-1';
      const token2 = 'token-worker-2';

      await service.acquireOtpLock(orderIdStr, token1, 5000);

      // Worker 2 attempts to release Worker 1's lock
      const releasedBy2 = await service.releaseOtpLock(orderIdStr, token2);
      expect(releasedBy2).toBe(false);

      // Lock MUST still be held in real Redis
      const currentToken = await redisClient.get(`lock:otp:${orderIdStr}`);
      expect(currentToken).toBe(token1);

      // Worker 1 releases its own lock
      const releasedBy1 = await service.releaseOtpLock(orderIdStr, token1);
      expect(releasedBy1).toBe(true);

      // Lock MUST now be deleted in real Redis
      const deletedToken = await redisClient.get(`lock:otp:${orderIdStr}`);
      expect(deletedToken).toBeNull();
    });
  });

  describe('3. Max 5 Attempts Under Concurrency & Strict Cancellation (F-03)', () => {
    it('MUST enforce max 5 attempts in real Redis and reject 6th attempt with status -2', async () => {
      const orderIdStr = mockOrderId.toString();
      await service.storeCodOtpStrict(
        orderIdStr,
        {
          otp: '654321',
          attempts: 0,
          customerId: mockCustomerId.toString(),
          orderId: orderIdStr,
          issuedAt: Date.now(),
        },
        300,
      );

      // Perform 5 wrong attempts
      for (let i = 1; i <= 5; i++) {
        const res = await service.evaluateOtpAttempt(orderIdStr, '000000', 5, 300);
        expect(res.attempts).toBe(i);
        if (i < 5) {
          expect(res.status).toBe(0);
        }
      }

      // 6th attempt MUST return status -2 (max attempts reached)
      const res6 = await service.evaluateOtpAttempt(orderIdStr, '654321', 5, 300);
      expect(res6.status).toBe(-2);
      expect(res6.attempts).toBe(5);
    });

    it('MUST execute 8 concurrent wrong attempts via Promise.all and cap attempts strictly at 5 with status -2', async () => {
      const orderIdStr = mockOrderId.toString();
      await service.storeCodOtpStrict(
        orderIdStr,
        {
          otp: '556677',
          attempts: 0,
          customerId: mockCustomerId.toString(),
          orderId: orderIdStr,
          issuedAt: Date.now(),
        },
        300,
      );

      // Fire 8 concurrent wrong OTP evaluation requests simultaneously
      const results = await Promise.all(
        Array.from({ length: 8 }, () =>
          service.evaluateOtpAttempt(orderIdStr, '000000', 5, 300),
        ),
      );

      // Filter results: exactly 5 attempts should have incremented (status 0)
      const regularAttempts = results.filter((r) => r.status === 0);
      const rejectedAttempts = results.filter((r) => r.status === -2);

      expect(regularAttempts).toHaveLength(5);
      expect(rejectedAttempts).toHaveLength(3);

      // All rejected attempts must report attempts === 5
      for (const rej of rejectedAttempts) {
        expect(rej.attempts).toBe(5);
      }

      // Check real Redis payload: attempts must be strictly 5
      const rawInRedis = await redisClient.get(`cod_otp:orderId:${orderIdStr}`);
      const parsed = JSON.parse(rawInRedis);
      expect(parsed.attempts).toBe(5);
    });

    it('MUST cancel order and release reservations via strict dual-key when max attempts exceeded (F-03)', async () => {
      const orderIdStr = mockOrderId.toString();
      const mainOrder = {
        _id: mockOrderId,
        orderNumber: mockOrderNumber,
        customerId: mockCustomerId,
        status: MainOrderStatusEnum.PENDING_COD_VERIFICATION,
      };

      mockMainOrderRepo.getOne.mockResolvedValue(mainOrder);
      mockMainOrderRepo.updateOne.mockResolvedValue({ matchedCount: 1, modifiedCount: 1 });
      mockEntityOrderRepo.getAll.mockResolvedValue([
        { _id: new Types.ObjectId(), sellingEntityId: new Types.ObjectId(), items: [{ sku: 'SKU-TEST', quantity: 2 }] },
      ]);

      mockStockReservationRepo.findActiveByOrderId.mockResolvedValue([
        { sku: 'SKU-TEST', quantity: 2, status: StockReservationStatusEnum.RESERVED },
      ]);

      await service.storeCodOtpStrict(
        orderIdStr,
        {
          otp: '112233',
          attempts: 4, // 1 remaining
          customerId: mockCustomerId.toString(),
          orderId: orderIdStr,
          issuedAt: Date.now(),
        },
        300,
      );

      // Submitting wrong OTP causes 5th attempt and triggers cancellation
      await expect(
        service.verifyCodOtp(mockCustomerId.toString(), orderIdStr, '999999'),
      ).rejects.toThrow(BadRequestException);

      // Verify strict dual-key release was executed
      expect(mockStockReservationRepo.releaseReservationAtomic).toHaveBeenCalledWith(
        mockOrderId,
        'SKU-TEST',
        expect.anything(),
      );
      expect(mockInventoryRepo.releaseStockAtomic).toHaveBeenCalledWith(
        'SKU-TEST',
        2,
        expect.anything(),
      );

      // Verify OTP key was consumed in real Redis
      const remainingOtp = await redisClient.get(`cod_otp:orderId:${orderIdStr}`);
      expect(remainingOtp).toBeNull();
    });

    it('MUST throw ConflictException if stock reservations are missing during max attempts cancellation (F-03)', async () => {
      const orderIdStr = mockOrderId.toString();
      const mainOrder = {
        _id: mockOrderId,
        orderNumber: mockOrderNumber,
        customerId: mockCustomerId,
        status: MainOrderStatusEnum.PENDING_COD_VERIFICATION,
      };

      mockMainOrderRepo.getOne.mockResolvedValue(mainOrder);
      mockMainOrderRepo.updateOne.mockResolvedValue({ matchedCount: 1, modifiedCount: 1 });
      mockEntityOrderRepo.getAll.mockResolvedValue([
        { _id: new Types.ObjectId(), sellingEntityId: new Types.ObjectId(), items: [{ sku: 'SKU-LOST', quantity: 1 }] },
      ]);

      // No active reservations found!
      mockStockReservationRepo.findActiveByOrderId.mockResolvedValue([]);

      await service.storeCodOtpStrict(
        orderIdStr,
        {
          otp: '112233',
          attempts: 4,
          customerId: mockCustomerId.toString(),
          orderId: orderIdStr,
          issuedAt: Date.now(),
        },
        300,
      );

      // When cancellation runs, it MUST reject because reservations are missing
      await expect(
        service.verifyCodOtp(mockCustomerId.toString(), orderIdStr, '000000'),
      ).rejects.toThrow(ConflictException);

      // Inventory MUST NOT have been released blindly via items fallback!
      expect(mockInventoryRepo.releaseStockAtomic).not.toHaveBeenCalled();
    });
  });

  describe('4. COD Verification Exact 1:1 Reservation Coverage (F-04)', () => {
    it('MUST commit reservations and stock atomically when active reservations match 1:1', async () => {
      const orderIdStr = mockOrderId.toString();
      const mainOrder = {
        _id: mockOrderId,
        orderNumber: mockOrderNumber,
        customerId: mockCustomerId,
        status: MainOrderStatusEnum.PENDING_COD_VERIFICATION,
      };

      mockMainOrderRepo.getOne.mockResolvedValue(mainOrder);
      mockMainOrderRepo.updateOne.mockResolvedValue({ matchedCount: 1, modifiedCount: 1 });

      const entityOrder = {
        _id: new Types.ObjectId(),
        sellingEntityId: new Types.ObjectId(),
        items: [
          { sku: 'SKU-A', quantity: 2 },
          { sku: 'SKU-B', quantity: 3 },
        ],
      };
      mockEntityOrderRepo.getAll.mockResolvedValue([entityOrder]);

      // Exactly matching active reservations
      mockStockReservationRepo.findActiveByOrderId.mockResolvedValue([
        { sku: 'SKU-A', quantity: 2, status: StockReservationStatusEnum.RESERVED },
        { sku: 'SKU-B', quantity: 3, status: StockReservationStatusEnum.RESERVED },
      ]);

      await service.storeCodOtpStrict(
        orderIdStr,
        {
          otp: '334455',
          attempts: 0,
          customerId: mockCustomerId.toString(),
          orderId: orderIdStr,
          issuedAt: Date.now(),
        },
        300,
      );

      const result = await service.verifyCodOtp(mockCustomerId.toString(), orderIdStr, '334455');
      expect(result.success).toBe(true);
      expect(result.status).toBe(MainOrderStatusEnum.CONFIRMED);

      // Verify commitReservationAtomic called for both SKUs
      expect(mockStockReservationRepo.commitReservationAtomic).toHaveBeenCalledWith(
        mockOrderId,
        'SKU-A',
        expect.anything(),
      );
      expect(mockStockReservationRepo.commitReservationAtomic).toHaveBeenCalledWith(
        mockOrderId,
        'SKU-B',
        expect.anything(),
      );

      // Verify commitStockAtomic called for both SKUs
      expect(mockInventoryRepo.commitStockAtomic).toHaveBeenCalledWith(
        'SKU-A',
        2,
        expect.anything(),
      );
      expect(mockInventoryRepo.commitStockAtomic).toHaveBeenCalledWith(
        'SKU-B',
        3,
        expect.anything(),
      );

      // Verify OTP key consumed
      const remaining = await redisClient.get(`cod_otp:orderId:${orderIdStr}`);
      expect(remaining).toBeNull();
    });

    it('MUST throw ConflictException if reservation quantity does not match order quantity (F-04)', async () => {
      const orderIdStr = mockOrderId.toString();
      const mainOrder = {
        _id: mockOrderId,
        orderNumber: mockOrderNumber,
        customerId: mockCustomerId,
        status: MainOrderStatusEnum.PENDING_COD_VERIFICATION,
      };

      mockMainOrderRepo.getOne.mockResolvedValue(mainOrder);
      mockEntityOrderRepo.getAll.mockResolvedValue([
        {
          _id: new Types.ObjectId(),
          sellingEntityId: new Types.ObjectId(),
          items: [{ sku: 'SKU-A', quantity: 5 }],
        },
      ]);

      // Mismatched reservation quantity (3 instead of 5)
      mockStockReservationRepo.findActiveByOrderId.mockResolvedValue([
        { sku: 'SKU-A', quantity: 3, status: StockReservationStatusEnum.RESERVED },
      ]);

      await service.storeCodOtpStrict(
        orderIdStr,
        {
          otp: '334455',
          attempts: 0,
          customerId: mockCustomerId.toString(),
          orderId: orderIdStr,
          issuedAt: Date.now(),
        },
        300,
      );

      await expect(
        service.verifyCodOtp(mockCustomerId.toString(), orderIdStr, '334455'),
      ).rejects.toThrow(ConflictException);

      expect(mockStockReservationRepo.commitReservationAtomic).not.toHaveBeenCalled();
      expect(mockInventoryRepo.commitStockAtomic).not.toHaveBeenCalled();
    });
  });

  describe('5. Fail-Closed Redis Connection / Failure Handling (F-01)', () => {
    it('MUST fail closed with ServiceUnavailableException when Redis evaluation throws (F-01)', async () => {
      const orderIdStr = mockOrderId.toString();
      const spyEval = jest.spyOn(redisClient, 'eval').mockRejectedValueOnce(new Error('Connection lost'));

      await expect(
        service.evaluateOtpAttempt(orderIdStr, '123456', 5, 300),
      ).rejects.toThrow(ServiceUnavailableException);

      spyEval.mockRestore();
    });

    it('MUST fail closed with ServiceUnavailableException when storing OTP in disconnected Redis (F-01)', async () => {
      const orderIdStr = mockOrderId.toString();
      const spySet = jest.spyOn(redisClient, 'set').mockRejectedValueOnce(new Error('ECONNREFUSED'));

      await expect(
        service.storeCodOtpStrict(
          orderIdStr,
          {
            otp: '123456',
            attempts: 0,
            customerId: mockCustomerId.toString(),
            orderId: orderIdStr,
            issuedAt: Date.now(),
          },
          300,
        ),
      ).rejects.toThrow(ServiceUnavailableException);

      spySet.mockRestore();
    });

    it('MUST fail closed when real Redis client is disconnected and recover after reconnect (F-01)', async () => {
      const orderIdStr = mockOrderId.toString();

      // Disconnect real Redis client and mock connection refusal
      await redisClient.disconnect();
      const spyConnect = jest.spyOn(redisClient, 'connect').mockRejectedValueOnce(new Error('ECONNREFUSED'));

      // Attempt to store OTP while connection fails
      await expect(
        service.storeCodOtpStrict(
          orderIdStr,
          {
            otp: '889900',
            attempts: 0,
            customerId: mockCustomerId.toString(),
            orderId: orderIdStr,
            issuedAt: Date.now(),
          },
          300,
        ),
      ).rejects.toThrow(ServiceUnavailableException);

      spyConnect.mockRestore();

      // Reconnect real Redis client
      await redisClient.connect();

      // Verify that storing OTP now succeeds
      await expect(
        service.storeCodOtpStrict(
          orderIdStr,
          {
            otp: '889900',
            attempts: 0,
            customerId: mockCustomerId.toString(),
            orderId: orderIdStr,
            issuedAt: Date.now(),
          },
          300,
        ),
      ).resolves.not.toThrow();

      const stored = await redisClient.get(`cod_otp:orderId:${orderIdStr}`);
      expect(stored).not.toBeNull();
      const parsed = JSON.parse(stored);
      expect(parsed.otp).toBe('889900');
    });
  });

  describe('6. Resend COD OTP Lock Enforcement (F-01)', () => {
    it('MUST enforce 60s cooldown lock in real Redis and reject premature resend', async () => {
      const orderIdStr = mockOrderId.toString();
      const mainOrder = {
        _id: mockOrderId,
        orderNumber: mockOrderNumber,
        customerId: mockCustomerId,
        status: MainOrderStatusEnum.PENDING_COD_VERIFICATION,
        shippingAddress: 'Phone: 01012345678',
      };

      mockMainOrderRepo.getOne.mockResolvedValue(mainOrder);

      // Initial OTP stored -> resend lock set for 60s
      await service.storeCodOtpStrict(
        orderIdStr,
        {
          otp: '111111',
          attempts: 0,
          customerId: mockCustomerId.toString(),
          orderId: orderIdStr,
          issuedAt: Date.now(),
        },
        300,
      );

      // Immediate resend attempt MUST be blocked by resend lock
      await expect(
        service.resendCodOtp(mockCustomerId.toString(), orderIdStr),
      ).rejects.toThrow(BadRequestException);

      // Verify lock exists in real Redis
      const lockVal = await redisClient.get(`cod_otp_resend_lock:${orderIdStr}`);
      expect(lockVal).toBe('locked');
    });
  });
});
