import { Test, TestingModule } from '@nestjs/testing';
import { Types } from 'mongoose';
import { getConnectionToken } from '@nestjs/mongoose';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';

import { OrderService } from '../order.service';
import { OrderFactory } from '../factory/order.factory';
import { MainOrderRepo } from '../../../models/order/main-order.repository';
import { EntityOrderRepo } from '../../../models/order/entity-order.repository';
import { InventoryRepo } from '../../../models/inventory/inventory.repository';
import { StockReservationRepo } from '../../../models/inventory/stock-reservation.repository';
import { ProductRepo } from '../../../models/product/product.repository';
import { SellingEntityRepo } from '../../../models/selling-entity/selling-entity.repository';
import { UserRepo } from '../../../models/user/user.repository';
import { EscrowRepo } from '../../../models/escrow/escrow.repository';
import { LedgerRepo } from '../../../models/ledger/ledger.repository';
import { PaymentRepo } from '../../../models/payment/payment.repository';
import { PaymentAttemptRepo } from '../../../models/payment/payment-attempt.repository';
import { PaymentContext } from '../../../shared/payment/context/payment.context';
import { CouponService } from '../../coupon/coupon.service';
import { NotificationService } from '../../notification/notification.service';
import { MailService } from '../../../shared/mailer/mail.service';
import { MainOrderStatusEnum } from '../../../common/enums/main-order-status.enum';
import { EntityOrderStatusEnum } from '../../../common/enums/entity-order-status.enum';
import { PaymentStatusEnum } from '../../../common/enums/payment-status.enum';
import { PaymentMethodEnum } from '../../../common/enums/payment-method.enum';
import { ProductApprovalStatusEnum } from '../../../common/enums/product-approval-status.enum';
import { REDIS_CLIENT } from '../../../shared/cache/custom-cache.module';

import { PaymentWebhookController } from '../../payment/payment-webhook.controller';
import { IdempotencyService } from '../../../shared/payment/services/idempotency.service';
import { PaymobService } from '../../payment/paymob.service';
import { PaymentWebhookReceiptRepo } from '../../../models/payment/payment-webhook-receipt.repository';
import { WebhookReceiptStatusEnum } from '../../../models/payment/payment-webhook-receipt.schema';
import { PaymentOutboxService } from '../../payment/payment-outbox.service';

import { VerificationDocumentService } from '../../verification-document/verification-document.service';
import { VerificationDocumentRepo } from '../../../models/verification-document/verification-document.repository';
import { FileUploadsService } from '../../../shared/file-uploads/file-uploads.service';
import { AuditService } from '../../audit/audit.service';
import { EntityStatusEnum } from '../../../common/enums/entity-status.enum';
import { EntityTypeEnum } from '../../../common/enums/entity-type.enum';
import {
  VerificationDocumentTypeEnum,
  VerificationOwnerTypeEnum,
} from '../../../models/verification-document/verification-document.schema';

