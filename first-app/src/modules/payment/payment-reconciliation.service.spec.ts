import { Types } from 'mongoose';
import { ConflictException } from '@nestjs/common';
import { PaymentReconciliationService } from './payment-reconciliation.service';
import { PaymentAttemptStatusEnum } from '../../models/payment/payment-attempt.schema';
import { PaymentStatusEnum } from '../../common/enums/payment-status.enum';
import { MainOrderStatusEnum } from '../../common/enums/main-order-status.enum';
import { EntityOrderStatusEnum } from '../../common/enums/entity-order-status.enum';
import { StockReservationStatusEnum } from '../../models/inventory/stock-reservation.schema';

describe('PaymentReconciliationService (F-07 Two-Phase Gateway Reconciliation)', () => {
  let service: PaymentReconciliationService;

  let mockConnection: any;
  let mockPaymentAttemptRepo: any;
  let mockPaymentRepo: any;
  let mockMainOrderRepo: any;
  let mockEntityOrderRepo: any;
  let mockStockReservationRepo: any;
  let mockInventoryRepo: any;
  let mockPaymentOutboxService: any;
  let mockPaymobProvider: any;

  const mockOrderId = new Types.ObjectId('650000000000000000000010');
  const mockPaymentId = new Types.ObjectId('650000000000000000000020');
  const mockAttemptId = 'att_timeout_test_001';

  beforeEach(() => {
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

    mockPaymentAttemptRepo = {
      findUnresolvedTimeoutAttempts: jest.fn(),
      claimAttemptForReconciliation: jest.fn(),
      updateOne: jest.fn().mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
    };

    mockPaymentRepo = {
      getOne: jest.fn(),
      updateOne: jest.fn().mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
    };

    mockMainOrderRepo = {
      getOne: jest.fn(),
      updateOne: jest.fn().mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
    };

    mockEntityOrderRepo = {
      getAll: jest.fn(),
      updateOne: jest.fn().mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
    };

    mockStockReservationRepo = {
      findActiveByOrderId: jest.fn(),
      commitReservationAtomic: jest.fn().mockResolvedValue(true),
    };

    mockInventoryRepo = {
      commitStockAtomic: jest.fn().mockResolvedValue(true),
    };

    mockPaymentOutboxService = {
      enqueue: jest.fn().mockResolvedValue({ id: 'outbox-evt-1' }),
    };

    mockPaymobProvider = {
      getTransaction: jest.fn(),
      inquireOrderTransactions: jest.fn(),
    };

    service = new PaymentReconciliationService(
      mockConnection,
      mockPaymentAttemptRepo,
      mockPaymentRepo,
      mockMainOrderRepo,
      mockEntityOrderRepo,
      mockStockReservationRepo,
      mockInventoryRepo,
      mockPaymentOutboxService,
      mockPaymobProvider,
      { get: jest.fn((key: string) => key.includes('Wallet') ? undefined : '77') } as any,
    );
  });

  describe('1. Reconcile Successful Gateway Resolution for Active Order', () => {
    it('MUST commit reservations and stock atomically, transition payment to CAPTURED, order to PAID, and emit outbox event', async () => {
      const claimedAttempt = {
        _id: new Types.ObjectId(),
        attemptId: mockAttemptId,
        orderId: mockOrderId,
        paymentId: mockPaymentId,
        providerOrderId: '987654',
        providerTransactionId: '11223344',
        amountCents: 15000,
        currency: 'EGP',
        merchantOrderReference: 'MO-ORD-TIMEOUT-001-att_timeout_test_001',
        status: PaymentAttemptStatusEnum.PENDING,
        providerMetadata: {
          gatewayTimeout: true,
          reconciliationAttempts: 1,
        },
      };

      mockPaymentAttemptRepo.claimAttemptForReconciliation.mockResolvedValue(claimedAttempt);

      // Remote Paymob inquiry returns SUCCESS
      mockPaymobProvider.getTransaction.mockResolvedValue({
        id: 11223344,
        success: true,
        is_voided: false,
        is_refunded: false,
        pending: false,
        amount_cents: 15000,
        currency: 'EGP',
        integration_id: 77,
        order: { id: 987654, merchant_order_id: 'MO-ORD-TIMEOUT-001-att_timeout_test_001' },
      });

      const mainOrder = {
        _id: mockOrderId,
        orderNumber: 'ORD-TIMEOUT-001',
        totalAmount: 150,
        status: MainOrderStatusEnum.PENDING_PAYMENT,
      };
      mockMainOrderRepo.getOne.mockResolvedValue(mainOrder);

      const payment = {
        _id: mockPaymentId,
        mainOrderId: mockOrderId,
        status: PaymentStatusEnum.PENDING,
        currency: 'EGP',
      };
      mockPaymentRepo.getOne.mockResolvedValue(payment);

      const entityOrder = {
        _id: new Types.ObjectId(),
        mainOrderId: mockOrderId,
        items: [{ sku: 'SKU-REC-1', quantity: 2 }],
      };
      mockEntityOrderRepo.getAll.mockResolvedValue([entityOrder]);

      mockStockReservationRepo.findActiveByOrderId.mockResolvedValue([
        { sku: 'SKU-REC-1', quantity: 2, status: StockReservationStatusEnum.RESERVED },
      ]);

      const result = await service.reconcileAttempt(claimedAttempt, 'worker-1');

      expect(result.success).toBe(true);
      expect(result.status).toBe('CAPTURED_AND_PAID');

      // Verify dual-key stock commit
      expect(mockStockReservationRepo.commitReservationAtomic).toHaveBeenCalledWith(
        mockOrderId,
        'SKU-REC-1',
        expect.anything(),
      );
      expect(mockInventoryRepo.commitStockAtomic).toHaveBeenCalledWith(
        'SKU-REC-1',
        2,
        expect.anything(),
      );

      // Verify Payment marked CAPTURED
      expect(mockPaymentRepo.updateOne).toHaveBeenCalledWith(
        { _id: mockPaymentId, status: { $ne: PaymentStatusEnum.CAPTURED } },
        expect.objectContaining({
          status: PaymentStatusEnum.CAPTURED,
          transactionId: '11223344',
        }),
        expect.anything(),
      );

      // Verify MainOrder marked PAID
      expect(mockMainOrderRepo.updateOne).toHaveBeenCalledWith(
        { _id: mockOrderId, status: MainOrderStatusEnum.PENDING_PAYMENT },
        expect.objectContaining({
          status: MainOrderStatusEnum.PAID,
          paymentStatus: PaymentStatusEnum.CAPTURED,
        }),
        expect.anything(),
      );

      // Verify EntityOrder confirmed
      expect(mockEntityOrderRepo.updateOne).toHaveBeenCalledWith(
        { _id: entityOrder._id },
        { status: EntityOrderStatusEnum.CONFIRMED },
        expect.anything(),
      );

      // Verify outbox event emitted
      expect(mockPaymentOutboxService.enqueue).toHaveBeenCalledWith(
        'payment.captured',
        mockPaymentId.toString(),
        expect.objectContaining({
          transactionId: '11223344',
          orderNumber: 'ORD-TIMEOUT-001',
        }),
        expect.anything(),
      );
    });
  });

  describe('2. Late Capture on CANCELLED Order Policy', () => {
    it('MUST quarantine late payment to REQUIRES_MANUAL_REVIEW, enqueue refund outbox event, and NOT re-reserve inventory', async () => {
      const claimedAttempt = {
        _id: new Types.ObjectId(),
        attemptId: mockAttemptId,
        orderId: mockOrderId,
        paymentId: mockPaymentId,
        providerTransactionId: '99887766',
        amountCents: 20000,
        currency: 'EGP',
        providerOrderId: '987655',
        merchantOrderReference: 'MO-ORD-CANCELLED-002-att_timeout_test_001',
        status: PaymentAttemptStatusEnum.PENDING,
        providerMetadata: { gatewayTimeout: true, reconciliationAttempts: 1 },
      };

      mockPaymentAttemptRepo.claimAttemptForReconciliation.mockResolvedValue(claimedAttempt);

      // Gateway returns SUCCESS
      mockPaymobProvider.getTransaction.mockResolvedValue({
        id: 99887766,
        success: true,
        is_voided: false,
        is_refunded: false,
        pending: false,
        amount_cents: 20000,
        currency: 'EGP',
        integration_id: 77,
        order: { id: 987655, merchant_order_id: 'MO-ORD-CANCELLED-002-att_timeout_test_001' },
      });

      // MainOrder was already CANCELLED!
      const mainOrder = {
        _id: mockOrderId,
        orderNumber: 'ORD-CANCELLED-002',
        totalAmount: 200,
        status: MainOrderStatusEnum.CANCELLED,
      };
      mockMainOrderRepo.getOne.mockResolvedValue(mainOrder);

      const payment = {
        _id: mockPaymentId,
        mainOrderId: mockOrderId,
        status: PaymentStatusEnum.PENDING,
        currency: 'EGP',
      };
      mockPaymentRepo.getOne.mockResolvedValue(payment);

      const result = await service.reconcileAttempt(claimedAttempt, 'worker-1');

      expect(result.success).toBe(true);
      expect(result.status).toBe('LATE_CAPTURE_QUARANTINED');

      // Payment must be quarantined in REQUIRES_MANUAL_REVIEW
      expect(mockPaymentRepo.updateOne).toHaveBeenCalledWith(
        { _id: mockPaymentId },
        expect.objectContaining({
          status: PaymentStatusEnum.REQUIRES_MANUAL_REVIEW,
          transactionId: '99887766',
        }),
        expect.anything(),
      );

      // PaymentAttempt marked SUCCESS with lateCapture flag
      expect(mockPaymentAttemptRepo.updateOne).toHaveBeenCalledWith(
        { _id: claimedAttempt._id },
        expect.objectContaining({
          $set: expect.objectContaining({
            status: PaymentAttemptStatusEnum.SUCCESS,
            'providerMetadata.lateCaptureAfterCancellation': true,
          }),
        }),
        expect.anything(),
      );

      // Refund outbox event enqueued
      expect(mockPaymentOutboxService.enqueue).toHaveBeenCalledWith(
        'payment.late_capture_cancelled_order',
        mockPaymentId.toString(),
        expect.objectContaining({
          transactionId: '99887766',
          orderNumber: 'ORD-CANCELLED-002',
        }),
        expect.anything(),
      );

      // INVENTORY MUST NEVER BE TOUCHED FOR CANCELLED ORDER!
      expect(mockStockReservationRepo.commitReservationAtomic).not.toHaveBeenCalled();
      expect(mockInventoryRepo.commitStockAtomic).not.toHaveBeenCalled();
      expect(mockMainOrderRepo.updateOne).not.toHaveBeenCalled();
    });
  });

  describe('3. Reconcile Gateway Transaction Failure', () => {
    it('MUST mark PaymentAttempt and Payment as FAILED when provider inquiry returns failure', async () => {
      const claimedAttempt = {
        _id: new Types.ObjectId(),
        attemptId: mockAttemptId,
        orderId: mockOrderId,
        paymentId: mockPaymentId,
        providerTransactionId: '55443322',
        amountCents: 10000,
        status: PaymentAttemptStatusEnum.PENDING,
        providerMetadata: { gatewayTimeout: true, reconciliationAttempts: 1 },
      };

      mockPaymentAttemptRepo.claimAttemptForReconciliation.mockResolvedValue(claimedAttempt);

      // Provider says transaction failed
      mockPaymobProvider.getTransaction.mockResolvedValue({
        id: 55443322,
        success: false,
        txn_response_code: 'DECLINED_INSUFFICIENT_FUNDS',
      });

      const result = await service.reconcileAttempt(claimedAttempt, 'worker-1');

      expect(result.success).toBe(true);
      expect(result.status).toBe('RESOLVED_FAILED');

      expect(mockPaymentAttemptRepo.updateOne).toHaveBeenCalledWith(
        { _id: claimedAttempt._id },
        expect.objectContaining({
          $set: expect.objectContaining({
            status: PaymentAttemptStatusEnum.FAILED,
          }),
        }),
      );

      expect(mockPaymentRepo.updateOne).toHaveBeenCalledWith(
        { _id: mockPaymentId, status: PaymentStatusEnum.PENDING },
        expect.objectContaining({
          status: PaymentStatusEnum.FAILED,
        }),
      );
    });
  });

  describe('4. Distributed Bounded Lease & Concurrency Protection', () => {
    it('MUST return CLAIM_SKIPPED when another worker currently holds an active lease', async () => {
      // Claim fails because lease is active on another worker
      mockPaymentAttemptRepo.claimAttemptForReconciliation.mockResolvedValue(null);

      const result = await service.reconcileAttempt(
        { attemptId: 'att_locked_by_other' },
        'worker-2',
      );

      expect(result.success).toBe(false);
      expect(result.status).toBe('CLAIM_SKIPPED');
      expect(mockPaymobProvider.getTransaction).not.toHaveBeenCalled();
    });
  });

  describe('5. Retry Budget Exhaustion', () => {
    it('MUST transition attempt to CONFLICT with requiresManualReview when remote status remains inconclusive after 5 attempts', async () => {
      const claimedAttempt = {
        _id: new Types.ObjectId(),
        attemptId: mockAttemptId,
        orderId: mockOrderId,
        paymentId: mockPaymentId,
        providerTransactionId: '11111111',
        amountCents: 10000,
        status: PaymentAttemptStatusEnum.PENDING,
        providerMetadata: {
          gatewayTimeout: true,
          reconciliationAttempts: 5, // Exhausted!
        },
      };

      mockPaymentAttemptRepo.claimAttemptForReconciliation.mockResolvedValue(claimedAttempt);
      // Remote returns null/empty
      mockPaymobProvider.getTransaction.mockResolvedValue(null);

      const result = await service.reconcileAttempt(claimedAttempt, 'worker-1');

      expect(result.success).toBe(false);
      expect(result.status).toBe('EXHAUSTED');

      expect(mockPaymentAttemptRepo.updateOne).toHaveBeenCalledWith(
        { _id: claimedAttempt._id },
        expect.objectContaining({
          $set: expect.objectContaining({
            status: PaymentAttemptStatusEnum.CONFLICT,
            'providerMetadata.requiresManualReview': true,
          }),
        }),
      );
    });
  });

  describe('6. Reservation Invariant Guard', () => {
    it('MUST throw ConflictException and abort transaction if reservations are missing for an active order', async () => {
      const claimedAttempt = {
        _id: new Types.ObjectId(),
        attemptId: mockAttemptId,
        orderId: mockOrderId,
        paymentId: mockPaymentId,
        providerTransactionId: '77665544',
        providerOrderId: '987656',
        amountCents: 10000,
        currency: 'EGP',
        merchantOrderReference: 'MO-ORD-INV-FAIL-att_timeout_test_001',
        status: PaymentAttemptStatusEnum.PENDING,
        providerMetadata: { gatewayTimeout: true, reconciliationAttempts: 1 },
      };

      mockPaymentAttemptRepo.claimAttemptForReconciliation.mockResolvedValue(claimedAttempt);
      mockPaymobProvider.getTransaction.mockResolvedValue({
        id: 77665544,
        success: true,
        pending: false,
        is_voided: false,
        is_refunded: false,
        amount_cents: 10000,
        currency: 'EGP',
        integration_id: 77,
        order: { id: 987656, merchant_order_id: 'MO-ORD-INV-FAIL-att_timeout_test_001' },
      });

      mockMainOrderRepo.getOne.mockResolvedValue({
        _id: mockOrderId,
        orderNumber: 'ORD-INV-FAIL',
        totalAmount: 100,
        status: MainOrderStatusEnum.PENDING_PAYMENT,
      });

      mockPaymentRepo.getOne.mockResolvedValue({
        _id: mockPaymentId,
        mainOrderId: mockOrderId,
        status: PaymentStatusEnum.PENDING,
        currency: 'EGP',
      });

      mockEntityOrderRepo.getAll.mockResolvedValue([
        { _id: new Types.ObjectId(), items: [{ sku: 'SKU-MISSING', quantity: 1 }] },
      ]);

      // No active reservations!
      mockStockReservationRepo.findActiveByOrderId.mockResolvedValue([]);

      await expect(service.reconcileAttempt(claimedAttempt, 'worker-1')).rejects.toThrow(
        ConflictException,
      );

      expect(mockInventoryRepo.commitStockAtomic).not.toHaveBeenCalled();
      expect(mockPaymentRepo.updateOne).not.toHaveBeenCalled();
    });
  });
});
