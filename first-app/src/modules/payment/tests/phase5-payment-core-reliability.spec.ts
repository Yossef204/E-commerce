import { ConflictException, ServiceUnavailableException } from '@nestjs/common';
import { Types } from 'mongoose';
import { PaymentService } from '../payment.service';
import { PaymentOutboxService } from '../payment-outbox.service';
import { PaymentReconciliationService } from '../payment-reconciliation.service';
import { DuplicateCaptureRefundService } from '../duplicate-capture-refund.service';
import { EscrowStatusEnum } from '../../../common/enums/escrow-status.enum';
import { OutboxStatusEnum } from '../../../models/payment/payment-outbox.schema';

describe('Phase 5: Payment Core Reliability (PAY-04..PAY-08)', () => {
  describe('PAY-04: releaseEscrow conditional transition & post-commit emit', () => {
    it('rejects stale/concurrent release with ConflictException and does not emit event', async () => {
      const entityOrderId = new Types.ObjectId();
      const entityId = new Types.ObjectId();
      const escrowId = new Types.ObjectId();
      const escrowRepo: any = {
        getOne: jest.fn().mockResolvedValue({
          _id: escrowId,
          entityOrderId,
          sellingEntityId: entityId,
          status: EscrowStatusEnum.HELD,
          netAmount: 200,
        }),
        model: {
          updateOne: jest.fn().mockResolvedValue({ matchedCount: 0, modifiedCount: 0 }),
        },
      };
      const eventEmitter: any = { emit: jest.fn() };
      const merchantEligibilityService: any = { assertEntityEligible: jest.fn().mockResolvedValue(undefined) };

      const svc = new PaymentService(
        {} as any,
        escrowRepo,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        eventEmitter,
        undefined,
        undefined,
        undefined,
        merchantEligibilityService,
      );

      await expect(svc.releaseEscrow({ entityOrderId: entityOrderId.toString() })).rejects.toThrow(
        ConflictException,
      );
      expect(escrowRepo.model.updateOne).toHaveBeenCalledWith(
        { _id: escrowId, status: EscrowStatusEnum.HELD },
        expect.objectContaining({ $set: expect.objectContaining({ status: EscrowStatusEnum.RELEASED }) }),
        undefined,
      );
      expect(eventEmitter.emit).not.toHaveBeenCalled();
    });

    it('fails closed in production when paymentOutboxRepo is missing (legacy EventEmitter fallback unreachable)', async () => {
      const prevNodeEnv = process.env.NODE_ENV;
      process.env.NODE_ENV = 'production';
      try {
        const entityOrderId = new Types.ObjectId();
        const entityId = new Types.ObjectId();
        const escrowId = new Types.ObjectId();
        const escrowRepo: any = {
          getOne: jest.fn().mockResolvedValue({
            _id: escrowId,
            entityOrderId,
            sellingEntityId: entityId,
            status: EscrowStatusEnum.HELD,
            netAmount: 200,
          }),
        };
        const eventEmitter: any = { emit: jest.fn() };
        const merchantEligibilityService: any = {
          assertEntityEligible: jest.fn().mockResolvedValue(undefined),
        };

        const svc = new PaymentService(
          {} as any,
          escrowRepo,
          {} as any,
          {} as any,
          {} as any,
          {} as any,
          {} as any,
          {} as any,
          {} as any,
          {} as any,
          eventEmitter,
          undefined,
          undefined,
          undefined,
          merchantEligibilityService,
          undefined,
        );

        await expect(
          svc.releaseEscrow({ entityOrderId: entityOrderId.toString() }),
        ).rejects.toThrow(ServiceUnavailableException);
        expect(eventEmitter.emit).not.toHaveBeenCalled();
      } finally {
        process.env.NODE_ENV = prevNodeEnv;
      }
    });
  });

  describe('PAY-05: PaymentReconciliationService strict candidate matching', () => {
    it('returns AMBIGUOUS_CANDIDATES when multiple matching provider transactions exist', async () => {
      const attemptId = new Types.ObjectId().toString();
      const paymentAttemptRepo: any = {
        claimAttemptForReconciliation: jest.fn().mockResolvedValue({
          _id: new Types.ObjectId(attemptId),
          providerOrderId: 'PO-1',
          amountCents: 10000,
          currency: 'EGP',
        }),
      };
      const paymobProvider: any = {
        inquireOrderTransactions: jest.fn().mockResolvedValue([
          { id: 1, success: true, is_voided: false, is_refunded: false, amount_cents: 10000, currency: 'EGP' },
          { id: 2, success: true, is_voided: false, is_refunded: false, amount_cents: 10000, currency: 'EGP' },
        ]),
      };

      const sessionMock: any = {
        startTransaction: jest.fn(),
        commitTransaction: jest.fn().mockResolvedValue(undefined),
        abortTransaction: jest.fn().mockResolvedValue(undefined),
        endSession: jest.fn().mockResolvedValue(undefined),
        inTransaction: jest.fn().mockReturnValue(true),
      };
      const connectionMock: any = {
        client: { topology: { description: { type: 'ReplicaSetWithPrimary' } } },
        startSession: jest.fn().mockResolvedValue(sessionMock),
      };
      const svc = new PaymentReconciliationService(
        connectionMock,
        paymentAttemptRepo,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        paymobProvider,
      );

      const res = await svc.reconcileAttempt({ attemptId } as any);
      expect(paymentAttemptRepo.claimAttemptForReconciliation).toHaveBeenCalledWith(
        attemptId,
        expect.any(String),
        expect.any(Number),
      );
      expect(res.success).toBe(false);
      expect(res.status).toBe('INCONCLUSIVE');
      expect(res.reason).toContain('AMBIGUOUS_CANDIDATES');
    });

    it('rejects inquireOrderTransactions candidate when order.merchant_order_id mismatches attempt merchantOrderReference', async () => {
      const attemptId = new Types.ObjectId().toString();
      const paymentAttemptRepo: any = {
        claimAttemptForReconciliation: jest.fn().mockResolvedValue({
          _id: new Types.ObjectId(attemptId),
          providerOrderId: 'PO-1',
          merchantOrderReference: 'MO-EXPECTED',
          amountCents: 10000,
          currency: 'EGP',
        }),
        releaseReconciliationLock: jest.fn().mockResolvedValue(true),
      };
      const paymobProvider: any = {
        inquireOrderTransactions: jest.fn().mockResolvedValue([
          {
            id: 1,
            success: true,
            is_voided: false,
            is_refunded: false,
            amount_cents: 10000,
            currency: 'EGP',
            order: { id: 'PO-1', merchant_order_id: 'MO-OTHER' },
          },
        ]),
      };

      const sessionMock: any = {
        startTransaction: jest.fn(),
        commitTransaction: jest.fn().mockResolvedValue(undefined),
        abortTransaction: jest.fn().mockResolvedValue(undefined),
        endSession: jest.fn().mockResolvedValue(undefined),
        inTransaction: jest.fn().mockReturnValue(true),
      };
      const connectionMock: any = {
        client: { topology: { description: { type: 'ReplicaSetWithPrimary' } } },
        startSession: jest.fn().mockResolvedValue(sessionMock),
      };
      const svc = new PaymentReconciliationService(
        connectionMock,
        paymentAttemptRepo,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        paymobProvider,
      );

      const res = await svc.reconcileAttempt({ attemptId } as any);
      expect(res.success).toBe(false);
      expect(res.status).toBe('INCONCLUSIVE');
      expect(res.reason).toContain('Remote status inconclusive');
    });

    it('reconciles via providerOrderId when providerTransactionId is initially absent on attempt', async () => {
      const attemptId = new Types.ObjectId().toString();
      const orderId = new Types.ObjectId();
      const paymentId = new Types.ObjectId();
      const paymentAttemptRepo: any = {
        claimAttemptForReconciliation: jest.fn().mockResolvedValue({
          _id: new Types.ObjectId(attemptId),
          orderId,
          paymentId,
          providerOrderId: 'PO-200',
          merchantOrderReference: 'MO-200',
          amountCents: 15000,
          currency: 'EGP',
          integrationId: 123,
          providerMetadata: { reconciliationWorkerId: 'worker-1' },
        }),
        updateOne: jest.fn().mockResolvedValue({ _id: new Types.ObjectId(attemptId) }),
      };
      const paymobProvider: any = {
        inquireOrderTransactions: jest.fn().mockResolvedValue([
          {
            id: 9988,
            success: true,
            is_voided: false,
            is_refunded: false,
            amount_cents: 15000,
            currency: 'EGP',
            integration_id: 123,
            order: { id: 'PO-200', merchant_order_id: 'MO-200' },
          },
        ]),
      };
      const configService: any = {
        get: jest.fn((key: string) => (key === 'paymob.integrationIdCard' ? '123' : undefined)),
      };
      const mainOrderRepo: any = {
        getOne: jest.fn().mockResolvedValue({
          _id: orderId,
          orderNumber: 'ORD-200',
          status: 'PENDING_PAYMENT',
          totalAmount: 150,
          currency: 'EGP',
        }),
        updateOne: jest.fn().mockResolvedValue({ _id: orderId }),
      };
      const paymentRepo: any = {
        getOne: jest.fn().mockResolvedValue({
          _id: paymentId,
          mainOrderId: orderId,
          amount: 150,
          currency: 'EGP',
          status: 'PENDING',
        }),
        updateOne: jest.fn().mockResolvedValue({ _id: paymentId }),
      };
      const stockReservationRepo: any = {
        findActiveByOrderId: jest.fn().mockResolvedValue([]),
      };
      const entityOrderRepo: any = {
        getAll: jest.fn().mockResolvedValue([]),
      };
      const paymentOutboxService: any = {
        enqueue: jest.fn().mockResolvedValue(undefined),
      };

      const sessionMock: any = {
        startTransaction: jest.fn(),
        commitTransaction: jest.fn().mockResolvedValue(undefined),
        abortTransaction: jest.fn().mockResolvedValue(undefined),
        endSession: jest.fn().mockResolvedValue(undefined),
        inTransaction: jest.fn().mockReturnValue(true),
      };
      const connectionMock: any = {
        client: { topology: { description: { type: 'ReplicaSetWithPrimary' } } },
        startSession: jest.fn().mockResolvedValue(sessionMock),
      };
      const svc = new PaymentReconciliationService(
        connectionMock,
        paymentAttemptRepo,
        paymentRepo,
        mainOrderRepo,
        entityOrderRepo,
        stockReservationRepo,
        {} as any,
        paymentOutboxService,
        paymobProvider,
        configService,
      );

      const res = await svc.reconcileAttempt({ attemptId } as any);
      expect(res.success).toBe(true);
      expect(res.status).toBe('CAPTURED_AND_PAID');
      expect(res.transactionId).toBe('9988');
    });
  });

  describe('PAY-06: PaymentOutboxService atomic claimNext & fenced finalize', () => {
    it('claims via claimNext and passes workerId & fencingToken to markPublished', async () => {
      const eventId = new Types.ObjectId();
      const outboxRepo: any = {
        claimNext: jest
          .fn()
          .mockResolvedValueOnce({
            _id: eventId,
            eventId: 'evt-1',
            eventType: 'escrow.released',
            payload: { amount: 100 },
            fencingToken: 1,
            retryCount: 0,
            status: OutboxStatusEnum.PROCESSING,
          })
          .mockResolvedValueOnce(null),
        markPublished: jest.fn().mockResolvedValue(true),
        markFailed: jest.fn(),
      };
      const eventEmitter: any = { emitAsync: jest.fn().mockResolvedValue([]) };

      const svc = new PaymentOutboxService(outboxRepo, eventEmitter);
      const res = await svc.dispatchPending(10);

      expect(res).toEqual({ dispatched: 1, failed: 0 });
      expect(eventEmitter.emitAsync).toHaveBeenCalledWith('escrow.released', {
        amount: 100,
        eventId: 'evt-1',
      });
      expect(outboxRepo.claimNext).toHaveBeenCalledTimes(2);
      expect(outboxRepo.markPublished).toHaveBeenCalledWith(
        eventId,
        undefined,
        expect.stringMatching(/^outbox-worker-/),
        1,
      );
    });
  });

  describe('PAY-07 & PAY-08: DuplicateCaptureRefundService inquiry-before-resend & field whitelist', () => {
    it('PAY-07: reconcileUnresolvedRefunds persists REFUNDED and skips external refund when provider confirms already refunded', async () => {
      const paymentId = new Types.ObjectId();
      const paymentRepo: any = {
        getAll: jest.fn().mockResolvedValue([
          {
            _id: paymentId,
            providerTransactionId: 'TX-ORIG',
            duplicateCaptures: [
              {
                providerTransactionId: 'TX-DUP-1',
                amountCents: 5000,
                currency: 'EGP',
                refundStatus: 'RECONCILIATION_REQUIRED',
              },
            ],
          },
        ]),
        model: {
          updateOne: jest.fn().mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
        },
      };
      const paymobProvider: any = {
        getTransaction: jest.fn().mockResolvedValue({ id: 'TX-DUP-1', is_refunded: true, success: true }),
      };

      const svc = new DuplicateCaptureRefundService(
        paymentRepo,
        paymobProvider,
        {} as any,
        {} as any,
      );
      const execSpy = jest.spyOn(svc, 'executeRefundForDuplicate');

      const res = await svc.reconcileUnresolvedRefunds();
      expect(res).toEqual({ checked: 1, reconciled: 1, unresolved: 0 });
      expect(execSpy).not.toHaveBeenCalled();
      expect(paymentRepo.model.updateOne).toHaveBeenCalledWith(
        {
          _id: paymentId,
          'duplicateCaptures.providerTransactionId': 'TX-DUP-1',
          'duplicateCaptures.refundStatus': 'RECONCILIATION_REQUIRED',
        },
        expect.objectContaining({
          $set: expect.objectContaining({ 'duplicateCaptures.$.refundStatus': 'REFUNDED' }),
        }),
      );
    });

    it('PAY-07: reconcileUnresolvedRefunds persists VOIDED when provider confirms is_voided and !is_refunded', async () => {
      const paymentId = new Types.ObjectId();
      const paymentRepo: any = {
        getAll: jest.fn().mockResolvedValue([
          {
            _id: paymentId,
            providerTransactionId: 'TX-ORIG',
            duplicateCaptures: [
              {
                providerTransactionId: 'TX-DUP-VOID',
                amountCents: 5000,
                currency: 'EGP',
                refundStatus: 'RECONCILIATION_REQUIRED',
              },
            ],
          },
        ]),
        model: {
          updateOne: jest.fn().mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
        },
      };
      const paymobProvider: any = {
        getTransaction: jest
          .fn()
          .mockResolvedValue({ id: 'TX-DUP-VOID', is_voided: true, is_refunded: false, success: true }),
      };

      const svc = new DuplicateCaptureRefundService(
        paymentRepo,
        paymobProvider,
        {} as any,
        {} as any,
      );
      const execSpy = jest.spyOn(svc, 'executeRefundForDuplicate');

      const res = await svc.reconcileUnresolvedRefunds();
      expect(res).toEqual({ checked: 1, reconciled: 1, unresolved: 0 });
      expect(execSpy).not.toHaveBeenCalled();
      expect(paymentRepo.model.updateOne).toHaveBeenCalledWith(
        {
          _id: paymentId,
          'duplicateCaptures.providerTransactionId': 'TX-DUP-VOID',
          'duplicateCaptures.refundStatus': 'RECONCILIATION_REQUIRED',
        },
        expect.objectContaining({
          $set: expect.objectContaining({ 'duplicateCaptures.$.refundStatus': 'VOIDED' }),
        }),
      );
    });

    it('PAY-08: getUnresolvedDuplicateCaptures returns only whitelisted fields', async () => {
      const paymentRepo: any = {
        getAll: jest.fn().mockResolvedValue([
          {
            _id: new Types.ObjectId(),
            mainOrderId: new Types.ObjectId(),
            providerTransactionId: 'TX-ORIG',
            duplicateCaptures: [
              {
                providerTransactionId: 'TX-DUP-2',
                amountCents: 5000,
                currency: 'EGP',
                refundStatus: 'REFUND_PENDING',
                capturedAt: new Date(),
                refundAttempts: 1,
                rawProviderResponse: { secret: 'TOP_SECRET', pan: '4111' },
                claimOwner: 'worker-secret-1',
                refundFencingToken: 42,
              },
            ],
          },
        ]),
      };

      const svc = new DuplicateCaptureRefundService(paymentRepo, {} as any, {} as any, {} as any);
      const rows = await svc.getUnresolvedDuplicateCaptures();
      expect(rows).toHaveLength(1);
      const dup = rows[0].unresolvedDuplicates[0];
      expect(Object.keys(dup).sort()).toEqual([
        'amountCents',
        'capturedAt',
        'currency',
        'lastError',
        'providerTransactionId',
        'refundAttempts',
        'refundStatus',
      ]);
    });
  });
});
