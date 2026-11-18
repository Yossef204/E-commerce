import {
  Injectable,
  Logger,
  ConflictException,
} from '@nestjs/common';
import { Connection } from 'mongoose';
import { InjectConnection } from '@nestjs/mongoose';
import { PaymentAttemptRepo } from '../../models/payment/payment-attempt.repository';
import { PaymentRepo } from '../../models/payment/payment.repository';
import { MainOrderRepo } from '../../models/order/main-order.repository';
import { EntityOrderRepo } from '../../models/order/entity-order.repository';
import { StockReservationRepo } from '../../models/inventory/stock-reservation.repository';
import { InventoryRepo } from '../../models/inventory/inventory.repository';
import { PaymentOutboxService } from './payment-outbox.service';
import { PaymobPaymentProvider } from '../../shared/payment/providers/paymob.payment-provider';
import { runSafeTransaction } from '../../common/utils/transaction.util';
import { PaymentAttemptStatusEnum, TPaymentAttempt } from '../../models/payment/payment-attempt.schema';
import { PaymentStatusEnum } from '../../common/enums/payment-status.enum';
import { MainOrderStatusEnum } from '../../common/enums/main-order-status.enum';
import { EntityOrderStatusEnum } from '../../common/enums/entity-order-status.enum';

export interface ReconciliationOutcome {
  success: boolean;
  status:
    | 'CAPTURED_AND_PAID'
    | 'LATE_CAPTURE_QUARANTINED'
    | 'RESOLVED_FAILED'
    | 'INCONCLUSIVE'
    | 'EXHAUSTED'
    | 'CLAIM_SKIPPED';
  attemptId: string;
  orderId?: string;
  transactionId?: string;
  reason?: string;
}

@Injectable()
export class PaymentReconciliationService {
  private readonly logger = new Logger(PaymentReconciliationService.name);
  public static readonly DEFAULT_LEASE_MS = 60000; // 60 seconds bounded lease
  public static readonly MAX_RECONCILIATION_ATTEMPTS = 5;

  constructor(
    @InjectConnection() private readonly connection: Connection,
    private readonly paymentAttemptRepo: PaymentAttemptRepo,
    private readonly paymentRepo: PaymentRepo,
    private readonly mainOrderRepo: MainOrderRepo,
    private readonly entityOrderRepo: EntityOrderRepo,
    private readonly stockReservationRepo: StockReservationRepo,
    private readonly inventoryRepo: InventoryRepo,
    private readonly paymentOutboxService: PaymentOutboxService,
    private readonly paymobProvider: PaymobPaymentProvider,
  ) {}

  /**
   * Scans and reconciles unresolved payment attempts that timed out.
   */
  async reconcileUnresolvedAttempts(
    workerId: string = `worker-${process.pid}-${Date.now()}`,
    limit: number = 10,
  ): Promise<{
    processed: number;
    resolvedSuccess: number;
    resolvedFailed: number;
    quarantined: number;
    stillPending: number;
    skipped: number;
  }> {
    const unresolved = await this.paymentAttemptRepo.findUnresolvedTimeoutAttempts(limit);
    let resolvedSuccess = 0;
    let resolvedFailed = 0;
    let quarantined = 0;
    let stillPending = 0;
    let skipped = 0;

    for (const attempt of unresolved) {
      try {
        const result = await this.reconcileAttempt(attempt, workerId);
        switch (result.status) {
          case 'CAPTURED_AND_PAID':
            resolvedSuccess++;
            break;
          case 'LATE_CAPTURE_QUARANTINED':
            quarantined++;
            break;
          case 'RESOLVED_FAILED':
            resolvedFailed++;
            break;
          case 'CLAIM_SKIPPED':
            skipped++;
            break;
          case 'INCONCLUSIVE':
          case 'EXHAUSTED':
          default:
            stillPending++;
            break;
        }
      } catch (err: any) {
        this.logger.error(
          `[Reconciliation Worker] Error reconciling attempt ${attempt.attemptId}: ${err.message}`,
          err.stack,
        );
        stillPending++;
      }
    }

    return {
      processed: unresolved.length,
      resolvedSuccess,
      resolvedFailed,
      quarantined,
      stillPending,
      skipped,
    };
  }

