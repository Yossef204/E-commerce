import { Test, TestingModule } from '@nestjs/testing';
import { Types } from 'mongoose';
import { DuplicateCaptureRefundService } from './duplicate-capture-refund.service';
import { PaymentRepo } from '../../models/payment/payment.repository';
import { PaymentAttemptRepo } from '../../models/payment/payment-attempt.repository';
import { PaymobPaymentProvider } from '../../shared/payment/providers/paymob.payment-provider';
import { IdempotencyService } from '../../shared/payment/services/idempotency.service';
import { PaymentStatusEnum } from '../../common/enums/payment-status.enum';
import { PaymentAttemptStatusEnum } from '../../models/payment/payment-attempt.schema';

describe('DuplicateCaptureRefundService - Concurrency, Fencing & Fault-Tolerance Suite', () => {
  let service: DuplicateCaptureRefundService;

  const paymentId = new Types.ObjectId();
  const mainOrderId = new Types.ObjectId();
  const originalTxnId = 'TXN_ORIGINAL_SUCCESS_111';
  const duplicateTxnId = 'TXN_DUPLICATE_CAPTURE_222';

  let currentPaymentState: any;

  const mockAttempt = {
    _id: new Types.ObjectId(),
    paymentId,
    orderId: mainOrderId,
    provider: 'PAYMOB',
    providerTransactionId: duplicateTxnId,
    status: PaymentAttemptStatusEnum.CONFLICT,
    providerMetadata: {},
  };

  const mockPaymentModel = {
    updateOne: jest.fn(),
    findOneAndUpdate: jest.fn(),
  };

  const mockPaymentRepo = {
    getOne: jest.fn(),
    updateOne: jest.fn(),
    getAll: jest.fn(),
    model: mockPaymentModel,
  };

  const mockPaymentAttemptRepo = {
    findByProviderTransactionId: jest.fn(),
    updateOne: jest.fn(),
  };

  const mockPaymobProvider = {
    refundPayment: jest.fn(),
    getTransaction: jest.fn(),
  };

  const mockIdempotencyService = {
    acquireLock: jest.fn(),
    releaseLock: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    currentPaymentState = {
      _id: paymentId,
      mainOrderId,
      amount: 350.0,
      currency: 'EGP',
      status: PaymentStatusEnum.CAPTURED,
      providerTransactionId: originalTxnId,
      transactionId: originalTxnId,
      duplicateCaptures: [
        {
          providerTransactionId: duplicateTxnId,
          amountCents: 35000,
          currency: 'EGP',
          capturedAt: new Date(),
          refundStatus: 'REQUIRES_REFUND',
          refundAttempts: 0,
          refundFencingToken: 0,
          claimOwner: null,
          claimExpiresAt: null,
          refundHistory: [],
        },
      ],
    };

    mockPaymentRepo.getOne.mockImplementation(() =>
      Promise.resolve(JSON.parse(JSON.stringify(currentPaymentState))),
    );

    mockPaymentModel.updateOne.mockImplementation((filter: any, update: any) => {
      // Simulate MongoDB update in memory
      const dc = currentPaymentState.duplicateCaptures.find(
        (d: any) => d.providerTransactionId === duplicateTxnId,
      );
      if (!dc) return Promise.resolve({ matchedCount: 0, modifiedCount: 0 });

      const elemMatch = filter.duplicateCaptures?.$elemMatch;
      if (elemMatch?.refundFencingToken !== undefined && dc.refundFencingToken !== elemMatch.refundFencingToken) {
        return Promise.resolve({ matchedCount: 0, modifiedCount: 0 });
      }

      if (update.$set) {
        for (const [key, val] of Object.entries(update.$set)) {
          if (key.startsWith('duplicateCaptures.$.')) {
            const prop = key.replace('duplicateCaptures.$.', '');
            dc[prop] = val;
          }
        }
      }
      return Promise.resolve({ matchedCount: 1, modifiedCount: 1 });
    });

    mockPaymentModel.findOneAndUpdate.mockImplementation(
      (filter: any, update: any, options: any) => {
        const dc = currentPaymentState.duplicateCaptures.find(
          (d: any) => d.providerTransactionId === duplicateTxnId,
        );

        if (!dc) return Promise.resolve(null);
        if (dc.refundStatus === 'REFUNDED') return Promise.resolve(null);

        const now = new Date();
        const elemMatch = filter.duplicateCaptures?.$elemMatch || {};

        // Branch 1: Atomic Transition to DISPATCHING
        if (elemMatch.refundStatus === 'CLAIMED') {
          const isOwner = dc.claimOwner === elemMatch.claimOwner;
          const isFencingMatch = dc.refundFencingToken === elemMatch.refundFencingToken;
          const isStatusClaimed = dc.refundStatus === 'CLAIMED';
          const isNotExpired = dc.claimExpiresAt && new Date(dc.claimExpiresAt).getTime() > now.getTime();

          if (!isOwner || !isFencingMatch || !isStatusClaimed || !isNotExpired) {
            return Promise.resolve(null);
          }

          if (update.$set) {
            for (const [key, val] of Object.entries(update.$set)) {
              if (key.startsWith('duplicateCaptures.$.')) {
                const prop = key.replace('duplicateCaptures.$.', '');
                dc[prop] = val;
              }
            }
          }
          return Promise.resolve(JSON.parse(JSON.stringify(currentPaymentState)));
        }

        // Branch 2: Atomic Initial Claim to CLAIMED
        const allowedStatuses = elemMatch.refundStatus?.$in || [
          'REQUIRES_REFUND',
          'REFUND_PENDING',
          'REFUND_FAILED',
          'CLAIMED',
        ];
        if (!allowedStatuses.includes(dc.refundStatus)) {
          return Promise.resolve(null);
        }

        const isClaimable =
          dc.claimOwner === null ||
          dc.claimExpiresAt === null ||
          new Date(dc.claimExpiresAt).getTime() < now.getTime() ||
          dc.claimOwner === update.$set?.['duplicateCaptures.$.claimOwner'];

        if (!isClaimable) {
          return Promise.resolve(null);
        }

        // Apply update
        if (update.$set) {
          for (const [key, val] of Object.entries(update.$set)) {
            if (key.startsWith('duplicateCaptures.$.')) {
              const prop = key.replace('duplicateCaptures.$.', '');
              dc[prop] = val;
            }
          }
        }
        if (update.$inc) {
          for (const [key, val] of Object.entries(update.$inc)) {
            if (key.startsWith('duplicateCaptures.$.')) {
              const prop = key.replace('duplicateCaptures.$.', '');
              dc[prop] = (dc[prop] || 0) + Number(val);
            }
          }
        }

        return Promise.resolve(JSON.parse(JSON.stringify(currentPaymentState)));
      },
    );

    mockIdempotencyService.acquireLock.mockResolvedValue({
      acquired: true,
      ownerToken: 'test-token',
    });
    mockIdempotencyService.releaseLock.mockResolvedValue(true);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        DuplicateCaptureRefundService,
        { provide: PaymentRepo, useValue: mockPaymentRepo },
        { provide: PaymentAttemptRepo, useValue: mockPaymentAttemptRepo },
        { provide: PaymobPaymentProvider, useValue: mockPaymobProvider },
        { provide: IdempotencyService, useValue: mockIdempotencyService },
      ],
    }).compile();

    service = module.get<DuplicateCaptureRefundService>(DuplicateCaptureRefundService);
  });

  describe('1. Safety Assertions & Integrity', () => {
    it('Scenario 1: Strictly blocks refund if duplicateTransactionId matches originalTransactionId', async () => {
      const res = await service.executeRefundForDuplicate({
        paymentId: paymentId.toString(),
        duplicateTransactionId: originalTxnId,
        originalTransactionId: originalTxnId,
        amountCents: 35000,
      });

      expect(res.success).toBe(false);
      expect(res.status).toBe('INVALID_REQUEST');
      expect(res.errorMessage).toContain('duplicateTransactionId cannot equal originalTransactionId');
      expect(mockPaymobProvider.refundPayment).not.toHaveBeenCalled();
    });

    it('Scenario 2: Returns error if payment record is missing', async () => {
      mockPaymentRepo.getOne.mockResolvedValue(null);

      const res = await service.executeRefundForDuplicate({
        paymentId: new Types.ObjectId().toString(),
        duplicateTransactionId: duplicateTxnId,
        originalTransactionId: originalTxnId,
        amountCents: 35000,
      });

      expect(res.success).toBe(false);
      expect(res.status).toBe('INVALID_REQUEST');
      expect(mockPaymobProvider.refundPayment).not.toHaveBeenCalled();
    });
  });

  describe('2. Concurrency Control: Two Simultaneous Workers', () => {
    it('Scenario 3: Only one worker can claim and dispatch the refund; second worker is blocked', async () => {
      mockPaymobProvider.getTransaction.mockResolvedValue({ is_refunded: false });
      mockPaymobProvider.refundPayment.mockResolvedValue({
        success: true,
        refundId: 'PM_REF_CONCURRENT_1',
      });

      // Worker 1 and Worker 2 start processing simultaneously
      const worker1Promise = service.executeRefundForDuplicate({
        paymentId: paymentId.toString(),
        duplicateTransactionId: duplicateTxnId,
        originalTransactionId: originalTxnId,
        amountCents: 35000,
        workerToken: 'worker_alpha',
        leaseDurationMs: 60000,
      });

      const worker2Promise = service.executeRefundForDuplicate({
        paymentId: paymentId.toString(),
        duplicateTransactionId: duplicateTxnId,
        originalTransactionId: originalTxnId,
        amountCents: 35000,
        workerToken: 'worker_beta',
        leaseDurationMs: 60000,
      });

      const [res1, res2] = await Promise.all([worker1Promise, worker2Promise]);

      // Exactly ONE worker succeeds in dispatching
      const succeeded = [res1, res2].filter((r) => r.success);
      const blocked = [res1, res2].filter((r) => !r.success);

      expect(succeeded.length).toBe(1);
      expect(blocked.length).toBe(1);

      expect(succeeded[0].status).toBe('REFUNDED');
      expect(blocked[0].status).toBe('CLAIM_LOCKED');
      expect(blocked[0].errorMessage).toContain('currently claimed by active worker');

      // Paymob refund endpoint is invoked EXACTLY ONCE
      expect(mockPaymobProvider.refundPayment).toHaveBeenCalledTimes(1);
      expect(mockPaymobProvider.refundPayment).toHaveBeenCalledWith({
        transactionId: duplicateTxnId,
        amount: 350.0,
      });
    });

    it('Scenario 4: Idempotently skips already refunded transaction without re-invoking provider', async () => {
      currentPaymentState.duplicateCaptures[0].refundStatus = 'REFUNDED';
      currentPaymentState.duplicateCaptures[0].providerRefundId = 'PM_REF_EXISTING_123';

      const res = await service.executeRefundForDuplicate({
        paymentId: paymentId.toString(),
        duplicateTransactionId: duplicateTxnId,
        originalTransactionId: originalTxnId,
        amountCents: 35000,
        workerToken: 'worker_gamma',
      });

      expect(res.success).toBe(true);
      expect(res.status).toBe('ALREADY_REFUNDED');
      expect(res.providerRefundId).toBe('PM_REF_EXISTING_123');
      expect(mockPaymobProvider.refundPayment).not.toHaveBeenCalled();
    });
  });

  describe('3. Fault Tolerance & Crash Recovery Scenarios', () => {
    it('Scenario 5: Worker crashes after claim but before dispatch -> Lease expires -> Second worker takes over', async () => {
      // Step A: Simulate Worker 1 acquired claim in DB with an expired lease (Worker 1 crashed before calling Paymob)
      currentPaymentState.duplicateCaptures[0].claimOwner = 'worker_crashed_1';
      currentPaymentState.duplicateCaptures[0].claimExpiresAt = new Date(Date.now() - 5000); // Expired 5 seconds ago
      currentPaymentState.duplicateCaptures[0].refundFencingToken = 1;
      currentPaymentState.duplicateCaptures[0].refundStatus = 'CLAIMED';
      currentPaymentState.duplicateCaptures[0].refundAttempts = 1;

      // Step B: Worker 2 takes over the expired lease
      mockPaymobProvider.getTransaction.mockResolvedValue({ is_refunded: false });
      mockPaymobProvider.refundPayment.mockResolvedValue({
        success: true,
        refundId: 'PM_REF_TAKEOVER_2',
      });

      const resWorker2 = await service.executeRefundForDuplicate({
        paymentId: paymentId.toString(),
        duplicateTransactionId: duplicateTxnId,
        originalTransactionId: originalTxnId,
        amountCents: 35000,
        workerToken: 'worker_takeover_2',
        leaseDurationMs: 60000,
      });

      expect(resWorker2.success).toBe(true);
      expect(resWorker2.status).toBe('REFUNDED');
      expect(resWorker2.providerRefundId).toBe('PM_REF_TAKEOVER_2');
      // Fencing token should have incremented twice (once for crashed worker 1, once for worker 2)
      expect(resWorker2.fencingToken).toBe(2);
      expect(mockPaymobProvider.refundPayment).toHaveBeenCalledTimes(1);
    });

    it('Scenario 6: Worker crashes after Paymob processes refund but before local DB persistence -> Second worker reconciles with 0 refund calls', async () => {
      // Worker 1 called Paymob successfully, but crashed before updating local DB
      // Remote Paymob status inquiry reports transaction is already refunded!
      mockPaymobProvider.getTransaction.mockResolvedValue({
        id: 222,
        is_refunded: true,
        refunded_amount_cents: 35000,
        data: { refund_id: 'PM_RECONCILED_POST_CRASH_999' },
      });

      const resRecovery = await service.executeRefundForDuplicate({
        paymentId: paymentId.toString(),
        duplicateTransactionId: duplicateTxnId,
        originalTransactionId: originalTxnId,
        amountCents: 35000,
        workerToken: 'worker_recovery',
      });

      expect(resRecovery.success).toBe(true);
      expect(resRecovery.status).toBe('ALREADY_REFUNDED');
      expect(resRecovery.providerRefundId).toBe('PM_RECONCILED_POST_CRASH_999');

      // Crucial: ZERO duplicate refund calls dispatched to Paymob!
      expect(mockPaymobProvider.refundPayment).not.toHaveBeenCalled();
    });

    it('Scenario 7: Stale worker attempts to dispatch after takeover -> Lease expired before dispatch rejected', async () => {
      // Simulate worker starting with 5ms lease
      // Worker gets delayed in pre-flight inquiry and lease expires before dispatch
      mockPaymobProvider.getTransaction.mockImplementation(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20)); // Delay > 5ms lease
        return { is_refunded: false };
      });

      const resStale = await service.executeRefundForDuplicate({
        paymentId: paymentId.toString(),
        duplicateTransactionId: duplicateTxnId,
        originalTransactionId: originalTxnId,
        amountCents: 35000,
        workerToken: 'worker_stale',
        leaseDurationMs: 5,
      });

      expect(resStale.success).toBe(false);
      expect(resStale.status).toBe('CLAIM_LOCKED');
      expect(resStale.errorMessage).toContain('Worker lease expired before dispatch');

      // Crucial: Paymob refund was aborted to prevent split-brain double refund!
      expect(mockPaymobProvider.refundPayment).not.toHaveBeenCalled();
    });

    it('Scenario 8: Provider timeout and unknown outcome handling without blind retries', async () => {
      // Paymob refund times out / drops network connection
      mockPaymobProvider.getTransaction.mockResolvedValue({ is_refunded: false });
      mockPaymobProvider.refundPayment.mockRejectedValue(new Error('Gateway timeout (504)'));

      const resTimeout = await service.executeRefundForDuplicate({
        paymentId: paymentId.toString(),
        duplicateTransactionId: duplicateTxnId,
        originalTransactionId: originalTxnId,
        amountCents: 35000,
        workerToken: 'worker_timeout',
      });

      expect(resTimeout.success).toBe(false);
      expect(resTimeout.status).toBe('RECONCILIATION_REQUIRED');
      expect(resTimeout.errorMessage).toContain('Gateway timeout (504)');

      // Asserts that state in database is RECONCILIATION_REQUIRED and not blindly retried
      const updatedDC = currentPaymentState.duplicateCaptures.find(
        (dc: any) => dc.providerTransactionId === duplicateTxnId,
      );
      expect(updatedDC.refundStatus).toBe('RECONCILIATION_REQUIRED');
      expect(updatedDC.claimOwner).toBeNull();
    });
  });

  describe('4. Operational Alerting & Escalation', () => {
    it('Scenario 9: Escalates to MANUAL_REVIEW_REQUIRED after 3 failed attempts', async () => {
      currentPaymentState.duplicateCaptures[0].refundAttempts = 2; // Next will be attempt 3

      mockPaymobProvider.getTransaction.mockResolvedValue({ is_refunded: false });
      mockPaymobProvider.refundPayment.mockResolvedValue({
        success: false,
        errorMessage: 'Card issuer rejected refund',
      });

      const res = await service.executeRefundForDuplicate({
        paymentId: paymentId.toString(),
        duplicateTransactionId: duplicateTxnId,
        originalTransactionId: originalTxnId,
        amountCents: 35000,
        workerToken: 'worker_attempt3',
      });

      expect(res.success).toBe(false);
      expect(res.status).toBe('MANUAL_REVIEW_REQUIRED');
      expect(res.attempts).toBe(3);

      const updatedDC = currentPaymentState.duplicateCaptures.find(
        (dc: any) => dc.providerTransactionId === duplicateTxnId,
      );
      expect(updatedDC.refundStatus).toBe('MANUAL_REVIEW_REQUIRED');
    });
  });
});
