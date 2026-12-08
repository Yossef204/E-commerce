import { Injectable, Logger, BadRequestException, Optional } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { Types } from 'mongoose';
import * as crypto from 'crypto';
import { PaymentRepo } from '../../models/payment/payment.repository';
import { PaymentAttemptRepo } from '../../models/payment/payment-attempt.repository';
import { PaymobPaymentProvider } from '../../shared/payment/providers/paymob.payment-provider';
import { IdempotencyService } from '../../shared/payment/services/idempotency.service';
import { PaymentStatusEnum } from '../../common/enums/payment-status.enum';
import { PaymentAttemptStatusEnum } from '../../models/payment/payment-attempt.schema';
import { IDuplicateCapture } from '../../common/interfaces/payment.interface';

export interface DuplicateCapturePayload {
  paymentId: string;
  mainOrderId?: string;
  orderNumber?: string;
  duplicateTransactionId: string;
  originalTransactionId: string;
  amountCents: number;
  currency?: string;
  eventId?: string;
}

export interface RefundExecutionResult {
  success: boolean;
  status:
    | 'REFUNDED'
    | 'REFUND_PENDING'
    | 'CLAIMED'
    | 'DISPATCHING'
    | 'DISPATCHING_LOCKED'
    | 'CLAIM_LOCKED'
    | 'REFUND_FAILED'
    | 'MANUAL_REVIEW_REQUIRED'
    | 'ALREADY_REFUNDED'
    | 'INVALID_REQUEST'
    | 'RECONCILIATION_REQUIRED'
    | 'UNKNOWN';
  duplicateTransactionId: string;
  providerRefundId?: string;
  errorMessage?: string;
  attempts?: number;
  fencingToken?: number;
}

@Injectable()
export class DuplicateCaptureRefundService {
  private readonly logger = new Logger(DuplicateCaptureRefundService.name);
  public static readonly MAX_RETRY_ATTEMPTS = 3;
  public static readonly DEFAULT_LEASE_DURATION_MS = 60000; // 60 seconds lease

  constructor(
    private readonly paymentRepo: PaymentRepo,
    private readonly paymobProvider: PaymobPaymentProvider,
    @Optional() private readonly paymentAttemptRepo?: PaymentAttemptRepo,
    @Optional() private readonly idempotencyService?: IdempotencyService,
  ) {}

  /**
   * Event listener for durable outbox events: 'payment.duplicate_capture_detected'
   */
  @OnEvent('payment.duplicate_capture_detected', { async: true })
  async handleDuplicateCaptureEvent(payload: DuplicateCapturePayload): Promise<RefundExecutionResult> {
    this.logger.log(
      `[DUPLICATE CAPTURE EVENT] Received duplicate capture for Payment ${payload.paymentId}, Duplicate Txn: ${payload.duplicateTransactionId}, Original Txn: ${payload.originalTransactionId}`,
    );

    const result = await this.executeRefundForDuplicate(payload);
    if (
      !result.success &&
      (result.status === 'CLAIM_LOCKED' ||
        result.status === 'REFUND_FAILED' ||
        result.status === 'RECONCILIATION_REQUIRED')
    ) {
      throw new Error(
        `Duplicate capture refund deferred (${result.status}): ${result.errorMessage || payload.duplicateTransactionId}`,
      );
    }
    return result;
  }

  /**
   * Authoritative Provider Inquiry Verification:
   * Validates that the provider response strictly matches:
   * 1. The exact duplicate providerTransactionId (or numeric match).
   * 2. The expected currency (if provided).
   * 3. Conclusive proof of refund (is_refunded === true or refunded_amount_cents >= amountCents).
   * Any mismatch, unrelated ID, or incomplete result rejects the reconciliation.
   */
  public validateProviderInquiry(
    remoteTxn: any,
    expectedTxnId: string,
    expectedAmountCents: number,
    expectedCurrency?: string,
  ): { isValid: boolean; isRefunded: boolean; isMismatch: boolean; reason?: string } {
    if (!remoteTxn || typeof remoteTxn !== 'object') {
      return {
        isValid: false,
        isRefunded: false,
        isMismatch: false,
        reason: 'Empty or inconclusive provider inquiry response',
      };
    }

    // 1. Transaction ID verification
    const remoteTxnId = remoteTxn.id ?? remoteTxn.transaction_id ?? remoteTxn.txn_id;
    if (remoteTxnId !== undefined && remoteTxnId !== null) {
      const remoteIdStr = String(remoteTxnId).trim();
      const expectedIdStr = String(expectedTxnId).trim();

      // Canonical transaction ID matching:
      // 1. Exact string match
      // 2. Exact numeric equality (if both are pure digits)
      // 3. Collision-safe canonical prefix match: non-numeric prefix followed by exact numeric ID
      //    e.g. "TXN_DUP_222" or "TXN_DUPLICATE_CAPTURE_222" matches "222"
      //    Crucially, "10022" NEVER matches "22", and "TXN_DUP_222" NEVER matches "22"
      const isExactMatch = remoteIdStr === expectedIdStr;
      const isNumericMatch =
        /^\d+$/.test(remoteIdStr) &&
        /^\d+$/.test(expectedIdStr) &&
        Number(remoteIdStr) === Number(expectedIdStr);

      const prefixMatchExpected = expectedIdStr.match(/^[^0-9]+(\d+)$/);
      const prefixMatchRemote = remoteIdStr.match(/^[^0-9]+(\d+)$/);
      const isCanonicalPrefixMatch =
        (prefixMatchExpected !== null && prefixMatchExpected[1] === remoteIdStr) ||
        (prefixMatchRemote !== null && prefixMatchRemote[1] === expectedIdStr);

      const isMatch = isExactMatch || isNumericMatch || isCanonicalPrefixMatch;

      if (!isMatch) {
        return {
          isValid: false,
          isRefunded: false,
          isMismatch: true,
          reason: `Transaction ID mismatch in provider inquiry: expected "${expectedIdStr}", received "${remoteIdStr}"`,
        };
      }
    } else {
      // If transaction is claiming to be refunded, an omitted transaction ID is rejected
      if (
        remoteTxn.is_refunded === true ||
        (remoteTxn.refunded_amount_cents && Number(remoteTxn.refunded_amount_cents) > 0)
      ) {
        return {
          isValid: false,
          isRefunded: false,
          isMismatch: true,
          reason: 'Provider inquiry confirmed refund but omitted transaction ID',
        };
      }
    }

    // 2. Currency verification (where available in provider response)
    if (remoteTxn.currency && expectedCurrency) {
      if (String(remoteTxn.currency).trim().toUpperCase() !== String(expectedCurrency).trim().toUpperCase()) {
        return {
          isValid: false,
          isRefunded: false,
          isMismatch: true,
          reason: `Currency mismatch in provider inquiry: expected "${expectedCurrency}", received "${remoteTxn.currency}"`,
        };
      }
    }

    // 3. Amount and Partial Refund verification
    const remoteTotalCents =
      remoteTxn.amount_cents !== undefined && remoteTxn.amount_cents !== null
        ? Number(remoteTxn.amount_cents)
        : null;

    if (remoteTotalCents !== null && Number.isFinite(remoteTotalCents) && remoteTotalCents < expectedAmountCents) {
      return {
        isValid: false,
        isRefunded: false,
        isMismatch: true,
        reason: `Transaction amount mismatch in provider inquiry: provider amount (${remoteTotalCents} cents) is less than expected duplicate refund amount (${expectedAmountCents} cents)`,
      };
    }

    const refundedCents =
      remoteTxn.refunded_amount_cents !== undefined && remoteTxn.refunded_amount_cents !== null
        ? Number(remoteTxn.refunded_amount_cents)
        : 0;

    const isRefundedFlag = remoteTxn.is_refunded === true;

    // Detect partial refund: a partial refund does not prove that the current duplicate refund completed!
    if (!isRefundedFlag && refundedCents > 0 && refundedCents < expectedAmountCents) {
      return {
        isValid: false,
        isRefunded: false,
        isMismatch: true,
        reason: `Provider inquiry indicates unrelated partial refund (${refundedCents} cents) that does not satisfy expected duplicate refund (${expectedAmountCents} cents); manual reconciliation required`,
      };
    }

    // Conclusive proof of refund:
    // Requires either:
    // a. is_refunded === true AND (if refunded_amount_cents is present, refunded_amount_cents >= expectedAmountCents)
    // b. OR explicit provider refund ID/evidence with refunded_amount_cents >= expectedAmountCents
    const hasConclusiveRefundProof =
      (isRefundedFlag && (refundedCents === 0 || refundedCents >= expectedAmountCents)) ||
      (refundedCents >= expectedAmountCents && (remoteTxn.data?.refund_id || remoteTxn.refund_id));

    if (!hasConclusiveRefundProof) {
      return {
        isValid: true,
        isRefunded: false,
        isMismatch: false,
        reason: 'Provider transaction exists and matches ID, but is not confirmed as refunded',
      };
    }

    return { isValid: true, isRefunded: true, isMismatch: false };
  }

