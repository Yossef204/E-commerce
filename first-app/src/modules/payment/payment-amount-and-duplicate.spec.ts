import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { Types } from 'mongoose';
import { PaymentWebhookController } from './payment-webhook.controller';
import { MainOrderRepo } from '../../models/order/main-order.repository';
import { PaymentRepo } from '../../models/payment/payment.repository';
import { EntityOrderRepo } from '../../models/order/entity-order.repository';
import { IdempotencyService } from '../../shared/payment/services/idempotency.service';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { PaymobService } from './paymob.service';
import { PaymentWebhookReceiptRepo } from '../../models/payment/payment-webhook-receipt.repository';
import { getConnectionToken } from '@nestjs/mongoose';
import { PaymentOutboxService } from './payment-outbox.service';
import { PaymentAttemptRepo } from '../../models/payment/payment-attempt.repository';
import { StockReservationRepo } from '../../models/inventory/stock-reservation.repository';
import { InventoryRepo } from '../../models/inventory/inventory.repository';
import { PaymentStatusEnum } from '../../common/enums/payment-status.enum';
import { PaymentAttemptStatusEnum } from '../../models/payment/payment-attempt.schema';
import { MainOrderStatusEnum } from '../../common/enums/main-order-status.enum';

describe('SEC-02 & Phase 6.1: Financial Amount Hardening & Duplicate Capture Suite', () => {
  let controller: PaymentWebhookController;

  const mockConfigService = {
    get: jest.fn((key: string) => {
      if (key === 'FRONTEND_URL' || key === 'ALLOWED_FRONTEND_ORIGIN') {
        return 'http://localhost:5173';
      }
      if (key === 'PAYMOB_HMAC_SECRET') {
        return 'secret123';
      }
      if (key === 'PAYMOB_INTEGRATION_ID_CARD' || key === 'paymob.integrationIdCard') {
        return '510001';
      }
      return null;
    }),
  };

  const mockMainOrderRepo = { getOne: jest.fn(), updateOne: jest.fn() };
  const mockPaymentRepo = { getOne: jest.fn(), updateOne: jest.fn(), create: jest.fn() };
  const mockEntityOrderRepo = { getAll: jest.fn(), updateMany: jest.fn() };
  const mockIdempotencyService = { acquireLock: jest.fn(), releaseLock: jest.fn() };
  const mockEventEmitter = { emit: jest.fn() };
  const mockPaymobService = {
    verifyWebhookHmac: jest.fn().mockReturnValue(true),
    verifyGetRedirectHmac: jest.fn().mockReturnValue(true),
  };
  const mockWebhookReceiptRepo = {
    getOne: jest.fn(),
    registerReceipt: jest.fn(),
    markSuccess: jest.fn().mockResolvedValue(true),
    assertActiveLease: jest.fn().mockResolvedValue(true),
  };
  const mockConnection = { startSession: jest.fn() };
  const mockOutboxService = { enqueue: jest.fn(), dispatchPending: jest.fn() };
  const mockPaymentAttemptRepo = {
    findByMerchantReference: jest.fn(),
    findByProviderOrderId: jest.fn(),
    findByProviderTransactionId: jest.fn(),
    updateOne: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      controllers: [PaymentWebhookController],
      providers: [
        { provide: ConfigService, useValue: mockConfigService },
        { provide: MainOrderRepo, useValue: mockMainOrderRepo },
        { provide: PaymentRepo, useValue: mockPaymentRepo },
        { provide: EntityOrderRepo, useValue: mockEntityOrderRepo },
        { provide: IdempotencyService, useValue: mockIdempotencyService },
        { provide: EventEmitter2, useValue: mockEventEmitter },
        { provide: PaymobService, useValue: mockPaymobService },
        { provide: PaymentWebhookReceiptRepo, useValue: mockWebhookReceiptRepo },
        { provide: getConnectionToken(), useValue: mockConnection },
        { provide: PaymentOutboxService, useValue: mockOutboxService },
        { provide: PaymentAttemptRepo, useValue: mockPaymentAttemptRepo },
        {
          provide: StockReservationRepo,
          useValue: {
            findActiveByOrderId: jest.fn().mockResolvedValue([]),
            commitReservationAtomic: jest.fn().mockResolvedValue(true),
            releaseReservationAtomic: jest.fn().mockResolvedValue(true),
          },
        },
        {
          provide: InventoryRepo,
          useValue: {
            commitStockAtomic: jest.fn().mockResolvedValue(true),
            releaseStockAtomic: jest.fn().mockResolvedValue(true),
          },
        },
      ],
    }).compile();

    controller = module.get<PaymentWebhookController>(PaymentWebhookController);
    controller.onModuleInit();
  });

  describe('1. SEC-02 Financial Amount Hardening (reconcilePaymentTransaction)', () => {
    const mainOrderId = new Types.ObjectId();
    const paymentId = new Types.ObjectId();
    const orderNumber = 'ORD-RECON-2026';
    const totalAmount = 150.0; // 15000 cents

    const baseMainOrder = {
      _id: mainOrderId,
      orderNumber,
      totalAmount,
      status: MainOrderStatusEnum.PENDING_PAYMENT,
    };

    const basePayment = {
      _id: paymentId,
      mainOrderId,
      amount: totalAmount,
      currency: 'EGP',
      status: PaymentStatusEnum.PENDING,
    };

    const baseAttempt = {
      _id: new Types.ObjectId(),
      orderId: mainOrderId,
      paymentId,
      attemptId: 'att_recon_1',
      merchantOrderReference: `MO-${orderNumber}-att_recon_1`,
      providerOrderId: '880001',
      amountCents: 15000,
      currency: 'EGP',
      status: PaymentAttemptStatusEnum.PENDING,
    };

    it('Scenario 1: Rejects negative amount_cents as INVALID_DATA', async () => {
      const payload = {
        obj: {
          id: 991001,
          success: true,
          pending: false,
          error_occured: false,
          amount_cents: -15000,
          currency: 'EGP',
          integration_id: 510001,
          order: { id: 880001, merchant_order_id: `MO-${orderNumber}-att_recon_1` },
        },
      };

      const res = await (controller as any).reconcilePaymentTransaction(
        'paymob',
        payload,
        baseMainOrder,
        basePayment,
        baseAttempt,
      );

      expect(res.isReconciled).toBe(false);
      expect(res.mismatchType).toBe('INVALID_DATA');
      expect(res.reason).toContain('non-positive');
    });

    it('Scenario 2: Rejects zero amount_cents as INVALID_DATA', async () => {
      const payload = {
        obj: {
          id: 991002,
          success: true,
          pending: false,
          error_occured: false,
          amount_cents: 0,
          currency: 'EGP',
          integration_id: 510001,
          order: { id: 880001, merchant_order_id: `MO-${orderNumber}-att_recon_1` },
        },
      };

      const res = await (controller as any).reconcilePaymentTransaction(
        'paymob',
        payload,
        baseMainOrder,
        basePayment,
        baseAttempt,
      );

      expect(res.isReconciled).toBe(false);
      expect(res.mismatchType).toBe('INVALID_DATA');
    });

    it('Scenario 3: Rejects fractional / non-integer amount_cents as INVALID_DATA', async () => {
      const payload = {
        obj: {
          id: 991003,
          success: true,
          pending: false,
          error_occured: false,
          amount_cents: 15000.75, // Fractional minor units!
          currency: 'EGP',
          integration_id: 510001,
          order: { id: 880001, merchant_order_id: `MO-${orderNumber}-att_recon_1` },
        },
      };

      const res = await (controller as any).reconcilePaymentTransaction(
        'paymob',
        payload,
        baseMainOrder,
        basePayment,
        baseAttempt,
      );

      expect(res.isReconciled).toBe(false);
      expect(res.mismatchType).toBe('INVALID_DATA');
      expect(res.reason).toContain('fractional');
    });

    it('Scenario 4: Rejects oversized amount (> Number.MAX_SAFE_INTEGER)', async () => {
      const payload = {
        obj: {
          id: 991004,
          success: true,
          pending: false,
          error_occured: false,
          amount_cents: Number.MAX_SAFE_INTEGER + 1000,
          currency: 'EGP',
          integration_id: 510001,
          order: { id: 880001, merchant_order_id: `MO-${orderNumber}-att_recon_1` },
        },
      };

      const res = await (controller as any).reconcilePaymentTransaction(
        'paymob',
        payload,
        baseMainOrder,
        basePayment,
        baseAttempt,
      );

      expect(res.isReconciled).toBe(false);
      expect(res.mismatchType).toBe('INVALID_DATA');
    });

    it('Scenario 5: Rejects underpayment price tampering as AMOUNT_MISMATCH', async () => {
      const payload = {
        obj: {
          id: 991005,
          success: true,
          pending: false,
          error_occured: false,
          amount_cents: 1000, // Attempting to pay 10 EGP for 150 EGP obligation!
          currency: 'EGP',
          integration_id: 510001,
          order: { id: 880001, merchant_order_id: `MO-${orderNumber}-att_recon_1` },
        },
      };

      const res = await (controller as any).reconcilePaymentTransaction(
        'paymob',
        payload,
        baseMainOrder,
        basePayment,
        baseAttempt,
      );

      expect(res.isReconciled).toBe(false);
      expect(res.mismatchType).toBe('AMOUNT_MISMATCH');
      expect(res.reason).toContain('Price tampering / underpayment');
    });

    it('Scenario 6: Rejects currency mismatch as CURRENCY_MISMATCH', async () => {
      const payload = {
        obj: {
          id: 991006,
          success: true,
          pending: false,
          error_occured: false,
          amount_cents: 15000,
          currency: 'USD', // Expecting EGP!
          integration_id: 510001,
          order: { id: 880001, merchant_order_id: `MO-${orderNumber}-att_recon_1` },
        },
      };

      const res = await (controller as any).reconcilePaymentTransaction(
        'paymob',
        payload,
        baseMainOrder,
        basePayment,
        baseAttempt,
      );

      expect(res.isReconciled).toBe(false);
      expect(res.mismatchType).toBe('CURRENCY_MISMATCH');
    });

    it('Scenario 7: Rejects unauthorized integration ID as INTEGRATION_MISMATCH', async () => {
      const payload = {
        obj: {
          id: 991007,
          success: true,
          pending: false,
          error_occured: false,
          amount_cents: 15000,
          currency: 'EGP',
          integration_id: 999999, // Alien integration ID!
          order: { id: 880001, merchant_order_id: `MO-${orderNumber}-att_recon_1` },
        },
      };

      const res = await (controller as any).reconcilePaymentTransaction(
        'paymob',
        payload,
        baseMainOrder,
        basePayment,
        baseAttempt,
      );

      expect(res.isReconciled).toBe(false);
      expect(res.mismatchType).toBe('INTEGRATION_MISMATCH');
    });

    it('Scenario 8: Preserves provider transaction evidence on reconciliation mismatch', async () => {
      mockPaymentRepo.getOne.mockResolvedValue(basePayment);
      mockMainOrderRepo.getOne.mockResolvedValue(baseMainOrder);
      mockPaymentAttemptRepo.findByMerchantReference.mockResolvedValue(baseAttempt);

      const mismatchedPayload = {
        type: 'TRANSACTION',
        obj: {
          id: 991008,
          success: true,
          pending: false,
          error_occured: false,
          amount_cents: 1000, // Underpayment mismatch
          currency: 'EGP',
          integration_id: 510001,
          order: { id: 880001, merchant_order_id: `MO-${orderNumber}-att_recon_1` },
        },
      };

      const result = await (controller as any).processSuccessfulPayment(
        '991008',
        orderNumber,
        mismatchedPayload,
      );

      expect(result.success).toBe(false);
      expect(result.mismatchType).toBe('AMOUNT_MISMATCH');

      // Provider transaction evidence MUST be preserved in database for manual review/refund!
      expect(mockPaymentRepo.updateOne).toHaveBeenCalledWith(
        { _id: basePayment._id },
        expect.objectContaining({
          $set: expect.objectContaining({
            status: PaymentStatusEnum.REQUIRES_MANUAL_REVIEW,
            providerTransactionId: '991008',
            providerOrderId: '880001',
            'providerMetadata.reconciliationFailed': true,
            'providerMetadata.requiresManualReview': true,
          }),
        }),
      );

      // Attempt status updated to CONFLICT with explanation
      expect(mockPaymentAttemptRepo.updateOne).toHaveBeenCalledWith(
        { _id: baseAttempt._id },
        expect.objectContaining({
          $set: expect.objectContaining({
            status: PaymentAttemptStatusEnum.CONFLICT,
            providerTransactionId: '991008',
          }),
        }),
      );
    });
  });

  describe('2. Duplicate Capture Handling (Section 8)', () => {
    const mainOrderId = new Types.ObjectId();
    const paymentId = new Types.ObjectId();
    const orderNumber = 'ORD-DUPLICATE-CAPTURE';

    const capturedMainOrder = {
      _id: mainOrderId,
      orderNumber,
      totalAmount: 300.0,
      status: MainOrderStatusEnum.PAID,
    };

    const alreadyCapturedPayment = {
      _id: paymentId,
      mainOrderId,
      amount: 300.0,
      currency: 'EGP',
      status: PaymentStatusEnum.CAPTURED,
      transactionId: 'TXN_FIRST_CAPTURE',
      providerTransactionId: 'TXN_FIRST_CAPTURE',
    };

    const secondAttempt = {
      _id: new Types.ObjectId(),
      orderId: mainOrderId,
      paymentId,
      attemptId: 'att_second_attempt',
      merchantOrderReference: `MO-${orderNumber}-att_second_attempt`,
      providerOrderId: '880002',
      amountCents: 30000,
      currency: 'EGP',
      status: PaymentAttemptStatusEnum.PENDING,
    };

    beforeEach(() => {
      mockEntityOrderRepo.getAll.mockResolvedValue([
        { mainOrderId, sellingEntityId: new Types.ObjectId() },
      ]);
    });

    it('Scenario 9: Replayed identical captured transaction returns duplicate acknowledgment without reprocessing', async () => {
      mockPaymentRepo.getOne.mockResolvedValue(alreadyCapturedPayment);
      mockMainOrderRepo.getOne.mockResolvedValue(capturedMainOrder);
      const firstAttempt = {
        _id: new Types.ObjectId(),
        orderId: mainOrderId,
        paymentId,
        attemptId: 'att_first',
        merchantOrderReference: `MO-${orderNumber}-att_first`,
        providerOrderId: '880001',
        amountCents: 30000,
        currency: 'EGP',
        status: PaymentAttemptStatusEnum.SUCCESS,
      };
      mockPaymentAttemptRepo.findByMerchantReference.mockResolvedValue(firstAttempt);

      const replayedPayload = {
        obj: {
          id: 'TXN_FIRST_CAPTURE', // Identical transaction ID
          success: true,
          amount_cents: 30000,
          currency: 'EGP',
          integration_id: 510001,
          order: { id: 880001, merchant_order_id: `MO-${orderNumber}-att_first` },
        },
      };

      const res = await (controller as any).processSuccessfulPayment(
        'TXN_FIRST_CAPTURE',
        orderNumber,
        replayedPayload,
        { receiptId: new Types.ObjectId(), fencingToken: 1, leaseOwnerToken: 'token1' },
      );

      // Must acknowledge cleanly without mutating database
      expect(res.success).toBe(true);
      expect(mockMainOrderRepo.updateOne).not.toHaveBeenCalled();
    });

    it('Scenario 10: Second distinct captured transaction triggers DUPLICATE_CAPTURE quarantine and flags for refund', async () => {
      mockPaymentRepo.getOne.mockResolvedValue(alreadyCapturedPayment);
      mockMainOrderRepo.getOne.mockResolvedValue(capturedMainOrder);
      mockPaymentAttemptRepo.findByMerchantReference.mockResolvedValue(secondAttempt);

      const secondCapturePayload = {
        obj: {
          id: 'TXN_SECOND_CAPTURE_992', // Second distinct capture!
          success: true,
          amount_cents: 30000,
          currency: 'EGP',
          order: { id: 880002, merchant_order_id: `MO-${orderNumber}-att_second_attempt` },
        },
      };

      const res = await (controller as any).processSuccessfulPayment(
        'TXN_SECOND_CAPTURE_992',
        orderNumber,
        secondCapturePayload,
        { receiptId: new Types.ObjectId(), fencingToken: 1, leaseOwnerToken: 'token2' },
      );

      expect(res.success).toBe(false);
      expect(res.duplicateCapture).toBe(true);
      expect(res.mismatchType).toBe('DUPLICATE_FULFILLMENT');
      expect(res.status).toBe('DUPLICATE_CAPTURE_REQUIRES_REFUND');

      // 1. Separate recording of second provider transaction on payment attempt
      expect(mockPaymentAttemptRepo.updateOne).toHaveBeenCalledWith(
        { _id: secondAttempt._id },
        expect.objectContaining({
          $set: expect.objectContaining({
            status: PaymentAttemptStatusEnum.CONFLICT,
            providerTransactionId: 'TXN_SECOND_CAPTURE_992',
            errorMessage: expect.stringContaining('DUPLICATE_CAPTURE_REQUIRES_REFUND'),
          }),
        }),
      );

      // 2. Preserves second transaction evidence in payment duplicateCaptures list
      expect(mockPaymentRepo.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({ _id: alreadyCapturedPayment._id }),
        expect.objectContaining({
          $push: expect.objectContaining({
            duplicateCaptures: expect.objectContaining({
              providerTransactionId: 'TXN_SECOND_CAPTURE_992',
              amountCents: 30000,
              refundStatus: 'REQUIRES_REFUND',
            }),
          }),
        }),
      );

      // 3. Enqueues outbox event for automated / manual refund review
      expect(mockOutboxService.enqueue).toHaveBeenCalledWith(
        'payment.duplicate_capture_detected',
        paymentId.toString(),
        expect.objectContaining({
          duplicateTransactionId: 'TXN_SECOND_CAPTURE_992',
          originalTransactionId: 'TXN_FIRST_CAPTURE',
          amountCents: 30000,
        }),
      );

      // 4. Zero duplicate fulfillment - MainOrder status is NOT touched
      expect(mockMainOrderRepo.updateOne).not.toHaveBeenCalled();
      expect(mockEntityOrderRepo.updateMany).not.toHaveBeenCalled();
    });
  });
});