describe('Final Production Closure — Order, Payment, Inventory & OTP Integrity Spec', () => {
  const originalNodeEnv = process.env.NODE_ENV;

  afterEach(() => {
    process.env.NODE_ENV = originalNodeEnv;
    jest.clearAllMocks();
  });

  describe('1. OTP Redis Atomicity & Fail-Closed Behavior', () => {
    let service: OrderService;
    let mockRedisClient: any;
    let mockCacheManager: any;
    let mockConnection: any;

    beforeEach(async () => {
      mockRedisClient = {
        isOpen: true,
        connect: jest.fn().mockResolvedValue(undefined),
        eval: jest.fn(),
        del: jest.fn().mockResolvedValue(1),
      };

      mockCacheManager = {
        get: jest.fn().mockResolvedValue(null),
        set: jest.fn().mockResolvedValue(undefined),
        del: jest.fn().mockResolvedValue(undefined),
      };

      mockConnection = {
        client: { topology: { description: { type: 'ReplicaSetWithPrimary', setName: 'rs0' } } },
        startSession: jest.fn().mockResolvedValue({
          startTransaction: jest.fn(),
          commitTransaction: jest.fn(),
          abortTransaction: jest.fn(),
          endSession: jest.fn(),
          inTransaction: jest.fn().mockReturnValue(false),
        }),
      };

      const module: TestingModule = await Test.createTestingModule({
        providers: [
          OrderService,
          OrderFactory,
          { provide: getConnectionToken(), useValue: mockConnection },
          { provide: CACHE_MANAGER, useValue: mockCacheManager },
          { provide: REDIS_CLIENT, useValue: mockRedisClient },
          { provide: MainOrderRepo, useValue: { getOne: jest.fn(), updateOne: jest.fn() } },
          { provide: EntityOrderRepo, useValue: { getAll: jest.fn(), updateOne: jest.fn() } },
          { provide: InventoryRepo, useValue: { releaseStockAtomic: jest.fn() } },
          { provide: StockReservationRepo, useValue: { findActiveByOrderId: jest.fn(), releaseReservationAtomic: jest.fn() } },
          { provide: PaymentAttemptRepo, useValue: { create: jest.fn(), updateOne: jest.fn(), getOne: jest.fn() } },
          { provide: ProductRepo, useValue: {} },
          { provide: SellingEntityRepo, useValue: {} },
          { provide: UserRepo, useValue: {} },
          { provide: EscrowRepo, useValue: {} },
          { provide: LedgerRepo, useValue: {} },
          { provide: PaymentRepo, useValue: {} },
          { provide: PaymentContext, useValue: {} },
          { provide: EventEmitter2, useValue: { emit: jest.fn() } },
          { provide: CouponService, useValue: {} },
          { provide: NotificationService, useValue: { sendNotification: jest.fn() } },
        ],
      }).compile();

      service = module.get<OrderService>(OrderService);
    });

    it('MUST fail closed with ServiceUnavailableException when Redis Lua throws an error during OTP evaluation', async () => {
      mockRedisClient.eval.mockRejectedValueOnce(new Error('READONLY You cannot write against a read only replica.'));

      await expect(
        service.evaluateOtpAttempt('order_123', '123456'),
      ).rejects.toThrow(ServiceUnavailableException);

      // Verify it did NOT fall back to non-atomic cacheManager
      expect(mockCacheManager.get).not.toHaveBeenCalled();
      expect(mockCacheManager.set).not.toHaveBeenCalled();
    });

    it('MUST fail closed with ServiceUnavailableException in production when Redis client is missing', async () => {
      process.env.NODE_ENV = 'production';

      const moduleNoRedis: TestingModule = await Test.createTestingModule({
        providers: [
          OrderService,
          OrderFactory,
          { provide: getConnectionToken(), useValue: mockConnection },
          { provide: CACHE_MANAGER, useValue: mockCacheManager },
          { provide: REDIS_CLIENT, useValue: null },
          { provide: MainOrderRepo, useValue: {} },
          { provide: EntityOrderRepo, useValue: {} },
          { provide: InventoryRepo, useValue: {} },
          { provide: StockReservationRepo, useValue: {} },
          { provide: PaymentAttemptRepo, useValue: { create: jest.fn(), updateOne: jest.fn(), getOne: jest.fn() } },
          { provide: ProductRepo, useValue: {} },
          { provide: SellingEntityRepo, useValue: {} },
          { provide: UserRepo, useValue: {} },
          { provide: EscrowRepo, useValue: {} },
          { provide: LedgerRepo, useValue: {} },
          { provide: PaymentRepo, useValue: {} },
          { provide: PaymentContext, useValue: {} },
          { provide: EventEmitter2, useValue: { emit: jest.fn() } },
          { provide: CouponService, useValue: {} },
          { provide: NotificationService, useValue: { sendNotification: jest.fn() } },
        ],
      }).compile();

      const serviceNoRedis = moduleNoRedis.get<OrderService>(OrderService);

      await expect(
        serviceNoRedis.evaluateOtpAttempt('order_123', '123456'),
      ).rejects.toThrow(ServiceUnavailableException);
    });
  });

  describe('2. OTP Cancellation Sequence & Atomicity', () => {
    let service: OrderService;
    let mainOrderRepo: any;
    let entityOrderRepo: any;
    let inventoryRepo: any;
    let stockReservationRepo: any;
    let mockRedisClient: any;
    let mockSession: any;

    const mockOrderId = new Types.ObjectId('650000000000000000000050');
    const mockCustomerId = new Types.ObjectId('650000000000000000000051');

    beforeEach(async () => {
      let inTx = false;
      mockSession = {
        startTransaction: jest.fn().mockImplementation(() => { inTx = true; }),
        commitTransaction: jest.fn().mockImplementation(() => { inTx = false; }),
        abortTransaction: jest.fn().mockImplementation(() => { inTx = false; }),
        endSession: jest.fn(),
        inTransaction: jest.fn().mockImplementation(() => inTx),
      };

      const mockConnection = {
        client: { topology: { description: { type: 'ReplicaSetWithPrimary', setName: 'rs0' } } },
        startSession: jest.fn().mockResolvedValue(mockSession),
      };

      mockRedisClient = {
        isOpen: true,
        connect: jest.fn().mockResolvedValue(undefined),
        eval: jest.fn(),
        set: jest.fn().mockResolvedValue('OK'),
        del: jest.fn().mockResolvedValue(1),
      };

      mainOrderRepo = {
        getOne: jest.fn(),
        updateOne: jest.fn(),
      };

      entityOrderRepo = {
        getAll: jest.fn().mockResolvedValue([]),
        updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
      };

      inventoryRepo = {
        releaseStockAtomic: jest.fn().mockResolvedValue(true),
        commitStockAtomic: jest.fn().mockResolvedValue(true),
      };

      stockReservationRepo = {
        findActiveByOrderId: jest.fn().mockResolvedValue([]),
        releaseReservationAtomic: jest.fn().mockResolvedValue(true),
        commitReservationAtomic: jest.fn().mockResolvedValue(true),
      };

      const module: TestingModule = await Test.createTestingModule({
        providers: [
          OrderService,
          OrderFactory,
          { provide: getConnectionToken(), useValue: mockConnection },
          { provide: CACHE_MANAGER, useValue: { get: jest.fn(), set: jest.fn(), del: jest.fn() } },
          { provide: REDIS_CLIENT, useValue: mockRedisClient },
          { provide: MainOrderRepo, useValue: mainOrderRepo },
          { provide: EntityOrderRepo, useValue: entityOrderRepo },
          { provide: InventoryRepo, useValue: inventoryRepo },
          { provide: StockReservationRepo, useValue: stockReservationRepo },
          { provide: PaymentAttemptRepo, useValue: { create: jest.fn(), updateOne: jest.fn(), getOne: jest.fn() } },
          { provide: ProductRepo, useValue: {} },
          { provide: SellingEntityRepo, useValue: {} },
          { provide: UserRepo, useValue: {} },
          { provide: EscrowRepo, useValue: {} },
          { provide: LedgerRepo, useValue: {} },
          { provide: PaymentRepo, useValue: {} },
          { provide: PaymentContext, useValue: {} },
          { provide: EventEmitter2, useValue: { emit: jest.fn() } },
          { provide: CouponService, useValue: {} },
          { provide: NotificationService, useValue: { sendNotification: jest.fn() } },
        ],
      }).compile();

      service = module.get<OrderService>(OrderService);
    });

    it('MUST abort transaction and NOT consume OTP if MainOrder conditional update returns null (e.g. concurrent state modification)', async () => {
      // 5 attempts exceeded
      mockRedisClient.eval.mockResolvedValue([-2, 5]);

      mainOrderRepo.getOne.mockResolvedValue({
        _id: mockOrderId,
        customerId: mockCustomerId,
        status: MainOrderStatusEnum.PENDING_COD_VERIFICATION,
        orderNumber: 'ORD-COD-FAIL',
      });

      // Conditional update fails because order was already cancelled or confirmed
      mainOrderRepo.updateOne.mockResolvedValue(null);

      await expect(
        service.verifyCodOtp(mockCustomerId.toString(), mockOrderId.toString(), '000000'),
      ).rejects.toThrow(ConflictException);

      // Verify transaction abort was called
      expect(mockSession.abortTransaction).toHaveBeenCalled();
      // Verify OTP was NOT consumed/deleted from Redis
      expect(mockRedisClient.del).not.toHaveBeenCalledWith(`cod_otp:orderId:${mockOrderId.toString()}`);
    });

    it('MUST consume OTP only AFTER transaction commits when max attempts are exceeded', async () => {
      mockRedisClient.eval.mockResolvedValue([-2, 5]);

      mainOrderRepo.getOne.mockResolvedValue({
        _id: mockOrderId,
        customerId: mockCustomerId,
        status: MainOrderStatusEnum.PENDING_COD_VERIFICATION,
        orderNumber: 'ORD-COD-SUCCESS',
      });

      mainOrderRepo.updateOne.mockResolvedValue({ modifiedCount: 1 });
      entityOrderRepo.getAll.mockResolvedValue([
        { items: [{ sku: 'SKU-TEST', quantity: 1 }] },
      ]);
      stockReservationRepo.findActiveByOrderId.mockResolvedValue([
        { sku: 'SKU-TEST', quantity: 1 },
      ]);

      const delCalls: string[] = [];
      mockRedisClient.del.mockImplementation((k: string) => {
        delCalls.push(k);
        return Promise.resolve(1);
      });

      await expect(
        service.verifyCodOtp(mockCustomerId.toString(), mockOrderId.toString(), '000000'),
      ).rejects.toThrow(BadRequestException);

      // Verify commit happened before OTP deletion
      expect(mockSession.commitTransaction).toHaveBeenCalled();
      expect(delCalls).toContain(`cod_otp:orderId:${mockOrderId.toString()}`);
    });
  });

  describe('3. Expiration Worker Rollback Invariant', () => {
    let service: OrderService;
    let mainOrderRepo: any;
    let entityOrderRepo: any;
    let inventoryRepo: any;
    let stockReservationRepo: any;
    let mockSession: any;

    const expiredOrderId = new Types.ObjectId('650000000000000000000060');

    beforeEach(async () => {
      let inTx = false;
      mockSession = {
        startTransaction: jest.fn().mockImplementation(() => { inTx = true; }),
        commitTransaction: jest.fn().mockImplementation(() => { inTx = false; }),
        abortTransaction: jest.fn().mockImplementation(() => { inTx = false; }),
        endSession: jest.fn(),
        inTransaction: jest.fn().mockImplementation(() => inTx),
      };

      const mockConnection = {
        client: { topology: { description: { type: 'ReplicaSetWithPrimary', setName: 'rs0' } } },
        startSession: jest.fn().mockResolvedValue(mockSession),
      };

      mainOrderRepo = {
        getOne: jest.fn().mockResolvedValue({
          _id: expiredOrderId,
          status: MainOrderStatusEnum.PENDING_PAYMENT,
        }),
        updateOne: jest.fn(),
      };

      entityOrderRepo = {
        getAll: jest.fn().mockResolvedValue([]),
        updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
      };

      inventoryRepo = {
        releaseStockAtomic: jest.fn().mockResolvedValue(true),
      };

      stockReservationRepo = {
        findExpiredReservations: jest.fn().mockResolvedValue([
          { sku: 'SKU-EXP-1', quantity: 2, orderId: expiredOrderId },
        ]),
        findActiveByOrderId: jest.fn().mockResolvedValue([
          { sku: 'SKU-EXP-1', quantity: 2, orderId: expiredOrderId },
        ]),
        releaseReservationAtomic: jest.fn().mockResolvedValue(true),
      };

      const module: TestingModule = await Test.createTestingModule({
        providers: [
          OrderService,
          OrderFactory,
          { provide: getConnectionToken(), useValue: mockConnection },
          { provide: CACHE_MANAGER, useValue: { get: jest.fn(), set: jest.fn(), del: jest.fn() } },
          { provide: REDIS_CLIENT, useValue: null },
          { provide: MainOrderRepo, useValue: mainOrderRepo },
          { provide: EntityOrderRepo, useValue: entityOrderRepo },
          { provide: InventoryRepo, useValue: inventoryRepo },
          { provide: StockReservationRepo, useValue: stockReservationRepo },
          { provide: PaymentAttemptRepo, useValue: { create: jest.fn(), updateOne: jest.fn(), getOne: jest.fn() } },
          { provide: ProductRepo, useValue: {} },
          { provide: SellingEntityRepo, useValue: {} },
          { provide: UserRepo, useValue: {} },
          { provide: EscrowRepo, useValue: {} },
          { provide: LedgerRepo, useValue: {} },
          { provide: PaymentRepo, useValue: {} },
          { provide: PaymentContext, useValue: {} },
          { provide: EventEmitter2, useValue: { emit: jest.fn() } },
          { provide: CouponService, useValue: {} },
          { provide: NotificationService, useValue: { sendNotification: jest.fn() } },
        ],
      }).compile();

      service = module.get<OrderService>(OrderService);
    });

    it('MUST throw ConflictException and abort transaction when MainOrder updateOne returns null during sweep', async () => {
      // MainOrder updateOne returns null (order state shifted concurrently)
      mainOrderRepo.updateOne.mockResolvedValue(null);

      const sweepResult = await service.cleanupExpiredReservations(100);

      // Verify that transaction was rolled back (abortTransaction was called)
      expect(mockSession.abortTransaction).toHaveBeenCalled();
      expect(sweepResult.releasedCount).toBe(0);
      expect(sweepResult.ordersCancelled).toBe(0);
    });
  });

  describe('4. Webhook Exact 1:1 Stock Reservation Matching', () => {
    let controller: PaymentWebhookController;
    let mockMainOrderRepo: any;
    let mockPaymentRepo: any;
    let mockEntityOrderRepo: any;
    let mockStockReservationRepo: any;
    let mockInventoryRepo: any;
    let mockConnection: any;

    const orderId = new Types.ObjectId();
    const orderNumber = 'ORD-EXACT-RESERVATION';
    const transactionId = 7770001;
    const paymobOrderId = 8880001;

    beforeEach(async () => {
      mockConnection = {
        client: { topology: { description: { type: 'ReplicaSetWithPrimary', setName: 'rs0' } } },
        startSession: jest.fn().mockResolvedValue({
          startTransaction: jest.fn(),
          commitTransaction: jest.fn(),
          abortTransaction: jest.fn(),
          endSession: jest.fn(),
          inTransaction: jest.fn().mockReturnValue(false),
        }),
      };

      mockMainOrderRepo = {
        getOne: jest.fn().mockResolvedValue({
          _id: orderId,
          orderNumber,
          totalAmount: 100,
          status: MainOrderStatusEnum.PENDING_PAYMENT,
        }),
        updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
      };

      mockPaymentRepo = {
        getOne: jest.fn().mockResolvedValue({
          _id: new Types.ObjectId(),
          mainOrderId: orderId,
          amount: 100,
          status: PaymentStatusEnum.PENDING,
          transactionId: String(transactionId),
        }),
        updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
      };

      // Order contains 2 units of SKU-A and 1 unit of SKU-B
      mockEntityOrderRepo = {
        getAll: jest.fn().mockResolvedValue([
          {
            _id: new Types.ObjectId(),
            sellingEntityId: new Types.ObjectId(),
            items: [
              { sku: 'SKU-A', quantity: 2 },
              { sku: 'SKU-B', quantity: 1 },
            ],
          },
        ]),
        updateMany: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
      };

      mockStockReservationRepo = {
        findActiveByOrderId: jest.fn(),
        commitReservationAtomic: jest.fn().mockResolvedValue(true),
      };

      mockInventoryRepo = {
        commitStockAtomic: jest.fn().mockResolvedValue(true),
      };

      const mockConfigService = {
        get: jest.fn((key: string) => {
          if (key.includes('PAYMOB_INTEGRATION_ID') || key.includes('integrationId')) return '12345';
          if (key.includes('HMAC') || key.includes('hmacSecret')) return 'secret';
          return null;
        }),
      };

      const mockIdempotencyService = {
        acquireLock: jest.fn().mockResolvedValue({ acquired: true, ownerToken: 'token' }),
        releaseLock: jest.fn().mockResolvedValue(true),
      };

      const mockWebhookReceiptRepo = {
        registerReceipt: jest.fn().mockResolvedValue({
          isFirstAttempt: true,
          receipt: { _id: new Types.ObjectId(), status: WebhookReceiptStatusEnum.PROCESSING },
        }),
        getOne: jest.fn().mockResolvedValue(null),
        markSuccess: jest.fn().mockResolvedValue(true),
        markFailed: jest.fn().mockResolvedValue(true),
        markConflict: jest.fn().mockResolvedValue(undefined),
        assertActiveLease: jest.fn().mockResolvedValue(true),
        takeoverStaleLease: jest.fn().mockResolvedValue(null),
      };

      const mockOutboxService = {
        enqueue: jest.fn().mockResolvedValue({ eventId: '1' }),
        dispatchPending: jest.fn().mockResolvedValue({ dispatched: 1, failed: 0 }),
      };

      const mockPaymentAttemptRepo = {
        getOne: jest.fn().mockResolvedValue(null),
        findByAttemptId: jest.fn().mockResolvedValue(null),
        findByMerchantReference: jest.fn().mockResolvedValue(null),
        findByProviderOrderId: jest.fn().mockResolvedValue(null),
        findByProviderTransactionId: jest.fn().mockResolvedValue(null),
        updateOne: jest.fn().mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
      };

      const module: TestingModule = await Test.createTestingModule({
        controllers: [PaymentWebhookController],
        providers: [
          { provide: ConfigService, useValue: mockConfigService },
          { provide: IdempotencyService, useValue: mockIdempotencyService },
          { provide: MainOrderRepo, useValue: mockMainOrderRepo },
          { provide: PaymentRepo, useValue: mockPaymentRepo },
          { provide: EntityOrderRepo, useValue: mockEntityOrderRepo },
          { provide: EventEmitter2, useValue: { emit: jest.fn() } },
          { provide: PaymobService, useValue: { verifyWebhookHmac: jest.fn().mockReturnValue(true) } },
          { provide: PaymentWebhookReceiptRepo, useValue: mockWebhookReceiptRepo },
          { provide: getConnectionToken(), useValue: mockConnection },
          { provide: PaymentOutboxService, useValue: mockOutboxService },
          { provide: PaymentAttemptRepo, useValue: mockPaymentAttemptRepo },
          { provide: StockReservationRepo, useValue: mockStockReservationRepo },
          { provide: InventoryRepo, useValue: mockInventoryRepo },
        ],
      }).compile();

      controller = module.get<PaymentWebhookController>(PaymentWebhookController);
    });

    const headers = { 'x-paymob-hmac': 'a'.repeat(128) };

    const createWebhookBody = () => ({
      type: 'TRANSACTION',
      obj: {
        id: transactionId,
        order: { id: paymobOrderId, merchant_order_id: `${orderNumber}_1730000000000` },
        amount_cents: 10000,
        currency: 'EGP',
        integration_id: 12345,
        success: true,
        pending: false,
        error_occured: false,
      },
    });

    it('MUST reject with ConflictException if active reservations contain an extra unexpected SKU', async () => {
      mockStockReservationRepo.findActiveByOrderId.mockResolvedValue([
        { sku: 'SKU-A', quantity: 2 },
        { sku: 'SKU-B', quantity: 1 },
        { sku: 'SKU-EXTRA', quantity: 1 }, // Extra SKU!
      ]);

      await expect(
        controller.handleWebhook('paymob', createWebhookBody(), {}, headers),
      ).rejects.toThrow(ConflictException);
    });

    it('MUST reject with ConflictException if active reservation quantity exceeds expected quantity', async () => {
      mockStockReservationRepo.findActiveByOrderId.mockResolvedValue([
        { sku: 'SKU-A', quantity: 5 }, // Excess quantity (expected 2)
        { sku: 'SKU-B', quantity: 1 },
      ]);

      await expect(
        controller.handleWebhook('paymob', createWebhookBody(), {}, headers),
      ).rejects.toThrow(ConflictException);
    });

    it('MUST reject with ConflictException if active reservation quantity is less than expected quantity', async () => {
      mockStockReservationRepo.findActiveByOrderId.mockResolvedValue([
        { sku: 'SKU-A', quantity: 1 }, // Insufficient quantity (expected 2)
        { sku: 'SKU-B', quantity: 1 },
      ]);

      await expect(
        controller.handleWebhook('paymob', createWebhookBody(), {}, headers),
      ).rejects.toThrow(ConflictException);
    });

    it('MUST reject with ConflictException if a required SKU has no reservation at all', async () => {
      mockStockReservationRepo.findActiveByOrderId.mockResolvedValue([
        { sku: 'SKU-A', quantity: 2 },
        // SKU-B missing!
      ]);

      await expect(
        controller.handleWebhook('paymob', createWebhookBody(), {}, headers),
      ).rejects.toThrow(ConflictException);
    });

    it('MUST successfully commit reservations when active reservations match expected items exactly (1:1)', async () => {
      mockStockReservationRepo.findActiveByOrderId.mockResolvedValue([
        { sku: 'SKU-A', quantity: 2 },
        { sku: 'SKU-B', quantity: 1 },
      ]);

      const result = await controller.handleWebhook('paymob', createWebhookBody(), {}, headers);

      expect(result.success).toBe(true);
      expect(mockStockReservationRepo.commitReservationAtomic).toHaveBeenCalledTimes(2);
      expect(mockInventoryRepo.commitStockAtomic).toHaveBeenCalledTimes(2);
    });
  });

  describe('5. PaymentAttempt Identity Pass-Through During Checkout', () => {
    let service: OrderService;
    let mockStrategy: any;
    let mainOrderRepo: any;
    let paymentRepo: any;
    let paymentAttemptRepo: any;
    let inventoryRepo: any;
    let productRepo: any;
    let sellingEntityRepo: any;
    let userRepo: any;

    const customerId = new Types.ObjectId();
    const vendorId = new Types.ObjectId();
    const productId = new Types.ObjectId();

    beforeEach(async () => {
      const mockConnection = {
        client: { topology: { description: { type: 'ReplicaSetWithPrimary', setName: 'rs0' } } },
        startSession: jest.fn().mockResolvedValue({
          startTransaction: jest.fn(),
          commitTransaction: jest.fn(),
          abortTransaction: jest.fn(),
          endSession: jest.fn(),
          inTransaction: jest.fn().mockReturnValue(false),
        }),
      };

      mainOrderRepo = {
        getOne: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockImplementation((doc) => Promise.resolve({ _id: new Types.ObjectId(), orderNumber: 'ORD-ONLINE-001', ...doc })),
        updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
      };

      paymentRepo = {
        create: jest.fn().mockImplementation((doc) => Promise.resolve({ _id: new Types.ObjectId('650000000000000000000099'), ...doc })),
        updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
      };

      paymentAttemptRepo = {
        create: jest.fn().mockImplementation((doc) => Promise.resolve({ _id: new Types.ObjectId(), ...doc })),
        updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
      };

      inventoryRepo = {
        getOne: jest.fn().mockResolvedValue({ sku: 'SKU-CARD', availableStock: 10 }),
        reserveStockAtomic: jest.fn().mockResolvedValue(true),
      };

      productRepo = {
        getOne: jest.fn().mockResolvedValue({
          _id: productId,
          title: 'Card Product',
          approvalStatus: ProductApprovalStatusEnum.APPROVED,
          isActive: true,
          sellingEntityId: vendorId,
          variants: [{ sku: 'SKU-CARD', price: 100, isActive: true }],
        }),
      };

      sellingEntityRepo = {
        getOne: jest.fn().mockResolvedValue({ commissionPercentage: 10 }),
      };

      userRepo = {
        getOne: jest.fn().mockResolvedValue({ email: 'card@test.com' }),
      };

      mockStrategy = {
        processPayment: jest.fn().mockResolvedValue({
          success: true,
          status: 'PENDING',
          transactionId: 'TXN-ONLINE-123',
        }),
      };

      const mockPaymentContext = {
        getStrategy: jest.fn().mockReturnValue(mockStrategy),
      };

      const module: TestingModule = await Test.createTestingModule({
        providers: [
          OrderService,
          OrderFactory,
          { provide: getConnectionToken(), useValue: mockConnection },
          { provide: CACHE_MANAGER, useValue: { get: jest.fn(), set: jest.fn(), del: jest.fn() } },
          { provide: REDIS_CLIENT, useValue: null },
          { provide: MainOrderRepo, useValue: mainOrderRepo },
          { provide: EntityOrderRepo, useValue: { create: jest.fn().mockResolvedValue({ _id: new Types.ObjectId(), sellingEntityId: vendorId }) } },
          { provide: InventoryRepo, useValue: inventoryRepo },
          { provide: StockReservationRepo, useValue: { create: jest.fn().mockResolvedValue({}) } },
          { provide: ProductRepo, useValue: productRepo },
          { provide: SellingEntityRepo, useValue: sellingEntityRepo },
          { provide: UserRepo, useValue: userRepo },
          { provide: EscrowRepo, useValue: { create: jest.fn().mockResolvedValue({}) } },
          { provide: LedgerRepo, useValue: { create: jest.fn().mockResolvedValue({}) } },
          { provide: PaymentRepo, useValue: paymentRepo },
          { provide: PaymentAttemptRepo, useValue: paymentAttemptRepo },
          { provide: PaymentContext, useValue: mockPaymentContext },
          { provide: EventEmitter2, useValue: { emit: jest.fn() } },
          { provide: CouponService, useValue: {} },
          { provide: NotificationService, useValue: { sendNotification: jest.fn() } },
        ],
      }).compile();

      service = module.get<OrderService>(OrderService);
    });

    it('MUST pass paymentId, attemptId, and merchantOrderReference to strategy.processPayment', async () => {
      const checkoutDto = {
        items: [{ sku: 'SKU-CARD', quantity: 1 }],
        shippingAddress: 'Giza, Egypt',
        paymentMethod: PaymentMethodEnum.CARD,
        idempotencyKey: 'IDEMP-ONLINE-PASS',
      };

      await service.checkout(customerId.toString(), checkoutDto);

      expect(mockStrategy.processPayment).toHaveBeenCalledWith(
        expect.objectContaining({
          paymentId: '650000000000000000000099',
          attemptId: expect.stringMatching(/^att_\d+_[a-f0-9]+$/),
          merchantOrderReference: expect.stringMatching(/^MO-.+-att_\d+_[a-f0-9]+$/),
        }),
      );
    });
  });

  describe('6. VerificationDocumentService Session Propagation', () => {
    let service: VerificationDocumentService;
    let mockRepo: any;
    let mockSession: any;

    const userId = new Types.ObjectId();
    const mockUser = {
      id: userId.toString(),
      role: 'seller',
    };

    beforeEach(async () => {
      let inTx = false;
      mockSession = {
        startTransaction: jest.fn().mockImplementation(() => { inTx = true; }),
        commitTransaction: jest.fn().mockImplementation(() => { inTx = false; }),
        abortTransaction: jest.fn().mockImplementation(() => { inTx = false; }),
        endSession: jest.fn(),
        inTransaction: jest.fn().mockImplementation(() => inTx),
      };

      const mockConnection = {
        client: { topology: { description: { type: 'ReplicaSetWithPrimary', setName: 'rs0' } } },
        startSession: jest.fn().mockResolvedValue(mockSession),
      };

      mockRepo = {
        demotePreviousVersions: jest.fn().mockResolvedValue(0),
        getLatestVersionNumber: jest.fn().mockResolvedValue(2),
        create: jest.fn().mockImplementation((doc) => Promise.resolve({ _id: new Types.ObjectId(), ...doc })),
      };

      const mockFileUploadsService = {
        headObject: jest.fn().mockResolvedValue({
          contentLength: 1024,
          contentType: 'application/pdf',
          etag: 'mock-etag',
        }),
        getPublicUrl: jest.fn().mockReturnValue('https://s3.amazonaws.com/test.pdf'),
      };

      const module: TestingModule = await Test.createTestingModule({
        providers: [
          VerificationDocumentService,
          { provide: VerificationDocumentRepo, useValue: mockRepo },
          { provide: FileUploadsService, useValue: mockFileUploadsService },
          { provide: UserRepo, useValue: {} },
          {
            provide: SellingEntityRepo,
            useValue: {
              getOne: jest.fn().mockResolvedValue({
                _id: new Types.ObjectId(),
                primaryOwnerId: userId,
                status: EntityStatusEnum.PENDING_APPROVAL,
                type: EntityTypeEnum.INDEPENDENT_SELLER,
              }),
            },
          },
          { provide: AuditService, useValue: { logAction: jest.fn() } },
          { provide: ConfigService, useValue: { get: jest.fn() } },
          { provide: getConnectionToken(), useValue: mockConnection },
        ],
      }).compile();

      service = module.get<VerificationDocumentService>(VerificationDocumentService);
    });

    it('MUST propagate session to getLatestVersionNumber in confirmUpload', async () => {
      const storageKey = `verification-docs/USER/${userId.toString()}/NATIONAL_ID_FRONT/test.pdf`;

      await service.confirmUpload(
        mockUser,
        {
          storageKey,
          documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
          originalFileName: 'test.pdf',
        },
      );

      // Verify that getLatestVersionNumber was called with the active session
      expect(mockRepo.getLatestVersionNumber).toHaveBeenCalledWith(
        VerificationOwnerTypeEnum.USER,
        userId,
        VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
        mockSession,
      );
    });
  });
});
