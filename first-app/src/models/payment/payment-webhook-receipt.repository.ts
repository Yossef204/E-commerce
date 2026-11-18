import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';
import { AbstractRepo } from '../abstract.repository';
import {
  PaymentWebhookReceipt,
  TPaymentWebhookReceipt,
  WebhookReceiptStatusEnum,
} from './payment-webhook-receipt.schema';

export interface RegisterReceiptParams {
  gateway: string;
  transactionId: string;
  orderIdentifier: string;
  amountCents: number;
  currency: string;
  payloadFingerprint: string;
  lockOwnerToken?: string;
  leaseTtlMs?: number;
}

export interface RegisterReceiptResult {
  isFirstAttempt: boolean;
  receipt: TPaymentWebhookReceipt;
}

@Injectable()
export class PaymentWebhookReceiptRepo extends AbstractRepo<TPaymentWebhookReceipt> {
  private readonly receiptLogger = new Logger(PaymentWebhookReceiptRepo.name);

  constructor(
    @InjectModel(PaymentWebhookReceipt.name)
    receiptModel: Model<TPaymentWebhookReceipt>,
  ) {
    super(receiptModel);
  }

  /**
   * Atomically register incoming webhook receipt with durable DB constraint and initial lease.
   * Leverages MongoDB { gateway: 1, transactionId: 1 } unique index.
   * If a duplicate arrives, catches E11000 and retrieves existing receipt.
   */
  async registerReceipt(
    params: RegisterReceiptParams,
  ): Promise<RegisterReceiptResult> {
    const leaseTtl = params.leaseTtlMs || 60000;
    const now = new Date();
    const leaseExpiresAt = new Date(now.getTime() + leaseTtl);

    try {
      const created = await this.model.create({
        gateway: params.gateway,
        transactionId: params.transactionId,
        orderIdentifier: params.orderIdentifier,
        amountCents: params.amountCents,
        currency: params.currency,
        payloadFingerprint: params.payloadFingerprint,
        lockOwnerToken: params.lockOwnerToken,
        leaseOwnerToken: params.lockOwnerToken,
        fencingToken: 1,
        leaseExpiresAt,
        status: WebhookReceiptStatusEnum.PROCESSING,
        firstReceivedAt: now,
        attempts: 1,
      });

      return {
        isFirstAttempt: true,
        receipt: created,
      };
    } catch (err: any) {
      const isDuplicateKey =
        err?.code === 11000 ||
        (err?.name === 'MongoServerError' && err?.message?.includes('E11000'));

      if (isDuplicateKey) {
        this.receiptLogger.log(
          `[DURABLE IDEMPOTENCY] Transaction ${params.transactionId} already registered. Fetching existing receipt.`,
        );

        const existing = await this.model.findOne({
          gateway: params.gateway,
          transactionId: params.transactionId,
        });

        if (existing) {
          await this.model.updateOne(
            { _id: existing._id },
            { $inc: { attempts: 1 } },
          );
          existing.attempts = (existing.attempts || 1) + 1;

          return {
            isFirstAttempt: false,
            receipt: existing,
          };
        }
      }

      throw err;
    }
  }

  /**
   * Atomically takeover a stalled receipt lease whose lease has expired (>60s).
   * Monotonically increments fencingToken so any previous stalled worker is fenced out.
   */
  async takeoverStaleLease(
    receiptId: Types.ObjectId,
    currentFencingToken: number,
    newOwnerToken: string,
    leaseTtlMs = 60000,
  ): Promise<TPaymentWebhookReceipt | null> {
    const now = new Date();
    const newExpiresAt = new Date(now.getTime() + leaseTtlMs);

    const updated = await this.model.findOneAndUpdate(
      {
        _id: receiptId,
        status: WebhookReceiptStatusEnum.PROCESSING,
        $and: [
          {
            $or: [
              { fencingToken: currentFencingToken },
              { fencingToken: { $exists: false } },
              { fencingToken: null },
            ],
          },
          {
            $or: [
              { leaseExpiresAt: { $lte: now } },
              { leaseExpiresAt: null },
              { leaseExpiresAt: { $exists: false } },
            ],
          },
        ],
      },
      {
        $set: {
          leaseOwnerToken: newOwnerToken,
          lockOwnerToken: newOwnerToken,
          leaseExpiresAt: newExpiresAt,
        },
        $inc: {
          fencingToken: 1,
          attempts: 1,
        },
      },
      { new: true },
    );

    if (updated) {
      this.receiptLogger.warn(
        `[LEASE FENCING TAKEOVER] Receipt ${receiptId} lease successfully acquired by new worker. fencingToken incremented to ${updated.fencingToken}`,
      );
    } else {
      this.receiptLogger.warn(
        `[LEASE FENCING REJECTED] Could not takeover lease for receipt ${receiptId}. Either already taken over or status changed.`,
      );
    }

    return updated;
  }