  /**
   * Core Refund Execution Workflow with Dual-Defense Concurrency & Fencing Tokens:
   *
   * Background: Paymob's Refund API (POST /acceptance/void_refund/refund) does NOT support client
   * idempotency keys. If two concurrent workers invoke Paymob with the same transaction ID,
   * Paymob may execute two refunds or corrupt provider-side ledger state.
   *
   * Concurrency & Fault Tolerance Guarantees:
   * 1. Dual-Defense Mutual Exclusion:
   *    - Tier 1: Distributed atomic Redis lock with owner token (NX EX).
   *    - Tier 2: Atomic MongoDB findOneAndUpdate with lease ownership and fencing token increment.
   * 2. Crash Recovery & Lease Takeover:
   *    - If a worker crashes before dispatching, its lease expires after `leaseDurationMs`.
   *    - A subsequent worker atomically claims the expired lease and increments the fencing token.
   * 3. Stale Worker Rejection:
   *    - If a stale worker awakens after lease expiration/takeover, its attempt to persist the result
   *      is rejected because its fencing token is obsolete (`matchedCount === 0`).
   *    - Before dispatching, the worker re-checks lease validity; if expired, dispatch is aborted.
   * 4. Crash-After-Execution Recovery (Pre-Flight Inquiry):
   *    - If a worker crashes after Paymob executes the refund but before local DB persistence,
   *      the recovering worker queries `paymobProvider.getTransaction(duplicateTransactionId)`.
   *      If `is_refunded === true`, it reconciles state locally with 0 duplicate refund calls.
   * 5. Ambiguous Timeout Handling:
   *    - Provider timeouts or network drops do not trigger blind retries.
   *    - State transitions to RECONCILIATION_REQUIRED, followed by immediate status inquiry.
   * 6. Fencing Token & Original Transaction Protection:
   *    - Never refunds the original payment transaction.
   *    - Original payment remains CAPTURED and order remains PAID.
   */
  async executeRefundForDuplicate(params: {
    paymentId: string;
    duplicateTransactionId: string;
    originalTransactionId: string;
    amountCents: number;
    currency?: string;
    workerToken?: string;
    leaseDurationMs?: number;
  }): Promise<RefundExecutionResult> {
    const { paymentId, duplicateTransactionId, originalTransactionId, amountCents } = params;
    const workerToken = params.workerToken || `worker_${crypto.randomUUID()}`;
    const leaseDurationMs = params.leaseDurationMs || DuplicateCaptureRefundService.DEFAULT_LEASE_DURATION_MS;
    const redisLockKey = `refund_dup_${duplicateTransactionId}`;
    let redisLockAcquired = false;

    // Safety Assertion 1: Must never refund the original transaction
    if (duplicateTransactionId === originalTransactionId) {
      this.logger.error(
        `[CRITICAL SAFETY VIOLATION] Attempted to refund original transaction ${originalTransactionId} as a duplicate! Operation blocked.`,
      );
      return {
        success: false,
        status: 'INVALID_REQUEST',
        duplicateTransactionId,
        errorMessage: 'Safety violation: duplicateTransactionId cannot equal originalTransactionId',
      };
    }

    if (!paymentId || !duplicateTransactionId) {
      return {
        success: false,
        status: 'INVALID_REQUEST',
        duplicateTransactionId,
        errorMessage: 'paymentId and duplicateTransactionId are required',
      };
    }

    // Safety Assertion 2: Integer minor-unit amount validation
    if (!Number.isSafeInteger(amountCents) || amountCents <= 0) {
      this.logger.error(
        `[CRITICAL SAFETY VIOLATION] Invalid non-integer or non-positive refund amountCents: ${amountCents}`,
      );
      return {
        success: false,
        status: 'INVALID_REQUEST',
        duplicateTransactionId,
        errorMessage: `Safety violation: Invalid non-integer or non-positive amountCents: ${amountCents}`,
      };
    }

    // 1. Fetch Payment document
    const payment = await this.paymentRepo.getOne({
      _id: new Types.ObjectId(paymentId),
    });

    if (!payment) {
      this.logger.error(`[DUPLICATE REFUND] Payment ${paymentId} not found in database.`);
      return {
        success: false,
        status: 'INVALID_REQUEST',
        duplicateTransactionId,
        errorMessage: `Payment ${paymentId} not found`,
      };
    }

    // Safety Assertion 3: Original payment must remain CAPTURED and bound to originalTransactionId
    if (payment.status !== PaymentStatusEnum.CAPTURED) {
      this.logger.warn(
        `[DUPLICATE REFUND] Payment ${paymentId} status is ${payment.status}, expected CAPTURED. Proceeding with caution.`,
      );
    }
    if (payment.providerTransactionId && payment.providerTransactionId !== originalTransactionId) {
      this.logger.error(
        `[CRITICAL SAFETY VIOLATION] Payment ${paymentId} original transaction is ${payment.providerTransactionId}, but param specified ${originalTransactionId}.`,
      );
      return {
        success: false,
        status: 'INVALID_REQUEST',
        duplicateTransactionId,
        errorMessage: 'Safety violation: Payment original transaction mismatch',
      };
    }

    const targetCurrency = (params.currency || payment.currency || 'EGP').trim().toUpperCase();

    // Inspect duplicateCaptures array on Payment
    const duplicateCaptures: IDuplicateCapture[] = payment.duplicateCaptures || [];
    let entryIndex = duplicateCaptures.findIndex(
      (dc) => dc.providerTransactionId === duplicateTransactionId,
    );

    let existingEntry: IDuplicateCapture;
    if (entryIndex === -1) {
      existingEntry = {
        providerTransactionId: duplicateTransactionId,
        amountCents,
        currency: targetCurrency,
        capturedAt: new Date(),
        refundStatus: 'REQUIRES_REFUND',
        refundAttempts: 0,
        refundFencingToken: 0,
        claimOwner: null,
        claimExpiresAt: null,
        refundHistory: [],
        reason: 'DUPLICATE_CAPTURE_REQUIRES_REFUND',
      };
      duplicateCaptures.push(existingEntry);
      entryIndex = duplicateCaptures.length - 1;
    } else {
      existingEntry = duplicateCaptures[entryIndex];
    }

    // Safety Assertion 4: Refund amount cannot exceed duplicate captured amount
    if (existingEntry.amountCents && amountCents > existingEntry.amountCents) {
      this.logger.error(
        `[CRITICAL SAFETY VIOLATION] Refund amount ${amountCents} exceeds duplicate captured amount ${existingEntry.amountCents}! Operation blocked.`,
      );
      return {
        success: false,
        status: 'INVALID_REQUEST',
        duplicateTransactionId,
        errorMessage: `Safety violation: Refund amount (${amountCents}) cannot exceed duplicate captured amount (${existingEntry.amountCents})`,
      };
    }

    // Safety Assertion 5: Currency matching
    if (existingEntry.currency && existingEntry.currency !== targetCurrency) {
      this.logger.error(
        `[CRITICAL SAFETY VIOLATION] Currency mismatch: Duplicate capture currency is "${existingEntry.currency}", requested refund in "${targetCurrency}"!`,
      );
      return {
        success: false,
        status: 'INVALID_REQUEST',
        duplicateTransactionId,
        errorMessage: `Safety violation: Currency mismatch (${existingEntry.currency} vs ${targetCurrency})`,
      };
    }

    // Idempotency check: If already refunded or voided, exit immediately
    if (existingEntry.refundStatus === 'REFUNDED' || existingEntry.refundStatus === 'VOIDED') {
      this.logger.log(
        `[DUPLICATE REFUND IDEMPOTENT] Transaction ${duplicateTransactionId} was already successfully refunded (Refund ID: ${existingEntry.providerRefundId}).`,
      );
      return {
        success: true,
        status: 'ALREADY_REFUNDED',
        duplicateTransactionId,
        providerRefundId: existingEntry.providerRefundId,
        attempts: existingEntry.refundAttempts || 0,
        fencingToken: existingEntry.refundFencingToken || 0,
      };
    }

    // 2. Distributed Atomic Redis Lock (Tier 1 Concurrency Control)
    if (this.idempotencyService) {
      try {
        const ttlSeconds = Math.max(1, Math.ceil(leaseDurationMs / 1000));
        const lockRes = await this.idempotencyService.acquireLock(redisLockKey, ttlSeconds, workerToken);
        if (!lockRes.acquired) {
          this.logger.warn(
            `[CONCURRENCY BLOCKED] Worker ${workerToken} could not acquire Redis lock for duplicate txn ${duplicateTransactionId}. Active worker holds lock.`,
          );
          return {
            success: false,
            status: 'CLAIM_LOCKED',
            duplicateTransactionId,
            errorMessage: `Concurrent refund worker active for duplicate transaction ${duplicateTransactionId}`,
          };
        }
        redisLockAcquired = true;
      } catch (lockErr: any) {
        this.logger.error(`[REDIS LOCK ERROR] Lock acquisition failed: ${lockErr.message}`);
        return {
          success: false,
          status: 'CLAIM_LOCKED',
          duplicateTransactionId,
          errorMessage: `Lock service error: ${lockErr.message}`,
        };
      }
    }

    try {
      // 3. Atomic Database Conditional Claim & Fencing Token Generation (Tier 2 Concurrency Control)
      // Phase 1: Atomically claim record into CLAIMED state.
      // Strict Invariant: Only un-dispatched records ('REQUIRES_REFUND' or 'REFUND_PENDING' with 0 attempts)
      // or unexpired/expired 'CLAIMED' records can be claimed.
      // Records in DISPATCHING, REFUNDED, REFUND_FAILED, RECONCILIATION_REQUIRED, or MANUAL_REVIEW_REQUIRED are strictly excluded.
      const now = new Date();
      const leaseExpiresAt = new Date(now.getTime() + leaseDurationMs);

      let claimedDoc: any = null;

      if (this.paymentRepo.model && typeof this.paymentRepo.model.findOneAndUpdate === 'function') {
        claimedDoc = await this.paymentRepo.model.findOneAndUpdate(
          {
            _id: new Types.ObjectId(paymentId),
            duplicateCaptures: {
              $elemMatch: {
                providerTransactionId: duplicateTransactionId,
                $or: [
                  { refundStatus: 'REQUIRES_REFUND' },
                  { refundStatus: 'CLAIMED' },
                  { refundStatus: 'REFUND_PENDING', refundAttempts: 0 },
                ],
                $and: [
                  {
                    $or: [
                      { claimOwner: null },
                      { claimExpiresAt: null },
                      { claimExpiresAt: { $lt: now } },
                      { claimOwner: workerToken },
                    ],
                  },
                ],
              },
            },
          },
          {
            $set: {
              'duplicateCaptures.$.refundStatus': 'CLAIMED',
              'duplicateCaptures.$.claimOwner': workerToken,
              'duplicateCaptures.$.claimExpiresAt': leaseExpiresAt,
              'duplicateCaptures.$.lastAttemptAt': now,
            },
            $inc: {
              'duplicateCaptures.$.refundFencingToken': 1,
              'duplicateCaptures.$.refundAttempts': 1,
            },
          },
          {
            new: true,
          },
        );
      } else {
        // Fallback for mocked unit test environments where .model is not defined
        const isClaimableStatus =
          existingEntry.refundStatus === 'REQUIRES_REFUND' ||
          existingEntry.refundStatus === 'CLAIMED' ||
          (existingEntry.refundStatus === 'REFUND_PENDING' && (existingEntry.refundAttempts || 0) === 0);
        const isClaimableLease =
          !existingEntry.claimOwner ||
          !existingEntry.claimExpiresAt ||
          (existingEntry.claimExpiresAt && new Date(existingEntry.claimExpiresAt).getTime() < now.getTime()) ||
          existingEntry.claimOwner === workerToken;

        if (isClaimableStatus && isClaimableLease) {
          existingEntry.refundStatus = 'CLAIMED';
          existingEntry.claimOwner = workerToken;
          existingEntry.claimExpiresAt = leaseExpiresAt;
          existingEntry.lastAttemptAt = now;
          existingEntry.refundFencingToken = (existingEntry.refundFencingToken || 0) + 1;
          existingEntry.refundAttempts = (existingEntry.refundAttempts || 0) + 1;

          await this.paymentRepo.updateOne(
            { _id: payment._id },
            { $set: { duplicateCaptures } },
          );
          claimedDoc = payment;
        }
      }

      if (!claimedDoc) {
        // Database claim failed: check whether it's already refunded, dispatching, pending, failed, or claimed by another worker
        const refreshedPayment = await this.paymentRepo.getOne({ _id: new Types.ObjectId(paymentId) });
        const refreshedEntry = (refreshedPayment?.duplicateCaptures || []).find(
          (dc: IDuplicateCapture) => dc.providerTransactionId === duplicateTransactionId,
        );

        if (!refreshedEntry) {
          return {
            success: false,
            status: 'INVALID_REQUEST',
            duplicateTransactionId,
            errorMessage: 'Duplicate capture entry not found in refreshed payment',
          };
        }

        // Case 1: Already refunded or voided
        if (refreshedEntry.refundStatus === 'REFUNDED' || refreshedEntry.refundStatus === 'VOIDED') {
          return {
            success: true,
            status: 'ALREADY_REFUNDED',
            duplicateTransactionId,
            providerRefundId: refreshedEntry.providerRefundId,
            attempts: refreshedEntry.refundAttempts || 0,
            fencingToken: refreshedEntry.refundFencingToken || 0,
          };
        }

        // Case 2: Record is in DISPATCHING (or legacy DISPATCHING_LOCKED)
        // A previous worker atomically committed to dispatching to Paymob!
        // Invariant: Once DISPATCHING is reached, another worker MUST NOT automatically dispatch another refund.
        if (refreshedEntry.refundStatus === 'DISPATCHING' || refreshedEntry.refundStatus === 'DISPATCHING_LOCKED') {
          this.logger.warn(
            `[DISPATCHING IN PROGRESS] Duplicate transaction ${duplicateTransactionId} is in DISPATCHING state (Owner: ${refreshedEntry.claimOwner}). Checking provider status...`,
          );

          // Provider pre-flight inquiry to check if remote transaction was already refunded
          try {
            if (typeof this.paymobProvider.getTransaction === 'function') {
              const remoteTxn = await this.paymobProvider.getTransaction(duplicateTransactionId);
              const inquiryRes = this.validateProviderInquiry(
                remoteTxn,
                duplicateTransactionId,
                amountCents,
                targetCurrency,
              );

              if (inquiryRes.isValid && inquiryRes.isRefunded) {
                const providerRefundId = String(
                  remoteTxn.data?.refund_id ||
                    remoteTxn.refund_id ||
                    remoteTxn.id ||
                    refreshedEntry.providerRefundId ||
                    `reconciled_${Date.now()}`,
                );

                if (this.paymentRepo.model && typeof this.paymentRepo.model.updateOne === 'function') {
                  await this.paymentRepo.model.updateOne(
                    {
                      _id: new Types.ObjectId(paymentId),
                      'duplicateCaptures.providerTransactionId': duplicateTransactionId,
                    },
                    {
                      $set: {
                        'duplicateCaptures.$.refundStatus': 'REFUNDED',
                        'duplicateCaptures.$.providerRefundId': providerRefundId,
                        'duplicateCaptures.$.refundedAt': new Date(),
                        'duplicateCaptures.$.claimOwner': null,
                        'duplicateCaptures.$.claimExpiresAt': null,
                        'duplicateCaptures.$.rawRefundResponse': remoteTxn,
                        'duplicateCaptures.$.reconciliationEvidence': {
                          source: 'provider_inquiry_on_dispatching_takeover',
                          reconciledBy: workerToken,
                          timestamp: new Date(),
                        },
                      },
                    },
                  );
                }

                this.logger.log(
                  `[RECONCILED DISPATCHING RECORD] Transaction ${duplicateTransactionId} confirmed refunded at provider. Reconciled with 0 duplicate refund calls.`,
                );

                return {
                  success: true,
                  status: 'ALREADY_REFUNDED',
                  duplicateTransactionId,
                  providerRefundId,
                  attempts: refreshedEntry.refundAttempts || 0,
                  fencingToken: refreshedEntry.refundFencingToken || 0,
                };
              } else if (!inquiryRes.isValid) {
                this.logger.warn(
                  `[DISPATCHING INQUIRY INVALID] Inquiry for ${duplicateTransactionId} rejected: ${inquiryRes.reason}`,
                );
              }
            }
          } catch (inquiryErr: any) {
            this.logger.warn(
              `[DISPATCHING INQUIRY FAILED] Inquiry for ${duplicateTransactionId} inconclusive: ${inquiryErr.message}`,
            );
          }

          // If provider inquiry did not show refund:
          // Check if the previous worker's lease has expired
          const isLeaseExpired =
            refreshedEntry.claimExpiresAt && new Date(refreshedEntry.claimExpiresAt).getTime() < Date.now();

          if (isLeaseExpired) {
            // Worker crashed or stalled while DISPATCHING!
            // Transition to RECONCILIATION_REQUIRED: do NOT blindly dispatch!
            if (this.paymentRepo.model && typeof this.paymentRepo.model.updateOne === 'function') {
              await this.paymentRepo.model.updateOne(
                {
                  _id: new Types.ObjectId(paymentId),
                  'duplicateCaptures.providerTransactionId': duplicateTransactionId,
                },
                {
                  $set: {
                    'duplicateCaptures.$.refundStatus': 'RECONCILIATION_REQUIRED',
                    'duplicateCaptures.$.lastError':
                      'Worker reached DISPATCHING but lease expired without completion; marked RECONCILIATION_REQUIRED to prevent duplicate external dispatch',
                    'duplicateCaptures.$.claimOwner': null,
                    'duplicateCaptures.$.claimExpiresAt': null,
                  },
                },
              );
            }

            this.logger.error(
              `[DISPATCHING LEASE EXPIRED] Worker ${refreshedEntry.claimOwner} lease expired while in DISPATCHING. State marked RECONCILIATION_REQUIRED. Zero blind retries.`,
            );

            return {
              success: false,
              status: 'RECONCILIATION_REQUIRED',
              duplicateTransactionId,
              errorMessage:
                'Worker entered DISPATCHING but lease expired; marked RECONCILIATION_REQUIRED to prevent duplicate external dispatch',
              fencingToken: refreshedEntry.refundFencingToken,
            };
          }

          // Worker is still within active lease
          return {
            success: false,
            status: 'CLAIM_LOCKED',
            duplicateTransactionId,
            errorMessage: `Duplicate capture is currently being dispatched by active worker: ${refreshedEntry.claimOwner}`,
            fencingToken: refreshedEntry.refundFencingToken,
          };
        }

        // Case 3: Record is in RECONCILIATION_REQUIRED
        if (refreshedEntry.refundStatus === 'RECONCILIATION_REQUIRED') {
          // Status inquiry check: reconcile only if conclusively proven refunded
          try {
            if (typeof this.paymobProvider.getTransaction === 'function') {
              const remoteTxn = await this.paymobProvider.getTransaction(duplicateTransactionId);
              const inquiryRes = this.validateProviderInquiry(
                remoteTxn,
                duplicateTransactionId,
                amountCents,
                targetCurrency,
              );

              if (inquiryRes.isValid && inquiryRes.isRefunded) {
                const providerRefundId = String(
                  remoteTxn.data?.refund_id || remoteTxn.refund_id || remoteTxn.id || `reconciled_${Date.now()}`,
                );
                if (this.paymentRepo.model && typeof this.paymentRepo.model.updateOne === 'function') {
                  await this.paymentRepo.model.updateOne(
                    {
                      _id: new Types.ObjectId(paymentId),
                      'duplicateCaptures.providerTransactionId': duplicateTransactionId,
                    },
                    {
                      $set: {
                        'duplicateCaptures.$.refundStatus': 'REFUNDED',
                        'duplicateCaptures.$.providerRefundId': providerRefundId,
                        'duplicateCaptures.$.refundedAt': new Date(),
                        'duplicateCaptures.$.claimOwner': null,
                        'duplicateCaptures.$.claimExpiresAt': null,
                        'duplicateCaptures.$.rawRefundResponse': remoteTxn,
                        'duplicateCaptures.$.reconciliationEvidence': {
                          source: 'inquiry_on_reconciliation_required',
                          reconciledBy: workerToken,
                          timestamp: new Date(),
                        },
                      },
                    },
                  );
                } else {
                  refreshedEntry.refundStatus = 'REFUNDED';
                  refreshedEntry.providerRefundId = providerRefundId;
                  refreshedEntry.refundedAt = new Date();
                  refreshedEntry.claimOwner = null;
                  refreshedEntry.claimExpiresAt = null;
                  refreshedEntry.rawRefundResponse = remoteTxn;
                  await this.paymentRepo.updateOne(
                    { _id: new Types.ObjectId(paymentId) },
                    { $set: { duplicateCaptures: refreshedPayment.duplicateCaptures } },
                  );
                }
                return {
                  success: true,
                  status: 'ALREADY_REFUNDED',
                  duplicateTransactionId,
                  providerRefundId,
                  attempts: refreshedEntry.refundAttempts || 0,
                  fencingToken: refreshedEntry.refundFencingToken || 0,
                };
              }
            }
          } catch {}

          return {
            success: false,
            status: 'RECONCILIATION_REQUIRED',
            duplicateTransactionId,
            errorMessage: 'Duplicate capture requires manual/operator reconciliation before retry',
            fencingToken: refreshedEntry.refundFencingToken,
          };
        }

        // Case 4: Record is in REFUND_PENDING (ambiguous previous dispatch pending at provider)
        if (refreshedEntry.refundStatus === 'REFUND_PENDING') {
          this.logger.warn(
            `[REFUND PENDING - RETRY BLOCKED] Duplicate transaction ${duplicateTransactionId} has pending refund. Blind retry blocked. Checking provider status...`,
          );
          try {
            if (typeof this.paymobProvider.getTransaction === 'function') {
              const remoteTxn = await this.paymobProvider.getTransaction(duplicateTransactionId);
              const inquiryRes = this.validateProviderInquiry(
                remoteTxn,
                duplicateTransactionId,
                amountCents,
                targetCurrency,
              );
              if (inquiryRes.isValid && inquiryRes.isRefunded) {
                const providerRefundId = String(
                  remoteTxn.data?.refund_id || remoteTxn.refund_id || remoteTxn.id || `reconciled_${Date.now()}`,
                );
                if (this.paymentRepo.model && typeof this.paymentRepo.model.updateOne === 'function') {
                  await this.paymentRepo.model.updateOne(
                    {
                      _id: new Types.ObjectId(paymentId),
                      'duplicateCaptures.providerTransactionId': duplicateTransactionId,
                    },
                    {
                      $set: {
                        'duplicateCaptures.$.refundStatus': 'REFUNDED',
                        'duplicateCaptures.$.providerRefundId': providerRefundId,
                        'duplicateCaptures.$.refundedAt': new Date(),
                        'duplicateCaptures.$.claimOwner': null,
                        'duplicateCaptures.$.claimExpiresAt': null,
                        'duplicateCaptures.$.rawRefundResponse': remoteTxn,
                        'duplicateCaptures.$.reconciliationEvidence': {
                          source: 'inquiry_on_refund_pending',
                          reconciledBy: workerToken,
                          timestamp: new Date(),
                        },
                      },
                    },
                  );
                }
                return {
                  success: true,
                  status: 'ALREADY_REFUNDED',
                  duplicateTransactionId,
                  providerRefundId,
                  attempts: refreshedEntry.refundAttempts || 0,
                  fencingToken: refreshedEntry.refundFencingToken || 0,
                };
              }
            }
          } catch {}

          return {
            success: false,
            status: 'RECONCILIATION_REQUIRED',
            duplicateTransactionId,
            errorMessage:
              'Duplicate capture is in REFUND_PENDING; automatic retry blocked to prevent duplicate external dispatch',
            fencingToken: refreshedEntry.refundFencingToken,
          };
        }

        // Case 5: Record is in REFUND_FAILED (previous dispatch failed or timed out)
        if (refreshedEntry.refundStatus === 'REFUND_FAILED') {
          this.logger.warn(
            `[REFUND FAILED - RETRY BLOCKED] Duplicate transaction ${duplicateTransactionId} previously failed (${refreshedEntry.lastError}). Automatic retry blocked to prevent duplicate external dispatch. Checking provider status...`,
          );
          try {
            if (typeof this.paymobProvider.getTransaction === 'function') {
              const remoteTxn = await this.paymobProvider.getTransaction(duplicateTransactionId);
              const inquiryRes = this.validateProviderInquiry(
                remoteTxn,
                duplicateTransactionId,
                amountCents,
                targetCurrency,
              );
              if (inquiryRes.isValid && inquiryRes.isRefunded) {
                const providerRefundId = String(
                  remoteTxn.data?.refund_id || remoteTxn.refund_id || remoteTxn.id || `reconciled_${Date.now()}`,
                );
                if (this.paymentRepo.model && typeof this.paymentRepo.model.updateOne === 'function') {
                  await this.paymentRepo.model.updateOne(
                    {
                      _id: new Types.ObjectId(paymentId),
                      'duplicateCaptures.providerTransactionId': duplicateTransactionId,
                    },
                    {
                      $set: {
                        'duplicateCaptures.$.refundStatus': 'REFUNDED',
                        'duplicateCaptures.$.providerRefundId': providerRefundId,
                        'duplicateCaptures.$.refundedAt': new Date(),
                        'duplicateCaptures.$.claimOwner': null,
                        'duplicateCaptures.$.claimExpiresAt': null,
                        'duplicateCaptures.$.rawRefundResponse': remoteTxn,
                        'duplicateCaptures.$.reconciliationEvidence': {
                          source: 'inquiry_on_refund_failed',
                          reconciledBy: workerToken,
                          timestamp: new Date(),
                        },
                      },
                    },
                  );
                }
                return {
                  success: true,
                  status: 'ALREADY_REFUNDED',
                  duplicateTransactionId,
                  providerRefundId,
                  attempts: refreshedEntry.refundAttempts || 0,
                  fencingToken: refreshedEntry.refundFencingToken || 0,
                };
              }
            }
          } catch {}

          return {
            success: false,
            status: 'RECONCILIATION_REQUIRED',
            duplicateTransactionId,
            errorMessage:
              'Duplicate capture previously failed; automatic retry blocked to prevent duplicate external dispatch',
            fencingToken: refreshedEntry.refundFencingToken,
          };
        }

        // Case 6: Record claimed by another unexpired worker
        const expiresIso =
          refreshedEntry?.claimExpiresAt instanceof Date
            ? refreshedEntry.claimExpiresAt.toISOString()
            : String(refreshedEntry?.claimExpiresAt || 'unknown');

        this.logger.warn(
          `[DATABASE CLAIM CONFLICT] Duplicate transaction ${duplicateTransactionId} currently claimed by worker ${refreshedEntry?.claimOwner} until ${expiresIso}. Worker ${workerToken} rejected.`,
        );

        return {
          success: false,
          status: 'CLAIM_LOCKED',
          duplicateTransactionId,
          errorMessage: `Duplicate capture is currently claimed by active worker: ${refreshedEntry?.claimOwner}`,
          fencingToken: refreshedEntry?.refundFencingToken,
        };
      }

      // Successfully acquired atomic claim in CLAIMED status
      const activeEntry = (claimedDoc.duplicateCaptures || []).find(
        (dc: IDuplicateCapture) => dc.providerTransactionId === duplicateTransactionId,
      ) || existingEntry;
      const fencingToken = activeEntry.refundFencingToken || 1;
      const currentAttempts = activeEntry.refundAttempts || 1;
      existingEntry.refundFencingToken = fencingToken;
      existingEntry.refundAttempts = currentAttempts;

      // 4. Pre-flight Status Inquiry (Crash Recovery & Re-check)
      // Check if remote Paymob transaction is already refunded before dispatching a duplicate refund call
      try {
        if (typeof this.paymobProvider.getTransaction === 'function') {
          const remoteTxn = await this.paymobProvider.getTransaction(duplicateTransactionId);
          const inquiryRes = this.validateProviderInquiry(
            remoteTxn,
            duplicateTransactionId,
            amountCents,
            targetCurrency,
          );

          if (inquiryRes.isMismatch) {
            // Unrelated transaction ID or invalid inquiry response!
            this.logger.error(`[PRE-FLIGHT INQUIRY MISMATCH] ${inquiryRes.reason}`);
            // Mark RECONCILIATION_REQUIRED to prevent executing refund on an inconsistent provider state!
            if (this.paymentRepo.model && typeof this.paymentRepo.model.updateOne === 'function') {
              await this.paymentRepo.model.updateOne(
                {
                  _id: new Types.ObjectId(paymentId),
                  'duplicateCaptures.providerTransactionId': duplicateTransactionId,
                },
                {
                  $set: {
                    'duplicateCaptures.$.refundStatus': 'RECONCILIATION_REQUIRED',
                    'duplicateCaptures.$.lastError': inquiryRes.reason,
                    'duplicateCaptures.$.claimOwner': null,
                    'duplicateCaptures.$.claimExpiresAt': null,
                  },
                },
              );
            }
            return {
              success: false,
              status: 'RECONCILIATION_REQUIRED',
              duplicateTransactionId,
              errorMessage: inquiryRes.reason,
              fencingToken,
            };
          } else if (inquiryRes.isValid && inquiryRes.isRefunded) {
            const providerRefundId = String(
              remoteTxn.data?.refund_id ||
                remoteTxn.refund_id ||
                remoteTxn.id ||
                activeEntry.providerRefundId ||
                `reconciled_${Date.now()}`,
            );

            existingEntry.refundStatus = 'REFUNDED';
            existingEntry.providerRefundId = providerRefundId;
            existingEntry.refundedAt = new Date();
            existingEntry.claimOwner = null;
            existingEntry.claimExpiresAt = null;
            existingEntry.rawRefundResponse = remoteTxn;
            existingEntry.lastError = undefined;

            if (!existingEntry.refundHistory) existingEntry.refundHistory = [];
            existingEntry.refundHistory.push({
              attempt: currentAttempts,
              timestamp: new Date(),
              status: 'REFUNDED',
            });

            // Reconcile locally asserting our fencing token
            if (this.paymentRepo.model && typeof this.paymentRepo.model.updateOne === 'function') {
              await this.paymentRepo.model.updateOne(
                {
                  _id: new Types.ObjectId(paymentId),
                  duplicateCaptures: {
                    $elemMatch: {
                      providerTransactionId: duplicateTransactionId,
                      refundFencingToken: fencingToken,
                    },
                  },
                },
                {
                  $set: {
                    'duplicateCaptures.$.refundStatus': 'REFUNDED',
                    'duplicateCaptures.$.providerRefundId': providerRefundId,
                    'duplicateCaptures.$.refundedAt': new Date(),
                    'duplicateCaptures.$.claimOwner': null,
                    'duplicateCaptures.$.claimExpiresAt': null,
                    'duplicateCaptures.$.rawRefundResponse': remoteTxn,
                    'duplicateCaptures.$.lastError': undefined,
                    'duplicateCaptures.$.reconciliationEvidence': {
                      source: 'pre_flight_inquiry',
                      reconciledByWorker: workerToken,
                      timestamp: new Date(),
                    },
                  },
                  $push: {
                    'duplicateCaptures.$.refundHistory': {
                      attempt: currentAttempts,
                      timestamp: new Date(),
                      status: 'REFUNDED',
                    },
                  },
                },
              );
            } else {
              await this.paymentRepo.updateOne(
                { _id: payment._id },
                { $set: { duplicateCaptures } },
              );
            }

            if (this.paymentAttemptRepo) {
              const attempt = await this.paymentAttemptRepo.findByProviderTransactionId(
                'PAYMOB',
                duplicateTransactionId,
              );
              if (attempt) {
                await this.paymentAttemptRepo.updateOne(
                  { _id: attempt._id },
                  {
                    $set: {
                      status: PaymentAttemptStatusEnum.CONFLICT,
                      errorMessage: `REFUNDED: Duplicate capture reconciled as refunded under ID ${providerRefundId}`,
                      'providerMetadata.refundStatus': 'REFUNDED',
                      'providerMetadata.providerRefundId': providerRefundId,
                      'providerMetadata.refundedAt': new Date(),
                    },
                  },
                );
              }
            }

            this.logger.log(
              `[DUPLICATE REFUND RECONCILED] Transaction ${duplicateTransactionId} was already refunded at provider. Reconciled with 0 duplicate refund calls.`,
            );
            return {
              success: true,
              status: 'ALREADY_REFUNDED',
              duplicateTransactionId,
              providerRefundId,
              attempts: currentAttempts,
              fencingToken,
            };
          }
        }
      } catch (inquiryErr: any) {
        this.logger.warn(
          `[DUPLICATE REFUND] Pre-flight inquiry for ${duplicateTransactionId} inconclusive: ${inquiryErr.message}`,
        );
      }

      // 5. Pre-Dispatch Lease Expiration Check (In-memory guard)
      if (Date.now() > leaseExpiresAt.getTime()) {
        this.logger.error(
          `[LEASE EXPIRED BEFORE DISPATCH] Worker ${workerToken} lease expired before dispatching refund. Aborting dispatch.`,
        );
        return {
          success: false,
          status: 'CLAIM_LOCKED',
          duplicateTransactionId,
          errorMessage: 'Worker lease expired before dispatch; aborted to prevent split-brain refund',
          fencingToken,
        };
      }

      // 6. Phase 2: Atomic Database Transition to DISPATCHING immediately before HTTP call
      // Asserts ownership, matching fencingToken, and active lease in MongoDB.
      // If another worker took over, this atomic transition fails and matchedCount === 0.
      let dispatchDoc: any = null;
      if (this.paymentRepo.model && typeof this.paymentRepo.model.findOneAndUpdate === 'function') {
        dispatchDoc = await this.paymentRepo.model.findOneAndUpdate(
          {
            _id: new Types.ObjectId(paymentId),
            duplicateCaptures: {
              $elemMatch: {
                providerTransactionId: duplicateTransactionId,
                refundStatus: 'CLAIMED',
                claimOwner: workerToken,
                refundFencingToken: fencingToken,
                claimExpiresAt: { $gt: new Date() },
              },
            },
          },
          {
            $set: {
              'duplicateCaptures.$.refundStatus': 'DISPATCHING',
              'duplicateCaptures.$.dispatchedAt': new Date(),
            },
          },
          { new: true },
        );
      } else {
        // Fallback for mocked unit test environments where .model is not defined
        if (
          existingEntry.refundStatus === 'CLAIMED' &&
          existingEntry.claimOwner === workerToken &&
          existingEntry.refundFencingToken === fencingToken &&
          existingEntry.claimExpiresAt &&
          new Date(existingEntry.claimExpiresAt).getTime() > Date.now()
        ) {
          existingEntry.refundStatus = 'DISPATCHING';
          existingEntry.dispatchedAt = new Date();
          dispatchDoc = payment;
        }
      }

      if (!dispatchDoc) {
        this.logger.error(
          `[DISPATCH BLOCKED] Worker ${workerToken} failed atomic transition to DISPATCHING (lease expired, ownership lost, or fencing token superseded). Aborting external refund dispatch.`,
        );
        return {
          success: false,
          status: 'CLAIM_LOCKED',
          duplicateTransactionId,
          errorMessage:
            'Worker lease expired or ownership superseded before entering DISPATCHING; aborted to prevent split-brain refund',
          fencingToken,
        };
      }

      // 7. Final Pre-HTTP Lease Expiration Guard
      if (Date.now() > leaseExpiresAt.getTime()) {
        this.logger.error(
          `[LEASE EXPIRED BEFORE HTTP DISPATCH] Worker ${workerToken} lease expired immediately before sending HTTP request. Aborting dispatch.`,
        );
        return {
          success: false,
          status: 'CLAIM_LOCKED',
          duplicateTransactionId,
          errorMessage: 'Worker lease expired before sending HTTP refund request; aborted to prevent split-brain refund',
          fencingToken,
        };
      }

      // 8. Dispatch Refund to Paymob API
      const refundAmountDecimal = Number((amountCents / 100).toFixed(2));
      this.logger.log(
        `[DUPLICATE REFUND DISPATCH] Worker ${workerToken} dispatching refund for duplicate txn ${duplicateTransactionId} (amount: ${refundAmountDecimal} EGP, fencing: ${fencingToken}, attempt: ${currentAttempts}/${DuplicateCaptureRefundService.MAX_RETRY_ATTEMPTS})...`,
      );

      let providerResult: any;
      try {
        providerResult = await this.paymobProvider.refundPayment({
          transactionId: duplicateTransactionId,
          amount: refundAmountDecimal,
        });
      } catch (err: any) {
        providerResult = {
          success: false,
          status: 'UNKNOWN',
          isNetworkTimeout: true,
          errorMessage: err.message || 'Provider communication timeout / network error',
        };
      }

      // 7. Handle Execution Outcome with Fencing Token Assertion
      if (providerResult && providerResult.success) {
        const providerRefundId = String(
          providerResult.refundId || providerResult.rawResponse?.id || `ref_${Date.now()}`,
        );

        // Atomic write asserting our exact fencingToken, status DISPATCHING, and claimOwner: prevents stale worker overwrites
        let finalPersistenceSucceeded = false;
        if (this.paymentRepo.model && typeof this.paymentRepo.model.updateOne === 'function') {
          const updateRes = await this.paymentRepo.model.updateOne(
            {
              _id: new Types.ObjectId(paymentId),
              duplicateCaptures: {
                $elemMatch: {
                  providerTransactionId: duplicateTransactionId,
                  refundStatus: 'DISPATCHING',
                  claimOwner: workerToken,
                  refundFencingToken: fencingToken,
                },
              },
            },
            {
              $set: {
                'duplicateCaptures.$.refundStatus': 'REFUNDED',
                'duplicateCaptures.$.providerRefundId': providerRefundId,
                'duplicateCaptures.$.refundedAt': new Date(),
                'duplicateCaptures.$.claimOwner': null,
                'duplicateCaptures.$.claimExpiresAt': null,
                'duplicateCaptures.$.rawRefundResponse': providerResult.rawResponse || {},
                'duplicateCaptures.$.lastError': undefined,
              },
              $push: {
                'duplicateCaptures.$.refundHistory': {
                  attempt: currentAttempts,
                  timestamp: new Date(),
                  status: 'REFUNDED',
                },
              },
            },
          );

          if (updateRes.matchedCount === 0) {
            this.logger.error(
              `[STALE WORKER DETECTED] Worker ${workerToken} successfully called Paymob, but final persistence was rejected because status was no longer DISPATCHING or fencing token ${fencingToken}/owner was superseded!`,
            );
            return {
              success: false,
              status: 'RECONCILIATION_REQUIRED',
              duplicateTransactionId,
              providerRefundId,
              errorMessage:
                'Stale worker detected: final persistence rejected because record status was no longer DISPATCHING or ownership/fencing token was superseded',
              attempts: currentAttempts,
              fencingToken,
            };
          }

          existingEntry.refundStatus = 'REFUNDED';
          existingEntry.providerRefundId = providerRefundId;
          existingEntry.refundedAt = new Date();
          existingEntry.claimOwner = null;
          existingEntry.claimExpiresAt = null;
          existingEntry.rawRefundResponse = providerResult.rawResponse || {};
          existingEntry.lastError = undefined;
          if (!existingEntry.refundHistory) existingEntry.refundHistory = [];
          existingEntry.refundHistory.push({
            attempt: currentAttempts,
            timestamp: new Date(),
            status: 'REFUNDED',
          });
          finalPersistenceSucceeded = true;
        } else {
          if (
            existingEntry.refundStatus === 'DISPATCHING' &&
            existingEntry.claimOwner === workerToken &&
            existingEntry.refundFencingToken === fencingToken
          ) {
            existingEntry.refundStatus = 'REFUNDED';
            existingEntry.providerRefundId = providerRefundId;
            existingEntry.refundedAt = new Date();
            existingEntry.claimOwner = null;
            existingEntry.claimExpiresAt = null;
            existingEntry.rawRefundResponse = providerResult.rawResponse || {};
            existingEntry.lastError = undefined;
            if (!existingEntry.refundHistory) existingEntry.refundHistory = [];
            existingEntry.refundHistory.push({
              attempt: currentAttempts,
              timestamp: new Date(),
              status: 'REFUNDED',
            });
            await this.paymentRepo.updateOne(
              { _id: payment._id },
              { $set: { duplicateCaptures } },
            );
            finalPersistenceSucceeded = true;
          } else {
            return {
              success: false,
              status: 'RECONCILIATION_REQUIRED',
              duplicateTransactionId,
              providerRefundId,
              errorMessage:
                'Stale worker detected: in-memory state was no longer DISPATCHING or ownership/fencing token was superseded',
              attempts: currentAttempts,
              fencingToken,
            };
          }
        }

        if (this.paymentAttemptRepo) {
          const attempt = await this.paymentAttemptRepo.findByProviderTransactionId(
            'PAYMOB',
            duplicateTransactionId,
          );
          if (attempt) {
            await this.paymentAttemptRepo.updateOne(
              { _id: attempt._id },
              {
                $set: {
                  status: PaymentAttemptStatusEnum.CONFLICT,
                  errorMessage: `REFUNDED: Duplicate capture refunded under ID ${providerRefundId}`,
                  'providerMetadata.refundStatus': 'REFUNDED',
                  'providerMetadata.providerRefundId': providerRefundId,
                  'providerMetadata.refundedAt': new Date(),
                },
              },
            );
          }
        }

        this.logger.log(
          `[DUPLICATE REFUND SUCCESS] Duplicate transaction ${duplicateTransactionId} successfully refunded (Provider Refund ID: ${providerRefundId}).`,
        );

        return {
          success: true,
          status: 'REFUNDED',
          duplicateTransactionId,
          providerRefundId,
          attempts: currentAttempts,
          fencingToken,
        };
      } else if (
        providerResult?.status === 'UNKNOWN' ||
        providerResult?.status === 'RECONCILIATION_REQUIRED' ||
        providerResult?.isNetworkTimeout
      ) {
        // Timeout / Ambiguous Network Outcome: Do NOT blind retry!
        const errorMessage = providerResult?.errorMessage || 'Timeout / ambiguous network response from provider';

        existingEntry.refundStatus = 'RECONCILIATION_REQUIRED';
        existingEntry.lastError = errorMessage;
        existingEntry.claimOwner = null;
        existingEntry.claimExpiresAt = null;

        if (!existingEntry.refundHistory) existingEntry.refundHistory = [];
        existingEntry.refundHistory.push({
          attempt: currentAttempts,
          timestamp: new Date(),
          status: 'UNKNOWN',
          error: errorMessage,
        });

        // Update database with RECONCILIATION_REQUIRED
        if (this.paymentRepo.model && typeof this.paymentRepo.model.updateOne === 'function') {
          await this.paymentRepo.model.updateOne(
            {
              _id: new Types.ObjectId(paymentId),
              duplicateCaptures: {
                $elemMatch: {
                  providerTransactionId: duplicateTransactionId,
                  refundStatus: 'DISPATCHING',
                  claimOwner: workerToken,
                  refundFencingToken: fencingToken,
                },
              },
            },
            {
              $set: {
                'duplicateCaptures.$.refundStatus': 'RECONCILIATION_REQUIRED',
                'duplicateCaptures.$.lastError': errorMessage,
                'duplicateCaptures.$.claimOwner': null,
                'duplicateCaptures.$.claimExpiresAt': null,
              },
              $push: {
                'duplicateCaptures.$.refundHistory': {
                  attempt: currentAttempts,
                  timestamp: new Date(),
                  status: 'UNKNOWN',
                  error: errorMessage,
                },
              },
            },
          );
        } else {
          await this.paymentRepo.updateOne(
            { _id: payment._id },
            { $set: { duplicateCaptures } },
          );
        }

        // Immediate read inquiry post-timeout to check if provider executed it
        try {
          if (typeof this.paymobProvider.getTransaction === 'function') {
            const postTimeoutTxn = await this.paymobProvider.getTransaction(duplicateTransactionId);
            const timeoutInquiryRes = this.validateProviderInquiry(
              postTimeoutTxn,
              duplicateTransactionId,
              amountCents,
              targetCurrency,
            );

            if (timeoutInquiryRes.isValid && timeoutInquiryRes.isRefunded) {
              const providerRefundId = String(
                postTimeoutTxn.data?.refund_id ||
                  postTimeoutTxn.refund_id ||
                  postTimeoutTxn.id ||
                  `reconciled_${Date.now()}`,
              );

              existingEntry.refundStatus = 'REFUNDED';
              existingEntry.providerRefundId = providerRefundId;
              existingEntry.refundedAt = new Date();
              existingEntry.rawRefundResponse = postTimeoutTxn;

              if (this.paymentRepo.model && typeof this.paymentRepo.model.updateOne === 'function') {
                await this.paymentRepo.model.updateOne(
                  {
                    _id: new Types.ObjectId(paymentId),
                    'duplicateCaptures.providerTransactionId': duplicateTransactionId,
                  },
                  {
                    $set: {
                      'duplicateCaptures.$.refundStatus': 'REFUNDED',
                      'duplicateCaptures.$.providerRefundId': providerRefundId,
                      'duplicateCaptures.$.refundedAt': new Date(),
                      'duplicateCaptures.$.rawRefundResponse': postTimeoutTxn,
                    },
                  },
                );
              } else {
                await this.paymentRepo.updateOne(
                  { _id: payment._id },
                  { $set: { duplicateCaptures } },
                );
              }

              this.logger.log(
                `[DUPLICATE REFUND RECONCILED POST-TIMEOUT] Transaction ${duplicateTransactionId} confirmed refunded by post-timeout inquiry.`,
              );
              return {
                success: true,
                status: 'REFUNDED',
                duplicateTransactionId,
                providerRefundId,
                attempts: currentAttempts,
                fencingToken,
              };
            }
          }
        } catch (postInquiryErr: any) {
          this.logger.warn(`[DUPLICATE REFUND] Post-timeout inquiry failed: ${postInquiryErr.message}`);
        }

        this.logger.error(
          `[OPERATIONAL ALERT] Duplicate refund for Payment ${paymentId}, Transaction ${duplicateTransactionId} timed out (${errorMessage}). State marked RECONCILIATION_REQUIRED. Immediate manual inquiry required.`,
        );

        return {
          success: false,
          status: 'RECONCILIATION_REQUIRED',
          duplicateTransactionId,
          errorMessage,
          attempts: currentAttempts,
          fencingToken,
        };
      } else {
        // Explicit Provider Rejection handling
        const errorMessage = providerResult?.errorMessage || 'Unknown provider refund rejection';
        const finalStatus =
          currentAttempts >= DuplicateCaptureRefundService.MAX_RETRY_ATTEMPTS
            ? 'MANUAL_REVIEW_REQUIRED'
            : 'REFUND_FAILED';

        existingEntry.refundStatus = finalStatus;
        existingEntry.lastError = errorMessage;
        existingEntry.claimOwner = null;
        existingEntry.claimExpiresAt = null;

        if (!existingEntry.refundHistory) existingEntry.refundHistory = [];
        existingEntry.refundHistory.push({
          attempt: currentAttempts,
          timestamp: new Date(),
          status: 'FAILED',
          error: errorMessage,
        });

        if (this.paymentRepo.model && typeof this.paymentRepo.model.updateOne === 'function') {
          await this.paymentRepo.model.updateOne(
            {
              _id: new Types.ObjectId(paymentId),
              duplicateCaptures: {
                $elemMatch: {
                  providerTransactionId: duplicateTransactionId,
                  refundStatus: 'DISPATCHING',
                  claimOwner: workerToken,
                  refundFencingToken: fencingToken,
                },
              },
            },
            {
              $set: {
                'duplicateCaptures.$.refundStatus': finalStatus,
                'duplicateCaptures.$.lastError': errorMessage,
                'duplicateCaptures.$.claimOwner': null,
                'duplicateCaptures.$.claimExpiresAt': null,
              },
              $push: {
                'duplicateCaptures.$.refundHistory': {
                  attempt: currentAttempts,
                  timestamp: new Date(),
                  status: 'FAILED',
                  error: errorMessage,
                },
              },
            },
          );
        } else {
          await this.paymentRepo.updateOne(
            { _id: payment._id },
            { $set: { duplicateCaptures } },
          );
        }

        if (finalStatus === 'MANUAL_REVIEW_REQUIRED') {
          this.logger.error(
            `[OPERATIONAL ALERT] Unresolved duplicate capture for Payment ${paymentId}, Transaction ${duplicateTransactionId} failed after ${currentAttempts} attempts (${errorMessage})! Requires immediate manual financial intervention.`,
          );
        }

        return {
          success: false,
          status: finalStatus,
          duplicateTransactionId,
          errorMessage,
          attempts: currentAttempts,
          fencingToken,
        };
      }
    } finally {
      // Release Redis lock safely using workerToken
      if (redisLockAcquired && this.idempotencyService) {
        try {
          await this.idempotencyService.releaseLock(redisLockKey, workerToken);
        } catch (releaseErr: any) {
          this.logger.warn(`[REDIS LOCK RELEASE ERROR] Failed to release lock ${redisLockKey}: ${releaseErr.message}`);
        }
      }
    }
  }

