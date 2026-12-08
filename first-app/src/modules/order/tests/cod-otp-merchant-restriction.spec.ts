import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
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
import { MainOrderStatusEnum } from '../../../common/enums/main-order-status.enum';
import { EntityOrderStatusEnum } from '../../../common/enums/entity-order-status.enum';
import { EntityStatusEnum } from '../../../common/enums/entity-status.enum';
import { PaymentMethodEnum } from '../../../common/enums/payment-method.enum';

describe('Group 3D-B3: COD OTP Merchant Restrictions (cod-otp-merchant-restriction.spec.ts)', () => {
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
  const mockMainOrderId = new Types.ObjectId('650000000000000000000099');
  const approvedMerchantId = new Types.ObjectId('650000000000000000000010');
  const suspendedMerchantId = new Types.ObjectId('650000000000000000000040');
  const missingMerchantId = new Types.ObjectId('650000000000000000000070');

  const merchantDatabase: Record<string, { _id: Types.ObjectId; status: string; name: string }> = {
    [approvedMerchantId.toString()]: {
      _id: approvedMerchantId,
      status: EntityStatusEnum.APPROVED,
      name: 'Approved Vendor Store',
    },
    [suspendedMerchantId.toString()]: {
      _id: suspendedMerchantId,
      status: EntityStatusEnum.SUSPENDED,
      name: 'Suspended Vendor Store',
    },
  };

  const validOtp = '123456';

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
      getOne: jest.fn().mockImplementation(({ _id }) =>
        Promise.resolve({
          _id: _id || mockMainOrderId,
          orderNumber: 'ORD-COD-001',
          customerId: mockCustomerId,
          status: MainOrderStatusEnum.PENDING_COD_VERIFICATION,
          paymentMethod: PaymentMethodEnum.COD,
          totalAmount: 300,
        }),
      ),
      updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
      getAll: jest.fn().mockResolvedValue([]),
    };

    entityOrderRepo = {
      getOne: jest.fn().mockResolvedValue(null),
      create: jest.fn(),
      updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
      getAll: jest.fn().mockResolvedValue([
        {
          _id: new Types.ObjectId(),
          mainOrderId: mockMainOrderId,
          sellingEntityId: approvedMerchantId,
          status: EntityOrderStatusEnum.PENDING_COD_VERIFICATION,
          items: [{ sku: 'SKU-001', quantity: 2 }],
        },
      ]),
    };

    inventoryRepo = {
      getOne: jest.fn().mockResolvedValue({
        sku: 'SKU-001',
        availableStock: 50,
        reservedStock: 2,
      }),
      reserveStockAtomic: jest.fn().mockResolvedValue(true),
      releaseStockAtomic: jest.fn().mockResolvedValue(true),
      commitStockAtomic: jest.fn().mockResolvedValue(true),
      updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
    };

    stockReservationRepo = {
      create: jest.fn(),
      findActiveByOrderId: jest.fn().mockResolvedValue([
        {
          _id: new Types.ObjectId(),
          orderId: mockMainOrderId,
          sku: 'SKU-001',
          quantity: 2,
          status: 'RESERVED',
        },
      ]),
      commitReservationAtomic: jest.fn().mockResolvedValue({ status: 'COMMITTED' }),
      releaseReservationAtomic: jest.fn().mockResolvedValue({ status: 'RELEASED' }),
    };

    productRepo = {
      getOne: jest.fn(),
      updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
    };

    sellingEntityRepo = {
      getOne: jest.fn().mockImplementation(({ _id }) => {
        const idStr = _id?.toString();
        return Promise.resolve(merchantDatabase[idStr] || null);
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
      },
    };

    userRepo = {
      getOne: jest.fn().mockResolvedValue({
        _id: mockCustomerId,
        userName: 'Customer Test',
      }),
    };

    escrowRepo = {
      getOne: jest.fn().mockResolvedValue(null),
      create: jest.fn(),
    };

    ledgerRepo = {
      create: jest.fn(),
    };

    paymentRepo = {
      getOne: jest.fn().mockResolvedValue(null),
      create: jest.fn(),
    };

    paymentContext = {
      getStrategy: jest.fn(),
    };

    couponService = {
      validateAndApplyCoupon: jest.fn(),
      recordCouponUsage: jest.fn(),
    };

    notificationService = {
      sendNotification: jest.fn().mockResolvedValue(true),
    };

    mailService = {
      send: jest.fn().mockResolvedValue(true),
    };

    cacheManager = {
      get: jest.fn().mockImplementation((key: string) => {
        if (key.includes('cod_otp:orderId:')) {
          return Promise.resolve(
            JSON.stringify({
              otp: validOtp,
              attempts: 0,
              customerId: mockCustomerId.toString(),
              orderId: mockMainOrderId.toString(),
              issuedAt: Date.now(),
            }),
          );
        }
        return Promise.resolve(null);
      }),
      set: jest.fn().mockResolvedValue(undefined),
      del: jest.fn().mockResolvedValue(undefined),
    };

    eventEmitter = {
      emit: jest.fn(),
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
        { provide: PaymentAttemptRepo, useValue: {} },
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

  describe('B3-B: COD OTP Confirmation & Merchant Eligibility Revalidation', () => {
    it('1. All eligible merchants preserve normal confirmation flow', async () => {
      const res = await service.verifyCodOtp(
        mockCustomerId.toString(),
        mockMainOrderId.toString(),
        validOtp,
      );

      expect(res.success).toBe(true);
      expect(res.status).toBe(MainOrderStatusEnum.CONFIRMED);

      // Verify dual-key stock commit
      expect(stockReservationRepo.commitReservationAtomic).toHaveBeenCalledTimes(1);
      expect(inventoryRepo.commitStockAtomic).toHaveBeenCalledTimes(1);

      // Verify reservations were NOT released
      expect(stockReservationRepo.releaseReservationAtomic).not.toHaveBeenCalled();
      expect(inventoryRepo.releaseStockAtomic).not.toHaveBeenCalled();

      // Verify MainOrder and EntityOrder confirmed
      expect(mainOrderRepo.updateOne).toHaveBeenCalledWith(
        { _id: mockMainOrderId, status: MainOrderStatusEnum.PENDING_COD_VERIFICATION },
        { status: MainOrderStatusEnum.CONFIRMED },
        expect.anything(),
      );
      expect(entityOrderRepo.updateOne).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ status: EntityOrderStatusEnum.CONFIRMED }),
        expect.anything(),
      );

      // Verify OTP consumed
      expect(cacheManager.del).toHaveBeenCalledWith(`cod_otp:orderId:${mockMainOrderId.toString()}`);
    });

    it('2. One suspended merchant causes whole-order cancellation and stock release', async () => {
      // Setup multi-vendor entity orders: one approved, one suspended
      entityOrderRepo.getAll.mockResolvedValue([
        {
          _id: new Types.ObjectId(),
          mainOrderId: mockMainOrderId,
          sellingEntityId: approvedMerchantId,
          status: EntityOrderStatusEnum.PENDING_COD_VERIFICATION,
          items: [{ sku: 'SKU-APP', quantity: 1 }],
        },
        {
          _id: new Types.ObjectId(),
          mainOrderId: mockMainOrderId,
          sellingEntityId: suspendedMerchantId,
          status: EntityOrderStatusEnum.PENDING_COD_VERIFICATION,
          items: [{ sku: 'SKU-SUSP', quantity: 1 }],
        },
      ]);

      stockReservationRepo.findActiveByOrderId.mockResolvedValue([
        { _id: new Types.ObjectId(), sku: 'SKU-APP', quantity: 1, status: 'RESERVED' },
        { _id: new Types.ObjectId(), sku: 'SKU-SUSP', quantity: 1, status: 'RESERVED' },
      ]);

      await expect(
        service.verifyCodOtp(
          mockCustomerId.toString(),
          mockMainOrderId.toString(),
          validOtp,
        ),
      ).rejects.toThrow(BadRequestException);

      // Verify order cancellation committed
      expect(mainOrderRepo.updateOne).toHaveBeenCalledWith(
        { _id: mockMainOrderId, status: MainOrderStatusEnum.PENDING_COD_VERIFICATION },
        { status: MainOrderStatusEnum.CANCELLED },
        expect.anything(),
      );

      // Verify stock released for both items
      expect(stockReservationRepo.releaseReservationAtomic).toHaveBeenCalledTimes(2);
      expect(inventoryRepo.releaseStockAtomic).toHaveBeenCalledTimes(2);

      // Verify stock was NEVER committed
      expect(stockReservationRepo.commitReservationAtomic).not.toHaveBeenCalled();
      expect(inventoryRepo.commitStockAtomic).not.toHaveBeenCalled();

      // Verify all sub-orders updated to CANCELLED
      expect(entityOrderRepo.updateOne).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ status: EntityOrderStatusEnum.CANCELLED }),
        expect.anything(),
      );

      // Verify OTP data consumed to prevent reuse
      expect(cacheManager.del).toHaveBeenCalledWith(`cod_otp:orderId:${mockMainOrderId.toString()}`);
    });

    it('3. Missing or invalid merchant fails closed with whole-order cancellation', async () => {
      entityOrderRepo.getAll.mockResolvedValue([
        {
          _id: new Types.ObjectId(),
          mainOrderId: mockMainOrderId,
          sellingEntityId: missingMerchantId, // Not found in DB
          status: EntityOrderStatusEnum.PENDING_COD_VERIFICATION,
          items: [{ sku: 'SKU-001', quantity: 2 }],
        },
      ]);

      await expect(
        service.verifyCodOtp(
          mockCustomerId.toString(),
          mockMainOrderId.toString(),
          validOtp,
        ),
      ).rejects.toThrow(BadRequestException);

      expect(mainOrderRepo.updateOne).toHaveBeenCalledWith(
        { _id: mockMainOrderId, status: MainOrderStatusEnum.PENDING_COD_VERIFICATION },
        { status: MainOrderStatusEnum.CANCELLED },
        expect.anything(),
      );
      expect(stockReservationRepo.releaseReservationAtomic).toHaveBeenCalledTimes(1);
      expect(inventoryRepo.releaseStockAtomic).toHaveBeenCalledTimes(1);
    });

    it('4. Stock is released exactly once upon cancellation', async () => {
      entityOrderRepo.getAll.mockResolvedValue([
        {
          _id: new Types.ObjectId(),
          mainOrderId: mockMainOrderId,
          sellingEntityId: suspendedMerchantId,
          status: EntityOrderStatusEnum.PENDING_COD_VERIFICATION,
          items: [{ sku: 'SKU-001', quantity: 2 }],
        },
      ]);

      stockReservationRepo.findActiveByOrderId.mockResolvedValue([
        { _id: new Types.ObjectId(), sku: 'SKU-001', quantity: 2, status: 'RESERVED' },
      ]);

      await expect(
        service.verifyCodOtp(
          mockCustomerId.toString(),
          mockMainOrderId.toString(),
          validOtp,
        ),
      ).rejects.toThrow(BadRequestException);

      expect(stockReservationRepo.releaseReservationAtomic).toHaveBeenCalledTimes(1);
      expect(inventoryRepo.releaseStockAtomic).toHaveBeenCalledTimes(1);
      expect(stockReservationRepo.commitReservationAtomic).not.toHaveBeenCalled();
    });

    it('5. Duplicate OTP requests do not double-release stock (idempotent status check)', async () => {
      // Simulate that order is already CANCELLED from a prior cancellation
      mainOrderRepo.getOne.mockResolvedValue({
        _id: mockMainOrderId,
        orderNumber: 'ORD-COD-001',
        customerId: mockCustomerId,
        status: MainOrderStatusEnum.CANCELLED,
        paymentMethod: PaymentMethodEnum.COD,
      });

      await expect(
        service.verifyCodOtp(
          mockCustomerId.toString(),
          mockMainOrderId.toString(),
          validOtp,
        ),
      ).rejects.toThrow('الطلب ليس في حالة انتظار التحقق من الدفع عند الاستلام');

      // Zero transaction or stock release actions on duplicate request
      expect(stockReservationRepo.releaseReservationAtomic).not.toHaveBeenCalled();
      expect(inventoryRepo.releaseStockAtomic).not.toHaveBeenCalled();
      expect(stockReservationRepo.commitReservationAtomic).not.toHaveBeenCalled();
    });

    it('6. Cancellation and stock release remain committed before failure response is thrown', async () => {
      let cancellationCommittedInTx = false;

      mockConnection.startSession.mockImplementation(() => {
        return Promise.resolve({
          startTransaction: jest.fn(),
          commitTransaction: jest.fn().mockImplementation(() => {
            cancellationCommittedInTx = true;
          }),
          abortTransaction: jest.fn(),
          endSession: jest.fn(),
          inTransaction: jest.fn().mockReturnValue(true),
        });
      });

      entityOrderRepo.getAll.mockResolvedValue([
        {
          _id: new Types.ObjectId(),
          mainOrderId: mockMainOrderId,
          sellingEntityId: suspendedMerchantId,
          status: EntityOrderStatusEnum.PENDING_COD_VERIFICATION,
          items: [{ sku: 'SKU-001', quantity: 2 }],
        },
      ]);

      await expect(
        service.verifyCodOtp(
          mockCustomerId.toString(),
          mockMainOrderId.toString(),
          validOtp,
        ),
      ).rejects.toThrow(BadRequestException);

      // Verify that the transaction committed BEFORE the exception reached caller
      expect(cancellationCommittedInTx).toBe(true);
    });

    it('7. Preserves audit log conventions and emits status change event', async () => {
      entityOrderRepo.getAll.mockResolvedValue([
        {
          _id: new Types.ObjectId(),
          mainOrderId: mockMainOrderId,
          sellingEntityId: suspendedMerchantId,
          status: EntityOrderStatusEnum.PENDING_COD_VERIFICATION,
          items: [{ sku: 'SKU-001', quantity: 2 }],
        },
      ]);

      await expect(
        service.verifyCodOtp(
          mockCustomerId.toString(),
          mockMainOrderId.toString(),
          validOtp,
        ),
      ).rejects.toThrow(BadRequestException);

      expect(eventEmitter.emit).toHaveBeenCalledWith(
        'audit.log',
        expect.objectContaining({
          action: 'STATUS_CHANGE',
          newState: expect.objectContaining({
            status: MainOrderStatusEnum.CANCELLED,
          }),
        }),
      );
    });
  });
});
