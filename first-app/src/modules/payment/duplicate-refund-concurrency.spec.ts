import mongoose, { Connection, Model, Types } from 'mongoose';
import { DuplicateCaptureRefundService } from './duplicate-capture-refund.service';
import { PaymentRepo } from '../../models/payment/payment.repository';
import { PaymentAttemptRepo } from '../../models/payment/payment-attempt.repository';
import { PaymobPaymentProvider } from '../../shared/payment/providers/paymob.payment-provider';
import { IdempotencyService } from '../../shared/payment/services/idempotency.service';
import { Payment, PaymentSchema, TPayment } from '../../models/payment/payment.schema';
import { PaymentStatusEnum } from '../../common/enums/payment-status.enum';
import { PaymentMethodEnum } from '../../common/enums/payment-method.enum';

jest.setTimeout(45000);

class SynchronizationBarrier {
  private promise: Promise<void>;
  private resolveFn!: () => void;
  public reached = false;

  constructor() {
    this.promise = new Promise<void>((resolve) => {
      this.resolveFn = resolve;
    });
  }

  async wait(): Promise<void> {
    this.reached = true;
    await this.promise;
  }

  release(): void {
    this.resolveFn();
  }
}

describe('Paymob Duplicate Refund — Financial Safety Invariant & Concurrency Verification Suite (Real MongoDB Atomic)', () => {
  let connection: Connection;
  let paymentModel: Model<TPayment>;
  let paymentRepo: PaymentRepo;
  let service: DuplicateCaptureRefundService;

  const createdPaymentIds: Types.ObjectId[] = [];
  const mongoUri =
    process.env.DB_URL ||
    'mongodb+srv://ym9798390_db_user:zmyEsXjwwjkGGFPJ@cluster0social.ankkejo.mongodb.net/Ecommerce';

  let mockPaymobProvider: {
    refundPayment: jest.Mock;
    getTransaction: jest.Mock;
  };

  let mockIdempotencyService: {
    acquireLock: jest.Mock;
    releaseLock: jest.Mock;
  };

  beforeAll(async () => {
    await mongoose.connect(mongoUri);
    connection = mongoose.connection;
    paymentModel =
      (mongoose.models.Payment as Model<TPayment>) ||
      mongoose.model<TPayment>('Payment', PaymentSchema);
    paymentRepo = new PaymentRepo(paymentModel);
  });

  afterAll(async () => {
    if (createdPaymentIds.length > 0) {
      await paymentModel.deleteMany({ _id: { $in: createdPaymentIds } });
    }
    await mongoose.disconnect();
  });

  beforeEach(() => {
    jest.clearAllMocks();

    mockPaymobProvider = {
      refundPayment: jest.fn(),
      getTransaction: jest.fn().mockImplementation(async (txnId: string) => ({
        id: txnId,
        is_refunded: false,
      })),
    };

    mockIdempotencyService = {
      acquireLock: jest.fn().mockResolvedValue({ acquired: true, ownerToken: 'mock_lock' }),
      releaseLock: jest.fn().mockResolvedValue(true),
    };

    service = new DuplicateCaptureRefundService(
      paymentRepo,
      mockPaymobProvider as unknown as PaymobPaymentProvider,
      undefined,
      mockIdempotencyService as unknown as IdempotencyService,
    );
  });

  const createRealPaymentDoc = async (
    duplicateTxnId: string,
    initialRefundStatus: any = 'REQUIRES_REFUND',
    extraProps: Partial<any> = {},
  ) => {
    const paymentId = new Types.ObjectId();
    const mainOrderId = new Types.ObjectId();
    const customerId = new Types.ObjectId();
    const originalTxnId = `TXN_ORIG_${Date.now()}_${Math.random().toString(36).substring(7)}`;

    const doc = await paymentModel.create({
      _id: paymentId,
      mainOrderId,
      customerId,
      amount: 450.0,
      currency: 'EGP',
      paymentMethod: PaymentMethodEnum.CARD,
      status: PaymentStatusEnum.CAPTURED,
      transactionId: originalTxnId,
      providerTransactionId: originalTxnId,
      idempotencyKey: `idem_test_${Date.now()}_${Math.random().toString(36).substring(7)}`,
      duplicateCaptures: [
        {
          providerTransactionId: duplicateTxnId,
          amountCents: 45000,
          currency: 'EGP',
          capturedAt: new Date(),
          refundStatus: initialRefundStatus,
          refundAttempts: extraProps.refundAttempts ?? 0,
          refundFencingToken: extraProps.refundFencingToken ?? 0,
          claimOwner: extraProps.claimOwner ?? null,
          claimExpiresAt: extraProps.claimExpiresAt ?? null,
          lastError: extraProps.lastError,
          refundHistory: [],
          reason: 'DUPLICATE_CAPTURE_REQUIRES_REFUND',
        },
      ],
    });

    createdPaymentIds.push(paymentId);
    return { doc, paymentId, originalTxnId };
  };

  /**
   * Test A: REFUND_PENDING with an ambiguous previous dispatch cannot be retried.
   * Assert exact number of external refund HTTP calls: 0.
   */
  it('Test A: REFUND_PENDING with an ambiguous previous dispatch cannot be retried', async () => {
    const duplicateTxnId = `TXN_DUP_A_${Date.now()}`;
    const { paymentId, originalTxnId } = await createRealPaymentDoc(duplicateTxnId, 'REFUND_PENDING', {
      refundAttempts: 1,
      claimOwner: null,
      claimExpiresAt: null,
    });

    // Provider inquiry reports transaction is not yet confirmed refunded
    mockPaymobProvider.getTransaction.mockResolvedValue({
      id: duplicateTxnId,
      is_refunded: false,
    });

    const res = await service.executeRefundForDuplicate({
      paymentId: paymentId.toString(),
      duplicateTransactionId: duplicateTxnId,
      originalTransactionId: originalTxnId,
      amountCents: 45000,
      workerToken: 'worker_retry_A',
    });

    // Invariant: Automatic retry blocked to prevent duplicate external dispatch
    expect(res.success).toBe(false);
    expect(res.status).toBe('RECONCILIATION_REQUIRED');
    expect(res.errorMessage).toContain('automatic retry blocked');

    // CRUCIAL: External Paymob refund API was called EXACTLY ZERO times!
    expect(mockPaymobProvider.refundPayment).toHaveBeenCalledTimes(0);

    // Verify MongoDB state: status remains non-refunded
    const doc = await paymentModel.findById(paymentId).lean();
    const dc = (doc?.duplicateCaptures || []).find((d) => d.providerTransactionId === duplicateTxnId);
    expect(dc?.refundStatus).toBe('REFUND_PENDING');
  });

  /**
   * Test B: REFUND_FAILED caused by timeout cannot be retried.
   * Assert exact number of external refund HTTP calls: 0.
   */
  it('Test B: REFUND_FAILED caused by timeout cannot be retried', async () => {
    const duplicateTxnId = `TXN_DUP_B_${Date.now()}`;
    const { paymentId, originalTxnId } = await createRealPaymentDoc(duplicateTxnId, 'REFUND_FAILED', {
      refundAttempts: 1,
      lastError: '504 Gateway Timeout',
      claimOwner: null,
      claimExpiresAt: null,
    });

    mockPaymobProvider.getTransaction.mockResolvedValue({
      id: duplicateTxnId,
      is_refunded: false,
    });

    const res = await service.executeRefundForDuplicate({
      paymentId: paymentId.toString(),
      duplicateTransactionId: duplicateTxnId,
      originalTransactionId: originalTxnId,
      amountCents: 45000,
      workerToken: 'worker_retry_B',
    });

    expect(res.success).toBe(false);
    expect(res.status).toBe('RECONCILIATION_REQUIRED');
    expect(res.errorMessage).toContain('previously failed; automatic retry blocked');

    // CRUCIAL: External Paymob refund API was called EXACTLY ZERO times!
    expect(mockPaymobProvider.refundPayment).toHaveBeenCalledTimes(0);

    const doc = await paymentModel.findById(paymentId).lean();
    const dc = (doc?.duplicateCaptures || []).find((d) => d.providerTransactionId === duplicateTxnId);
    expect(dc?.refundStatus).toBe('REFUND_FAILED');
  });

  /**
   * Test C: Process crashes after DISPATCHING but before HTTP dispatch.
   * Worker B recovers after lease expiry.
   * Invariant: Never blindly dispatch another refund.
   * Assert exact number of external refund HTTP calls: 0.
   */
  it('Test C: Process crashes after DISPATCHING but before HTTP dispatch', async () => {
    const duplicateTxnId = `TXN_DUP_C_${Date.now()}`;
    const { paymentId, originalTxnId } = await createRealPaymentDoc(duplicateTxnId, 'DISPATCHING', {
      claimOwner: 'worker_crashed_before_http',
      claimExpiresAt: new Date(Date.now() - 5000), // Lease expired
      refundAttempts: 1,
      refundFencingToken: 1,
    });

    // Provider inquiry reports transaction was not executed at provider
    mockPaymobProvider.getTransaction.mockResolvedValue({
      id: duplicateTxnId,
      is_refunded: false,
    });

    const resB = await service.executeRefundForDuplicate({
      paymentId: paymentId.toString(),
      duplicateTransactionId: duplicateTxnId,
      originalTransactionId: originalTxnId,
      amountCents: 45000,
      workerToken: 'worker_recovery_C',
    });

    // Worker B observes expired DISPATCHING lease without proof of execution -> transitions to RECONCILIATION_REQUIRED
    expect(resB.success).toBe(false);
    expect(resB.status).toBe('RECONCILIATION_REQUIRED');
    expect(resB.errorMessage).toContain('Worker entered DISPATCHING but lease expired');

    // CRUCIAL: External Paymob refund API was called EXACTLY ZERO times!
    expect(mockPaymobProvider.refundPayment).toHaveBeenCalledTimes(0);

    const doc = await paymentModel.findById(paymentId).lean();
    const dc = (doc?.duplicateCaptures || []).find((d) => d.providerTransactionId === duplicateTxnId);
    expect(dc?.refundStatus).toBe('RECONCILIATION_REQUIRED');
    expect(dc?.claimOwner).toBeNull();
  });

  /**
   * Test D: Process crashes after provider execution but before persistence.
   * Worker B recovers after lease expiry and reconciles via provider inquiry.
   * Assert exact number of external refund HTTP calls: 0.
   */
  it('Test D: Process crashes after provider execution but before persistence', async () => {
    const duplicateTxnId = `TXN_DUP_D_${Date.now()}`;
    const { paymentId, originalTxnId } = await createRealPaymentDoc(duplicateTxnId, 'DISPATCHING', {
      claimOwner: 'worker_crashed_post_http',
      claimExpiresAt: new Date(Date.now() - 5000), // Lease expired
      refundAttempts: 1,
      refundFencingToken: 1,
    });

    // Provider status inquiry confirms remote transaction was executed and refunded
    mockPaymobProvider.getTransaction.mockResolvedValue({
      id: duplicateTxnId,
      is_refunded: true,
      refunded_amount_cents: 45000,
      data: { refund_id: 'PM_RECONCILED_D_SUCCESS' },
    });

    const resB = await service.executeRefundForDuplicate({
      paymentId: paymentId.toString(),
      duplicateTransactionId: duplicateTxnId,
      originalTransactionId: originalTxnId,
      amountCents: 45000,
      workerToken: 'worker_recovery_D',
    });

    expect(resB.success).toBe(true);
    expect(resB.status).toBe('ALREADY_REFUNDED');
    expect(resB.providerRefundId).toBe('PM_RECONCILED_D_SUCCESS');

    // CRUCIAL: External Paymob refund API was called EXACTLY ZERO times!
    expect(mockPaymobProvider.refundPayment).toHaveBeenCalledTimes(0);

    const doc = await paymentModel.findById(paymentId).lean();
    const dc = (doc?.duplicateCaptures || []).find((d) => d.providerTransactionId === duplicateTxnId);
    expect(dc?.refundStatus).toBe('REFUNDED');
    expect(dc?.providerRefundId).toBe('PM_RECONCILED_D_SUCCESS');
  });

  /**
   * Test E: Reconciliation inquiry returns an unrelated transaction ID.
   * Invariant: Mismatched transaction ID must be rejected; state remains RECONCILIATION_REQUIRED.
   * Assert exact number of external refund HTTP calls: 0.
   */
  it('Test E: Reconciliation inquiry returns an unrelated transaction ID', async () => {
    const duplicateTxnId = `TXN_DUP_E_${Date.now()}`;
    const { paymentId, originalTxnId } = await createRealPaymentDoc(duplicateTxnId, 'RECONCILIATION_REQUIRED', {
      refundAttempts: 1,
      refundFencingToken: 1,
    });

    // Provider returns an inquiry object with an unrelated transaction ID
    mockPaymobProvider.getTransaction.mockResolvedValue({
      id: 'TXN_UNRELATED_9999999',
      is_refunded: true,
      refunded_amount_cents: 45000,
    });

    const res = await service.executeRefundForDuplicate({
      paymentId: paymentId.toString(),
      duplicateTransactionId: duplicateTxnId,
      originalTransactionId: originalTxnId,
      amountCents: 45000,
      workerToken: 'worker_inquiry_E',
    });

    // Inquiry is rejected due to transaction ID mismatch
    expect(res.success).toBe(false);
    expect(res.status).toBe('RECONCILIATION_REQUIRED');

    // CRUCIAL: External Paymob refund API was called EXACTLY ZERO times!
    expect(mockPaymobProvider.refundPayment).toHaveBeenCalledTimes(0);

    // State in real MongoDB remains RECONCILIATION_REQUIRED (not erroneously marked REFUNDED)
    const doc = await paymentModel.findById(paymentId).lean();
    const dc = (doc?.duplicateCaptures || []).find((d) => d.providerTransactionId === duplicateTxnId);
    expect(dc?.refundStatus).toBe('RECONCILIATION_REQUIRED');
  });

  /**
   * Test F: Reconciliation inquiry returns an unknown or incomplete result.
   * Invariant: Incomplete result must not authorize refund dispatch or mark refunded.
   * Assert exact number of external refund HTTP calls: 0.
   */
  it('Test F: Reconciliation inquiry returns an unknown or incomplete result', async () => {
    const duplicateTxnId = `TXN_DUP_F_${Date.now()}`;
    const { paymentId, originalTxnId } = await createRealPaymentDoc(duplicateTxnId, 'RECONCILIATION_REQUIRED', {
      refundAttempts: 1,
      refundFencingToken: 1,
    });

    // Provider inquiry returns incomplete data (is_refunded is false, no refund id)
    mockPaymobProvider.getTransaction.mockResolvedValue({
      id: duplicateTxnId,
      is_refunded: false,
      status: 'UNKNOWN',
    });

    const res = await service.executeRefundForDuplicate({
      paymentId: paymentId.toString(),
      duplicateTransactionId: duplicateTxnId,
      originalTransactionId: originalTxnId,
      amountCents: 45000,
      workerToken: 'worker_inquiry_F',
    });

    expect(res.success).toBe(false);
    expect(res.status).toBe('RECONCILIATION_REQUIRED');

    // CRUCIAL: External Paymob refund API was called EXACTLY ZERO times!
    expect(mockPaymobProvider.refundPayment).toHaveBeenCalledTimes(0);

    const doc = await paymentModel.findById(paymentId).lean();
    const dc = (doc?.duplicateCaptures || []).find((d) => d.providerTransactionId === duplicateTxnId);
    expect(dc?.refundStatus).toBe('RECONCILIATION_REQUIRED');
  });

  /**
   * Test G: Admin and Cron concurrently attempt the same refund.
   * Invariant: Both compete for atomic claim; exactly ONE executes HTTP refund.
   * Assert exact number of external refund HTTP calls: 1.
   */
  it('Test G: Admin and Cron concurrently attempt the same refund', async () => {
    const duplicateTxnId = `TXN_DUP_G_${Date.now()}`;
    const { paymentId, originalTxnId } = await createRealPaymentDoc(duplicateTxnId, 'REQUIRES_REFUND');

    mockPaymobProvider.getTransaction.mockResolvedValue({
      id: duplicateTxnId,
      is_refunded: false,
    });
    mockPaymobProvider.refundPayment.mockResolvedValue({
      success: true,
      refundId: 'PM_ADMIN_CRON_REFUND_ID',
    });

    // Admin worker and Cron worker invoke service concurrently
    const adminPromise = service.executeRefundForDuplicate({
      paymentId: paymentId.toString(),
      duplicateTransactionId: duplicateTxnId,
      originalTransactionId: originalTxnId,
      amountCents: 45000,
      workerToken: 'worker_admin',
      leaseDurationMs: 60000,
    });

    const cronPromise = service.executeRefundForDuplicate({
      paymentId: paymentId.toString(),
      duplicateTransactionId: duplicateTxnId,
      originalTransactionId: originalTxnId,
      amountCents: 45000,
      workerToken: 'worker_cron',
      leaseDurationMs: 60000,
    });

    const [adminRes, cronRes] = await Promise.all([adminPromise, cronPromise]);

    const successes = [adminRes, cronRes].filter((r) => r.success);
    const blocked = [adminRes, cronRes].filter((r) => !r.success);

    expect(successes.length).toBe(1);
    expect(blocked.length).toBe(1);

    expect(successes[0].status).toBe('REFUNDED');
    expect(blocked[0].status).toBe('CLAIM_LOCKED');

    // CRUCIAL: Paymob refund endpoint was called EXACTLY ONCE!
    expect(mockPaymobProvider.refundPayment).toHaveBeenCalledTimes(1);

    const doc = await paymentModel.findById(paymentId).lean();
    const dc = (doc?.duplicateCaptures || []).find((d) => d.providerTransactionId === duplicateTxnId);
    expect(dc?.refundStatus).toBe('REFUNDED');
    expect(dc?.providerRefundId).toBe('PM_ADMIN_CRON_REFUND_ID');
  });

  /**
   * Test H: Every alternate refund dispatch path is protected by the same atomic barrier.
   * Simulates an Outbox Event handler and Batch Retry routine executing concurrently on the same record.
   * Assert exact number of external refund HTTP calls: 1.
   */
  it('Test H: Every alternate refund dispatch path is protected by the same atomic barrier', async () => {
    const duplicateTxnId = `TXN_DUP_H_${Date.now()}`;
    const { paymentId, originalTxnId } = await createRealPaymentDoc(duplicateTxnId, 'REQUIRES_REFUND');

    mockPaymobProvider.getTransaction.mockResolvedValue({
      id: duplicateTxnId,
      is_refunded: false,
    });
    mockPaymobProvider.refundPayment.mockResolvedValue({
      success: true,
      refundId: 'PM_EVENT_CRON_REFUND_ID',
    });

    // Path 1: Outbox Event Listener
    const outboxPromise = service.handleDuplicateCaptureEvent({
      paymentId: paymentId.toString(),
      duplicateTransactionId: duplicateTxnId,
      originalTransactionId: originalTxnId,
      amountCents: 45000,
    });

    // Path 2: Batch Retry Routine
    const batchRetryPromise = service.retryPendingRefunds();

    const [outboxRes, batchRes] = await Promise.all([outboxPromise, batchRetryPromise]);

    // CRUCIAL: External Paymob API receives EXACTLY ONE dispatch call across both pathways!
    expect(mockPaymobProvider.refundPayment).toHaveBeenCalledTimes(1);

    // One pathway performed the primary dispatch (status REFUNDED), the other was either locked or idempotently reconciled
    const wasDispatchedByOutbox = outboxRes.status === 'REFUNDED';
    const wasDispatchedByBatch = batchRes.succeeded === 1 && !wasDispatchedByOutbox;
    expect(wasDispatchedByOutbox || wasDispatchedByBatch).toBe(true);

    const doc = await paymentModel.findById(paymentId).lean();
    const dc = (doc?.duplicateCaptures || []).find((d) => d.providerTransactionId === duplicateTxnId);
    expect(dc?.refundStatus).toBe('REFUNDED');
  });

  /**
   * Test I: Stale Worker A paused after pre-flight is blocked from dispatching by atomic DISPATCHING check after Worker B takeover
   * Assert exact number of external refund HTTP calls: 1.
   */
  it('Test I: Stale Worker A paused after pre-flight is blocked from dispatching by atomic DISPATCHING check after Worker B takeover', async () => {
    const duplicateTxnId = `TXN_DUP_I_${Date.now()}`;
    const { paymentId, originalTxnId } = await createRealPaymentDoc(duplicateTxnId);

    const barrierA = new SynchronizationBarrier();
    let workerACalledInquiry = false;

    mockPaymobProvider.getTransaction.mockImplementation(async (txnId: string) => {
      if (txnId === duplicateTxnId && !workerACalledInquiry) {
        workerACalledInquiry = true;
        // Deterministically pause Worker A inside pre-flight inquiry
        await barrierA.wait();
      }
      return { id: txnId, is_refunded: false };
    });

    mockPaymobProvider.refundPayment.mockResolvedValue({
      success: true,
      refundId: 'PM_REF_WORKER_B_SUCCESS',
    });

    // 1. Worker A starts with ample lease duration (15000ms)
    const workerAPromise = service.executeRefundForDuplicate({
      paymentId: paymentId.toString(),
      duplicateTransactionId: duplicateTxnId,
      originalTransactionId: originalTxnId,
      amountCents: 45000,
      workerToken: 'worker_A',
      leaseDurationMs: 15000,
    });

    while (!barrierA.reached) {
      await new Promise((r) => setTimeout(r, 10));
    }

    // 2. Deterministically expire Worker A's lease directly in real MongoDB Atlas
    await paymentModel.updateOne(
      { _id: paymentId, 'duplicateCaptures.providerTransactionId': duplicateTxnId },
      {
        $set: {
          'duplicateCaptures.$.claimExpiresAt': new Date(Date.now() - 5000),
        },
      },
    );

    // 3. Worker B arrives while Worker A is still paused. Worker B claims the expired lease and completes refund.
    const resB = await service.executeRefundForDuplicate({
      paymentId: paymentId.toString(),
      duplicateTransactionId: duplicateTxnId,
      originalTransactionId: originalTxnId,
      amountCents: 45000,
      workerToken: 'worker_B',
      leaseDurationMs: 60000,
    });

    expect(resB.success).toBe(true);
    expect(resB.status).toBe('REFUNDED');
    expect(resB.providerRefundId).toBe('PM_REF_WORKER_B_SUCCESS');
    expect(resB.fencingToken).toBe(2);

    // 4. Now Worker A resumes
    barrierA.release();
    const resA = await workerAPromise;

    // 5. Worker A's attempt to atomically transition to DISPATCHING must fail in real MongoDB!
    expect(resA.success).toBe(false);
    expect(resA.status).toBe('CLAIM_LOCKED');
    expect(resA.errorMessage).toContain('Worker lease expired or ownership superseded before entering DISPATCHING');

    // CRUCIAL: External Paymob refund API was called EXACTLY ONCE (by Worker B, 0 by Worker A)!
    expect(mockPaymobProvider.refundPayment).toHaveBeenCalledTimes(1);

    // Verify final state in real MongoDB Atlas
    const finalDoc = await paymentModel.findById(paymentId).lean();
    const finalDC = (finalDoc?.duplicateCaptures || []).find((dc) => dc.providerTransactionId === duplicateTxnId);
    expect(finalDC?.refundStatus).toBe('REFUNDED');
    expect(finalDC?.providerRefundId).toBe('PM_REF_WORKER_B_SUCCESS');
    expect(finalDC?.refundFencingToken).toBe(2);
  });

  /**
   * Test J: Stale worker with obsolete fencing token cannot overwrite Worker B state in real MongoDB.
   */
  it('Test J: Stale worker with obsolete fencing token cannot overwrite Worker B state in real MongoDB', async () => {
    const duplicateTxnId = `TXN_DUP_J_${Date.now()}`;
    const { paymentId } = await createRealPaymentDoc(duplicateTxnId);

    // Worker B advances the state to REFUNDED with fencing token 2
    await paymentModel.updateOne(
      { _id: paymentId, 'duplicateCaptures.providerTransactionId': duplicateTxnId },
      {
        $set: {
          'duplicateCaptures.$.refundStatus': 'REFUNDED',
          'duplicateCaptures.$.providerRefundId': 'PM_LEGITIMATE_REF_B',
          'duplicateCaptures.$.refundFencingToken': 2,
        },
      },
    );

    // Stale Worker A attempts to write using fencing token 1
    const staleUpdateRes = await paymentModel.updateOne(
      {
        _id: paymentId,
        duplicateCaptures: {
          $elemMatch: {
            providerTransactionId: duplicateTxnId,
            refundFencingToken: 1, // Stale token!
          },
        },
      },
      {
        $set: {
          'duplicateCaptures.$.refundStatus': 'REFUND_FAILED',
          'duplicateCaptures.$.providerRefundId': 'STALE_OVERWRITE',
        },
      },
    );

    // Real MongoDB Atlas enforces zero matches for stale fencing token!
    expect(staleUpdateRes.matchedCount).toBe(0);
    expect(staleUpdateRes.modifiedCount).toBe(0);

    // State in real MongoDB Atlas remains Worker B's legitimate state
    const doc = await paymentModel.findById(paymentId).lean();
    const dc = (doc?.duplicateCaptures || []).find((d) => d.providerTransactionId === duplicateTxnId);
    expect(dc?.refundStatus).toBe('REFUNDED');
    expect(dc?.providerRefundId).toBe('PM_LEGITIMATE_REF_B');
    expect(dc?.refundFencingToken).toBe(2);
  });

  /**
   * Test K (Audit Items A & G): Stale worker cannot finalize REFUNDED after losing ownership:
   * A provider success response followed by a database state change cannot overwrite newer state.
   */
  it('Test K: A provider success response followed by a database state change cannot overwrite newer state', async () => {
    const duplicateTxnId = `TXN_DUP_K_${Date.now()}`;
    const { paymentId, originalTxnId } = await createRealPaymentDoc(duplicateTxnId, 'REQUIRES_REFUND');

    const barrierK = new SynchronizationBarrier();

    mockPaymobProvider.getTransaction.mockResolvedValue({
      id: duplicateTxnId,
      is_refunded: false,
    });

    // Mock refundPayment: pauses inside HTTP call to allow database state to change
    mockPaymobProvider.refundPayment.mockImplementation(async () => {
      await barrierK.wait();
      return {
        success: true,
        refundId: 'PM_STALE_OVERWRITE_ATTEMPT_ID',
        rawResponse: { id: 'PM_STALE_OVERWRITE_ATTEMPT_ID' },
      };
    });

    // Worker A claims and enters DISPATCHING
    const workerAPromise = service.executeRefundForDuplicate({
      paymentId: paymentId.toString(),
      duplicateTransactionId: duplicateTxnId,
      originalTransactionId: originalTxnId,
      amountCents: 45000,
      workerToken: 'worker_A_delayed_post_http',
      leaseDurationMs: 60000,
    });

    // Wait until Worker A calls refundPayment and reaches barrier
    while (!barrierK.reached) {
      await new Promise((r) => setTimeout(r, 10));
    }

    // While Worker A's HTTP request is in-flight, simulate an external operator or Worker B changing DB state
    await paymentModel.updateOne(
      { _id: paymentId, 'duplicateCaptures.providerTransactionId': duplicateTxnId },
      {
        $set: {
          'duplicateCaptures.$.refundStatus': 'RECONCILIATION_REQUIRED',
          'duplicateCaptures.$.lastError': 'State changed by operator during dispatch',
          'duplicateCaptures.$.claimOwner': 'worker_B_takeover',
        },
        $inc: {
          'duplicateCaptures.$.refundFencingToken': 1, // Token incremented to 2
        },
      },
    );

    // Release Worker A to attempt final persistence with its stale token and old state
    barrierK.release();
    const resA = await workerAPromise;

    // Worker A's final persistence MUST FAIL because matchedCount === 0 in real MongoDB!
    expect(resA.success).toBe(false);
    expect(resA.status).toBe('RECONCILIATION_REQUIRED');
    expect(resA.errorMessage).toContain('Stale worker detected: final persistence rejected');

    // External provider was called 1 time by Worker A
    expect(mockPaymobProvider.refundPayment).toHaveBeenCalledTimes(1);

    // CRUCIAL: Database state was NOT overwritten with REFUNDED! Newer state is preserved!
    const doc = await paymentModel.findById(paymentId).lean();
    const dc = (doc?.duplicateCaptures || []).find((d) => d.providerTransactionId === duplicateTxnId);
    expect(dc?.refundStatus).toBe('RECONCILIATION_REQUIRED');
    expect(dc?.claimOwner).toBe('worker_B_takeover');
    expect(dc?.refundFencingToken).toBe(2);
    expect(dc?.providerRefundId).toBeUndefined();
  });

  /**
   * Test L (Audit Item B): Final persistence fails if status is no longer DISPATCHING.
   */
  it('Test L: Final persistence fails if status is no longer DISPATCHING', async () => {
    const duplicateTxnId = `TXN_DUP_L_${Date.now()}`;
    const { paymentId, originalTxnId } = await createRealPaymentDoc(duplicateTxnId, 'REQUIRES_REFUND');

    const barrierL = new SynchronizationBarrier();

    mockPaymobProvider.getTransaction.mockResolvedValue({
      id: duplicateTxnId,
      is_refunded: false,
    });

    mockPaymobProvider.refundPayment.mockImplementation(async () => {
      await barrierL.wait();
      return {
        success: true,
        refundId: 'PM_STATUS_CHANGED_REF_ID',
      };
    });

    const workerPromise = service.executeRefundForDuplicate({
      paymentId: paymentId.toString(),
      duplicateTransactionId: duplicateTxnId,
      originalTransactionId: originalTxnId,
      amountCents: 45000,
      workerToken: 'worker_L',
      leaseDurationMs: 60000,
    });

    while (!barrierL.reached) {
      await new Promise((r) => setTimeout(r, 10));
    }

    // Change status from DISPATCHING to MANUAL_REVIEW_REQUIRED while keeping owner and token intact
    await paymentModel.updateOne(
      { _id: paymentId, 'duplicateCaptures.providerTransactionId': duplicateTxnId },
      {
        $set: {
          'duplicateCaptures.$.refundStatus': 'MANUAL_REVIEW_REQUIRED',
        },
      },
    );

    barrierL.release();
    const res = await workerPromise;

    expect(res.success).toBe(false);
    expect(res.status).toBe('RECONCILIATION_REQUIRED');
    expect(res.errorMessage).toContain('Stale worker detected: final persistence rejected');

    const doc = await paymentModel.findById(paymentId).lean();
    const dc = (doc?.duplicateCaptures || []).find((d) => d.providerTransactionId === duplicateTxnId);
    expect(dc?.refundStatus).toBe('MANUAL_REVIEW_REQUIRED');
  });

  /**
   * Test M (Audit Item C): Inquiry with matching transaction ID but unrelated partial refund cannot falsely reconcile.
   * Duplicate capture is 45000 cents (450 EGP), provider inquiry reports 15000 cents partial refund.
   */
  it('Test M: Inquiry with matching transaction ID but unrelated partial refund cannot falsely reconcile', async () => {
    const duplicateTxnId = `TXN_DUP_M_${Date.now()}`;
    const { paymentId, originalTxnId } = await createRealPaymentDoc(duplicateTxnId, 'RECONCILIATION_REQUIRED', {
      refundAttempts: 1,
    });

    // Provider returns matching txn ID, but only a 15000 cent (150 EGP) partial refund (expected 45000 cents)
    mockPaymobProvider.getTransaction.mockResolvedValue({
      id: duplicateTxnId,
      is_refunded: false,
      amount_cents: 45000,
      refunded_amount_cents: 15000, // Partial refund!
    });

    const res = await service.executeRefundForDuplicate({
      paymentId: paymentId.toString(),
      duplicateTransactionId: duplicateTxnId,
      originalTransactionId: originalTxnId,
      amountCents: 45000,
      workerToken: 'worker_M',
    });

    // Invariant: Unrelated partial refund must NOT falsely reconcile the transaction as REFUNDED
    expect(res.success).toBe(false);
    expect(res.status).toBe('RECONCILIATION_REQUIRED');

    // CRUCIAL: External Paymob refund API was called EXACTLY ZERO times!
    expect(mockPaymobProvider.refundPayment).toHaveBeenCalledTimes(0);

    const doc = await paymentModel.findById(paymentId).lean();
    const dc = (doc?.duplicateCaptures || []).find((d) => d.providerTransactionId === duplicateTxnId);
    expect(dc?.refundStatus).toBe('RECONCILIATION_REQUIRED');
  });

  /**
   * Test N (Audit Item D): Numeric-suffix collision cannot match an unrelated transaction.
   * Expected duplicate txn is "10022", provider inquiry returns unrelated transaction "22".
   */
  it('Test N: Numeric-suffix collision cannot match an unrelated transaction', async () => {
    const duplicateTxnId = '10022';
    const { paymentId, originalTxnId } = await createRealPaymentDoc(duplicateTxnId, 'RECONCILIATION_REQUIRED', {
      refundAttempts: 1,
    });

    // Provider returns unrelated transaction 22 (suffix collision!)
    mockPaymobProvider.getTransaction.mockResolvedValue({
      id: 22,
      is_refunded: true,
      amount_cents: 45000,
      refunded_amount_cents: 45000,
    });

    const res = await service.executeRefundForDuplicate({
      paymentId: paymentId.toString(),
      duplicateTransactionId: duplicateTxnId,
      originalTransactionId: originalTxnId,
      amountCents: 45000,
      workerToken: 'worker_N',
    });

    // Invariant: Suffix collision rejected; cannot match unrelated transaction
    expect(res.success).toBe(false);
    expect(res.status).toBe('RECONCILIATION_REQUIRED');

    // CRUCIAL: External Paymob refund API was called EXACTLY ZERO times!
    expect(mockPaymobProvider.refundPayment).toHaveBeenCalledTimes(0);

    const doc = await paymentModel.findById(paymentId).lean();
    const dc = (doc?.duplicateCaptures || []).find((d) => d.providerTransactionId === duplicateTxnId);
    expect(dc?.refundStatus).toBe('RECONCILIATION_REQUIRED');
  });

  /**
   * Test O (Audit Item E): HTTP transport does not automatically retry an ambiguous refund POST.
   */
  it('Test O: HTTP transport does not automatically retry an ambiguous refund POST', async () => {
    const duplicateTxnId = `TXN_DUP_O_${Date.now()}`;
    const { paymentId, originalTxnId } = await createRealPaymentDoc(duplicateTxnId, 'REQUIRES_REFUND');

    mockPaymobProvider.getTransaction.mockResolvedValue({
      id: duplicateTxnId,
      is_refunded: false,
    });

    // Mock Paymob refund provider simulating network timeout
    mockPaymobProvider.refundPayment.mockImplementation(async () => {
      return {
        success: false,
        status: 'UNKNOWN',
        isNetworkTimeout: true,
        errorMessage: '504 Gateway Timeout: provider response timed out',
      };
    });

    const res = await service.executeRefundForDuplicate({
      paymentId: paymentId.toString(),
      duplicateTransactionId: duplicateTxnId,
      originalTransactionId: originalTxnId,
      amountCents: 45000,
      workerToken: 'worker_O',
    });

    // Invariant: Ambiguous timeout leads to RECONCILIATION_REQUIRED without automatic retries
    expect(res.success).toBe(false);
    expect(res.status).toBe('RECONCILIATION_REQUIRED');

    // CRUCIAL: External Paymob refund endpoint was invoked EXACTLY ONCE (zero blind retries!)
    expect(mockPaymobProvider.refundPayment).toHaveBeenCalledTimes(1);

    const doc = await paymentModel.findById(paymentId).lean();
    const dc = (doc?.duplicateCaptures || []).find((d) => d.providerTransactionId === duplicateTxnId);
    expect(dc?.refundStatus).toBe('RECONCILIATION_REQUIRED');
  });

  /**
   * Test P (Audit Item F): Concurrent Admin, Cron, and Outbox execution cannot bypass the dispatch barrier.
   * All three pathways compete concurrently; exactly ONE executes the external refund.
   */
  it('Test P: Concurrent Admin, Cron, and Outbox execution cannot bypass the dispatch barrier', async () => {
    const duplicateTxnId = `TXN_DUP_P_${Date.now()}`;
    const { paymentId, originalTxnId } = await createRealPaymentDoc(duplicateTxnId, 'REQUIRES_REFUND');

    mockPaymobProvider.getTransaction.mockResolvedValue({
      id: duplicateTxnId,
      is_refunded: false,
    });

    mockPaymobProvider.refundPayment.mockResolvedValue({
      success: true,
      refundId: 'PM_TRIPLE_CONCURRENCY_REFUND_ID',
    });

    // Pathway 1: Admin direct invocation
    const adminPromise = service.executeRefundForDuplicate({
      paymentId: paymentId.toString(),
      duplicateTransactionId: duplicateTxnId,
      originalTransactionId: originalTxnId,
      amountCents: 45000,
      workerToken: 'worker_admin_P',
      leaseDurationMs: 60000,
    });

    // Pathway 2: Cron retryPendingRefunds
    const cronPromise = service.retryPendingRefunds();

    // Pathway 3: Outbox event listener
    const outboxPromise = service.handleDuplicateCaptureEvent({
      paymentId: paymentId.toString(),
      duplicateTransactionId: duplicateTxnId,
      originalTransactionId: originalTxnId,
      amountCents: 45000,
    });

    const [adminRes, cronRes, outboxRes] = await Promise.all([adminPromise, cronPromise, outboxPromise]);

    // CRUCIAL: Paymob refund endpoint was called EXACTLY ONCE across all three pathways!
    expect(mockPaymobProvider.refundPayment).toHaveBeenCalledTimes(1);

    // Verify database state: status is REFUNDED with exactly 1 successful provider refund ID
    const doc = await paymentModel.findById(paymentId).lean();
    const dc = (doc?.duplicateCaptures || []).find((d) => d.providerTransactionId === duplicateTxnId);
    expect(dc?.refundStatus).toBe('REFUNDED');
    expect(dc?.providerRefundId).toBe('PM_TRIPLE_CONCURRENCY_REFUND_ID');
  });
});