  /**
   * Batch retry routine for un-dispatched duplicate refunds.
   * Strict Invariant: Only dispatches records in REQUIRES_REFUND that have 0 prior attempts.
   * Records with prior attempts, ambiguous responses, or failed states are strictly excluded from blind redispatch.
   */
  async retryPendingRefunds(): Promise<{ processed: number; succeeded: number; failed: number }> {
    const candidates = await this.paymentRepo.getAll({
      'duplicateCaptures.refundStatus': {
        $in: ['REQUIRES_REFUND'],
      },
    });

    let processed = 0;
    let succeeded = 0;
    let failed = 0;

    for (const payment of candidates) {
      for (const dc of payment.duplicateCaptures || []) {
        if (
          dc.refundStatus === 'REQUIRES_REFUND' &&
          (dc.refundAttempts || 0) === 0
        ) {
          processed++;
          const res = await this.executeRefundForDuplicate({
            paymentId: payment._id.toString(),
            duplicateTransactionId: dc.providerTransactionId,
            originalTransactionId: payment.providerTransactionId || payment.transactionId,
            amountCents: dc.amountCents,
            currency: dc.currency,
          });

          if (res.success) succeeded++;
          else failed++;
        }
      }
    }

    return { processed, succeeded, failed };
  }

  /**
   * Safe reconciliation routine for pending, failed, or dispatching records.
   * Queries Paymob for status and reconciles locally with ZERO external refund calls.
   */
  async reconcileUnresolvedRefunds(): Promise<{ checked: number; reconciled: number; unresolved: number }> {
    const candidates = await this.paymentRepo.getAll({
      'duplicateCaptures.refundStatus': {
        $in: ['REFUND_PENDING', 'REFUND_FAILED', 'RECONCILIATION_REQUIRED', 'DISPATCHING'],
      },
    });

    let checked = 0;
    let reconciled = 0;
    let unresolved = 0;

    for (const payment of candidates) {
      for (const dc of payment.duplicateCaptures || []) {
        if (['REFUND_PENDING', 'REFUND_FAILED', 'RECONCILIATION_REQUIRED', 'DISPATCHING'].includes(dc.refundStatus)) {
          checked++;
          try {
            // Inquiry BEFORE any external refund resend (PAY-07)
            if (this.paymobProvider?.getTransaction) {
              const remoteTxn = await this.paymobProvider.getTransaction(dc.providerTransactionId);
              if (!remoteTxn) {
                unresolved++;
                continue;
              }
              if (remoteTxn.is_refunded === true || remoteTxn.is_voided === true) {
                const validation = this.validateProviderInquiry(
                  remoteTxn,
                  dc.providerTransactionId,
                  dc.amountCents,
                  dc.currency,
                );
                if (!validation.isValid) {
                  unresolved++;
                  continue;
                }
                const terminalStatus = remoteTxn.is_refunded === true ? 'REFUNDED' : 'VOIDED';
                if (this.paymentRepo.model?.updateOne) {
                  await this.paymentRepo.model.updateOne(
                    {
                      _id: payment._id,
                      'duplicateCaptures.providerTransactionId': dc.providerTransactionId,
                      'duplicateCaptures.refundStatus': dc.refundStatus,
                    },
                    {
                      $set: {
                        'duplicateCaptures.$.refundStatus': terminalStatus,
                        'duplicateCaptures.$.refundedAt': new Date(),
                        'duplicateCaptures.$.claimOwner': null,
                        'duplicateCaptures.$.claimExpiresAt': null,
                      },
                    },
                  );
                }
                reconciled++;
                continue;
              }
              if (remoteTxn.success !== true) {
                unresolved++;
                continue;
              }
            }
            const res = await this.executeRefundForDuplicate({
              paymentId: payment._id.toString(),
              duplicateTransactionId: dc.providerTransactionId,
              originalTransactionId: payment.providerTransactionId || payment.transactionId,
              amountCents: dc.amountCents,
              currency: dc.currency,
            });
            if (res.success) reconciled++;
            else unresolved++;
          } catch {
            unresolved++;
          }
        }
      }
    }

    return { checked, reconciled, unresolved };
  }

