import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

export enum OutboxStatusEnum {
  PENDING = 'PENDING',
  PROCESSING = 'PROCESSING',
  PUBLISHED = 'PUBLISHED',
  FAILED = 'FAILED',
}

export type TPaymentOutbox = PaymentOutbox & Document;

@Schema({ timestamps: true })
export class PaymentOutbox {
  _id: Types.ObjectId;

  @Prop({ required: true, type: String, unique: true })
  eventId: string; // Unique stable UUID for at-least-once deduplication

  @Prop({ required: true, type: String, index: true })
  eventType: string; // e.g. 'payment.received'

  @Prop({ required: true, type: String, index: true })
  aggregateId: string; // paymentId or mainOrderId

  @Prop({ required: true, type: Object })
  payload: Record<string, any>;

  @Prop({
    required: true,
    enum: Object.values(OutboxStatusEnum),
    default: OutboxStatusEnum.PENDING,
    type: String,
    index: true,
  })
  status: OutboxStatusEnum;

  @Prop({ type: Number, default: 0 })
  retryCount: number;

  @Prop({ type: String, default: null })
  lastError?: string;

  @Prop({ type: Date, default: null })
  publishedAt?: Date;
}

export const PaymentOutboxSchema = SchemaFactory.createForClass(PaymentOutbox);

PaymentOutboxSchema.index({ status: 1, createdAt: 1 });
PaymentOutboxSchema.index({ aggregateId: 1, eventType: 1 });
