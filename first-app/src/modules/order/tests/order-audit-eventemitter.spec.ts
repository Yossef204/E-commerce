import { Types } from 'mongoose';
import { OrderAuditListener } from '../listeners/order-audit.listener';
import { ORDER_AUDIT_EVENTS, OrderAuditEvent } from '../events/order-audit.event';
import { AuditActionEnum } from '../../../common/enums/audit-action.enum';
import { AuditService } from '../../audit/audit.service';

describe('OrderAuditListener & OrderAuditEvent (Audit-Only EventEmitter)', () => {
  const mockAuditService = {
    logAction: jest.fn(),
  } as unknown as jest.Mocked<AuditService>;

  let listener: OrderAuditListener;

  beforeEach(() => {
    jest.clearAllMocks();
    listener = new OrderAuditListener(mockAuditService);
  });

  it('creates an immutable OrderAuditEvent payload', () => {
    const evt = new OrderAuditEvent({
      eventId: 'order_created_1',
      eventName: ORDER_AUDIT_EVENTS.ORDER_CREATED,
      action: AuditActionEnum.STATUS_CHANGE,
      mainOrderId: 'ord_1',
      entityOrderIds: ['eo_1'],
      committedStatus: 'PENDING_COD_VERIFICATION',
      actorId: new Types.ObjectId().toString(),
      actorType: 'USER',
      sellerIds: [new Types.ObjectId().toString()],
      idempotencyKey: 'order_created_1',
      timestamp: new Date().toISOString(),
    });
    expect(Object.isFrozen(evt)).toBe(true);
    expect(Object.isFrozen(evt.sellerIds)).toBe(true);
    expect(evt.committedStatus).toBe('PENDING_COD_VERIFICATION');
  });

  it('uses SELLING_ENTITY for 1 seller and CROSS_TENANT (sorted, deduplicated) for >=2 sellers', async () => {
    const seA = new Types.ObjectId('aaaaaaaaaaaaaaaaaaaaaaaa').toHexString();
    const seB = new Types.ObjectId('bbbbbbbbbbbbbbbbbbbbbbbb').toHexString();
    const actorId = new Types.ObjectId().toString();

    (mockAuditService.logAction as jest.Mock).mockResolvedValue({});

    await listener.handleOrderCreated(
      new OrderAuditEvent({
        eventId: 'e1',
        eventName: ORDER_AUDIT_EVENTS.ORDER_CREATED,
        action: AuditActionEnum.STATUS_CHANGE,
        mainOrderId: 'ord_1',
        entityOrderIds: ['eo_1'],
        committedStatus: 'PENDING_COD_VERIFICATION',
        actorId,
        actorType: 'USER',
        sellerIds: [seA],
        idempotencyKey: 'e1',
        timestamp: new Date().toISOString(),
      }),
    );

    expect(mockAuditService.logAction).toHaveBeenCalledWith(
      expect.objectContaining({ targetEntity: 'MainOrder', targetId: 'ord_1' }),
      expect.objectContaining({
        tenantContext: expect.objectContaining({ scope: 'SELLING_ENTITY', canonicalKey: `SE:${seA}` }),
        subNamespace: 'ORDER_LIFECYCLE',
      }),
    );

    await listener.handleOrderConfirmed(
      new OrderAuditEvent({
        eventId: 'e2',
        eventName: ORDER_AUDIT_EVENTS.ORDER_CONFIRMED,
        action: AuditActionEnum.STATUS_CHANGE,
        mainOrderId: 'ord_2',
        entityOrderIds: ['eo_2', 'eo_3'],
        committedStatus: 'CONFIRMED',
        actorId,
        actorType: 'USER',
        sellerIds: [seB, seA, seB],
        idempotencyKey: 'e2',
        timestamp: new Date().toISOString(),
      }),
    );

    expect(mockAuditService.logAction).toHaveBeenCalledWith(
      expect.objectContaining({ targetEntity: 'MainOrder', targetId: 'ord_2' }),
      expect.objectContaining({
        tenantContext: expect.objectContaining({
          scope: 'CROSS_TENANT',
          canonicalKey: `CT:${seA},${seB}`,
        }),
        subNamespace: 'ORDER_LIFECYCLE',
      }),
    );
  });

  it('refuses audit when sellerIds is empty without falling back to GLOBAL or throwing', async () => {
    await expect(
      listener.handleOrderCancelled(
        new OrderAuditEvent({
          eventId: 'e3',
          eventName: ORDER_AUDIT_EVENTS.ORDER_CANCELLED,
          action: AuditActionEnum.STATUS_CHANGE,
          mainOrderId: 'ord_3',
          entityOrderIds: [],
          committedStatus: 'CANCELLED',
          actorId: new Types.ObjectId().toString(),
          actorType: 'USER',
          sellerIds: [],
          idempotencyKey: 'e3',
          timestamp: new Date().toISOString(),
        }),
      ),
    ).resolves.toBeUndefined();

    expect(mockAuditService.logAction).not.toHaveBeenCalled();
  });

  it('isolates AuditService.logAction failures so committed orders are never affected', async () => {
    (mockAuditService.logAction as jest.Mock).mockRejectedValueOnce(new Error('DB down'));
    await expect(
      listener.handleOrderCreated(
        new OrderAuditEvent({
          eventId: 'e4',
          eventName: ORDER_AUDIT_EVENTS.ORDER_CREATED,
          action: AuditActionEnum.STATUS_CHANGE,
          mainOrderId: 'ord_4',
          entityOrderIds: ['eo_4'],
          committedStatus: 'PENDING_COD_VERIFICATION',
          actorId: new Types.ObjectId().toString(),
          actorType: 'USER',
          sellerIds: [new Types.ObjectId().toHexString()],
          idempotencyKey: 'e4',
          timestamp: new Date().toISOString(),
        }),
      ),
    ).resolves.toBeUndefined();
  });
});
