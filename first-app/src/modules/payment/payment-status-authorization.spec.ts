import { Test, TestingModule } from '@nestjs/testing';
import {
  UnauthorizedException,
  ForbiddenException,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { Types } from 'mongoose';
import { PaymentService } from './payment.service';
import { PaymentRepo } from '../../models/payment/payment.repository';
import { EscrowRepo } from '../../models/escrow/escrow.repository';
import { PayoutRepo } from '../../models/payout/payout.repository';
import { MainOrderRepo } from '../../models/order/main-order.repository';
import { EntityOrderRepo } from '../../models/order/entity-order.repository';
import { InventoryRepo } from '../../models/inventory/inventory.repository';
import { SellingEntityRepo } from '../../models/selling-entity/selling-entity.repository';
import { LedgerRepo } from '../../models/ledger/ledger.repository';
import { UserRepo } from '../../models/user/user.repository';
import { PaymentFactory } from './factory/payment.factory';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { PaymentAttemptRepo } from '../../models/payment/payment-attempt.repository';
import { PaymentAttemptStatusEnum } from '../../models/payment/payment-attempt.schema';
import { MainOrderStatusEnum } from '../../common/enums/main-order-status.enum';
import { PaymentStatusEnum } from '../../common/enums/payment-status.enum';
import { RolesEnum } from '../../common/enums/roles';

describe('SEC-03 & Phase 6.1: Payment Status Authorization & Attempt Correlation Suite', () => {
  let service: PaymentService;

  const ownerCustomerId = new Types.ObjectId();
  const foreignCustomerId = new Types.ObjectId();
  const mainOrderId = new Types.ObjectId();
  const vendorEntityId = new Types.ObjectId();
  const foreignVendorEntityId = new Types.ObjectId();
  const paymentId = new Types.ObjectId();

  const mockMainOrder = {
    _id: mainOrderId,
    orderNumber: 'ORD-STATUS-2026',
    customerId: ownerCustomerId,
    totalAmount: 250.0,
    status: MainOrderStatusEnum.PENDING_PAYMENT,
  };

  const mockPayment = {
    _id: paymentId,
    mainOrderId,
    customerId: ownerCustomerId,
    amount: 250.0,
    currency: 'EGP',
    status: PaymentStatusEnum.PENDING,
    activeAttemptId: 'att_active_123',
    secretKey: 'SHOULD_NEVER_LEAK_SECRET',
    providerMetadata: { internalToken: 'SUPER_SECRET_TOKEN', cardLast4: '4111' },
  };

  const mockAttempt = {
    _id: new Types.ObjectId(),
    paymentId,
    orderId: mainOrderId,
    attemptId: 'att_active_123',
    provider: 'PAYMOB',
    status: 'PENDING',
  };

  const mockMainOrderRepo = {
    getOne: jest.fn(),
    updateOne: jest.fn(),
  };

  const mockPaymentRepo = {
    getOne: jest.fn(),
    updateOne: jest.fn(),
  };

  const mockEntityOrderRepo = {
    getAll: jest.fn(),
  };

  const mockPaymentAttemptRepo = {
    findLatestAttemptForPayment: jest.fn(),
    findByAttemptId: jest.fn(),
    findByProviderTransactionId: jest.fn(),
    getOne: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PaymentService,
        { provide: PaymentRepo, useValue: mockPaymentRepo },
        { provide: EscrowRepo, useValue: {} },
        { provide: PayoutRepo, useValue: {} },
        { provide: MainOrderRepo, useValue: mockMainOrderRepo },
        { provide: EntityOrderRepo, useValue: mockEntityOrderRepo },
        { provide: InventoryRepo, useValue: {} },
        { provide: SellingEntityRepo, useValue: {} },
        { provide: LedgerRepo, useValue: {} },
        { provide: UserRepo, useValue: {} },
        { provide: PaymentFactory, useValue: {} },
        { provide: EventEmitter2, useValue: { emit: jest.fn() } },
        { provide: PaymentAttemptRepo, useValue: mockPaymentAttemptRepo },
      ],
    }).compile();

    service = module.get<PaymentService>(PaymentService);
  });

  describe('1. Authentication Requirement', () => {
    it('Scenario 1: Rejects unauthenticated status inquiries with UnauthorizedException', async () => {
      await expect(service.getPaymentStatus('ORD-STATUS-2026', null)).rejects.toThrow(
        UnauthorizedException,
      );

      await expect(
        service.getPaymentStatus('ORD-STATUS-2026', { /* missing id/sub */ }),
      ).rejects.toThrow(UnauthorizedException);
    });
  });

  describe('2. Validation & Existence Checks', () => {
    it('Scenario 2: Rejects empty order identifier with BadRequestException', async () => {
      await expect(
        service.getPaymentStatus('', { id: ownerCustomerId.toString() }),
      ).rejects.toThrow(BadRequestException);
    });

    it('Scenario 3: Throws NotFoundException for unknown order numbers', async () => {
      mockMainOrderRepo.getOne.mockResolvedValue(null);
      mockPaymentRepo.getOne.mockResolvedValue(null);

      await expect(
        service.getPaymentStatus(
          'ORD-UNKNOWN-999',
          { id: ownerCustomerId.toString() },
          { attemptId: 'att_active_123' },
        ),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('3. Ownership & Tenant Authorization', () => {
    beforeEach(() => {
      mockMainOrderRepo.getOne.mockResolvedValue(mockMainOrder);
      mockPaymentRepo.getOne.mockResolvedValue(mockPayment);
      mockPaymentAttemptRepo.findLatestAttemptForPayment.mockResolvedValue(mockAttempt);
      mockPaymentAttemptRepo.findByAttemptId.mockResolvedValue(mockAttempt);
    });

    it('Scenario 4: Rejects foreign customer user with ForbiddenException', async () => {
      await expect(
        service.getPaymentStatus(
          'ORD-STATUS-2026',
          { id: foreignCustomerId.toString(), role: 'CUSTOMER' },
          { attemptId: 'att_active_123' },
        ),
      ).rejects.toThrow(ForbiddenException);
    });

    it('Scenario 5: Rejects foreign tenant / vendor with ForbiddenException', async () => {
      mockEntityOrderRepo.getAll.mockResolvedValue([
        { mainOrderId, sellingEntityId: vendorEntityId },
      ]);

      await expect(
        service.getPaymentStatus(
          'ORD-STATUS-2026',
          {
            id: new Types.ObjectId().toString(),
            role: RolesEnum.SELLER,
            sellingEntityId: foreignVendorEntityId.toString(),
          },
          { attemptId: 'att_active_123' },
        ),
      ).rejects.toThrow(ForbiddenException);
    });

    it('Scenario 6: Authorizes legitimate order customer owner', async () => {
      const res = await service.getPaymentStatus(
        'ORD-STATUS-2026',
        { id: ownerCustomerId.toString(), role: 'CUSTOMER' },
        { attemptId: 'att_active_123' },
      );

      expect(res).toBeDefined();
      expect(res.orderNumber).toBe('ORD-STATUS-2026');
      expect(res.isPaid).toBe(false);
      expect(res.paymentStatus).toBe('PENDING');
    });

    it('Scenario 7: Authorizes legitimate vendor tenant associated with order item', async () => {
      mockEntityOrderRepo.getAll.mockResolvedValue([
        { mainOrderId, sellingEntityId: vendorEntityId },
      ]);

      const res = await service.getPaymentStatus(
        'ORD-STATUS-2026',
        {
          id: new Types.ObjectId().toString(),
          role: RolesEnum.SELLER,
          sellingEntityId: vendorEntityId.toString(),
        },
        { attemptId: 'att_active_123' },
      );

      expect(res).toBeDefined();
      expect(res.orderNumber).toBe('ORD-STATUS-2026');
    });

    it('Scenario 8: Authorizes administrator across any order', async () => {
      const res = await service.getPaymentStatus(
        'ORD-STATUS-2026',
        { id: new Types.ObjectId().toString(), role: RolesEnum.ADMIN },
        { attemptId: 'att_active_123' },
      );

      expect(res).toBeDefined();
      expect(res.orderNumber).toBe('ORD-STATUS-2026');
    });
  });

  describe('4. PaymentAttempt Correlation & Minimal Fields', () => {
    beforeEach(() => {
      mockMainOrderRepo.getOne.mockResolvedValue(mockMainOrder);
      mockPaymentRepo.getOne.mockResolvedValue(mockPayment);
      mockPaymentAttemptRepo.findLatestAttemptForPayment.mockResolvedValue(mockAttempt);
      mockPaymentAttemptRepo.findByAttemptId.mockResolvedValue(mockAttempt);
    });

    it('Scenario 9: Correlates matching active attemptId correctly', async () => {
      const res = await service.getPaymentStatus(
        'ORD-STATUS-2026',
        { id: ownerCustomerId.toString(), role: 'CUSTOMER' },
        { attemptId: 'att_active_123' },
      );

      expect(res.attemptId).toBe('att_active_123');
      expect(res.activeAttemptMatched).toBe(true);
    });

    it('Scenario 10: Rejects missing attemptId query parameter with BadRequestException', async () => {
      await expect(
        service.getPaymentStatus(
          'ORD-STATUS-2026',
          { id: ownerCustomerId.toString(), role: 'CUSTOMER' },
          { attemptId: '' },
        ),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.getPaymentStatus(
          'ORD-STATUS-2026',
          { id: ownerCustomerId.toString(), role: 'CUSTOMER' },
          {},
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('Scenario 11: Rejects invalid or non-existent attemptId with NotFoundException', async () => {
      mockPaymentAttemptRepo.findByAttemptId.mockResolvedValue(null);

      await expect(
        service.getPaymentStatus(
          'ORD-STATUS-2026',
          { id: ownerCustomerId.toString(), role: 'CUSTOMER' },
          { attemptId: 'att_non_existent' },
        ),
      ).rejects.toThrow(NotFoundException);
    });

    it('Scenario 12: Rejects foreign attemptId belonging to another order with BadRequestException', async () => {
      const foreignOrderAttempt = {
        ...mockAttempt,
        orderId: new Types.ObjectId(), // Alien Order!
      };
      mockPaymentAttemptRepo.findByAttemptId.mockResolvedValue(foreignOrderAttempt);

      await expect(
        service.getPaymentStatus(
          'ORD-STATUS-2026',
          { id: ownerCustomerId.toString(), role: 'CUSTOMER' },
          { attemptId: 'att_foreign_order' },
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('Scenario 13: Stale attempt cannot authorize success even if order is PAID by newer attempt', async () => {
      const staleAttempt = {
        _id: new Types.ObjectId(),
        paymentId,
        orderId: mainOrderId,
        attemptId: 'att_stale_1',
        status: 'FAILED',
      };
      const activeNewerAttempt = {
        _id: new Types.ObjectId(),
        paymentId,
        orderId: mainOrderId,
        attemptId: 'att_active_2',
        status: 'SUCCESS',
      };

      const paidOrder = { ...mockMainOrder, status: MainOrderStatusEnum.PAID };
      const capturedPayment = { ...mockPayment, status: PaymentStatusEnum.CAPTURED, activeAttemptId: 'att_active_2' };

      mockMainOrderRepo.getOne.mockResolvedValue(paidOrder);
      mockPaymentRepo.getOne.mockResolvedValue(capturedPayment);
      mockPaymentAttemptRepo.findByAttemptId.mockResolvedValue(staleAttempt);
      mockPaymentAttemptRepo.findLatestAttemptForPayment.mockResolvedValue(activeNewerAttempt);

      const res = await service.getPaymentStatus(
        'ORD-STATUS-2026',
        { id: ownerCustomerId.toString(), role: 'CUSTOMER' },
        { attemptId: 'att_stale_1' },
      );

      // Stale attempt is NOT paid and activeAttemptMatched is FALSE!
      expect(res.attemptId).toBe('att_stale_1');
      expect(res.activeAttemptMatched).toBe(false);
      expect(res.isPaid).toBe(false);
      expect(res.attemptStatus).toBe('FAILED');
    });

    it('Scenario 14: Successful active attempt returns isPaid: true and activeAttemptMatched: true', async () => {
      const successfulAttempt = {
        ...mockAttempt,
        status: PaymentAttemptStatusEnum.SUCCESS,
      };
      const paidOrder = { ...mockMainOrder, status: MainOrderStatusEnum.PAID };
      const capturedPayment = { ...mockPayment, status: PaymentStatusEnum.CAPTURED };

      mockMainOrderRepo.getOne.mockResolvedValue(paidOrder);
      mockPaymentRepo.getOne.mockResolvedValue(capturedPayment);
      mockPaymentAttemptRepo.findByAttemptId.mockResolvedValue(successfulAttempt);
      mockPaymentAttemptRepo.findLatestAttemptForPayment.mockResolvedValue(successfulAttempt);

      const res = await service.getPaymentStatus(
        'ORD-STATUS-2026',
        { id: ownerCustomerId.toString(), role: 'CUSTOMER' },
        { attemptId: 'att_active_123' },
      );

      expect(res.isPaid).toBe(true);
      expect(res.activeAttemptMatched).toBe(true);
      expect(res.paymentStatus).toBe(PaymentStatusEnum.CAPTURED);
      expect(res.orderStatus).toBe(MainOrderStatusEnum.PAID);
    });

    it('Scenario 15: Minimal response fields - zero sensitive metadata or secrets disclosed', async () => {
      const res = await service.getPaymentStatus(
        'ORD-STATUS-2026',
        { id: ownerCustomerId.toString(), role: 'CUSTOMER' },
        { attemptId: 'att_active_123' },
      );

      // Assert expected fields exist
      expect(res).toHaveProperty('orderId');
      expect(res).toHaveProperty('orderNumber');
      expect(res).toHaveProperty('orderStatus');
      expect(res).toHaveProperty('paymentStatus');
      expect(res).toHaveProperty('isPaid');
      expect(res).toHaveProperty('attemptId');
      expect(res).toHaveProperty('activeAttemptMatched');

      // Assert sensitive fields are NOT leaked
      expect(res).not.toHaveProperty('secretKey');
      expect(res).not.toHaveProperty('providerMetadata');
      expect(res).not.toHaveProperty('internalToken');
      expect(res).not.toHaveProperty('billingData');
      expect(res).not.toHaveProperty('cardLast4');
    });

    it('Scenario 16: Read-only contract - never triggers database mutations', async () => {
      await service.getPaymentStatus(
        'ORD-STATUS-2026',
        { id: ownerCustomerId.toString(), role: 'CUSTOMER' },
        { attemptId: 'att_active_123' },
      );

      expect(mockMainOrderRepo.updateOne).not.toHaveBeenCalled();
      expect(mockPaymentRepo.updateOne).not.toHaveBeenCalled();
    });

    it('Scenario 17: Modern payment record treats Payment.activeAttemptId as strictly authoritative', async () => {
      // Payment has activeAttemptId = 'att_modern_authoritative'
      const modernPayment = {
        ...mockPayment,
        activeAttemptId: 'att_modern_authoritative',
      };
      // Suppose latest attempt query returned a different attempt
      const differentLatestAttempt = {
        _id: new Types.ObjectId(),
        paymentId,
        orderId: mainOrderId,
        attemptId: 'att_different_latest',
        status: 'PENDING',
      };

      const authoritativeAttempt = {
        _id: new Types.ObjectId(),
        paymentId,
        orderId: mainOrderId,
        attemptId: 'att_modern_authoritative',
        status: PaymentAttemptStatusEnum.SUCCESS,
      };

      mockPaymentRepo.getOne.mockResolvedValue(modernPayment);
      mockPaymentAttemptRepo.findByAttemptId.mockResolvedValue(authoritativeAttempt);
      mockPaymentAttemptRepo.findLatestAttemptForPayment.mockResolvedValue(differentLatestAttempt);

      const res = await service.getPaymentStatus(
        'ORD-STATUS-2026',
        { id: ownerCustomerId.toString(), role: 'CUSTOMER' },
        { attemptId: 'att_modern_authoritative' },
      );

      // Must match authoritative attempt, ignoring latest attempt
      expect(res.attemptId).toBe('att_modern_authoritative');
      expect(res.activeAttemptMatched).toBe(true);
    });

    it('Scenario 18: Legacy payment without activeAttemptId resolves active attempt by matching providerTransactionId when CAPTURED', async () => {
      const legacyCapturedPayment = {
        ...mockPayment,
        activeAttemptId: undefined, // Legacy record!
        status: PaymentStatusEnum.CAPTURED,
        providerTransactionId: 'PAYMOB_TXN_LEGACY_777',
      };

      const capturedLegacyAttempt = {
        _id: new Types.ObjectId(),
        paymentId,
        orderId: mainOrderId,
        attemptId: 'att_legacy_captured_777',
        provider: 'PAYMOB',
        providerTransactionId: 'PAYMOB_TXN_LEGACY_777',
        status: PaymentAttemptStatusEnum.SUCCESS,
      };

      const paidOrder = { ...mockMainOrder, status: MainOrderStatusEnum.PAID };

      mockPaymentRepo.getOne.mockResolvedValue(legacyCapturedPayment);
      mockMainOrderRepo.getOne.mockResolvedValue(paidOrder);
      mockPaymentAttemptRepo.findByAttemptId.mockResolvedValue(capturedLegacyAttempt);
      mockPaymentAttemptRepo.findByProviderTransactionId.mockResolvedValue(capturedLegacyAttempt);

      const res = await service.getPaymentStatus(
        'ORD-STATUS-2026',
        { id: ownerCustomerId.toString(), role: 'CUSTOMER' },
        { attemptId: 'att_legacy_captured_777' },
      );

      expect(res.activeAttemptMatched).toBe(true);
      expect(res.isPaid).toBe(true);
      expect(mockPaymentAttemptRepo.findByProviderTransactionId).toHaveBeenCalledWith(
        'PAYMOB',
        'PAYMOB_TXN_LEGACY_777',
      );
    });

    it('Scenario 19: Uncaptured legacy payment record does not infer payment success from latest attempt ordering alone', async () => {
      const legacyPendingPayment = {
        ...mockPayment,
        activeAttemptId: undefined,
        status: PaymentStatusEnum.PENDING,
      };

      const latestAttemptPending = {
        _id: new Types.ObjectId(),
        paymentId,
        orderId: mainOrderId,
        attemptId: 'att_latest_pending',
        status: 'PENDING',
      };

      mockPaymentRepo.getOne.mockResolvedValue(legacyPendingPayment);
      mockPaymentAttemptRepo.findByAttemptId.mockResolvedValue(latestAttemptPending);
      mockPaymentAttemptRepo.findLatestAttemptForPayment.mockResolvedValue(latestAttemptPending);

      const res = await service.getPaymentStatus(
        'ORD-STATUS-2026',
        { id: ownerCustomerId.toString(), role: 'CUSTOMER' },
        { attemptId: 'att_latest_pending' },
      );

      expect(res.activeAttemptMatched).toBe(true);
      // Even though activeAttemptMatched is true, isPaid MUST be FALSE because it's not captured/paid!
      expect(res.isPaid).toBe(false);
    });

    it('Scenario 20: Rejects attempt that belongs to a different payment record with BadRequestException', async () => {
      const alienPaymentAttempt = {
        ...mockAttempt,
        paymentId: new Types.ObjectId(), // Different payment!
        orderId: mainOrderId,
      };

      mockPaymentAttemptRepo.findByAttemptId.mockResolvedValue(alienPaymentAttempt);

      await expect(
        service.getPaymentStatus(
          'ORD-STATUS-2026',
          { id: ownerCustomerId.toString(), role: 'CUSTOMER' },
          { attemptId: 'att_active_123' },
        ),
      ).rejects.toThrow(/Payment attempt does not belong to the requested payment record/);
    });
  });
});
