import { AuditActionEnum } from '../../../common/enums/audit-action.enum';

export const ORDER_AUDIT_EVENTS = {
  ORDER_CREATED: 'order.audit.created',
  ORDER_CONFIRMED: 'order.audit.confirmed',
  ORDER_CANCELLED: 'order.audit.cancelled',
} as const;

export type OrderAuditEventName =
  (typeof ORDER_AUDIT_EVENTS)[keyof typeof ORDER_AUDIT_EVENTS];

export interface OrderAuditEventPayload {
  readonly eventId: string;
  readonly eventName: OrderAuditEventName;
  readonly action: AuditActionEnum;
  readonly mainOrderId: string;
  readonly entityOrderIds: readonly string[];
  readonly committedStatus: string;
  readonly actorId: string;
  readonly actorType: 'USER' | 'SYSTEM' | 'WEBHOOK' | 'ANONYMOUS';
  readonly sellerIds: readonly string[];
  readonly idempotencyKey: string;
  readonly timestamp: string;
  readonly metadata?: Readonly<Record<string, any>>;
}

export class OrderAuditEvent implements OrderAuditEventPayload {
  readonly eventId: string;
  readonly eventName: OrderAuditEventName;
  readonly action: AuditActionEnum;
  readonly mainOrderId: string;
  readonly entityOrderIds: readonly string[];
  readonly committedStatus: string;
  readonly actorId: string;
  readonly actorType: 'USER' | 'SYSTEM' | 'WEBHOOK' | 'ANONYMOUS';
  readonly sellerIds: readonly string[];
  readonly idempotencyKey: string;
  readonly timestamp: string;
  readonly metadata?: Readonly<Record<string, any>>;

  constructor(payload: OrderAuditEventPayload) {
    this.eventId = payload.eventId;
    this.eventName = payload.eventName;
    this.action = payload.action;
    this.mainOrderId = payload.mainOrderId;
    this.entityOrderIds = Object.freeze([...payload.entityOrderIds]);
    this.committedStatus = payload.committedStatus;
    this.actorId = payload.actorId;
    this.actorType = payload.actorType;
    this.sellerIds = Object.freeze([...payload.sellerIds]);
    this.idempotencyKey = payload.idempotencyKey;
    this.timestamp = payload.timestamp;
    this.metadata = payload.metadata ? Object.freeze({ ...payload.metadata }) : undefined;
    Object.freeze(this);
  }
}
