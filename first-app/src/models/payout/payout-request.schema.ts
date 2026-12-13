import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import mongoose, { Document, Types } from 'mongoose';
import { PayoutUnknownReasonEnum } from '../../modules/seller-payout/interfaces/payout-provider.interface';

export type TPayoutRequest = PayoutRequest & Document;

export enum PayoutRequestStatusEnum {
  PENDING = 'PENDING',
  PROCESSING = 'PROCESSING',
  COMPLETED = 'COMPLETED',
  REJECTED = 'REJECTED',
  FAILED = 'FAILED',
}

@Schema({ timestamps: true })
export class PayoutRequest {
  _id: Types.ObjectId;

  @Prop({
    type: mongoose.Schema.Types.ObjectId,
    ref: 'SellingEntity',
    required: true,
    index: true,
  })
  sellingEntityId: Types.ObjectId;

  @Prop({ required: true, type: Number, min: 1 })
  amount: number;

  @Prop({
    type: mongoose.Schema.Types.ObjectId,
    ref: 'SellerPayoutMethod',
    required: true,
  })
  payoutMethodId: Types.ObjectId;

  @Prop({ type: mongoose.Schema.Types.Mixed, default: {} })
  payoutMethodSnapshot: Record<string, any>;

  @Prop({
    type: String,
    enum: Object.values(PayoutRequestStatusEnum),
    default: PayoutRequestStatusEnum.PENDING,
    index: true,
  })
  status: PayoutRequestStatusEnum;

  @Prop({ type: String, default: null })
  gatewayReference?: string;

  @Prop({ type: String, default: null })
  clientReferenceId?: string;

  @Prop({ type: String, default: null })
  providerTransactionId?: string;

  @Prop({ type: String, default: null })
  idempotencyKey?: string;

  @Prop({ type: String, default: null })
  idempotencyFingerprint?: string;

  @Prop({ type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null })
  requestedById?: Types.ObjectId;

  @Prop({ type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null })
  approvedById?: Types.ObjectId;

  @Prop({ type: Date, default: null })
  approvedAt?: Date;

  @Prop({ type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null })
  rejectedById?: Types.ObjectId;

  @Prop({ type: Date, default: null })
  rejectedAt?: Date;

  @Prop({ type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null })
  processedById?: Types.ObjectId;

  @Prop({ type: Date, default: Date.now })
  requestedAt: Date;

  @Prop({ type: Date, default: null })
  processedAt?: Date;

  @Prop({ type: String, default: null })
  rejectionReason?: string;

  @Prop({ type: String, default: null })
  failureReason?: string;

  @Prop({ type: String, default: null })
  adminNotes?: string;

  @Prop({ type: Number, default: 0 })
  reconciliationGeneration?: number;

  @Prop({ type: Boolean, default: false })
  outcomeUnknown?: boolean;

  @Prop({
    type: String,
    enum: Object.values(PayoutUnknownReasonEnum),
    default: null,
  })
  unknownReason?: PayoutUnknownReasonEnum | null;

  @Prop({ type: Boolean, default: false })
  requiresManualReview?: boolean;

  @Prop({ type: Date, default: null })
  disbursementAttemptedAt?: Date | null;

  @Prop({ type: Date, default: null })
  lastInquiryAt?: Date | null;

  @Prop({ type: Date, default: null })
  nextInquiryAt?: Date | null;

  @Prop({ type: Number, default: 0 })
  inquiryAttemptCount?: number;

  @Prop({ type: String, default: null, maxlength: 40 })
  lastProviderStatus?: string | null;

  @Prop({ type: Date, default: null })
  conflictDetectedAt?: Date | null;

  @Prop({ type: String, default: null, maxlength: 160 })
  conflictDetails?: string | null;
}

export const PayoutRequestSchema = SchemaFactory.createForClass(PayoutRequest);

PayoutRequestSchema.index({ sellingEntityId: 1, status: 1, createdAt: -1 });
PayoutRequestSchema.index({ status: 1, nextInquiryAt: 1, updatedAt: 1 });
PayoutRequestSchema.index(
  { sellingEntityId: 1, idempotencyKey: 1 },
  {
    unique: true,
    partialFilterExpression: { idempotencyKey: { $type: 'string', $gt: '' } },
    name: 'idx_payout_entity_idempotency_partial',
  },
);
PayoutRequestSchema.index(
  { clientReferenceId: 1 },
  {
    unique: true,
    partialFilterExpression: { clientReferenceId: { $type: 'string', $gt: '' } },
    name: 'idx_payout_client_ref_unique',
  },
);
PayoutRequestSchema.index(
  { providerTransactionId: 1 },
  {
    unique: true,
    partialFilterExpression: { providerTransactionId: { $type: 'string', $gt: '' } },
    name: 'idx_payout_provider_tx_unique',
  },
);

