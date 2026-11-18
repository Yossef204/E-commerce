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
   * Mark event as published
   */
  async markPublished(
    id: Types.ObjectId,
    session?: ClientSession,
  ): Promise<void> {
    await this.model.updateOne(
      { _id: id },
      {
        $set: {
          status: OutboxStatusEnum.PUBLISHED,
          publishedAt: new Date(),
        },
      },
      { session },
    );
  }

  /**
   * Mark event failure with incremented retry count
   */
  async markFailed(
    id: Types.ObjectId,
    error: string,
  ): Promise<void> {
    await this.model.updateOne(
      { _id: id },
      {
        $set: {
          status: OutboxStatusEnum.PENDING, // keep pending for retry until maxRetries
          lastError: error,
        },
        $inc: { retryCount: 1 },
      },
    );
  }
}