  /**
   * Reconciles a single payment attempt using two-phase distributed verification.
   */
  async reconcileAttempt(
    attempt: TPaymentAttempt | any,
    workerId: string = `worker-${process.pid}-${Date.now()}`,
  ): Promise<ReconciliationOutcome> {
    const attemptId = attempt.attemptId;

    // Phase 1: Atomically claim attempt with bounded lease
    const claimed = await this.paymentAttemptRepo.claimAttemptForReconciliation(
      attemptId,
      workerId,
      PaymentReconciliationService.DEFAULT_LEASE_MS,
    );

    if (!claimed) {
      this.logger.debug(
        `[Reconciliation Worker] Attempt ${attemptId} could not be claimed (lease active or already resolved). Skipping.`,
      );
      return {
        success: false,
        status: 'CLAIM_SKIPPED',
        attemptId,
        reason: 'Attempt lease is currently active or attempt was resolved by another worker',
      };
    }

    // Phase 2: Remote gateway inquiry outside MongoDB transaction
    const providerTxnId = claimed.providerTransactionId || claimed.providerMetadata?.providerTransactionId;
    const providerOrderId = claimed.providerOrderId || claimed.providerMetadata?.providerOrderId;

    let remoteTxn: any = null;

    if (providerTxnId) {
      remoteTxn = await this.paymobProvider.getTransaction(providerTxnId);
    } else if (providerOrderId) {
      const txns = await this.paymobProvider.inquireOrderTransactions(providerOrderId);
      if (Array.isArray(txns) && txns.length > 0) {
        remoteTxn = txns.find(
          (t: any) => t.success === true && !t.is_voided && !t.is_refunded,
        ) || txns[txns.length - 1];
      }
    }

    const currentAttempts = claimed.providerMetadata?.reconciliationAttempts || 1;

    // Handle inconclusive remote result
    if (!remoteTxn) {
      if (currentAttempts >= PaymentReconciliationService.MAX_RECONCILIATION_ATTEMPTS) {
        this.logger.warn(
          `[Reconciliation Worker] Max reconciliation attempts reached (${currentAttempts}) for attempt ${attemptId}. Transitioning to CONFLICT / REQUIRES_MANUAL_REVIEW.`,
        );
        await this.paymentAttemptRepo.updateOne(
          { _id: claimed._id },
          {
            $set: {
              status: PaymentAttemptStatusEnum.CONFLICT,
              errorMessage: `RECONCILIATION_EXHAUSTED: Remote transaction status inconclusive after ${currentAttempts} attempts`,
              'providerMetadata.requiresManualReview': true,
            },
          },
        );
        return {
          success: false,
          status: 'EXHAUSTED',
          attemptId,
          reason: 'Remote status inconclusive and retry budget exhausted',
        };
      }

      this.logger.debug(
        `[Reconciliation Worker] Remote inquiry inconclusive for attempt ${attemptId} (attempt ${currentAttempts}/${PaymentReconciliationService.MAX_RECONCILIATION_ATTEMPTS}). Will retry after lease expiry.`,
      );
      return {
        success: false,
        status: 'INCONCLUSIVE',
        attemptId,
        reason: 'Remote status inconclusive',
      };
    }

    // Check remote transaction status
    const isSuccess =
      remoteTxn.success === true &&
      !remoteTxn.is_voided &&
      !remoteTxn.is_refunded &&
      (remoteTxn.pending === false || remoteTxn.pending === undefined);

    const isFailed =
      remoteTxn.success === false ||
      remoteTxn.is_voided === true ||
      remoteTxn.is_refunded === true;

    // Phase 3: Transactional state transition inside MongoDB transaction
    if (isSuccess) {
      const txnIdStr = String(remoteTxn.id || providerTxnId);
      const paymobOrderStr = String(remoteTxn.order?.id || providerOrderId || '');

      let outcomeStatus: 'CAPTURED_AND_PAID' | 'LATE_CAPTURE_QUARANTINED' = 'CAPTURED_AND_PAID';

      await runSafeTransaction(this.connection, async (session) => {
        const mainOrder = await this.mainOrderRepo.getOne(
          { _id: claimed.orderId },
          undefined,
          { session },
        );
        const payment = await this.paymentRepo.getOne(
          { _id: claimed.paymentId },
          undefined,
          { session },
        );

        if (!mainOrder || !payment) {
          throw new ConflictException(
            `MainOrder or Payment missing for attempt ${attemptId} during reconciliation`,
          );
        }

        // LATE CAPTURE AFTER ORDER CANCELLATION POLICY
        if (mainOrder.status === MainOrderStatusEnum.CANCELLED) {
          this.logger.warn(
            `[SECURITY AUDIT] Reconciled remote SUCCESS for CANCELLED Order #${mainOrder.orderNumber} (attempt: ${attemptId}, txn: ${txnIdStr}). Quarantining for refund with zero stock re-reservation.`,
          );

          await this.paymentRepo.updateOne(
            { _id: payment._id },
            {
              status: PaymentStatusEnum.REQUIRES_MANUAL_REVIEW,
              transactionId: txnIdStr,
              $push: {
                statusHistory: {
                  status: PaymentStatusEnum.REQUIRES_MANUAL_REVIEW,
                  updatedAt: new Date(),
                  note: `Late capture discovered during reconciliation for CANCELLED order via txn ${txnIdStr}. Quarantined for refund.`,
                },
              },
            },
            { session },
          );

          await this.paymentAttemptRepo.updateOne(
            { _id: claimed._id },
            {
              $set: {
                status: PaymentAttemptStatusEnum.SUCCESS,
                providerTransactionId: txnIdStr,
                providerOrderId: paymobOrderStr,
                'providerMetadata.lateCaptureAfterCancellation': true,
                'providerMetadata.reconciledAt': new Date(),
              },
            },
            { session },
          );

          await this.paymentOutboxService.enqueue(
            'payment.late_capture_cancelled_order',
            payment._id.toString(),
            {
              paymentId: payment._id.toString(),
              mainOrderId: mainOrder._id.toString(),
              orderNumber: mainOrder.orderNumber,
              transactionId: txnIdStr,
              amountCents: Math.round(Number(remoteTxn.amount_cents || claimed.amountCents || 0)),
              currency: remoteTxn.currency || claimed.currency || 'EGP',
            },
            session,
          );

          outcomeStatus = 'LATE_CAPTURE_QUARANTINED';
          return;
        }

        // If order is active and payment is not already captured: commit reservations & fulfill
        if (payment.status !== PaymentStatusEnum.CAPTURED) {
          const activeReservations = await this.stockReservationRepo.findActiveByOrderId(
            mainOrder._id,
            { session },
          );
          const entityOrders = await this.entityOrderRepo.getAll(
            { mainOrderId: mainOrder._id },
            undefined,
            { session },
          );

          const expectedItemMap = new Map<string, number>();
          for (const eo of entityOrders) {
            for (const item of eo.items || []) {
              const s = (item.sku || '').trim();
              expectedItemMap.set(s, (expectedItemMap.get(s) || 0) + item.quantity);
            }
          }

          if (activeReservations.length === 0 && expectedItemMap.size > 0) {
            throw new ConflictException(
              `No active stock reservations found for order #${mainOrder.orderNumber} during reconciliation`,
            );
          }

          const reservedItemMap = new Map<string, number>();
          for (const res of activeReservations) {
            const s = res.sku.trim();
            reservedItemMap.set(s, (reservedItemMap.get(s) || 0) + res.quantity);
          }

          if (reservedItemMap.size !== expectedItemMap.size) {
            throw new ConflictException(
              `Stock reservation SKU count mismatch for order #${mainOrder.orderNumber}: expected ${expectedItemMap.size}, found ${reservedItemMap.size}`,
            );
          }

          for (const [sku, expectedQty] of expectedItemMap.entries()) {
            const reservedQty = reservedItemMap.get(sku);
            if (reservedQty === undefined || reservedQty !== expectedQty) {
              throw new ConflictException(
                `Stock reservation quantity mismatch for SKU ${sku}: expected ${expectedQty}, reserved ${reservedQty}`,
              );
            }
          }

          // Atomically commit dual-key inventory
          for (const res of activeReservations) {
            const commRes = await this.stockReservationRepo.commitReservationAtomic(
              mainOrder._id,
              res.sku,
              { session },
            );
            if (!commRes) {
              throw new ConflictException(
                `Failed to commit reservation for SKU ${res.sku}: reservation not RESERVED`,
              );
            }

            const commStock = await this.inventoryRepo.commitStockAtomic(
              res.sku,
              res.quantity,
              { session },
            );
            if (!commStock) {
              throw new ConflictException(
                `Failed to commit stock for SKU ${res.sku}: insufficient reservedStock`,
              );
            }
          }

          // Mark Payment CAPTURED
          await this.paymentRepo.updateOne(
            { _id: payment._id, status: { $ne: PaymentStatusEnum.CAPTURED } },
            {
              status: PaymentStatusEnum.CAPTURED,
              transactionId: txnIdStr,
              $push: {
                statusHistory: {
                  status: PaymentStatusEnum.CAPTURED,
                  updatedAt: new Date(),
                  note: `Captured via PaymentReconciliationService (Txn ${txnIdStr})`,
                },
              },
            },
            { session },
          );

          // Mark MainOrder PAID
          await this.mainOrderRepo.updateOne(
            { _id: mainOrder._id, status: MainOrderStatusEnum.PENDING_PAYMENT },
            {
              status: MainOrderStatusEnum.PAID,
              paymentStatus: PaymentStatusEnum.CAPTURED,
              paidAt: new Date(),
            },
            { session },
          );

          // Confirm EntityOrders
          for (const eo of entityOrders) {
            await this.entityOrderRepo.updateOne(
              { _id: eo._id },
              { status: EntityOrderStatusEnum.CONFIRMED },
              { session },
            );
          }

          // Enqueue outbox event
          await this.paymentOutboxService.enqueue(
            'payment.captured',
            payment._id.toString(),
            {
              paymentId: payment._id.toString(),
              mainOrderId: mainOrder._id.toString(),
              orderNumber: mainOrder.orderNumber,
              transactionId: txnIdStr,
              amountCents: Math.round(Number(remoteTxn.amount_cents || claimed.amountCents || 0)),
            },
            session,
          );
        }

        // Mark PaymentAttempt SUCCESS
        await this.paymentAttemptRepo.updateOne(
          { _id: claimed._id },
          {
            $set: {
              status: PaymentAttemptStatusEnum.SUCCESS,
              providerTransactionId: txnIdStr,
              providerOrderId: paymobOrderStr,
              'providerMetadata.reconciledAt': new Date(),
              'providerMetadata.capturedAt': new Date(),
            },
          },
          { session },
        );

        outcomeStatus = 'CAPTURED_AND_PAID';
      });

      return {
        success: true,
        status: outcomeStatus,
        attemptId,
        orderId: claimed.orderId.toString(),
        transactionId: txnIdStr,
      };
    }

    if (isFailed) {
      const errorMsg =
        remoteTxn.data?.message ||
        remoteTxn.txn_response_code ||
        `Transaction failed or voided with provider`;

      await this.paymentAttemptRepo.updateOne(
        { _id: claimed._id },
        {
          $set: {
            status: PaymentAttemptStatusEnum.FAILED,
            providerTransactionId: remoteTxn.id ? String(remoteTxn.id) : undefined,
            errorMessage: errorMsg,
            'providerMetadata.reconciledAt': new Date(),
          },
        },
      );

      await this.paymentRepo.updateOne(
        { _id: claimed.paymentId, status: PaymentStatusEnum.PENDING },
        {
          status: PaymentStatusEnum.FAILED,
          $push: {
            statusHistory: {
              status: PaymentStatusEnum.FAILED,
              updatedAt: new Date(),
              note: `Marked FAILED via PaymentReconciliationService: ${errorMsg}`,
            },
          },
        },
      );

      return {
        success: true,
        status: 'RESOLVED_FAILED',
        attemptId,
        orderId: claimed.orderId.toString(),
        reason: errorMsg,
      };
    }

    return {
      success: false,
      status: 'INCONCLUSIVE',
      attemptId,
      orderId: claimed.orderId.toString(),
      reason: 'Transaction state neither conclusive success nor failure',
    };
  }
}
