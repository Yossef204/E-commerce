import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

export type TPaymentAttempt = PaymentAttempt & Document;

export enum PaymentAttemptStatusEnum {
  INITIATED = 'INITIATED',
  PENDING = 'PENDING',
  SUCCESS = 'SUCCESS',
  FAILED = 'FAILED',
  EXPIRED = 'EXPIRED',
  ABANDONED = 'ABANDONED',
  CONFLICT = 'CONFLICT',
  UNKNOWN_OUTCOME = 'UNKNOWN_OUTCOME',
  RECONCILING = 'RECONCILING',
}

@Schema({ timestamps: true })
export class PaymentAttempt {
  @Prop({ type: Types.ObjectId, ref: 'Payment', required: true, index: true })
  paymentId: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'MainOrder', required: true, index: true })
  orderId: Types.ObjectId;

  @Prop({ required: true, type: String, unique: true })
  attemptId: string;

  @Prop({ required: true, type: String, default: 'PAYMOB' })
  provider: string;

  @Prop({ type: String, required: false })
  providerOrderId?: string; // Paymob Order ID (e.g. "12345678")

  @Prop({ type: String, required: false })
  providerTransactionId?: string; // Paymob Transaction ID (e.g. "73628694")

  @Prop({ required: true, type: String })
  merchantOrderReference: string; // The merchant_order_id sent to provider (e.g. "MO-ORD-123-att_abc")

  @Prop({ type: Number, required: false })
  integrationId?: number;

  @Prop({ required: true, type: Number })
  amountCents: number; // Exact integer minor unit (e.g. 35000 for 350.00 EGP)

  @Prop({ required: true, type: String, default: 'EGP' })
  currency: string;

  @Prop({ required: true, type: String, default: 'CARD' })
  paymentMethod: string;

  @Prop({
    required: true,
    enum: PaymentAttemptStatusEnum,
    default: PaymentAttemptStatusEnum.INITIATED,
    type: String,
  })
  status: PaymentAttemptStatusEnum;

  @Prop({ type: Object, default: {} })
  providerMetadata?: Record<string, any>;

  @Prop({ type: String, required: false })
  errorMessage?: string;
}

export const PaymentAttemptSchema = SchemaFactory.createForClass(PaymentAttempt);

// Unique & Compound Indexes:
PaymentAttemptSchema.index({ attemptId: 1 }, { unique: true });
PaymentAttemptSchema.index(
  { provider: 1, merchantOrderReference: 1 },
  { unique: true },
);
PaymentAttemptSchema.index(
  { provider: 1, providerTransactionId: 1 },
  {
    unique: true,
    partialFilterExpression: {
      providerTransactionId: { $type: 'string', $gt: '' },
    },
  },
);
PaymentAttemptSchema.index({ provider: 1, providerOrderId: 1 });
PaymentAttemptSchema.index({ paymentId: 1, createdAt: -1 });
PaymentAttemptSchema.index({ orderId: 1, createdAt: -1 });
PaymentAttemptSchema.index({ status: 1 });