  /**
   * Verify whether the specified worker currently holds the active, unexpired lease.
   */
  async assertActiveLease(
    receiptId: Types.ObjectId,
    fencingToken: number,
    leaseOwnerToken: string,
  ): Promise<boolean> {
    const now = new Date();
    const receipt = await this.model.findOne({
      _id: receiptId,
      status: WebhookReceiptStatusEnum.PROCESSING,
      $and: [
        {
          $or: [
            { fencingToken },
            { fencingToken: { $exists: false } },
            { fencingToken: null },
          ],
        },
        {
          $or: [
            { leaseOwnerToken },
            { leaseOwnerToken: { $exists: false } },
            { leaseOwnerToken: null },
          ],
        },
        {
          $or: [
            { leaseExpiresAt: { $gt: now } },
            { leaseExpiresAt: null },
            { leaseExpiresAt: { $exists: false } },
          ],
        },
      ],
    });

    return Boolean(receipt);
  }

  /**
   * Atomically mark receipt as successfully processed.
   * If fencingToken and leaseOwnerToken are provided, guarantees only the lease owner can commit.
   */
  async markSuccess(
    receiptId: Types.ObjectId,
    fencingToken?: number,
    leaseOwnerToken?: string,
    mainOrderId?: Types.ObjectId,
    paymentId?: Types.ObjectId,
    session?: ClientSession,
  ): Promise<boolean> {
    const filter: Record<string, any> = { _id: receiptId };
    if (fencingToken !== undefined && leaseOwnerToken !== undefined) {
      filter.$and = [
        {
          $or: [
            { fencingToken },
            { fencingToken: { $exists: false } },
            { fencingToken: null },
          ],
        },
        {
          $or: [
            { leaseOwnerToken },
            { leaseOwnerToken: { $exists: false } },
            { leaseOwnerToken: null },
          ],
        },
      ];
      filter.status = WebhookReceiptStatusEnum.PROCESSING;
    }

    const res = await this.model.updateOne(
      filter,
      {
        $set: {
          status: WebhookReceiptStatusEnum.PROCESSED_SUCCESS,
          processedAt: new Date(),
          mainOrderId: mainOrderId || null,
          paymentId: paymentId || null,
        },
      },
      { session },
    );

    const committed = res.modifiedCount > 0;
    if (!committed && fencingToken !== undefined) {
      this.receiptLogger.error(
        `[FENCING VIOLATION] Stale worker (fencingToken: ${fencingToken}, token: ${leaseOwnerToken}) blocked from committing PROCESSED_SUCCESS for receipt ${receiptId}`,
      );
    }

    return committed;
  }

  /**
   * Atomically mark receipt as failed.
   * If fencingToken and leaseOwnerToken are provided, guarantees only the lease owner can commit.
   */
  async markFailed(
    receiptId: Types.ObjectId,
    reason: string,
    isReconciliation = false,
    fencingToken?: number,
    leaseOwnerToken?: string,
    session?: ClientSession,
  ): Promise<boolean> {
    const filter: Record<string, any> = { _id: receiptId };
    if (fencingToken !== undefined && leaseOwnerToken !== undefined) {
      filter.fencingToken = fencingToken;
      filter.leaseOwnerToken = leaseOwnerToken;
      filter.status = WebhookReceiptStatusEnum.PROCESSING;
    }

    const res = await this.model.updateOne(
      filter,
      {
        $set: {
          status: isReconciliation
            ? WebhookReceiptStatusEnum.RECONCILIATION_FAILED
            : WebhookReceiptStatusEnum.PROCESSED_FAILED,
          failureReason: reason,
        },
      },
      { session },
    );

    const committed = res.modifiedCount > 0;
    if (!committed && fencingToken !== undefined) {
      this.receiptLogger.error(
        `[FENCING VIOLATION] Stale worker (fencingToken: ${fencingToken}, token: ${leaseOwnerToken}) blocked from committing failure for receipt ${receiptId}`,
      );
    }

    return committed;
  }

  /**
   * Mark receipt as conflict detected (e.g. payload tampering on duplicate transaction ID)
   */
  async markConflict(
    receiptId: Types.ObjectId,
    reason: string,
  ): Promise<void> {
    await this.model.updateOne(
      { _id: receiptId },
      {
        $set: {
          status: WebhookReceiptStatusEnum.CONFLICT_DETECTED,
          failureReason: reason,
        },
      },
    );
  }
}
