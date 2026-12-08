import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { AbstractRepo } from '../abstract.repository';
import { Payment, ProviderRefundStatusEnum, TPayment } from './payment.schema';

@Injectable()
export class PaymentRepo extends AbstractRepo<TPayment> {
  constructor(@InjectModel(Payment.name) paymentModel: Model<TPayment>) {
    super(paymentModel);
  }

  /**
   * Atomically acquire the provider refund lock.
   * Matches strictly when status is IDLE (or null for legacy docs).
   * Note: An expired lease on DISPATCHING NEVER permits acquisition.
   */
  async acquireRefundLock(
    paymentId: Types.ObjectId,
    returnId: Types.ObjectId,
    lockToken: string,
    ttlMs = 60000,
  ): Promise<boolean> {
    const result = await this._model
      .updateOne(
        {
          _id: paymentId,
          providerRefundStatus: { $in: [null, ProviderRefundStatusEnum.IDLE] },
        },
        {
          $set: {
            providerRefundStatus: ProviderRefundStatusEnum.DISPATCHING,
            providerRefundLockToken: lockToken,
            providerRefundLockExpiresAt: new Date(Date.now() + ttlMs),
            activeRefundReturnId: returnId,
          },
        },
      )
      .exec();

    return result.modifiedCount > 0;
  }

  /**
   * Pre-dispatch heartbeat: renews lock expiry immediately before external HTTP dispatch.
   * Strictly verifies current lockToken and DISPATCHING state.
   */
  async renewRefundLock(
    paymentId: Types.ObjectId,
    lockToken: string,
    ttlMs = 60000,
  ): Promise<boolean> {
    const result = await this._model
      .updateOne(
        {
          _id: paymentId,
          providerRefundStatus: ProviderRefundStatusEnum.DISPATCHING,
          providerRefundLockToken: lockToken,
        },
        {
          $set: {
            providerRefundLockExpiresAt: new Date(Date.now() + ttlMs),
          },
        },
      )
      .exec();

    return result.modifiedCount > 0;
  }

  /**
   * Quarantines provider lock on network timeout, 5xx, or ambiguous delta.
   * Strictly matches current lockToken and DISPATCHING state.
   */
  async quarantineRefundLock(
    paymentId: Types.ObjectId,
    lockToken: string,
    errorReason: string,
  ): Promise<boolean> {
    const result = await this._model
      .updateOne(
        {
          _id: paymentId,
          providerRefundStatus: ProviderRefundStatusEnum.DISPATCHING,
          providerRefundLockToken: lockToken,
        },
        {
          $set: {
            providerRefundStatus: ProviderRefundStatusEnum.QUARANTINED,
            lastRefundError: errorReason,
          },
        },
      )
      .exec();

    return result.modifiedCount > 0;
  }

  /**
   * Releases provider lock to IDLE after confirmed ReturnRequest finalization.
   * Safely enables subsequent independent partial refunds against the same payment.
   */
  async releaseRefundLock(
    paymentId: Types.ObjectId,
    lockToken: string,
  ): Promise<boolean> {
    const result = await this._model
      .updateOne(
        {
          _id: paymentId,
          providerRefundStatus: ProviderRefundStatusEnum.DISPATCHING,
          providerRefundLockToken: lockToken,
        },
        {
          $set: {
            providerRefundStatus: ProviderRefundStatusEnum.IDLE,
          },
          $unset: {
            providerRefundLockToken: 1,
            providerRefundLockExpiresAt: 1,
            activeRefundReturnId: 1,
          },
        },
      )
      .exec();

    return result.modifiedCount > 0;
  }
}
