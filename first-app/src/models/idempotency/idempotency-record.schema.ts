import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import mongoose, { Document, Types } from 'mongoose';

export type TIdempotencyRecord = IdempotencyRecord & Document;

export enum IdempotencyStatusEnum {
  CLAIMED = 'CLAIMED',
  COMMITTED = 'COMMITTED',
  COMPLETED = 'COMPLETED',
  FAILED_RETRYABLE = 'FAILED_RETRYABLE',
  FAILED_FINAL = 'FAILED_FINAL',
  UNKNOWN_COMMIT = 'UNKNOWN_COMMIT',
}

@Schema({ timestamps: true, collection: 'idempotency_records' })
export class IdempotencyRecord {
  _id: Types.ObjectId;

  @Prop({
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true,
  })
  customerId: Types.ObjectId;

  @Prop({ type: String, required: true, trim: true, default: 'CHECKOUT' })
  operationType: string;

  @Prop({ type: String, required: true, trim: true })
  idempotencyKey: string;

  @Prop({ type: String, required: true })
  requestFingerprint: string;

  @Prop({
    type: String,
    enum: Object.values(IdempotencyStatusEnum),
    default: IdempotencyStatusEnum.CLAIMED,
    index: true,
  })
  status: IdempotencyStatusEnum;

  @Prop({ type: Number, required: true, default: 1 })
  fencingToken: number;

  @Prop({ type: String, required: true })
  leaseOwnerToken: string;

  @Prop({ type: Date, required: true, index: true })
  leaseExpiresAt: Date;

  @Prop({
    type: mongoose.Schema.Types.ObjectId,
    ref: 'MainOrder',
    default: null,
  })
  mainOrderId?: Types.ObjectId | null;

  @Prop({ type: Number, default: 201 })
  statusCode?: number;

  @Prop({ type: mongoose.Schema.Types.Mixed, default: null })
  responsePayload?: Record<string, any> | null;

  @Prop({ type: Date, default: null })
  completedAt?: Date | null;

  @Prop({ type: Date, default: null })
  expireAt?: Date | null;
}

export const IdempotencyRecordSchema =
  SchemaFactory.createForClass(IdempotencyRecord);

// Authoritative unique constraint scoped by customerId + operationType + idempotencyKey
IdempotencyRecordSchema.index(
  { customerId: 1, operationType: 1, idempotencyKey: 1 },
  { unique: true, name: 'uniq_customer_op_idempotency' },
);

// TTL index: only documents with non-null expireAt in the past are purged
IdempotencyRecordSchema.index(
  { expireAt: 1 },
  { expireAfterSeconds: 0, name: 'ttl_idempotency_expire_at' },
);
