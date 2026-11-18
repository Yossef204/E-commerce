import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

export enum WebhookReceiptStatusEnum {
  RECEIVED = 'RECEIVED',
  PROCESSING = 'PROCESSING',
  PROCESSED_SUCCESS = 'PROCESSED_SUCCESS',
  PROCESSED_FAILED = 'PROCESSED_FAILED',
  RECONCILIATION_FAILED = 'RECONCILIATION_FAILED',
  CONFLICT_DETECTED = 'CONFLICT_DETECTED',
}

export type TPaymentWebhookReceipt = PaymentWebhookReceipt & Document;

@Schema({ timestamps: true })
export class PaymentWebhookReceipt {
  @Prop({ required: true, type: String })
  gateway: string;

  @Prop({ required: true, type: String })
  transactionId: string; // The ACTUAL provider transaction ID (e.g. Paymob obj.id)

  @Prop({ required: true, type: String })
  orderIdentifier: string; // Internal orderNumber or rawMerchantOrderId

  @Prop({ type: Types.ObjectId, ref: 'MainOrder', default: null })
  mainOrderId?: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'Payment', default: null })
  paymentId?: Types.ObjectId;

  @Prop({
    required: true,
    enum: Object.values(WebhookReceiptStatusEnum),
    default: WebhookReceiptStatusEnum.PROCESSING,
    type: String,
  })
  status: WebhookReceiptStatusEnum;

  @Prop({ type: Number, required: true })
  amountCents: number;

  @Prop({ type: String, required: true, default: 'EGP' })
  currency: string;

  @Prop({ type: String, default: null })
  payloadFingerprint?: string; // SHA-256 hash of canonical financial payload attributes

  @Prop({ type: Number, default: 1 })
  attempts: number;

  @Prop({ type: Date, default: Date.now })
  firstReceivedAt: Date;

  @Prop({ type: Date, default: null })
  processedAt?: Date;

  @Prop({ type: String, default: null })
  failureReason?: string;

  @Prop({ type: String, default: null })
  lockOwnerToken?: string;

  // FENCING & LEASE OWNERSHIP (SEC-04 Hardening):
  // Monotonically increasing version/epoch to prevent stale workers from committing side-effects
  @Prop({ type: Number, default: 1 })
  fencingToken: number;

  @Prop({ type: String, default: null })
  leaseOwnerToken?: string;

  @Prop({ type: Date, default: null })
  leaseExpiresAt?: Date;
}

export const PaymentWebhookReceiptSchema =
  SchemaFactory.createForClass(PaymentWebhookReceipt);

// CRITICAL DATABASE UNIQUE CONSTRAINT (SEC-04):
// Exactly one receipt can ever exist for a given gateway + transactionId combination
PaymentWebhookReceiptSchema.index(
  { gateway: 1, transactionId: 1 },
  { unique: true },
);

PaymentWebhookReceiptSchema.index({ orderIdentifier: 1 });
PaymentWebhookReceiptSchema.index({ status: 1 });
PaymentWebhookReceiptSchema.index({ createdAt: -1 });
PaymentWebhookReceiptSchema.index({ status: 1, leaseExpiresAt: 1 });
