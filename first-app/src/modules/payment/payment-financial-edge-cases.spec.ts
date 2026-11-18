import { Test, TestingModule } from '@nestjs/testing';
import { Types } from 'mongoose';
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { PaymentService } from './payment.service';
import { DuplicateCaptureRefundService } from './duplicate-capture-refund.service';
import { PaymentRepo } from '../../models/payment/payment.repository';
import { PaymentAttemptRepo } from '../../models/payment/payment-attempt.repository';
import { MainOrderRepo } from '../../models/order/main-order.repository';
import { EntityOrderRepo } from '../../models/order/entity-order.repository';
import { PaymobPaymentProvider } from '../../shared/payment/providers/paymob.payment-provider';
import { PaymentStatusEnum } from '../../common/enums/payment-status.enum';
import { PaymentAttemptStatusEnum } from '../../models/payment/payment-attempt.schema';
import { MainOrderStatusEnum } from '../../common/enums/main-order-status.enum';
import { EscrowRepo } from '../../models/escrow/escrow.repository';
import { PayoutRepo } from '../../models/payout/payout.repository';
import { InventoryRepo } from '../../models/inventory/inventory.repository';
import { SellingEntityRepo } from '../../models/selling-entity/selling-entity.repository';
import { LedgerRepo } from '../../models/ledger/ledger.repository';
import { UserRepo } from '../../models/user/user.repository';
import { PaymentFactory } from './factory/payment.factory';
import { EventEmitter2 } from '@nestjs/event-emitter';

