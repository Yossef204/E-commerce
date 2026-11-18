import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

export enum VerificationOwnerTypeEnum {
  USER = 'USER',
  COMPANY = 'COMPANY',
}

export enum VerificationDocumentTypeEnum {
  NATIONAL_ID_FRONT = 'NATIONAL_ID_FRONT',
  NATIONAL_ID_BACK = 'NATIONAL_ID_BACK',
  COMMERCIAL_REGISTER = 'COMMERCIAL_REGISTER',
}

export enum VerificationDocumentStatusEnum {
  PENDING_REVIEW = 'PENDING_REVIEW',
  APPROVED = 'APPROVED',
  REJECTED = 'REJECTED',
  RESUBMISSION_REQUIRED = 'RESUBMISSION_REQUIRED',
}

export type TVerificationDocument = VerificationDocument & Document;

@Schema({ timestamps: true })
export class VerificationDocument {
  _id: Types.ObjectId;

  @Prop({
    type: String,
    enum: Object.values(VerificationOwnerTypeEnum),
    required: true,
    index: true,
  })
  ownerType: VerificationOwnerTypeEnum;

  @Prop({
    type: Types.ObjectId,
    required: true,
    index: true,
  })
  ownerId: Types.ObjectId;

  @Prop({
    type: String,
    enum: Object.values(VerificationDocumentTypeEnum),
    required: true,
    index: true,
  })
  documentType: VerificationDocumentTypeEnum;

  @Prop({
    type: String,
    required: true,
    trim: true,
  })
  storageKey: string;

  @Prop({
    type: String,
    required: true,
    trim: true,
  })
  mimeType: string;

  @Prop({
    type: Number,
    required: true,
    min: 1,
  })
  fileSize: number;

  @Prop({
    type: String,
    required: true,
    trim: true,
  })
  originalFileName: string;

  @Prop({
    type: String,
    enum: Object.values(VerificationDocumentStatusEnum),
    default: VerificationDocumentStatusEnum.PENDING_REVIEW,
    index: true,
  })
  status: VerificationDocumentStatusEnum;

  @Prop({
    type: String,
    default: null,
    trim: true,
  })
  rejectionReason?: string | null;

  @Prop({
    type: Types.ObjectId,
    ref: 'User',
    default: null,
  })
  reviewedBy?: Types.ObjectId | null;

  @Prop({
    type: Date,
    default: null,
  })
  reviewedAt?: Date | null;

  @Prop({
    type: Boolean,
    default: true,
    index: true,
  })
  isLatest: boolean;

  @Prop({
    type: Number,
    default: 1,
    min: 1,
  })
  version: number;
}

export const VerificationDocumentSchema =
  SchemaFactory.createForClass(VerificationDocument);

// Partial Unique Compound Index:
// Guarantees strictly at most ONE latest active document per owner and document type,
// while safely permitting historical versions (isLatest: false) without collision.
VerificationDocumentSchema.index(
  { ownerType: 1, ownerId: 1, documentType: 1 },
  {
    name: 'ownerType_1_ownerId_1_documentType_1_isLatest',
    unique: true,
    partialFilterExpression: { isLatest: true },
  },
);

// Review Queue & Query Optimization Indexes
VerificationDocumentSchema.index({ status: 1, createdAt: -1 });
VerificationDocumentSchema.index({ ownerId: 1, isLatest: 1 });
VerificationDocumentSchema.index({ ownerType: 1, ownerId: 1 });
