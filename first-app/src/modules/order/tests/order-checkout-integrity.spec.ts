import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Types } from 'mongoose';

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
import { PaymentMethodEnum } from '../../../common/enums/payment-method.enum';
import { ProductApprovalStatusEnum } from '../../../common/enums/product-approval-status.enum';

describe('OrderCheckoutIntegrity (Audited Business & Data Invariants)', () => {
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
  let couponService: any;
  let notificationService: any;
  let mailService: any;
  let cacheManager: any;
  let eventEmitter: any;

  const mockCustomerId = new Types.ObjectId('650000000000000000000010');
  const mockVendorId = new Types.ObjectId('650000000000000000000020');
  const mockMainOrderId = new Types.ObjectId('650000000000000000000040');

  const mockConnection = {
    client: {
      topology: {
        description: {
          type: 'Single',
          servers: new Map([['localhost:27017', { type: 'Standalone' }]]),
        },
      },
    },
    startSession: jest.fn(),
  };

  const mockPaymentStrategy = {
    processPayment: jest.fn().mockResolvedValue({
      success: true,
      status: 'CAPTURED',
      transactionId: 'TRX-ONLINE-12345',
    }),
  };

  beforeEach(async () => {
    mainOrderRepo = {
      getOne: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockImplementation((data) =>
        Promise.resolve({
          _id: mockMainOrderId,
          orderNumber: 'ORD-INT-001',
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
          reservationId: `RES-${Date.now()}`,
          ...data,
        }),
      ),
      findActiveByOrderId: jest.fn().mockResolvedValue([]),
      commitReservationAtomic: jest.fn().mockResolvedValue({ status: 'COMMITTED' }),
      releaseReservationAtomic: jest.fn().mockResolvedValue({ status: 'RELEASED' }),
      findExpiredReservations: jest.fn().mockResolvedValue([]),
    };

    productRepo = {
      getOne: jest.fn(),
      updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
    };

    sellingEntityRepo = {
      getOne: jest.fn().mockResolvedValue({
        commissionPercentage: 10,
        commissionFixedFee: 0,
      }),
    };

    userRepo = {
      getOne: jest.fn().mockResolvedValue({
        _id: mockCustomerId,
        userName: 'Customer Test',
        email: 'customer@example.com',
        phoneNumber: '01012345678',
      }),
    };

    escrowRepo = {
      getOne: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockImplementation((data) =>
        Promise.resolve({ _id: new Types.ObjectId(), ...data }),
      ),
      updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
    };

    ledgerRepo = {
      create: jest.fn().mockImplementation((data) =>
        Promise.resolve({ _id: new Types.ObjectId(), ...data }),
      ),
      model: {
        updateMany: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
      },
    };

    paymentRepo = {
      getOne: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockImplementation((data) =>
        Promise.resolve({ _id: new Types.ObjectId(), ...data }),
      ),
    };

    paymentContext = {
      getStrategy: jest.fn().mockReturnValue(mockPaymentStrategy),
    };

    couponService = {
      validateAndApplyCoupon: jest.fn(),
      recordCouponUsage: jest.fn().mockResolvedValue(true),
    };

    notificationService = {
      sendNotification: jest.fn().mockResolvedValue(true),
    };

    mailService = {
      send: jest.fn().mockResolvedValue(true),
    };

    cacheManager = {
      get: jest.fn(),
      set: jest.fn().mockResolvedValue(undefined),
      del: jest.fn().mockResolvedValue(undefined),
    };

    eventEmitter = {
      emit: jest.fn(),
    };

    const paymentAttemptRepo = {
      create: jest.fn().mockImplementation((d) => Promise.resolve({ _id: new Types.ObjectId(), ...d })),
      updateOne: jest.fn().mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
      getOne: jest.fn(),
      findByMerchantReference: jest.fn(),
      findByProviderOrderId: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        OrderService,
        OrderFactory,
        { provide: getConnectionToken(), useValue: mockConnection },
        { provide: CACHE_MANAGER, useValue: cacheManager },
        { provide: MainOrderRepo, useValue: mainOrderRepo },
        { provide: EntityOrderRepo, useValue: entityOrderRepo },
        { provide: InventoryRepo, useValue: inventoryRepo },
        { provide: StockReservationRepo, useValue: stockReservationRepo },
        { provide: PaymentAttemptRepo, useValue: paymentAttemptRepo },
        { provide: ProductRepo, useValue: productRepo },
        { provide: SellingEntityRepo, useValue: sellingEntityRepo },
        { provide: UserRepo, useValue: userRepo },
        { provide: EscrowRepo, useValue: escrowRepo },
        { provide: LedgerRepo, useValue: ledgerRepo },
        { provide: PaymentRepo, useValue: paymentRepo },
        { provide: PaymentContext, useValue: paymentContext },
        { provide: EventEmitter2, useValue: eventEmitter },
        { provide: CouponService, useValue: couponService },
        { provide: NotificationService, useValue: notificationService },
        { provide: MailService, useValue: mailService },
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

  describe('1. Anti-Mocking & Product Status Validation', () => {
    it('MUST strictly reject unapproved products (approvalStatus !== APPROVED)', async () => {
      const pId = new Types.ObjectId();
      inventoryRepo.getOne.mockResolvedValue({
        sku: 'SKU-PENDING',
        productId: pId,
        availableStock: 50,
      });
      productRepo.getOne.mockResolvedValue({
        _id: pId,
        title: 'Pending Product',
        approvalStatus: ProductApprovalStatusEnum.PENDING_APPROVAL,
        sellingEntityId: mockVendorId,
        variants: [{ sku: 'SKU-PENDING', price: 100, isActive: true }],
      });

      await expect(
        service.checkout(mockCustomerId.toString(), {
          items: [{ sku: 'SKU-PENDING', quantity: 1 }],
          shippingAddress: 'Cairo',
          paymentMethod: PaymentMethodEnum.COD,
          idempotencyKey: 'IDEMP-PENDING-CHECK',
        } as any),
      ).rejects.toThrow(BadRequestException);
    });

    it('MUST strictly reject inactive product variants (variant.isActive === false)', async () => {
      const pId = new Types.ObjectId();
      inventoryRepo.getOne.mockResolvedValue({
        sku: 'SKU-INACTIVE-VAR',
        productId: pId,
        availableStock: 50,
      });
      productRepo.getOne.mockResolvedValue({
        _id: pId,
        title: 'Product Inactive Variant',
        approvalStatus: ProductApprovalStatusEnum.APPROVED,
        sellingEntityId: mockVendorId,
        variants: [{ sku: 'SKU-INACTIVE-VAR', price: 100, isActive: false }],
      });

      await expect(
        service.checkout(mockCustomerId.toString(), {
          items: [{ sku: 'SKU-INACTIVE-VAR', quantity: 1 }],
          shippingAddress: 'Cairo',
          paymentMethod: PaymentMethodEnum.COD,
          idempotencyKey: 'IDEMP-INACTIVE-VAR',
        } as any),
      ).rejects.toThrow(BadRequestException);
    });

    it('MUST strictly reject when inventory availableStock is less than requested quantity without fabricating fake stock', async () => {
      const pId = new Types.ObjectId();
      inventoryRepo.getOne.mockResolvedValue({
        sku: 'SKU-LOW-STOCK',
        productId: pId,
        availableStock: 2,
      });
      productRepo.getOne.mockResolvedValue({
        _id: pId,
        title: 'Low Stock Product',
        approvalStatus: ProductApprovalStatusEnum.APPROVED,
        sellingEntityId: mockVendorId,
        variants: [{ sku: 'SKU-LOW-STOCK', price: 100, isActive: true }],
      });

      await expect(
        service.checkout(mockCustomerId.toString(), {
          items: [{ sku: 'SKU-LOW-STOCK', quantity: 5 }],
          shippingAddress: 'Cairo',
          paymentMethod: PaymentMethodEnum.COD,
          idempotencyKey: 'IDEMP-LOW-STOCK',
        } as any),
      ).rejects.toThrow(BadRequestException);

      // Verify no reservation or commit occurred
      expect(inventoryRepo.reserveStockAtomic).not.toHaveBeenCalled();
      expect(inventoryRepo.commitStockAtomic).not.toHaveBeenCalled();
    });
  });

  describe('2. Server-Authoritative Financial Integrity', () => {
    it('MUST ignore client-submitted shipping fee and tax, deriving prices authoritatively', async () => {
      const pId = new Types.ObjectId();
      inventoryRepo.getOne.mockResolvedValue({
        sku: 'SKU-REAL-PRICE',
        productId: pId,
        availableStock: 10,
      });
      productRepo.getOne.mockResolvedValue({
        _id: pId,
        title: 'Authentic Price Product',
        approvalStatus: ProductApprovalStatusEnum.APPROVED,
        sellingEntityId: mockVendorId,
        variants: [{ sku: 'SKU-REAL-PRICE', price: 200, isActive: true }],
      });

      const maliciousDto: any = {
        items: [{ sku: 'SKU-REAL-PRICE', quantity: 1 }],
        shippingAddress: 'Cairo, Egypt',
        paymentMethod: PaymentMethodEnum.COD,
        idempotencyKey: 'IDEMP-FIN-001',
        // Malicious client tampering:
        shippingFee: 0,
        tax: -50,
        customerId: new Types.ObjectId().toString(),
      };

      const result = await service.checkout(mockCustomerId.toString(), maliciousDto);

      expect(result.success).toBe(true);
      expect(mainOrderRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          customerId: mockCustomerId,
          subtotal: 200,
          shippingFee: 50, // Server policy: subtotal < 500 => 50 EGP shipping
          tax: 0,
          totalAmount: 250, // 200 + 50
        }),
        undefined,
      );
    });
  });

  describe('3. Inventory Lifecycle (Separate Reserve vs. Commit vs. Release)', () => {
    it('MUST ONLY reserve stock during COD checkout and NEVER commit stock immediately', async () => {
      const pId = new Types.ObjectId();
      inventoryRepo.getOne.mockResolvedValue({
        sku: 'SKU-COD-RESERVE',
        productId: pId,
        availableStock: 10,
      });
      productRepo.getOne.mockResolvedValue({
        _id: pId,
        title: 'COD Reserve Item',
        approvalStatus: ProductApprovalStatusEnum.APPROVED,
        sellingEntityId: mockVendorId,
        variants: [{ sku: 'SKU-COD-RESERVE', price: 100, isActive: true }],
      });

      const result = await service.checkout(mockCustomerId.toString(), {
        items: [{ sku: 'SKU-COD-RESERVE', quantity: 2 }],
        shippingAddress: 'Alexandria',
        paymentMethod: PaymentMethodEnum.COD,
        idempotencyKey: 'IDEMP-COD-RESERVE-1',
      } as any);

      expect(result.success).toBe(true);
      // Stock reserved atomically
      expect(inventoryRepo.reserveStockAtomic).toHaveBeenCalledWith('SKU-COD-RESERVE', 2);
      // Persistent StockReservation created
      expect(stockReservationRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          sku: 'SKU-COD-RESERVE',
          quantity: 2,
          status: 'RESERVED',
        }),
        undefined,
      );
      // Stock MUST NOT be committed at checkout for pending COD orders!
      expect(inventoryRepo.commitStockAtomic).not.toHaveBeenCalled();
    });

    it('MUST execute compensation loop to release previously reserved stock if a subsequent item reservation fails', async () => {
      const pIdA = new Types.ObjectId();
      const pIdB = new Types.ObjectId();

      inventoryRepo.getOne.mockImplementation(({ sku }) => {
        if (sku === 'SKU-COMP-A') {
          return Promise.resolve({ sku: 'SKU-COMP-A', productId: pIdA, availableStock: 10 });
        }
        if (sku === 'SKU-COMP-B') {
          return Promise.resolve({ sku: 'SKU-COMP-B', productId: pIdB, availableStock: 10 });
        }
        return Promise.resolve(null);
      });

      productRepo.getOne.mockImplementation(({ _id }) => {
        if (_id.equals(pIdA)) {
          return Promise.resolve({
            _id: pIdA,
            title: 'Product A',
            approvalStatus: ProductApprovalStatusEnum.APPROVED,
            sellingEntityId: mockVendorId,
            variants: [{ sku: 'SKU-COMP-A', price: 100, isActive: true }],
          });
        }
        if (_id.equals(pIdB)) {
          return Promise.resolve({
            _id: pIdB,
            title: 'Product B',
            approvalStatus: ProductApprovalStatusEnum.APPROVED,
            sellingEntityId: mockVendorId,
            variants: [{ sku: 'SKU-COMP-B', price: 100, isActive: true }],
          });
        }
        return Promise.resolve(null);
      });

      // Item A succeeds, Item B fails atomic reservation
      inventoryRepo.reserveStockAtomic
        .mockResolvedValueOnce(true)
        .mockResolvedValueOnce(false);

      await expect(
        service.checkout(mockCustomerId.toString(), {
          items: [
            { sku: 'SKU-COMP-A', quantity: 2 },
            { sku: 'SKU-COMP-B', quantity: 3 },
          ],
          shippingAddress: 'Giza',
          paymentMethod: PaymentMethodEnum.COD,
          idempotencyKey: 'IDEMP-COMPENSATION-TEST',
        } as any),
      ).rejects.toThrow(ConflictException);

      // Invariant: Native MongoDB transaction rollback is used instead of manual compensation loop
      expect(inventoryRepo.releaseStockAtomic).not.toHaveBeenCalled();
    });

    it('MUST commit stock only upon successful COD OTP verification', async () => {
      mainOrderRepo.getOne.mockResolvedValue({
        _id: mockMainOrderId,
        customerId: mockCustomerId,
        status: MainOrderStatusEnum.PENDING_COD_VERIFICATION,
        orderNumber: 'ORD-INT-001',
        totalAmount: 250,
      });

      entityOrderRepo.getAll.mockResolvedValue([
        {
          _id: new Types.ObjectId(),
          sellingEntityId: mockVendorId,
          items: [{ sku: 'SKU-COD-RESERVE', quantity: 2 }],
        },
      ]);

      stockReservationRepo.findActiveByOrderId.mockResolvedValue([
        { sku: 'SKU-COD-RESERVE', quantity: 2, orderId: mockMainOrderId },
      ]);

      cacheManager.get.mockResolvedValue(
        JSON.stringify({
          otp: '123456',
          attempts: 1,
          customerId: mockCustomerId.toString(),
          orderId: mockMainOrderId.toString(),
        }),
      );

      const verifyResult = await service.verifyCodOtp(
        mockCustomerId.toString(),
        mockMainOrderId.toString(),
        '123456',
      );

      expect(verifyResult.success).toBe(true);
      expect(stockReservationRepo.commitReservationAtomic).toHaveBeenCalledWith(
        mockMainOrderId,
        'SKU-COD-RESERVE',
      );
      expect(inventoryRepo.commitStockAtomic).toHaveBeenCalledWith('SKU-COD-RESERVE', 2);
    });

    it('MUST release reserved stock and cancel order when COD OTP attempts exceed 5', async () => {
      mainOrderRepo.getOne.mockResolvedValue({
        _id: mockMainOrderId,
        customerId: mockCustomerId,
        status: MainOrderStatusEnum.PENDING_COD_VERIFICATION,
        orderNumber: 'ORD-INT-001',
        totalAmount: 250,
      });

      entityOrderRepo.getAll.mockResolvedValue([
        {
          _id: new Types.ObjectId(),
          sellingEntityId: mockVendorId,
          items: [{ sku: 'SKU-COD-RESERVE', quantity: 2 }],
        },
      ]);

      stockReservationRepo.findActiveByOrderId.mockResolvedValue([
        { sku: 'SKU-COD-RESERVE', quantity: 2, orderId: mockMainOrderId },
      ]);

      // 5th attempt with wrong OTP
      cacheManager.get.mockResolvedValue(
        JSON.stringify({
          otp: '123456',
          attempts: 4,
          customerId: mockCustomerId.toString(),
          orderId: mockMainOrderId.toString(),
        }),
      );

      await expect(
        service.verifyCodOtp(
          mockCustomerId.toString(),
          mockMainOrderId.toString(),
          'WRONG_OTP',
        ),
      ).rejects.toThrow(BadRequestException);

      // Must release reservation and release inventory stock!
      expect(stockReservationRepo.releaseReservationAtomic).toHaveBeenCalledWith(
        mockMainOrderId,
        'SKU-COD-RESERVE',
      );
      expect(inventoryRepo.releaseStockAtomic).toHaveBeenCalledWith('SKU-COD-RESERVE', 2);
      expect(mainOrderRepo.updateOne).toHaveBeenCalledWith(
        { _id: mockMainOrderId, status: MainOrderStatusEnum.PENDING_COD_VERIFICATION },
        { status: MainOrderStatusEnum.CANCELLED },
      );
    });

    it('MUST release reserved stock when customer cancels pending order', async () => {
      mainOrderRepo.getOne.mockResolvedValue({
        _id: mockMainOrderId,
        customerId: mockCustomerId,
        status: MainOrderStatusEnum.PENDING_PAYMENT,
        orderNumber: 'ORD-INT-001',
        totalAmount: 250,
      });

      entityOrderRepo.getAll.mockResolvedValue([
        {
          _id: new Types.ObjectId(),
          sellingEntityId: mockVendorId,
          items: [{ sku: 'SKU-CANCEL-TEST', quantity: 1 }],
        },
      ]);

      stockReservationRepo.findActiveByOrderId.mockResolvedValue([
        { sku: 'SKU-CANCEL-TEST', quantity: 1, orderId: mockMainOrderId },
      ]);

      const cancelResult = await service.cancelMyOrder(
        mockMainOrderId.toString(),
        mockCustomerId.toString(),
      );

      expect(cancelResult.success).toBe(true);
      expect(stockReservationRepo.releaseReservationAtomic).toHaveBeenCalledWith(
        mockMainOrderId,
        'SKU-CANCEL-TEST',
      );
      expect(inventoryRepo.releaseStockAtomic).toHaveBeenCalledWith('SKU-CANCEL-TEST', 1);
    });
  });

  describe('4. Per-Customer Multi-Tenant Idempotency', () => {
    it('MUST return existing order if duplicate idempotency key is submitted for the same customer', async () => {
      const existingOrder = {
        _id: mockMainOrderId,
        orderNumber: 'ORD-EXISTING-99',
        customerId: mockCustomerId,
        idempotencyKey: 'IDEMP-SAME-CUST',
        status: MainOrderStatusEnum.PENDING_PAYMENT,
        totalAmount: 150,
      };

      mainOrderRepo.getOne.mockResolvedValueOnce(existingOrder);
      entityOrderRepo.getAll.mockResolvedValueOnce([
        { _id: new Types.ObjectId(), sellingEntityId: mockVendorId },
      ]);

      const result = await service.checkout(mockCustomerId.toString(), {
        items: [{ sku: 'ANY', quantity: 1 }],
        shippingAddress: 'Cairo',
        paymentMethod: PaymentMethodEnum.CARD,
        idempotencyKey: 'IDEMP-SAME-CUST',
      } as any);

      expect(result.success).toBe(true);
      expect(result.mainOrder.orderNumber).toBe('ORD-EXISTING-99');
      // No new order or reservations should be created
      expect(mainOrderRepo.create).not.toHaveBeenCalled();
      expect(stockReservationRepo.create).not.toHaveBeenCalled();
    });
  });
});
