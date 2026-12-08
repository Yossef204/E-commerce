import { Injectable, Logger, Optional } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { Types } from 'mongoose';
import { AuditService, CanonicalTenantContext } from '../../audit/audit.service';
import { ORDER_AUDIT_EVENTS, OrderAuditEvent } from '../events/order-audit.event';

@Injectable()
export class OrderAuditListener {
  private readonly logger = new Logger(OrderAuditListener.name);

  constructor(@Optional() private readonly auditService?: AuditService) {}

  @OnEvent(ORDER_AUDIT_EVENTS.ORDER_CREATED, { async: true })
  async handleOrderCreated(event: OrderAuditEvent): Promise<void> {
    await this.recordOrderAudit(event);
  }

  @OnEvent(ORDER_AUDIT_EVENTS.ORDER_CONFIRMED, { async: true })
  async handleOrderConfirmed(event: OrderAuditEvent): Promise<void> {
    await this.recordOrderAudit(event);
  }

  @OnEvent(ORDER_AUDIT_EVENTS.ORDER_CANCELLED, { async: true })
  async handleOrderCancelled(event: OrderAuditEvent): Promise<void> {
    await this.recordOrderAudit(event);
  }

  public buildTenantContext(sellerIds: readonly string[]): CanonicalTenantContext | null {
    const normalized = Array.from(
      new Set(
        (sellerIds || [])
          .filter((id) => Boolean(id) && Types.ObjectId.isValid(id.toString()))
          .map((id) => new Types.ObjectId(id.toString()).toHexString().toLowerCase()),
      ),
    ).sort();

    if (normalized.length === 0) {
      return null;
    }
    if (normalized.length === 1) {
      return {
        scope: 'SELLING_ENTITY',
        sellingEntityId: new Types.ObjectId(normalized[0]),
        canonicalKey: `SE:${normalized[0]}`,
      };
    }
    return {
      scope: 'CROSS_TENANT',
      sellingEntityIds: normalized.map((h) => new Types.ObjectId(h)),
      canonicalKey: `CT:${normalized.join(',')}`,
    };
  }

  private async recordOrderAudit(event: OrderAuditEvent): Promise<void> {
    if (!this.auditService) {
      this.logger.warn(
        `[OrderAuditListener] AuditService unavailable for ${event.eventName} (${event.mainOrderId})`,
      );
      return;
    }

    try {
      const tenantContext = this.buildTenantContext(event.sellerIds);
      if (!tenantContext) {
        this.logger.error(
          `[OrderAuditListener] Refusing audit for ${event.eventName} (${event.mainOrderId}): no valid sellerIds; never falling back to GLOBAL/UNKNOWN.`,
        );
        return;
      }

      await this.auditService.logAction(
        {
          actorId: event.actorId,
          actorType: event.actorType,
          action: event.action,
          targetEntity: 'MainOrder',
          targetId: event.mainOrderId,
          idempotencyKey: event.idempotencyKey,
          newState: {
            status: event.committedStatus,
            entityOrderIds: event.entityOrderIds,
            ...(event.metadata || {}),
          },
        },
        {
          tenantContext,
          subNamespace: 'ORDER_LIFECYCLE',
        },
      );
    } catch (err: any) {
      // Failure isolation: never propagate into committed OrderService operation
      this.logger.error(
        `[OrderAuditListener] Failed to persist audit for ${event.eventName} (${event.mainOrderId}): ${err?.message}`,
      );
    }
  }
}
