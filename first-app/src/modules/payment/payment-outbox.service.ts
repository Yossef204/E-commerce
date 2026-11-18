import { Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ClientSession } from 'mongoose';
import { PaymentOutboxRepo } from '../../models/payment/payment-outbox.repository';
import { TPaymentOutbox } from '../../models/payment/payment-outbox.schema';
import * as crypto from 'crypto';

@Injectable()
export class PaymentOutboxService {
  private readonly logger = new Logger(PaymentOutboxService.name);

  constructor(
    private readonly outboxRepo: PaymentOutboxRepo,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  /**
   * Enqueue event durably in outbox within an optional MongoDB session/transaction
   */
  async enqueue(
    eventType: string,
    aggregateId: string,
    payload: Record<string, any>,
    session?: ClientSession,
  ): Promise<TPaymentOutbox> {
    const eventId = crypto.randomUUID();
    const created = await this.outboxRepo.enqueue(
      {
        eventId,
        eventType,
        aggregateId,
        payload,
      },
      session,
    );

    this.logger.log(
      `[TRANSACTIONAL OUTBOX] Enqueued event ${eventType} (ID: ${eventId}) for aggregate ${aggregateId}`,
    );

    return created;
  }

  /**
   * Dispatch pending outbox events to event bus.
   * Guarantees at-least-once delivery; consumers must be idempotent using eventId.
   */
  async dispatchPending(limit = 50): Promise<{ dispatched: number; failed: number }> {
    const pendingEvents = await this.outboxRepo.fetchPending(limit);
    let dispatched = 0;
    let failed = 0;

    for (const event of pendingEvents) {
      try {
        this.logger.log(
          `[TRANSACTIONAL OUTBOX] Dispatching event ${event.eventType} (ID: ${event.eventId})`,
        );

        // Emit to NestJS event emitter with stable eventId
        await this.eventEmitter.emitAsync(event.eventType, {
          eventId: event.eventId,
          ...event.payload,
        });

        // Mark as published
        await this.outboxRepo.markPublished(event._id);
        dispatched++;
      } catch (err: any) {
        this.logger.error(
          `[TRANSACTIONAL OUTBOX] Failed to dispatch event ${event.eventId}: ${err.message}`,
        );
        await this.outboxRepo.markFailed(event._id, err.message || 'Unknown dispatch error');
        failed++;
      }
    }

    return { dispatched, failed };
  }
}
