import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { AbstractRepo } from '../abstract.repository';
import {
  PaymentAttempt,
  TPaymentAttempt,
  PaymentAttemptStatusEnum,
} from './payment-attempt.schema';

@Injectable()
export class PaymentAttemptRepo extends AbstractRepo<TPaymentAttempt> {
  private readonly logger = new Logger(PaymentAttemptRepo.name);

  constructor(
    @InjectModel(PaymentAttempt.name)
    paymentAttemptModel: Model<TPaymentAttempt>,
  ) {
    super(paymentAttemptModel);
  }

  async findByAttemptId(attemptId: string): Promise<TPaymentAttempt | null> {
    return this.model.findOne({ attemptId }).exec();
  }

  async findByMerchantReference(
    provider: string,
    merchantOrderReference: string,
  ): Promise<TPaymentAttempt | null> {
    return this.model
      .findOne({
        provider: provider.toUpperCase(),
        merchantOrderReference,
      })
      .exec();
  }

  async findByProviderOrderId(
    provider: string,
    providerOrderId: string,
  ): Promise<TPaymentAttempt | null> {
    return this.model
      .findOne({
        provider: provider.toUpperCase(),
        providerOrderId,
      })
      .exec();
  }

  async findByProviderTransactionId(
    provider: string,
    providerTransactionId: string,
  ): Promise<TPaymentAttempt | null> {
    return this.model
      .findOne({
        provider: provider.toUpperCase(),
        providerTransactionId,
      })
      .exec();
  }

  async findLatestAttemptForPayment(
    paymentId: Types.ObjectId | string,
  ): Promise<TPaymentAttempt | null> {
    return this.model
      .findOne({ paymentId })
      .sort({ createdAt: -1 })
      .exec();
  }

  async findSuccessfulAttemptForPayment(
    paymentId: Types.ObjectId | string,
  ): Promise<TPaymentAttempt | null> {
    return this.model
      .findOne({
        paymentId,
        status: PaymentAttemptStatusEnum.SUCCESS,
      })
      .exec();
  }

  /**
   * Discovers unresolved payment attempts marked with gateway timeout that require reconciliation.
   */
  async findUnresolvedTimeoutAttempts(limit: number = 10): Promise<TPaymentAttempt[]> {
    const now = new Date();
    return this.model
      .find({
        status: {
          $in: [
            PaymentAttemptStatusEnum.PENDING,
            PaymentAttemptStatusEnum.INITIATED,
          ],
        },
        'providerMetadata.gatewayTimeout': true,
        $or: [
          { 'providerMetadata.reconciliationLeaseExpiresAt': { $exists: false } },
          { 'providerMetadata.reconciliationLeaseExpiresAt': { $lt: now } },
        ],
        $and: [
          {
            $or: [
              { 'providerMetadata.reconciliationAttempts': { $exists: false } },
              { 'providerMetadata.reconciliationAttempts': { $lt: 5 } },
            ],
          },
        ],
      })
      .sort({ createdAt: 1 })
      .limit(limit)
      .exec();
  }

  /**
   * Atomically claims an unresolved payment attempt with a bounded lease for reconciliation.
   */
  async claimAttemptForReconciliation(
    attemptId: string,
    workerId: string,
    leaseMs: number = 60000,
  ): Promise<TPaymentAttempt | null> {
    const now = new Date();
    const leaseExpiresAt = new Date(now.getTime() + leaseMs);
    return this.model
      .findOneAndUpdate(
        {
          attemptId,
          status: { $in: [PaymentAttemptStatusEnum.PENDING, PaymentAttemptStatusEnum.INITIATED] },
          $or: [
            { 'providerMetadata.reconciliationLeaseExpiresAt': { $exists: false } },
            { 'providerMetadata.reconciliationLeaseExpiresAt': { $lt: now } },
          ],
        },
        {
          $set: {
            'providerMetadata.reconciliationWorkerId': workerId,
            'providerMetadata.reconciliationLeaseExpiresAt': leaseExpiresAt,
          },
          $inc: {
            'providerMetadata.reconciliationAttempts': 1,
          },
        },
        { new: true },
      )
      .exec();
  }
}
