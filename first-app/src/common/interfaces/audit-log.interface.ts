import { Types } from 'mongoose';
import { AuditActionEnum } from '../enums/audit-action.enum';

export interface IAuditLog {
  _id?: Types.ObjectId;
  actorId?: Types.ObjectId | null;
  actorType?: 'USER' | 'SYSTEM' | 'WEBHOOK' | 'ANONYMOUS';
  action: AuditActionEnum;
  targetEntity: string;
  targetId: string;
  previousState?: Record<string, any>;
  newState?: Record<string, any>;
  ipAddress?: string;
  tenantScope?: string;
  sellingEntityId?: Types.ObjectId | null;
  idempotencyNamespace?: string;
  idempotencyKey?: string;
  correlationId?: string;
  origin?: string;
  hmacSignature?: string;
  keyVersion?: string;
  signatureAlgorithm?: string;
  signedAt?: Date;
  createdAt?: Date;
}
