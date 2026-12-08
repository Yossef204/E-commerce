import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';
import { AbstractRepo } from '../abstract.repository';
import {
  OutboxStatusEnum,
  PaymentOutbox,
  TPaymentOutbox,
} from './payment-outbox.schema';

@Injectable()
export class PaymentOutboxRepo extends AbstractRepo<TPaymentOutbox> {
  private readonly outboxLogger = new Logger(PaymentOutboxRepo.name);

  constructor(
    @InjectModel(PaymentOutbox.name)
    outboxModel: Model<TPaymentOutbox>,
  ) {
    super(outboxModel);
  }

  /**
   * Atomically enqueue event in the outbox collection within the database transaction
   */
  async enqueue(
    event: {
      eventId: string;
      eventType: string;
      aggregateId: string;
      payload: Record<string, any>;
    },
    session?: ClientSession,
  ): Promise<TPaymentOutbox> {
    const docs = await this.model.create(
      [
        {
          eventId: event.eventId,
          eventType: event.eventType,
          aggregateId: event.aggregateId,
          payload: event.payload,
          status: OutboxStatusEnum.PENDING,
          retryCount: 0,
        },
      ],
      { session },
    );
    return docs[0];
  }

  /**
   * Fetch pending outbox events for publication
   */
  async fetchPending(limit = 50): Promise<TPaymentOutbox[]> {
    return this.model
      .find({
        status: OutboxStatusEnum.PENDING,
        retryCount: { $lt: 5 },
      })
      .sort({ createdAt: 1 })
      .limit(limit)
      .exec();
  }

  /**
   * Atomically claim the next eligible PENDING event or recover an expired PROCESSING lease.
   * Increments fencingToken so stale workers cannot finalize after lease loss.
   */
  async claimNext(
    claimOwner: string,
    leaseDurationMs = 30000,
    maxRetries = 5,
  ): Promise<TPaymentOutbox | null> {
    const now = new Date();
    const leaseExpiresAt = new Date(now.getTime() + leaseDurationMs);

    // Dead-letter any expired PROCESSING leases that have exhausted retries,
    // and reclaim remaining expired PROCESSING leases back to PENDING with retryCount++
    await this.model.updateMany(
      {
        status: OutboxStatusEnum.PROCESSING,
        leaseExpiresAt: { $lte: now },
        retryCount: { $gte: maxRetries - 1 },
      },
      {
        $set: {
          status: OutboxStatusEnum.FAILED,
          claimOwner: null,
          leaseExpiresAt: null,
          lastError: 'LEASE_EXPIRED_MAX_RETRIES_EXCEEDED',
        },
        $inc: { retryCount: 1 },
      },
    );

    await this.model.updateMany(
      {
        status: OutboxStatusEnum.PROCESSING,
        leaseExpiresAt: { $lte: now },
        retryCount: { $lt: maxRetries - 1 },
      },
      {
        $set: {
          status: OutboxStatusEnum.PENDING,
          claimOwner: null,
          leaseExpiresAt: null,
          lastError: 'LEASE_EXPIRED_RECLAIMED',
        },
        $inc: { retryCount: 1 },
      },
    );

    return this.model
      .findOneAndUpdate(
        {
          status: OutboxStatusEnum.PENDING,
          retryCount: { $lt: maxRetries },
          $or: [{ nextRetryAt: null }, { nextRetryAt: { $lte: now } }],
        },
        {
          $set: {
            status: OutboxStatusEnum.PROCESSING,
            claimOwner,
            leaseExpiresAt,
          },
          $inc: { fencingToken: 1 },
        },
        { sort: { createdAt: 1 }, returnDocument: 'after' },
      )
      .exec();
  }

  /**
   * Mark event as published (fenced by claimOwner & fencingToken when provided)
   */
  async markPublished(
    id: Types.ObjectId,
    session?: ClientSession,
    claimOwner?: string,
    fencingToken?: number,
  ): Promise<boolean> {
    const filter: Record<string, any> = { _id: id };
    if (claimOwner !== undefined && fencingToken !== undefined) {
      filter.status = OutboxStatusEnum.PROCESSING;
      filter.claimOwner = claimOwner;
      filter.fencingToken = fencingToken;
    }
    const res = await this.model.updateOne(
      filter,
      {
        $set: {
          status: OutboxStatusEnum.PUBLISHED,
          publishedAt: new Date(),
          claimOwner: null,
          leaseExpiresAt: null,
        },
      },
      { session },
    );
    return (res?.matchedCount ?? 0) > 0;
  }

  /**
   * Mark event failure with incremented retry count, exponential backoff, and dead-lettering
   */
  async markFailed(
    id: Types.ObjectId,
    error: string,
    claimOwner?: string,
    fencingToken?: number,
    currentRetryCount = 0,
    maxRetries = 5,
  ): Promise<boolean> {
    const nextRetryCount = currentRetryCount + 1;
    const isDeadLetter = nextRetryCount >= maxRetries;
    const backoffMs = Math.min(60000 * Math.pow(2, currentRetryCount), 3600000);
    const filter: Record<string, any> = { _id: id };
    if (claimOwner !== undefined && fencingToken !== undefined) {
      filter.status = OutboxStatusEnum.PROCESSING;
      filter.claimOwner = claimOwner;
      filter.fencingToken = fencingToken;
    }
    const res = await this.model.updateOne(
      filter,
      {
        $set: {
          status: isDeadLetter ? OutboxStatusEnum.FAILED : OutboxStatusEnum.PENDING,
          lastError: String(error || 'Unknown dispatch error').slice(0, 500),
          claimOwner: null,
          leaseExpiresAt: null,
          nextRetryAt: isDeadLetter ? null : new Date(Date.now() + backoffMs),
        },
        $inc: { retryCount: 1 },
      },
    );
    return (res?.matchedCount ?? 0) > 0;
  }
}
