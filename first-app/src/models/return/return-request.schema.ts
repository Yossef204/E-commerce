import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import mongoose, { Document, Types } from 'mongoose';
import {
  ReturnStatusEnum,
  InspectionResultEnum,
  RefundMethodEnum,
} from '../../common/enums/return-status.enum';

export type TReturnRequest = ReturnRequest & Document;

export enum RefundExecutionStateEnum {
  IDLE = 'IDLE',
  DISPATCHING = 'DISPATCHING',
  AWAITING_MANUAL_DISBURSEMENT = 'AWAITING_MANUAL_DISBURSEMENT',
  RECONCILIATION_REQUIRED = 'RECONCILIATION_REQUIRED',
  REFUNDED = 'REFUNDED',
}

export enum ReturnItemRestockStatusEnum {
  PENDING = 'PENDING',
  RESTOCKED = 'RESTOCKED',
  RECONCILIATION_REQUIRED = 'RECONCILIATION_REQUIRED',
  RECONCILING = 'RECONCILING',
  RESTOCKED_MANUALLY_VERIFIED = 'RESTOCKED_MANUALLY_VERIFIED',
  RETIRED_VARIANT_CUSTODY = 'RETIRED_VARIANT_CUSTODY',
  DISCARDED = 'DISCARDED',
}

@Schema({ _id: false })
export class ManualRefundConfirmation {
  @Prop({ type: String, required: true, trim: true })
  receiptNumber: string;

  @Prop({ type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true })
  confirmedByUserId: Types.ObjectId;

  @Prop({ type: Date, required: true, default: () => new Date() })
  confirmedAt: Date;

  @Prop({ type: String, default: null })
  notes?: string;
}

export const ManualRefundConfirmationSchema = SchemaFactory.createForClass(ManualRefundConfirmation);

@Schema({ _id: false })
export class ReturnItem {
  @Prop({ type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true })
  productId: Types.ObjectId;

  @Prop({ type: String, required: true, trim: true })
  sku: string;

  @Prop({ type: Number, required: true, min: 1 })
  quantity: number;

  @Prop({ type: Number, required: true, min: 0 })
  price: number;

  @Prop({ type: String, required: true, trim: true })
  reason: string;

  @Prop({
    type: String,
    enum: Object.values(ReturnItemRestockStatusEnum),
    default: ReturnItemRestockStatusEnum.PENDING,
  })
  restockStatus?: ReturnItemRestockStatusEnum;

  @Prop({ type: Date, default: null })
  restockedAt?: Date;

  @Prop({ type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null })
  reconciledByUserId?: Types.ObjectId;

  @Prop({ type: String, default: null })
  reconciliationNotes?: string;

  @Prop({ type: String, default: null })
  auditReference?: string;

  @Prop({ type: String, default: null })
  reconciliationLockToken?: string;

  @Prop({ type: Date, default: null })
  reconciliationLockExpiresAt?: Date;
}

export const ReturnItemSchema = SchemaFactory.createForClass(ReturnItem);

@Schema({ timestamps: true })
export class ReturnRequest {
  _id: Types.ObjectId;

  @Prop({
    type: mongoose.Schema.Types.ObjectId,
    ref: 'MainOrder',
    required: true,
    index: true,
  })
  orderId: Types.ObjectId;

  @Prop({
    type: mongoose.Schema.Types.ObjectId,
    ref: 'EntityOrder',
    required: true,
    index: true,
  })
  entityOrderId: Types.ObjectId;

  @Prop({
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true,
  })
  customerId: Types.ObjectId;

  @Prop({
    type: mongoose.Schema.Types.ObjectId,
    ref: 'SellingEntity',
    required: true,
    index: true,
  })
  sellingEntityId: Types.ObjectId;

  @Prop({ type: [ReturnItemSchema], required: true })
  items: ReturnItem[];

  @Prop({
    type: String,
    enum: Object.values(ReturnStatusEnum),
    default: ReturnStatusEnum.REQUESTED,
    index: true,
  })
  status: ReturnStatusEnum;

  @Prop({
    type: String,
    enum: Object.values(InspectionResultEnum),
    default: null,
  })
  inspectionResult?: InspectionResultEnum;

  @Prop({ type: Number, required: true, min: 0 })
  refundAmount: number;

  @Prop({
    type: String,
    enum: Object.values(RefundMethodEnum),
    default: RefundMethodEnum.ORIGINAL_PAYMENT,
  })
  refundMethod: RefundMethodEnum;

  @Prop({ type: [String], default: [] })
  proofImages: string[];

  @Prop({ type: String, default: null })
  customerReason?: string;

  @Prop({ type: String, default: null })
  vendorNote?: string;

  @Prop({ type: String, default: null })
  rejectionReason?: string;

  @Prop({ type: Date, default: null })
  refundedAt?: Date;

  @Prop({
    type: String,
    enum: Object.values(RefundExecutionStateEnum),
    default: RefundExecutionStateEnum.IDLE,
    index: true,
  })
  refundExecutionState?: RefundExecutionStateEnum;

  @Prop({ type: Number, default: 0 })
  refundFencingToken: number;

  @Prop({ type: String, default: null })
  refundLockToken?: string;

  @Prop({ type: Date, default: null })
  refundLockExpiresAt?: Date;

  @Prop({ type: Number, default: 0 })
  refundAttempts?: number;

  @Prop({ type: Number, default: null })
  providerBaselineRefundedCents?: number;

  @Prop({ type: String, default: null })
  providerRefundId?: string;

  @Prop({ type: String, default: null })
  lastRefundError?: string;

  @Prop({ type: ManualRefundConfirmationSchema, default: null })
  manualRefundConfirmation?: ManualRefundConfirmation;
}

export const ReturnRequestSchema = SchemaFactory.createForClass(ReturnRequest);

ReturnRequestSchema.index({ sellingEntityId: 1, status: 1, createdAt: -1 });
ReturnRequestSchema.index({ customerId: 1, createdAt: -1 });
ReturnRequestSchema.index({ entityOrderId: 1 });
ReturnRequestSchema.index(
  { 'manualRefundConfirmation.receiptNumber': 1 },
  { unique: true, sparse: true },
);

