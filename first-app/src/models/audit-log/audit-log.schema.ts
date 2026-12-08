import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';
import { AuditActionEnum } from '../../common/enums/audit-action.enum';
import { IAuditLog } from '../../common/interfaces/audit-log.interface';

export type TAuditLog = IAuditLog & Document;

@Schema({ timestamps: { createdAt: true, updatedAt: false } })
export class AuditLog {
  @Prop({ type: Types.ObjectId, ref: 'User', required: false, default: null, index: true })
  actorId?: Types.ObjectId | null;

  @Prop({
    type: String,
    enum: ['USER', 'SYSTEM', 'WEBHOOK', 'ANONYMOUS'],
    default: 'USER',
    required: true,
  })
  actorType: 'USER' | 'SYSTEM' | 'WEBHOOK' | 'ANONYMOUS';

  @Prop({ required: true, enum: AuditActionEnum, type: String })
  action: AuditActionEnum;

  @Prop({ required: true, type: String })
  targetEntity: string;

  @Prop({ required: true, type: String })
  targetId: string;

  @Prop({ type: Object })
  previousState?: Record<string, any>;

  @Prop({ type: Object })
  newState?: Record<string, any>;

  @Prop({ type: String })
  ipAddress?: string;

  @Prop({ type: String, required: true, default: 'GLOBAL', index: true })
  tenantScope: string;

  @Prop({ type: Types.ObjectId, ref: 'SellingEntity', required: false, default: null, index: true })
  sellingEntityId?: Types.ObjectId | null;

  @Prop({ type: [Types.ObjectId], ref: 'SellingEntity', required: false, default: undefined })
  sellingEntityIds?: Types.ObjectId[];

  @Prop({ type: Number, required: false })
  identityVersion?: number;

  @Prop({ type: String, required: false })
  canonicalKey?: string;

  @Prop({ type: String, required: false })
  idempotencyNamespace?: string;

  @Prop({ type: String, required: false })
  idempotencyKey?: string;

  @Prop({ type: String, required: false })
  correlationId?: string;

  @Prop({ type: String, required: false })
  origin?: string;

  @Prop({ type: String, required: false, index: true })
  hmacSignature?: string;

  @Prop({ type: String, required: false })
  keyVersion?: string;

  @Prop({ type: String, required: false, default: 'HMAC-SHA256' })
  signatureAlgorithm?: string;

  @Prop({ type: Date, required: false })
  signedAt?: Date;
}

export const AuditLogSchema = SchemaFactory.createForClass(AuditLog);

// Compound Unique Index for Idempotent Event Deduplication with Partial Filter (V1 — Preserved)
AuditLogSchema.index(
  {
    idempotencyNamespace: 1,
    idempotencyKey: 1,
    action: 1,
    targetEntity: 1,
    targetId: 1,
  },
  {
    unique: true,
    partialFilterExpression: { idempotencyKey: { $type: 'string' } },
  },
);

// Compound Unique Index for V2 Tenant-Scoped Idempotent Event Deduplication
AuditLogSchema.index(
  {
    identityVersion: 1,
    tenantScope: 1,
    sellingEntityId: 1,
    idempotencyNamespace: 1,
    idempotencyKey: 1,
    action: 1,
    targetEntity: 1,
    targetId: 1,
  },
  {
    unique: true,
    partialFilterExpression: {
      identityVersion: 2,
      idempotencyKey: { $type: 'string' },
    },
    collation: { locale: 'simple' },
  },
);

AuditLogSchema.index({ targetEntity: 1, targetId: 1, createdAt: -1 });
AuditLogSchema.index({ tenantScope: 1, sellingEntityId: 1, createdAt: -1 });
AuditLogSchema.index({ actorId: 1, createdAt: -1 });
AuditLogSchema.index({ keyVersion: 1, createdAt: -1 });

// Schema-level immutability enforcement
const immutableOperations = [
  'updateOne',
  'updateMany',
  'findOneAndUpdate',
  'replaceOne',
  'findOneAndReplace',
  'deleteOne',
  'deleteMany',
  'findOneAndDelete',
];

for (const op of immutableOperations) {
  AuditLogSchema.pre(op as any, function (this: any, next: (err?: Error) => void) {
    next(new Error(`AuditLog records are immutable: ${op} is prohibited.`));
  });
}

AuditLogSchema.pre('save', function (next: (err?: Error) => void) {
  if (!this.isNew) {
    return next(new Error('AuditLog records are immutable and cannot be updated.'));
  }
  next();
});
