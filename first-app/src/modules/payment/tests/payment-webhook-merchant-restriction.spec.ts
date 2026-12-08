import { HttpStatus } from '@nestjs/common';
import { Types } from 'mongoose';
import { PaymentWebhookController } from '../payment-webhook.controller';
import { MainOrderStatusEnum } from '../../../common/enums/main-order-status.enum';
import { PaymentStatusEnum } from '../../../common/enums/payment-status.enum';
import { EntityOrderStatusEnum } from '../../../common/enums/entity-order-status.enum';

describe('Payment Webhook Merchant Eligibility Restriction (BUG-3DB-006B)', () => {
  let controller: PaymentWebhookController;
  let mainOrderRepo: any;
  let paymentRepo: any;
  let entityOrderRepo: any;
  let webhookReceiptRepo: any;
  let paymentAttemptRepo: any;
  let inventoryRepo: any;
  let stockReservationRepo: any;
  let outboxService: any;
  let merchantEligibilityService: any;
  let idempotencyService: any;
  let paymobService: any;
  let configService: any;

  const validHmac = 'a'.repeat(128);
  const validQuery = { hmac: validHmac };
  const validHeaders = { hmac: validHmac };

  beforeEach(() => {
    configService = {
      get: jest.fn((k: string) => {
        if (k === 'PAYMOB_HMAC_SECRET') return 'secret123';
        if (k === 'PAYMOB_INTEGRATION_ID_CARD') return '6040856';
        if (k === 'PAYMOB_INTEGRATION_ID_WALLET') return '6040857';
        if (k === 'FRONTEND_URL') return 'http://localhost:5173';
        return '6040856';
      }),
    };
    idempotencyService = {
      acquireLock: jest.fn().mockResolvedValue({ acquired: true, ownerToken: 'lock-token-123' }),
      releaseLock: jest.fn().mockResolvedValue(true),
    };
    mainOrderRepo = {
      getOne: jest.fn(),
      updateOne: jest.fn(),
    };
    paymentRepo = {
      getOne: jest.fn(),
      updateOne: jest.fn(),
    };
    entityOrderRepo = {
      getAll: jest.fn(),
      updateOne: jest.fn(),
      updateMany: jest.fn(),
    };
    webhookReceiptRepo = {
      getOne: jest.fn().mockResolvedValue(null),
      registerReceipt: jest.fn().mockResolvedValue({
        isFirstAttempt: true,
        receipt: {
          _id: new Types.ObjectId(),
          status: 'PROCESSING',
          fencingToken: 1,
          attempts: 1,
        },
      }),
      markSuccess: jest.fn().mockResolvedValue(true),
      markFailed: jest.fn().mockResolvedValue(true),
      assertActiveLease: jest.fn().mockResolvedValue(true),
      takeoverStaleLease: jest.fn().mockResolvedValue({
        receipt: { _id: new Types.ObjectId(), status: 'PROCESSING', fencingToken: 2 },
      }),
    };
    paymentAttemptRepo = {
      getOne: jest.fn().mockResolvedValue(null),
      updateOne: jest.fn().mockResolvedValue({}),
      findByMerchantReference: jest.fn().mockResolvedValue(null),
      findByProviderOrderId: jest.fn().mockResolvedValue(null),
      findByProviderTransactionId: jest.fn().mockResolvedValue(null),
    };
    inventoryRepo = {
      commitStockAtomic: jest.fn().mockResolvedValue(true),
    };
    stockReservationRepo = {
      findActiveByOrderId: jest.fn(),
      commitReservationAtomic: jest.fn().mockResolvedValue(true),
    };
    outboxService = {
      enqueue: jest.fn().mockResolvedValue(true),
      dispatchPending: jest.fn().mockResolvedValue(true),
    };
    merchantEligibilityService = {
      isEligible: jest.fn((status) => status === 'APPROVED' || status === 'ACTIVE'),
      validateEntity: jest.fn(),
    };
    paymobService = {
      verifyHmac: jest.fn().mockReturnValue(true),
      verifyWebhookHmac: jest.fn().mockReturnValue(true),
    };

    const mockConnection: any = {
      client: {
        topology: {
          description: {
            type: 'ReplicaSetWithPrimary',
            setName: 'rs0',
          },
        },
      },
      startSession: jest.fn().mockResolvedValue({
        startTransaction: jest.fn(),
        commitTransaction: jest.fn(),
        abortTransaction: jest.fn(),
        endSession: jest.fn(),
        inTransaction: jest.fn().mockReturnValue(true),
      }),
    };

    controller = new PaymentWebhookController(
      configService,
      idempotencyService,
      mainOrderRepo,
      paymentRepo,
      entityOrderRepo,
      { emit: jest.fn() } as any,
      paymobService,
      webhookReceiptRepo,
      mockConnection,
      outboxService,
      paymentAttemptRepo,
      inventoryRepo,
      stockReservationRepo,
      merchantEligibilityService,
    );
  });

  const setupMockOrderAndPayment = (
    sellers: { id: Types.ObjectId; status: string }[],
    totalAmount = 500,
  ) => {
    const mainOrderId = new Types.ObjectId();
    const paymentId = new Types.ObjectId();
    const orderNumber = 'ORD-2026-WEBHOOK-01';

    const mainOrder = {
      _id: mainOrderId,
      orderNumber,
      totalAmount,
      currency: 'EGP',
      status: MainOrderStatusEnum.PENDING_PAYMENT,
      customerId: new Types.ObjectId(),
    };

    const payment = {
      _id: paymentId,
      mainOrderId,
      amount: totalAmount,
      currency: 'EGP',
      status: PaymentStatusEnum.PENDING,
    };

    const entityOrders = sellers.map((s, idx) => ({
      _id: new Types.ObjectId(),
      mainOrderId,
      sellingEntityId: s.id,
      status: EntityOrderStatusEnum.PENDING,
      items: [{ sku: `SKU-${idx + 1}`, quantity: 1, unitPrice: totalAmount / sellers.length }],
    }));

    const activeReservations = sellers.map((_, idx) => ({
      mainOrderId,
      sku: `SKU-${idx + 1}`,
      quantity: 1,
      status: 'RESERVED',
    }));

    mainOrderRepo.getOne.mockResolvedValue(mainOrder);
    mainOrderRepo.updateOne.mockResolvedValue({ ...mainOrder, status: MainOrderStatusEnum.PAID });

    paymentRepo.getOne.mockResolvedValue(payment);
    paymentRepo.updateOne.mockResolvedValue({ ...payment, status: PaymentStatusEnum.CAPTURED });

    entityOrderRepo.getAll.mockResolvedValue(entityOrders);
    entityOrderRepo.updateOne.mockResolvedValue({ modifiedCount: 1 });

    stockReservationRepo.findActiveByOrderId.mockResolvedValue(activeReservations);

    // Mock merchant eligibility check for each seller
    merchantEligibilityService.validateEntity.mockImplementation(async (sellerId: any) => {
      const found = sellers.find((s) => s.id.toString() === sellerId.toString());
      const isEligible = found ? found.status === 'APPROVED' || found.status === 'ACTIVE' : false;
      return { isEligible, status: found?.status || 'UNKNOWN' };
    });

    return { mainOrder, payment, entityOrders, activeReservations };
  };

  const createWebhookPayload = (orderNumber: string, amountCents = 50000, txnId = 12345678) => ({
    type: 'TRANSACTION',
    obj: {
      id: txnId,
      success: true,
      pending: false,
      amount_cents: amountCents,
      currency: 'EGP',
      order: {
        id: 998877,
        merchant_order_id: orderNumber,
      },
      integration_id: 6040856,
    },
  });

  it('1. All merchants APPROVED: Confirms all EntityOrders and captures payment', async () => {
    const sellerA = { id: new Types.ObjectId(), status: 'APPROVED' };
    const sellerB = { id: new Types.ObjectId(), status: 'APPROVED' };
    const { mainOrder, entityOrders } = setupMockOrderAndPayment([sellerA, sellerB], 500);

    const payload = createWebhookPayload(mainOrder.orderNumber, 50000);
    const result = await controller.handleWebhook('paymob', payload, validQuery, validHeaders);

    expect(result).toBeDefined();
    // Verify mainOrder transitioned to PAID
    expect(mainOrderRepo.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ _id: mainOrder._id, status: MainOrderStatusEnum.PENDING_PAYMENT }),
      expect.objectContaining({ $set: { status: MainOrderStatusEnum.PAID } }),
      expect.any(Object),
    );

    // Verify all entityOrders transitioned to CONFIRMED
    for (const eo of entityOrders) {
      expect(entityOrderRepo.updateOne).toHaveBeenCalledWith(
        { _id: eo._id },
        expect.objectContaining({
          $set: { status: EntityOrderStatusEnum.CONFIRMED },
          $push: {
            statusHistory: expect.objectContaining({
              status: EntityOrderStatusEnum.CONFIRMED,
              note: expect.stringContaining('تم تأكيد استلام الدفع الإلكتروني بنجاح'),
            }),
          },
        }),
        expect.any(Object),
      );
    }
  });

  it('2. All merchants SUSPENDED (Zero Charge-Drop): Captures payment on MainOrder, keeps EntityOrders PENDING with frozen note', async () => {
    const sellerA = { id: new Types.ObjectId(), status: 'SUSPENDED' };
    const sellerB = { id: new Types.ObjectId(), status: 'DEACTIVATED' };
    const { mainOrder, entityOrders } = setupMockOrderAndPayment([sellerA, sellerB], 500);

    const payload = createWebhookPayload(mainOrder.orderNumber, 50000);
    const result = await controller.handleWebhook('paymob', payload, validQuery, validHeaders);

    expect(result).toBeDefined();
    // Zero charge-drop: MainOrder MUST still be transitioned to PAID
    expect(mainOrderRepo.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ _id: mainOrder._id }),
      expect.objectContaining({ $set: { status: MainOrderStatusEnum.PAID } }),
      expect.any(Object),
    );

    // EntityOrders MUST NOT transition to CONFIRMED; must remain PENDING with frozen note
    for (const eo of entityOrders) {
      expect(entityOrderRepo.updateOne).toHaveBeenCalledWith(
        { _id: eo._id },
        expect.objectContaining({
          $push: {
            statusHistory: expect.objectContaining({
              status: EntityOrderStatusEnum.PENDING,
              note: 'تم تجميد تأكيد الطلب الفرعي لأن التاجر قيد الإيقاف من قبل الإدارة',
            }),
          },
        }),
        expect.any(Object),
      );

      // Verify $set status CONFIRMED was NEVER dispatched for suspended sellers
      expect(entityOrderRepo.updateOne).not.toHaveBeenCalledWith(
        { _id: eo._id },
        expect.objectContaining({
          $set: { status: EntityOrderStatusEnum.CONFIRMED },
        }),
        expect.any(Object),
      );
    }
  });

  it('3. Mixed merchants: Seller A (APPROVED) confirmed; Seller B (SUSPENDED) frozen', async () => {
    const sellerA = { id: new Types.ObjectId(), status: 'APPROVED' };
    const sellerB = { id: new Types.ObjectId(), status: 'SUSPENDED' };
    const { mainOrder, entityOrders } = setupMockOrderAndPayment([sellerA, sellerB], 500);

    const payload = createWebhookPayload(mainOrder.orderNumber, 50000);
    const result = await controller.handleWebhook('paymob', payload, validQuery, validHeaders);

    expect(result).toBeDefined();
    expect(mainOrderRepo.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ _id: mainOrder._id }),
      expect.objectContaining({ $set: { status: MainOrderStatusEnum.PAID } }),
      expect.any(Object),
    );

    // Seller A confirmed
    expect(entityOrderRepo.updateOne).toHaveBeenCalledWith(
      { _id: entityOrders[0]._id },
      expect.objectContaining({
        $set: { status: EntityOrderStatusEnum.CONFIRMED },
      }),
      expect.any(Object),
    );

    // Seller B frozen
    expect(entityOrderRepo.updateOne).toHaveBeenCalledWith(
      { _id: entityOrders[1]._id },
      expect.objectContaining({
        $push: {
          statusHistory: expect.objectContaining({
            status: EntityOrderStatusEnum.PENDING,
            note: 'تم تجميد تأكيد الطلب الفرعي لأن التاجر قيد الإيقاف من قبل الإدارة',
          }),
        },
      }),
      expect.any(Object),
    );
    expect(entityOrderRepo.updateOne).not.toHaveBeenCalledWith(
      { _id: entityOrders[1]._id },
      expect.objectContaining({
        $set: { status: EntityOrderStatusEnum.CONFIRMED },
      }),
      expect.any(Object),
    );
  });

  it('4. Merchant REJECTED before capture: Sub-order frozen and fulfillment blocked', async () => {
    const sellerA = { id: new Types.ObjectId(), status: 'REJECTED' };
    const { mainOrder, entityOrders } = setupMockOrderAndPayment([sellerA], 200);

    const payload = createWebhookPayload(mainOrder.orderNumber, 20000);
    await controller.handleWebhook('paymob', payload, validQuery, validHeaders);

    expect(entityOrderRepo.updateOne).toHaveBeenCalledWith(
      { _id: entityOrders[0]._id },
      expect.objectContaining({
        $push: {
          statusHistory: expect.objectContaining({
            note: 'تم تجميد تأكيد الطلب الفرعي لأن التاجر قيد الإيقاف من قبل الإدارة',
          }),
        },
      }),
      expect.any(Object),
    );
  });
});
