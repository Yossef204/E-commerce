import { AuditActionEnum } from '../enums/audit-action.enum';

export interface AuditLogEventOptions {
  actorType?: 'USER' | 'SYSTEM' | 'WEBHOOK' | 'ANONYMOUS';
  tenantScope?: string;
  sellingEntityId?: string;
  idempotencyNamespace?: string;
  idempotencyKey?: string;
  correlationId?: string;
  origin?: string;
  metadata?: Record<string, any>;
}

export class AuditLogEvent {
  constructor(
    public readonly actorId: string | undefined | null,
    public readonly action: AuditActionEnum,
    public readonly targetEntity: string,
    public readonly targetId: string,
    public readonly previousState?: Record<string, any>,
    public readonly newState?: Record<string, any>,
    public readonly ipAddress?: string,
    public readonly options?: AuditLogEventOptions,
  ) {}
}