  /**
   * Operational monitoring: Fetch unresolved duplicate captures requiring attention
   */
  async getUnresolvedDuplicateCaptures(): Promise<any[]> {
    const payments = await this.paymentRepo.getAll({
      'duplicateCaptures.refundStatus': {
        $in: [
          'REQUIRES_REFUND',
          'CLAIMED',
          'DISPATCHING',
          'REFUND_PENDING',
          'REFUND_FAILED',
          'MANUAL_REVIEW_REQUIRED',
          'RECONCILIATION_REQUIRED',
        ],
      },
    });

    return payments.map((p) => ({
      paymentId: p._id.toString(),
      mainOrderId: p.mainOrderId?.toString(),
      originalTransactionId: p.providerTransactionId || p.transactionId,
      unresolvedDuplicates: (p.duplicateCaptures || [])
        .filter((dc: any) =>
          [
            'REQUIRES_REFUND',
            'CLAIMED',
            'DISPATCHING',
            'REFUND_PENDING',
            'REFUND_FAILED',
            'MANUAL_REVIEW_REQUIRED',
            'RECONCILIATION_REQUIRED',
          ].includes(dc.refundStatus),
        )
        .map((dc: any) => ({
          providerTransactionId: dc.providerTransactionId,
          amountCents: dc.amountCents,
          currency: dc.currency,
          refundStatus: dc.refundStatus,
          capturedAt: dc.capturedAt,
          refundAttempts: dc.refundAttempts,
          lastError: dc.lastError ? String(dc.lastError).slice(0, 200) : undefined,
        })),
    }));
  }
}