describe('Paymob Final Financial Edge Cases Review', () => {
  let paymentService: PaymentService;
  let refundService: DuplicateCaptureRefundService;
  let paymentRepo: jest.Mocked<PaymentRepo>;
  let paymentAttemptRepo: jest.Mocked<PaymentAttemptRepo>;
  let mainOrderRepo: jest.Mocked<MainOrderRepo>;
  let entityOrderRepo: jest.Mocked<EntityOrderRepo>;
  let paymobProvider: jest.Mocked<PaymobPaymentProvider>;

  beforeEach(async () => {
    paymentRepo = {
      getOne: jest.fn(),
      getAll: jest.fn(),
      create: jest.fn(),
      updateOne: jest.fn(),
    } as any;

    paymentAttemptRepo = {
      findByAttemptId: jest.fn(),
      findByProviderTransactionId: jest.fn(),
      findLatestAttemptForPayment: jest.fn(),
      getAll: jest.fn(),
      create: jest.fn(),
      updateOne: jest.fn(),
    } as any;

    mainOrderRepo = {
      getOne: jest.fn(),
      updateOne: jest.fn(),
    } as any;

    entityOrderRepo = {
      getAll: jest.fn(),
      updateMany: jest.fn(),
    } as any;

    paymobProvider = {
      refundPayment: jest.fn(),
      getTransaction: jest.fn(),
    } as any;

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PaymentService,
        DuplicateCaptureRefundService,
        { provide: PaymentRepo, useValue: paymentRepo },
        { provide: PaymentAttemptRepo, useValue: paymentAttemptRepo },
        { provide: MainOrderRepo, useValue: mainOrderRepo },
        { provide: EntityOrderRepo, useValue: entityOrderRepo },
        { provide: PaymobPaymentProvider, useValue: paymobProvider },
        { provide: EscrowRepo, useValue: { create: jest.fn() } },
        { provide: PayoutRepo, useValue: { create: jest.fn() } },
        { provide: InventoryRepo, useValue: { commitStockAtomic: jest.fn() } },
        { provide: SellingEntityRepo, useValue: { getOne: jest.fn() } },
        { provide: LedgerRepo, useValue: { create: jest.fn(), getAll: jest.fn() } },
        { provide: UserRepo, useValue: { getOne: jest.fn() } },
        { provide: PaymentFactory, useValue: { buildEscrowEntry: jest.fn() } },
        { provide: EventEmitter2, useValue: { emit: jest.fn() } },
      ],
    }).compile();

    paymentService = module.get<PaymentService>(PaymentService);
    refundService = module.get<DuplicateCaptureRefundService>(DuplicateCaptureRefundService);
  });

  describe('1. SEC-02 Reconciliation State Consistency & Payment Retry Guard', () => {
    it('Scenario 1.1: Blocks payment retry when existing payment is in REQUIRES_MANUAL_REVIEW', async () => {
      const orderId = new Types.ObjectId();
      mainOrderRepo.getOne.mockResolvedValue({
        _id: orderId,
        orderNumber: 'ORD-RETRY-01',
        status: MainOrderStatusEnum.PENDING_PAYMENT,
      } as any);

      paymentRepo.getOne.mockResolvedValue({
        _id: new Types.ObjectId(),
        mainOrderId: orderId,
        status: PaymentStatusEnum.REQUIRES_MANUAL_REVIEW,
        providerMetadata: { requiresManualReview: true },
      } as any);

      await expect(
        paymentService.validatePaymentInitiation('ORD-RETRY-01', 150),
      ).rejects.toThrow(
        /A captured transaction discrepancy is currently pending manual financial review/,
      );
    });

    it('Scenario 1.2: Blocks payment retry when an attempt has CONFLICT status', async () => {
      const orderId = new Types.ObjectId();
      mainOrderRepo.getOne.mockResolvedValue({
        _id: orderId,
        orderNumber: 'ORD-RETRY-02',
        status: MainOrderStatusEnum.PENDING_PAYMENT,
      } as any);

      paymentRepo.getOne.mockResolvedValue(null);
      paymentAttemptRepo.getAll.mockResolvedValue([
        {
          _id: new Types.ObjectId(),
          orderId,
          status: PaymentAttemptStatusEnum.CONFLICT,
        },
      ] as any);

      await expect(
        paymentService.validatePaymentInitiation('ORD-RETRY-02', 150),
      ).rejects.toThrow(
        /A captured transaction discrepancy is currently pending manual financial review/,
      );
    });

    it('Scenario 1.3: Blocks payment retry when order is already PAID', async () => {
      const orderId = new Types.ObjectId();
      mainOrderRepo.getOne.mockResolvedValue({
        _id: orderId,
        orderNumber: 'ORD-PAID-01',
        status: MainOrderStatusEnum.PAID,
      } as any);

      await expect(
        paymentService.validatePaymentInitiation('ORD-PAID-01', 150),
      ).rejects.toThrow(/Order has already been paid and captured/);
    });

    it('Scenario 1.4: Blocks initiation when amount has >2 decimal places (fractional cents attack)', async () => {
      await expect(
        paymentService.validatePaymentInitiation('ORD-TEST', 10.555),
      ).rejects.toThrow(/Unsupported monetary precision/);
    });
  });

  describe('2. Duplicate Refund — Unknown Outcome & Timeout Safety', () => {
    const paymentId = new Types.ObjectId().toString();
    const originalTxn = 'TXN_ORIG_111';
    const duplicateTxn = 'TXN_DUP_222';

    it('Scenario 2.1: Rejects refund against original captured transaction', async () => {
      const res = await refundService.executeRefundForDuplicate({
        paymentId,
        duplicateTransactionId: originalTxn,
        originalTransactionId: originalTxn,
        amountCents: 10000,
      });

      expect(res.success).toBe(false);
      expect(res.status).toBe('INVALID_REQUEST');
      expect(res.errorMessage).toContain('cannot equal originalTransactionId');
    });

    it('Scenario 2.2: Rejects refund when requested amount exceeds duplicate captured amount', async () => {
      paymentRepo.getOne.mockResolvedValue({
        _id: new Types.ObjectId(paymentId),
        status: PaymentStatusEnum.CAPTURED,
        providerTransactionId: originalTxn,
        currency: 'EGP',
        duplicateCaptures: [
          {
            providerTransactionId: duplicateTxn,
            amountCents: 10000, // Captured 100.00 EGP
            currency: 'EGP',
            refundStatus: 'REQUIRES_REFUND',
          },
        ],
      } as any);

      const res = await refundService.executeRefundForDuplicate({
        paymentId,
        duplicateTransactionId: duplicateTxn,
        originalTransactionId: originalTxn,
        amountCents: 15000, // Attempting to refund 150.00 EGP
      });

      expect(res.success).toBe(false);
      expect(res.status).toBe('INVALID_REQUEST');
      expect(res.errorMessage).toContain('cannot exceed duplicate captured amount');
    });

    it('Scenario 2.3: Rejects refund on currency mismatch', async () => {
      paymentRepo.getOne.mockResolvedValue({
        _id: new Types.ObjectId(paymentId),
        status: PaymentStatusEnum.CAPTURED,
        providerTransactionId: originalTxn,
        currency: 'EGP',
        duplicateCaptures: [
          {
            providerTransactionId: duplicateTxn,
            amountCents: 10000,
            currency: 'EGP',
            refundStatus: 'REQUIRES_REFUND',
          },
        ],
      } as any);

      const res = await refundService.executeRefundForDuplicate({
        paymentId,
        duplicateTransactionId: duplicateTxn,
        originalTransactionId: originalTxn,
        amountCents: 10000,
        currency: 'USD', // Mismatch!
      });

      expect(res.success).toBe(false);
      expect(res.status).toBe('INVALID_REQUEST');
      expect(res.errorMessage).toContain('Currency mismatch');
    });

    it('Scenario 2.4: Pre-flight inquiry reconciles refund if provider already executed it', async () => {
      paymentRepo.getOne.mockResolvedValue({
        _id: new Types.ObjectId(paymentId),
        status: PaymentStatusEnum.CAPTURED,
        providerTransactionId: originalTxn,
        currency: 'EGP',
        duplicateCaptures: [
          {
            providerTransactionId: duplicateTxn,
            amountCents: 10000,
            currency: 'EGP',
            refundStatus: 'RECONCILIATION_REQUIRED',
            refundAttempts: 1,
          },
        ],
      } as any);

      // Simulate Paymob inquiry confirming transaction was already refunded!
      paymobProvider.getTransaction.mockResolvedValue({
        id: Number(duplicateTxn.replace(/\D/g, '') || 222),
        is_refunded: true,
        refunded_amount_cents: 10000,
      });

      const res = await refundService.executeRefundForDuplicate({
        paymentId,
        duplicateTransactionId: duplicateTxn,
        originalTransactionId: originalTxn,
        amountCents: 10000,
      });

      expect(res.success).toBe(true);
      expect(res.status).toBe('ALREADY_REFUNDED');
      // Paymob refund endpoint should NOT be called!
      expect(paymobProvider.refundPayment).not.toHaveBeenCalled();
      expect(paymentRepo.updateOne).toHaveBeenCalledWith(
        { _id: expect.anything() },
        expect.objectContaining({
          $set: expect.objectContaining({
            duplicateCaptures: expect.arrayContaining([
              expect.objectContaining({
                refundStatus: 'REFUNDED',
              }),
            ]),
          }),
        }),
      );
    });

    it('Scenario 2.5: Handles network timeout during refund, marks RECONCILIATION_REQUIRED without blindly marking failed', async () => {
      paymentRepo.getOne.mockResolvedValue({
        _id: new Types.ObjectId(paymentId),
        status: PaymentStatusEnum.CAPTURED,
        providerTransactionId: originalTxn,
        currency: 'EGP',
        duplicateCaptures: [
          {
            providerTransactionId: duplicateTxn,
            amountCents: 10000,
            currency: 'EGP',
            refundStatus: 'REFUND_PENDING',
            refundAttempts: 0,
          },
        ],
      } as any);

      // Provider throws network timeout error
      paymobProvider.refundPayment.mockRejectedValue(new Error('Gateway timeout after 30000ms'));
      // Immediate inquiry also inconclusive
      paymobProvider.getTransaction.mockResolvedValue(null);

      const res = await refundService.executeRefundForDuplicate({
        paymentId,
        duplicateTransactionId: duplicateTxn,
        originalTransactionId: originalTxn,
        amountCents: 10000,
      });

      expect(res.success).toBe(false);
      expect(res.status).toBe('RECONCILIATION_REQUIRED');
      expect(paymentRepo.updateOne).toHaveBeenCalledWith(
        { _id: expect.anything() },
        expect.objectContaining({
          $set: expect.objectContaining({
            duplicateCaptures: expect.arrayContaining([
              expect.objectContaining({
                refundStatus: 'RECONCILIATION_REQUIRED',
                lastError: expect.stringContaining('Gateway timeout'),
              }),
            ]),
          }),
        }),
      );
    });
  });

  describe('3. Payment Status — Active Attempt Correlation & Projections', () => {
    const customerId = new Types.ObjectId();
    const orderId = new Types.ObjectId();
    const paymentId = new Types.ObjectId();
    const vendorId = new Types.ObjectId();

    it('Scenario 3.1: If queried attempt is stale/inactive, isPaid is strictly FALSE even if order is PAID', async () => {
      mainOrderRepo.getOne.mockResolvedValue({
        _id: orderId,
        orderNumber: 'ORD-ACTIVE-01',
        customerId,
        status: MainOrderStatusEnum.PAID,
      } as any);

      paymentRepo.getOne.mockResolvedValue({
        _id: paymentId,
        mainOrderId: orderId,
        status: PaymentStatusEnum.CAPTURED,
        activeAttemptId: 'att_ACTIVE_NEW_2', // Active attempt is #2
      } as any);

      paymentAttemptRepo.findByAttemptId.mockResolvedValue({
        _id: new Types.ObjectId(),
        attemptId: 'att_STALE_OLD_1', // Querying attempt #1
        orderId,
        paymentId,
        status: PaymentAttemptStatusEnum.SUCCESS, // Was somehow marked success or initiated
      } as any);

      const status = await paymentService.getPaymentStatus(
        'ORD-ACTIVE-01',
        { id: customerId.toString(), role: 'CUSTOMER' },
        { attemptId: 'att_STALE_OLD_1' },
      );

      expect(status.activeAttemptMatched).toBe(false);
      expect(status.isPaid).toBe(false); // Stale attempt cannot claim payment fulfillment!
      expect(status.attemptId).toBe('att_STALE_OLD_1');
    });

    it('Scenario 3.2: If queried attempt matches activeAttemptId and is SUCCESS, isPaid is TRUE', async () => {
      mainOrderRepo.getOne.mockResolvedValue({
        _id: orderId,
        orderNumber: 'ORD-ACTIVE-02',
        customerId,
        status: MainOrderStatusEnum.PAID,
      } as any);

      paymentRepo.getOne.mockResolvedValue({
        _id: paymentId,
        mainOrderId: orderId,
        status: PaymentStatusEnum.CAPTURED,
        activeAttemptId: 'att_ACTIVE_NEW_2',
      } as any);

      paymentAttemptRepo.findByAttemptId.mockResolvedValue({
        _id: new Types.ObjectId(),
        attemptId: 'att_ACTIVE_NEW_2',
        orderId,
        paymentId,
        status: PaymentAttemptStatusEnum.SUCCESS,
      } as any);

      const status = await paymentService.getPaymentStatus(
        'ORD-ACTIVE-02',
        { id: customerId.toString(), role: 'CUSTOMER' },
        { attemptId: 'att_ACTIVE_NEW_2' },
      );

      expect(status.activeAttemptMatched).toBe(true);
      expect(status.isPaid).toBe(true);
      expect(status.orderStatus).toBe(MainOrderStatusEnum.PAID);
    });

    it('Scenario 3.3: Tenant isolated projection for authorized vendor', async () => {
      const vendorUser = {
        id: new Types.ObjectId().toString(),
        role: 'VENDOR',
        sellingEntityId: vendorId.toString(),
      };

      mainOrderRepo.getOne.mockResolvedValue({
        _id: orderId,
        orderNumber: 'ORD-VENDOR-01',
        customerId,
        status: MainOrderStatusEnum.PAID,
      } as any);

      paymentRepo.getOne.mockResolvedValue({
        _id: paymentId,
        mainOrderId: orderId,
        status: PaymentStatusEnum.CAPTURED,
        activeAttemptId: 'att_VEND_1',
      } as any);

      paymentAttemptRepo.findByAttemptId.mockResolvedValue({
        _id: new Types.ObjectId(),
        attemptId: 'att_VEND_1',
        orderId,
        paymentId,
        status: PaymentAttemptStatusEnum.SUCCESS,
      } as any);

      entityOrderRepo.getAll.mockResolvedValue([
        {
          _id: new Types.ObjectId(),
          sellingEntityId: vendorId,
          subtotal: 250,
          status: 'CONFIRMED',
        },
        {
          _id: new Types.ObjectId(),
          sellingEntityId: new Types.ObjectId(), // Other vendor!
          subtotal: 500,
          status: 'CONFIRMED',
        },
      ] as any);

      const status = await paymentService.getPaymentStatus(
        'ORD-VENDOR-01',
        vendorUser,
        { attemptId: 'att_VEND_1' },
      );

      expect(status.activeAttemptMatched).toBe(true);
      expect(status.isPaid).toBe(true);
      expect((status as any).vendorSubOrders).toBeDefined();
      // Only 1 sub-order belonging to this vendor must be returned
      expect((status as any).vendorSubOrders).toHaveLength(1);
      expect((status as any).vendorSubOrders[0].subtotal).toBe(250);
    });
  });
});
