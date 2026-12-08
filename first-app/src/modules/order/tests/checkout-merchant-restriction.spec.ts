import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException, NotFoundException } from '@nestjs/common';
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
import { MerchantEligibilityService } from '../../selling-entity/merchant-eligibility.service';

import { MainOrder } from '../../../models/order/main-order.schema';
import { EntityOrder } from '../../../models/order/entity-order.schema';
import { Product } from '../../../models/product/product.schema';
import { SellingEntity } from '../../../models/selling-entity/selling-entity.schema';
import { EntityStatusEnum } from '../../../common/enums/entity-status.enum';
import { ProductApprovalStatusEnum } from '../../../common/enums/product-approval-status.enum';
import { CheckoutDto } from '../dto/checkout.dto';

describe('Group 3D-B3: Checkout Merchant Restrictions (checkout-merchant-restriction.spec.ts)', () => {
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
  let merchantEligibilityService: MerchantEligibilityService;

  const mockCustomerId = new Types.ObjectId('650000000000000000000001');
  const approvedMerchantId = new Types.ObjectId('650000000000000000000010');
  const activeMerchantId = new Types.ObjectId('650000000000000000000020');
  const pendingMerchantId = new Types.ObjectId('650000000000000000000030');
  const suspendedMerchantId = new Types.ObjectId('650000000000000000000040');
  const rejectedMerchantId = new Types.ObjectId('650000000000000000000050');
  const deactivatedMerchantId = new Types.ObjectId('650000000000000000000060');
  const missingMerchantId = new Types.ObjectId('650000000000000000000070');

  const merchantDatabase: Record<string, { _id: Types.ObjectId; status: string; name: string }> = {
    [approvedMerchantId.toString()]: {
      _id: approvedMerchantId,
      status: EntityStatusEnum.APPROVED,
      name: 'Approved Vendor Store',
    },
    [activeMerchantId.toString()]: {
      _id: activeMerchantId,
      status: EntityStatusEnum.ACTIVE,
      name: 'Legacy Active Vendor Store',
    },
    [pendingMerchantId.toString()]: {
      _id: pendingMerchantId,
      status: EntityStatusEnum.PENDING_APPROVAL,
      name: 'Pending Vendor Store',
    },
    [suspendedMerchantId.toString()]: {
      _id: suspendedMerchantId,
      status: EntityStatusEnum.SUSPENDED,
      name: 'Suspended Vendor Store',
    },
    [rejectedMerchantId.toString()]: {
      _id: rejectedMerchantId,
      status: EntityStatusEnum.REJECTED,
      name: 'Rejected Vendor Store',
    },
    [deactivatedMerchantId.toString()]: {
      _id: deactivatedMerchantId,
      status: EntityStatusEnum.DEACTIVATED,
      name: 'Deactivated Vendor Store',
    },
  };

  const mockSession: any = {
    startTransaction: jest.fn(),
    commitTransaction: jest.fn(),
    abortTransaction: jest.fn(),
    endSession: jest.fn(),
    inTransaction: jest.fn().mockReturnValue(true),
  };

  const mockConnection: any = {
    client: {
      topology: {
        description: {
          type: 'ReplicaSetWithPrimary',
          setName: 'rs0',
          servers: new Map([['localhost:27017', { type: 'RSPrimary' }]]),
        },
      },
    },
    startSession: jest.fn().mockResolvedValue(mockSession),
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    mainOrderRepo = {
      getOne: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockImplementation((data) =>
        Promise.resolve({
          _id: new Types.ObjectId(),
          orderNumber: 'ORD-CHK-001',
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
      getOne: jest.fn().mockImplementation(({ sku }) =>
        Promise.resolve({
          sku,
          availableStock: 50,
          reservedStock: 0,
        }),
      ),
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
    };

    productRepo = {
      getOne: jest.fn().mockImplementation(({ 'variants.sku': sku, _id }) => {
        const targetSku = sku || 'SKU-DEFAULT';
        return Promise.resolve({
          _id: _id || new Types.ObjectId(),
          title: `Product for ${targetSku}`,
          approvalStatus: ProductApprovalStatusEnum.APPROVED,
          isActive: true,
          sellingEntityId: approvedMerchantId, // default overridden in tests
          variants: [
            {
              _id: new Types.ObjectId(),
              sku: targetSku,
              price: 150,
              isActive: true,
            },
          ],
        });
      }),
      updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
    };

    sellingEntityRepo = {
      getOne: jest.fn().mockImplementation(({ _id }) => {
        const idStr = _id?.toString();
        const found = merchantDatabase[idStr];
        return Promise.resolve(found || null);
      }),
      model: {
        updateMany: jest.fn().mockImplementation((filter) => {
          const ids = filter?._id?.$in || [];
          const idStrs = ids.map((id: any) => id.toString());
          const statuses = filter?.status?.$in || [];
          const matched = idStrs.filter(
            (id: string) =>
              merchantDatabase[id] &&
              statuses.includes(merchantDatabase[id].status),
          );
          return Promise.resolve({ matchedCount: matched.length });
        }),
        find: jest.fn().mockImplementation((filter) => {
          const ids = filter?._id?.$in || [];
          const idStrs = ids.map((id: any) => id.toString());
          const matched = idStrs
            .map((idStr: string) => merchantDatabase[idStr])
            .filter(Boolean);
          return {
            session: jest.fn().mockReturnThis(),
            exec: jest.fn().mockResolvedValue(matched),
          };
        }),
        findById: jest.fn().mockImplementation((id) => {
          const idStr = id?.toString();
          const entity = merchantDatabase[idStr] || null;
          return {
            session: jest.fn().mockReturnThis(),
            exec: jest.fn().mockResolvedValue(entity),
          };
        }),
      },
    };

    userRepo = {
      getOne: jest.fn().mockResolvedValue({
        _id: mockCustomerId,
        userName: 'Customer Test',
        email: 'customer@example.com',
      }),
    };

    escrowRepo = {
      getOne: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockImplementation((data) =>
        Promise.resolve({ _id: new Types.ObjectId(), ...data }),
      ),
    };

    ledgerRepo = {
      create: jest.fn().mockImplementation((data) =>
        Promise.resolve({ _id: new Types.ObjectId(), ...data }),
      ),
    };

    paymentRepo = {
      getOne: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockImplementation((data) =>
        Promise.resolve({ _id: new Types.ObjectId(), ...data }),
      ),
    };

    paymentContext = {
      getStrategy: jest.fn().mockReturnValue({
        processPayment: jest.fn().mockResolvedValue({
          success: true,
          status: 'CAPTURED',
          transactionId: 'TRX-123',
        }),
      }),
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
      create: jest.fn().mockImplementation((d) =>
        Promise.resolve({ _id: new Types.ObjectId(), ...d }),
      ),
      updateOne: jest.fn().mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
      getOne: jest.fn(),
    };

    merchantEligibilityService = new MerchantEligibilityService(sellingEntityRepo);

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
        { provide: MerchantEligibilityService, useValue: merchantEligibilityService },
        { provide: getModelToken(MainOrder.name), useValue: {} },
        { provide: getModelToken(EntityOrder.name), useValue: {} },
        { provide: getModelToken(Product.name), useValue: {} },
        { provide: getModelToken(SellingEntity.name), useValue: {} },
      ],
    }).compile();

    service = module.get<OrderService>(OrderService);
  });

  const createCheckoutDto = (sku: string = 'SKU-001', qty: number = 1): CheckoutDto => ({
    idempotencyKey: `idemp_${Date.now()}_${Math.random()}`,
    paymentMethod: 'COD',
    shippingAddress: '123 Test St, Cairo',
    items: [{ sku, quantity: qty }],
  });

  describe('Authoritative Merchant Eligibility at Checkout Creation (Step 0)', () => {
    it('1. APPROVED merchant succeeds with order creation and stock reservation', async () => {
      productRepo.getOne.mockResolvedValueOnce({
        _id: new Types.ObjectId(),
        title: 'Approved Merchant Product',
        approvalStatus: ProductApprovalStatusEnum.APPROVED,
        isActive: true,
        sellingEntityId: approvedMerchantId,
        variants: [{ _id: new Types.ObjectId(), sku: 'SKU-APP', price: 100, isActive: true }],
      });

      const res = await service.checkout(mockCustomerId.toString(), createCheckoutDto('SKU-APP'));

      expect(res.success).toBe(true);
      expect(inventoryRepo.reserveStockAtomic).toHaveBeenCalledTimes(1);
      expect(mainOrderRepo.create).toHaveBeenCalledTimes(1);
      expect(entityOrderRepo.create).toHaveBeenCalledTimes(1);
    });

    it('2. Legacy ACTIVE merchant succeeds with order creation and stock reservation', async () => {
      productRepo.getOne.mockResolvedValueOnce({
        _id: new Types.ObjectId(),
        title: 'Active Merchant Product',
        approvalStatus: ProductApprovalStatusEnum.APPROVED,
        isActive: true,
        sellingEntityId: activeMerchantId,
        variants: [{ _id: new Types.ObjectId(), sku: 'SKU-ACT', price: 200, isActive: true }],
      });

      const res = await service.checkout(mockCustomerId.toString(), createCheckoutDto('SKU-ACT'));

      expect(res.success).toBe(true);
      expect(inventoryRepo.reserveStockAtomic).toHaveBeenCalledTimes(1);
      expect(mainOrderRepo.create).toHaveBeenCalledTimes(1);
      expect(entityOrderRepo.create).toHaveBeenCalledTimes(1);
    });

    it('3. PENDING_APPROVAL merchant is rejected before stock reservation or order creation', async () => {
      productRepo.getOne.mockResolvedValueOnce({
        _id: new Types.ObjectId(),
        title: 'Pending Merchant Product',
        approvalStatus: ProductApprovalStatusEnum.APPROVED,
        isActive: true,
        sellingEntityId: pendingMerchantId,
        variants: [{ _id: new Types.ObjectId(), sku: 'SKU-PEND', price: 100, isActive: true }],
      });

      await expect(
        service.checkout(mockCustomerId.toString(), createCheckoutDto('SKU-PEND')),
      ).rejects.toThrow(BadRequestException);

      expect(inventoryRepo.reserveStockAtomic).not.toHaveBeenCalled();
      expect(mainOrderRepo.create).not.toHaveBeenCalled();
      expect(entityOrderRepo.create).not.toHaveBeenCalled();
      expect(stockReservationRepo.create).not.toHaveBeenCalled();
    });

    it('4. SUSPENDED merchant is rejected before stock reservation or order creation', async () => {
      productRepo.getOne.mockResolvedValueOnce({
        _id: new Types.ObjectId(),
        title: 'Suspended Merchant Product',
        approvalStatus: ProductApprovalStatusEnum.APPROVED,
        isActive: true,
        sellingEntityId: suspendedMerchantId,
        variants: [{ _id: new Types.ObjectId(), sku: 'SKU-SUSP', price: 100, isActive: true }],
      });

      await expect(
        service.checkout(mockCustomerId.toString(), createCheckoutDto('SKU-SUSP')),
      ).rejects.toThrow(BadRequestException);

      expect(inventoryRepo.reserveStockAtomic).not.toHaveBeenCalled();
      expect(mainOrderRepo.create).not.toHaveBeenCalled();
      expect(entityOrderRepo.create).not.toHaveBeenCalled();
      expect(stockReservationRepo.create).not.toHaveBeenCalled();
    });

    it('5. REJECTED merchant is rejected before stock reservation or order creation', async () => {
      productRepo.getOne.mockResolvedValueOnce({
        _id: new Types.ObjectId(),
        title: 'Rejected Merchant Product',
        approvalStatus: ProductApprovalStatusEnum.APPROVED,
        isActive: true,
        sellingEntityId: rejectedMerchantId,
        variants: [{ _id: new Types.ObjectId(), sku: 'SKU-REJ', price: 100, isActive: true }],
      });

      await expect(
        service.checkout(mockCustomerId.toString(), createCheckoutDto('SKU-REJ')),
      ).rejects.toThrow(BadRequestException);

      expect(inventoryRepo.reserveStockAtomic).not.toHaveBeenCalled();
      expect(mainOrderRepo.create).not.toHaveBeenCalled();
      expect(entityOrderRepo.create).not.toHaveBeenCalled();
      expect(stockReservationRepo.create).not.toHaveBeenCalled();
    });

    it('6. DEACTIVATED merchant is rejected before stock reservation or order creation', async () => {
      productRepo.getOne.mockResolvedValueOnce({
        _id: new Types.ObjectId(),
        title: 'Deactivated Merchant Product',
        approvalStatus: ProductApprovalStatusEnum.APPROVED,
        isActive: true,
        sellingEntityId: deactivatedMerchantId,
        variants: [{ _id: new Types.ObjectId(), sku: 'SKU-DEACT', price: 100, isActive: true }],
      });

      await expect(
        service.checkout(mockCustomerId.toString(), createCheckoutDto('SKU-DEACT')),
      ).rejects.toThrow(BadRequestException);

      expect(inventoryRepo.reserveStockAtomic).not.toHaveBeenCalled();
      expect(mainOrderRepo.create).not.toHaveBeenCalled();
      expect(entityOrderRepo.create).not.toHaveBeenCalled();
      expect(stockReservationRepo.create).not.toHaveBeenCalled();
    });

    it('7. Missing merchant in database fails closed', async () => {
      productRepo.getOne.mockResolvedValueOnce({
        _id: new Types.ObjectId(),
        title: 'Product With Missing Merchant',
        approvalStatus: ProductApprovalStatusEnum.APPROVED,
        isActive: true,
        sellingEntityId: missingMerchantId,
        variants: [{ _id: new Types.ObjectId(), sku: 'SKU-MISSING', price: 100, isActive: true }],
      });

      await expect(
        service.checkout(mockCustomerId.toString(), createCheckoutDto('SKU-MISSING')),
      ).rejects.toThrow(NotFoundException);

      expect(inventoryRepo.reserveStockAtomic).not.toHaveBeenCalled();
      expect(mainOrderRepo.create).not.toHaveBeenCalled();
      expect(entityOrderRepo.create).not.toHaveBeenCalled();
      expect(stockReservationRepo.create).not.toHaveBeenCalled();
    });

    it('8. Invalid/malformed merchant reference fails closed immediately', async () => {
      productRepo.getOne.mockResolvedValueOnce({
        _id: new Types.ObjectId(),
        title: 'Product With Corrupt Merchant ID',
        approvalStatus: ProductApprovalStatusEnum.APPROVED,
        isActive: true,
        sellingEntityId: 'invalid-corrupt-entity-id' as any,
        variants: [{ _id: new Types.ObjectId(), sku: 'SKU-CORRUPT', price: 100, isActive: true }],
      });

      await expect(
        service.checkout(mockCustomerId.toString(), createCheckoutDto('SKU-CORRUPT')),
      ).rejects.toThrow(BadRequestException);

      expect(inventoryRepo.reserveStockAtomic).not.toHaveBeenCalled();
      expect(mainOrderRepo.create).not.toHaveBeenCalled();
      expect(entityOrderRepo.create).not.toHaveBeenCalled();
      expect(stockReservationRepo.create).not.toHaveBeenCalled();
    });

    it('9. Mixed cart with one ineligible merchant rejects entire checkout atomically', async () => {
      const prodA = {
        _id: new Types.ObjectId(),
        title: 'Eligible Merchant Product A',
        approvalStatus: ProductApprovalStatusEnum.APPROVED,
        isActive: true,
        sellingEntityId: approvedMerchantId,
        variants: [{ _id: new Types.ObjectId(), sku: 'SKU-SELLER-A', price: 100, isActive: true }],
      };
      const prodB = {
        _id: new Types.ObjectId(),
        title: 'Suspended Merchant Product B',
        approvalStatus: ProductApprovalStatusEnum.APPROVED,
        isActive: true,
        sellingEntityId: suspendedMerchantId,
        variants: [{ _id: new Types.ObjectId(), sku: 'SKU-SELLER-B', price: 200, isActive: true }],
      };

      productRepo.getOne.mockImplementation(({ 'variants.sku': sku }) => {
        if (sku === 'SKU-SELLER-A') return Promise.resolve(prodA);
        if (sku === 'SKU-SELLER-B') return Promise.resolve(prodB);
        return Promise.resolve(null);
      });

      const mixedCheckoutDto: CheckoutDto = {
        idempotencyKey: `mixed_${Date.now()}`,
        paymentMethod: 'COD',
        shippingAddress: '123 Test St, Cairo',
        items: [
          { sku: 'SKU-SELLER-A', quantity: 1 },
          { sku: 'SKU-SELLER-B', quantity: 1 },
        ],
      };

      await expect(
        service.checkout(mockCustomerId.toString(), mixedCheckoutDto),
      ).rejects.toThrow(BadRequestException);

      // Verify ZERO partial processing for Seller A
      expect(inventoryRepo.reserveStockAtomic).not.toHaveBeenCalled();
      expect(mainOrderRepo.create).not.toHaveBeenCalled();
      expect(entityOrderRepo.create).not.toHaveBeenCalled();
      expect(stockReservationRepo.create).not.toHaveBeenCalled();
    });

    it('10. Rejection causes zero order creation and zero stock decrements', async () => {
      productRepo.getOne.mockResolvedValueOnce({
        _id: new Types.ObjectId(),
        title: 'Product of Ineligible Merchant',
        approvalStatus: ProductApprovalStatusEnum.APPROVED,
        isActive: true,
        sellingEntityId: rejectedMerchantId,
        variants: [{ _id: new Types.ObjectId(), sku: 'SKU-ZERO-TEST', price: 150, isActive: true }],
      });

      await expect(
        service.checkout(mockCustomerId.toString(), createCheckoutDto('SKU-ZERO-TEST')),
      ).rejects.toThrow();

      expect(mainOrderRepo.create).not.toHaveBeenCalled();
      expect(entityOrderRepo.create).not.toHaveBeenCalled();
      expect(inventoryRepo.reserveStockAtomic).not.toHaveBeenCalled();
      expect(inventoryRepo.commitStockAtomic).not.toHaveBeenCalled();
      expect(stockReservationRepo.create).not.toHaveBeenCalled();
    });
  });
});
