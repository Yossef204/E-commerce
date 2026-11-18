import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Types } from 'mongoose';
import { PaymentWebhookController } from './payment-webhook.controller';
import { MainOrderRepo } from '../../models/order/main-order.repository';
import { PaymentRepo } from '../../models/payment/payment.repository';
import { EntityOrderRepo } from '../../models/order/entity-order.repository';
import { IdempotencyService } from '../../shared/payment/services/idempotency.service';
import { PaymobService } from './paymob.service';
import { PaymentStatusEnum } from '../../common/enums/payment-status.enum';
import { MainOrderStatusEnum } from '../../common/enums/main-order-status.enum';
import { EntityOrderStatusEnum } from '../../common/enums/entity-order-status.enum';

import { PaymentWebhookReceiptRepo } from '../../models/payment/payment-webhook-receipt.repository';
import { WebhookReceiptStatusEnum } from '../../models/payment/payment-webhook-receipt.schema';
import { getConnectionToken } from '@nestjs/mongoose';
import { PaymentOutboxService } from './payment-outbox.service';
import { StockReservationRepo } from '../../models/inventory/stock-reservation.repository';
import { InventoryRepo } from '../../models/inventory/inventory.repository';
import { PaymentAttemptRepo } from '../../models/payment/payment-attempt.repository';

describe('PaymentWebhookController - Financial Reconciliation & Underpayment Protection (SEC-02)', () => {
  let controller: PaymentWebhookController;
  let mockConfigService: any;
  let mockIdempotencyService: any;
  let mockMainOrderRepo: any;
  let mockPaymentRepo: any;
  let mockEntityOrderRepo: any;
  let mockStockReservationRepo: any;
  let mockInventoryRepo: any;
  let mockEventEmitter: any;
  let mockPaymobService: any;
  let mockWebhookReceiptRepo: any;
  let mockOutboxService: any;
  let mockConnection: any;

  const validOrderId = new Types.ObjectId();
  const validCustomerId = new Types.ObjectId();
  const validPaymentId = new Types.ObjectId();
  const validVendorId = new Types.ObjectId();
  const unauthorizedVendorId = new Types.ObjectId();
  const orderNumber = 'ORD-2026-TEST';
  const expectedGrandTotal = 350.0; // 350.00 EGP = 35000 cents
  const expectedAmountCents = 35000;
  const authorizedIntegrationId = '6040856';

  let mockMainOrder: any;
  let mockPayment: any;
  let mockEntityOrders: any[];

  beforeEach(async () => {
    mockMainOrder = {
      _id: validOrderId,
      orderNumber,
      customerId: validCustomerId,
      subtotal: 280,
      shippingFee: 50,
      tax: 20,
      discountAmount: 0,
      totalAmount: expectedGrandTotal, // 350.00 EGP
      status: MainOrderStatusEnum.PENDING_PAYMENT,
    };

    mockPayment = {
      _id: validPaymentId,
      mainOrderId: validOrderId,
      customerId: validCustomerId,
      amount: expectedGrandTotal,
      currency: 'EGP',
      status: PaymentStatusEnum.PENDING,
      transactionId: '',
    };

    mockEntityOrders = [
      {
        _id: new Types.ObjectId(),
        mainOrderId: validOrderId,
        sellingEntityId: validVendorId,
        subtotal: 280,
        status: EntityOrderStatusEnum.PENDING,
      },
    ];

    mockConfigService = {
      get: jest.fn((key: string) => {
        if (key === 'paymob.integrationIdCard' || key === 'PAYMOB_INTEGRATION_ID_CARD') {
          return authorizedIntegrationId;
        }
        if (key === 'paymob.integrationIdWallet' || key === 'PAYMOB_INTEGRATION_ID_WALLET') {
          return '6040857';
        }
        if (key === 'paymob.hmacSecret' || key === 'PAYMOB_HMAC_SECRET') {
          return 'mock_secret_for_spec';
        }
        return null;
      }),
    };

    mockIdempotencyService = {
      lock: jest.fn().mockResolvedValue(true),
      acquireLock: jest.fn().mockResolvedValue({ acquired: true, ownerToken: 'mock-token' }),
      releaseLock: jest.fn().mockResolvedValue(true),
      release: jest.fn().mockResolvedValue(undefined),
      saveResult: jest.fn().mockResolvedValue(undefined),
      get: jest.fn().mockResolvedValue(null),
      checkOrLock: jest.fn().mockResolvedValue(true),
    };

    mockMainOrderRepo = {
      getOne: jest.fn().mockImplementation((query: any) => {
        if (query.orderNumber === orderNumber || String(query._id) === String(validOrderId)) {
          return Promise.resolve({ ...mockMainOrder });
        }
        return Promise.resolve(null);
      }),
      updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
      model: {
        updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
      },
    };

    mockPaymentRepo = {
      getOne: jest.fn().mockImplementation((query: any) => {
        if (query.transactionId && query.transactionId === mockPayment.transactionId) {
          return Promise.resolve({ ...mockPayment });
        }
        if (query.mainOrderId && String(query.mainOrderId) === String(validOrderId)) {
          return Promise.resolve({ ...mockPayment });
        }
        return Promise.resolve(null);
      }),
      create: jest.fn().mockImplementation((doc: any) => {
        return Promise.resolve({ ...doc, _id: validPaymentId });
      }),
      updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
      model: {
        updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
      },
    };

    mockEntityOrderRepo = {
      getAll: jest.fn().mockResolvedValue([...mockEntityOrders]),
      updateMany: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
      model: {
        updateMany: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
      },
    };

    mockEventEmitter = {
      emit: jest.fn(),
    };

    mockPaymobService = {
      verifyWebhookHmac: jest.fn().mockReturnValue(true),
      verifyRedirectHmac: jest.fn().mockReturnValue(true),
    };

    mockWebhookReceiptRepo = {
      registerReceipt: jest.fn().mockImplementation((params: any) =>
        Promise.resolve({
          isFirstAttempt: true,
          receipt: {
            _id: new Types.ObjectId(),
            status: WebhookReceiptStatusEnum.PROCESSING,
            ...params,
          },
        }),
      ),
      getOne: jest.fn().mockResolvedValue(null),
      markSuccess: jest.fn().mockResolvedValue(true),
      markFailed: jest.fn().mockResolvedValue(true),
      markConflict: jest.fn().mockResolvedValue(undefined),
      assertActiveLease: jest.fn().mockResolvedValue(true),
      takeoverStaleLease: jest.fn().mockResolvedValue(null),
    };

    mockConnection = {
      client: { topology: { description: { type: 'ReplicaSetWithPrimary', setName: 'rs0' } } },
      startSession: jest.fn().mockResolvedValue({
        startTransaction: jest.fn(),
        commitTransaction: jest.fn(),
        abortTransaction: jest.fn(),
        endSession: jest.fn(),
        inTransaction: jest.fn().mockReturnValue(false),
      }),
    };

    let pendingOutbox: any[] = [];
    mockOutboxService = {
      enqueue: jest.fn().mockImplementation((eventType: string, aggregateId: string, payload: any) => {
        pendingOutbox.push({ eventType, payload });
        return Promise.resolve({ eventId: 'mock-uuid', eventType, aggregateId, payload });
      }),
      dispatchPending: jest.fn().mockImplementation(() => {
        while (pendingOutbox.length > 0) {
          const evt = pendingOutbox.shift();
          mockEventEmitter.emit(evt.eventType, evt.payload);
        }
        return Promise.resolve({ dispatched: 1, failed: 0 });
      }),
    };

    mockStockReservationRepo = {
      findActiveByOrderId: jest.fn().mockImplementation(async (orderId) => {
        const eos = await mockEntityOrderRepo.getAll({ mainOrderId: orderId });
        const reservations: any[] = [];
        let idx = 1;
        for (const eo of eos || []) {
          for (const item of eo.items || []) {
            reservations.push({
              _id: new Types.ObjectId(),
              orderId,
              reservationId: `RES-MOCK-${idx++}`,
              sku: item.sku,
              quantity: item.quantity,
              status: 'RESERVED',
            });
          }
        }
        return reservations;
      }),
      commitReservationAtomic: jest.fn().mockResolvedValue({ status: 'COMMITTED' }),
      releaseReservationAtomic: jest.fn().mockResolvedValue(true),
      create: jest.fn(),
    };

    mockInventoryRepo = {
      commitStockAtomic: jest.fn().mockResolvedValue(true),
      releaseStockAtomic: jest.fn().mockResolvedValue(true),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [PaymentWebhookController],
      providers: [
        { provide: ConfigService, useValue: mockConfigService },
        { provide: IdempotencyService, useValue: mockIdempotencyService },
        { provide: MainOrderRepo, useValue: mockMainOrderRepo },
        { provide: PaymentRepo, useValue: mockPaymentRepo },
        { provide: EntityOrderRepo, useValue: mockEntityOrderRepo },
        { provide: StockReservationRepo, useValue: mockStockReservationRepo },
        { provide: InventoryRepo, useValue: mockInventoryRepo },
        {
          provide: PaymentAttemptRepo,
          useValue: {
            findByProviderTransactionId: jest.fn(),
            findByMerchantReference: jest.fn(),
            findByProviderOrderId: jest.fn(),
            updateOne: jest.fn().mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
          },
        },
        { provide: EventEmitter2, useValue: mockEventEmitter },
        { provide: PaymobService, useValue: mockPaymobService },
        { provide: PaymentWebhookReceiptRepo, useValue: mockWebhookReceiptRepo },
        { provide: getConnectionToken(), useValue: mockConnection },
        { provide: PaymentOutboxService, useValue: mockOutboxService },
      ],
    }).compile();

    controller = module.get<PaymentWebhookController>(PaymentWebhookController);
  });

  const createBaseWebhookPayload = (overrides: Record<string, any> = {}) => {
    return {
      type: 'TRANSACTION',
      obj: {
        id: 7770001,
        amount_cents: expectedAmountCents, // 35000 cents
        currency: 'EGP',
        success: true,
        pending: false,
        error_occured: false,
        integration_id: Number(authorizedIntegrationId),
        order: {
          id: 8880001,
          merchant_order_id: `${orderNumber}_1730000000000`,
          amount_cents: expectedAmountCents,
        },
        ...overrides,
      },
    };
  };

  const headers = { 'x-paymob-hmac': 'a'.repeat(128) };

  // =========================================================================
  // SCENARIO 1: Exact expected amount fulfills order
  // =========================================================================
  it('Scenario 1: Exact expected amount (350.00 EGP = 35000 cents) -> marks PAID & CAPTURED', async () => {
    const payload = createBaseWebhookPayload();
    const result = await controller.handleWebhook('paymob', payload, {}, headers);

    expect(result.success).toBe(true);
    expect(result.status).toBe('PROCESSED_SUCCESS');
    expect(mockPaymentRepo.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ _id: validPaymentId }),
      expect.objectContaining({ $set: expect.objectContaining({ status: PaymentStatusEnum.CAPTURED }) }),
      expect.anything(),
    );
    expect(mockMainOrderRepo.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ _id: validOrderId }),
      expect.objectContaining({ $set: expect.objectContaining({ status: MainOrderStatusEnum.PAID }) }),
      expect.anything(),
    );
    expect(mockEntityOrderRepo.updateMany).toHaveBeenCalledWith(
      { mainOrderId: validOrderId },
      expect.objectContaining({ $set: { status: EntityOrderStatusEnum.CONFIRMED } }),
      expect.anything(),
    );
    expect(mockEventEmitter.emit).toHaveBeenCalledWith('payment.received', expect.any(Object));
  });

  // =========================================================================
  // SCENARIO 2: Underpayment (Amount lower than expected)
  // =========================================================================
  it('Scenario 2: Underpayment (100.00 EGP = 10000 cents vs 35000 cents) -> REJECTED, Payment REQUIRES_MANUAL_REVIEW, MainOrder unpaid, 0 events', async () => {
    const payload = createBaseWebhookPayload({ amount_cents: 10000 });
    const result = await controller.handleWebhook('paymob', payload, {}, headers);

    expect(result.success).toBe(false);
    expect(result.status).toBe('RECONCILIATION_FAILED');
    expect(result.mismatchType).toBe('AMOUNT_MISMATCH');
    expect(mockPaymentRepo.updateOne).toHaveBeenCalledWith(
      { _id: validPaymentId },
      expect.objectContaining({ $set: expect.objectContaining({ status: PaymentStatusEnum.REQUIRES_MANUAL_REVIEW }) }),
    );
    expect(mockMainOrderRepo.updateOne).not.toHaveBeenCalled();
    expect(mockEntityOrderRepo.updateMany).not.toHaveBeenCalled();
    expect(mockEventEmitter.emit).not.toHaveBeenCalledWith('payment.received', expect.anything());
  });

  // =========================================================================
  // SCENARIO 3: Overpayment (Amount higher than expected)
  // =========================================================================
  it('Scenario 3: Overpayment (50000 cents vs 35000 cents) -> REJECTED, order remains unpaid', async () => {
    const payload = createBaseWebhookPayload({ amount_cents: 50000 });
    const result = await controller.handleWebhook('paymob', payload, {}, headers);

    expect(result.success).toBe(false);
    expect(result.status).toBe('RECONCILIATION_FAILED');
    expect(result.mismatchType).toBe('AMOUNT_MISMATCH');
    expect(mockMainOrderRepo.updateOne).not.toHaveBeenCalled();
    expect(mockEventEmitter.emit).not.toHaveBeenCalledWith('payment.received', expect.anything());
  });

  // =========================================================================
  // SCENARIO 4: Tampered amount_cents (1 cent attack)
  // =========================================================================
  it('Scenario 4: Tampered amount_cents (1 cent vs 35000 cents) -> REJECTED, Payment REQUIRES_MANUAL_REVIEW', async () => {
    const payload = createBaseWebhookPayload({ amount_cents: 1 });
    const result = await controller.handleWebhook('paymob', payload, {}, headers);

    expect(result.success).toBe(false);
    expect(result.status).toBe('RECONCILIATION_FAILED');
    expect(result.mismatchType).toBe('AMOUNT_MISMATCH');
    expect(mockPaymentRepo.updateOne).toHaveBeenCalledWith(
      { _id: validPaymentId },
      expect.objectContaining({ $set: expect.objectContaining({ status: PaymentStatusEnum.REQUIRES_MANUAL_REVIEW }) }),
    );
    expect(mockMainOrderRepo.updateOne).not.toHaveBeenCalled();
  });

  // =========================================================================
  // SCENARIO 5: Wrong currency
  // =========================================================================
  it('Scenario 5: Wrong currency (USD instead of EGP) -> REJECTED with CURRENCY_MISMATCH', async () => {
    const payload = createBaseWebhookPayload({ currency: 'USD' });
    const result = await controller.handleWebhook('paymob', payload, {}, headers);

    expect(result.success).toBe(false);
    expect(result.status).toBe('RECONCILIATION_FAILED');
    expect(result.mismatchType).toBe('CURRENCY_MISMATCH');
    expect(mockPaymentRepo.updateOne).toHaveBeenCalledWith(
      { _id: validPaymentId },
      expect.objectContaining({ $set: expect.objectContaining({ status: PaymentStatusEnum.REQUIRES_MANUAL_REVIEW }) }),
    );
    expect(mockMainOrderRepo.updateOne).not.toHaveBeenCalled();
  });

  // =========================================================================
  // SCENARIO 6: Wrong integration ID (Unauthorized integration ID)
  // =========================================================================
  it('Scenario 6: Wrong integration ID (999999 vs 6040856) -> REJECTED with INTEGRATION_MISMATCH', async () => {
    const payload = createBaseWebhookPayload({ integration_id: 999999 });
    const result = await controller.handleWebhook('paymob', payload, {}, headers);

    expect(result.success).toBe(false);
    expect(result.status).toBe('RECONCILIATION_FAILED');
    expect(result.mismatchType).toBe('INTEGRATION_MISMATCH');
    expect(mockPaymentRepo.updateOne).toHaveBeenCalledWith(
      { _id: validPaymentId },
      expect.objectContaining({ $set: expect.objectContaining({ status: PaymentStatusEnum.REQUIRES_MANUAL_REVIEW }) }),
    );
    expect(mockMainOrderRepo.updateOne).not.toHaveBeenCalled();
  });

  // =========================================================================
  // SCENARIO 7: Wrong Paymob order ID
  // =========================================================================
  it('Scenario 7: Wrong Paymob order ID (invalid non-positive or corrupted order) -> REJECTED with ORDER_MISMATCH', async () => {
    const payload = createBaseWebhookPayload({
      order: {
        id: -1, // Invalid order ID
        merchant_order_id: `${orderNumber}_1730000000000`,
      },
    });
    const result = await controller.handleWebhook('paymob', payload, {}, headers);

    expect(result.success).toBe(false);
    expect(result.status).toBe('RECONCILIATION_FAILED');
    expect(result.mismatchType).toBe('ORDER_MISMATCH');
    expect(mockMainOrderRepo.updateOne).not.toHaveBeenCalled();
  });

  // =========================================================================
  // SCENARIO 8: Wrong merchant order ID
  // =========================================================================
  it('Scenario 8: Wrong merchant order ID (does not match internal order) -> REJECTED with ORDER_MISMATCH', async () => {
    const payload = createBaseWebhookPayload({
      order: {
        id: 8880001,
        merchant_order_id: 'ORD-DIFFERENT-UNAUTHORIZED_99999',
      },
    });
    const result = await controller.handleWebhook('paymob', payload, {}, headers);

    expect(result.success).toBe(false);
    expect(result.status).toBe('RECONCILIATION_FAILED');
    expect(result.mismatchType).toBe('ORDER_MISMATCH');
    expect(mockMainOrderRepo.updateOne).not.toHaveBeenCalled();
  });

  // =========================================================================
  // SCENARIO 9: Wrong internal order mapping (Non-existent order)
  // =========================================================================
  it('Scenario 9: Wrong internal order mapping (non-existent order) -> REJECTED with ORDER_MISMATCH', async () => {
    mockMainOrderRepo.getOne.mockResolvedValueOnce(null);
    mockPaymentRepo.getOne.mockResolvedValueOnce(null);

    const payload = createBaseWebhookPayload({
      order: {
        id: 8880001,
        merchant_order_id: 'NON_EXISTENT_ORDER_9999',
      },
    });
    const result = await controller.handleWebhook('paymob', payload, {}, headers);

    expect(result.success).toBe(false);
    expect(result.status).toBe('RECONCILIATION_FAILED');
    expect(result.mismatchType).toBe('ORDER_MISMATCH');
    expect(mockMainOrderRepo.updateOne).not.toHaveBeenCalled();
  });

  // =========================================================================
  // SCENARIO 10: Cross-tenant payment attempt (selling entity mismatch)
  // =========================================================================
  it('Scenario 10: Cross-tenant payment attempt (unauthorized vendor) -> REJECTED with TENANT_MISMATCH', async () => {
    const payload = createBaseWebhookPayload({
      metadata: {
        sellingEntityId: unauthorizedVendorId.toString(),
      },
    });
    const result = await controller.handleWebhook('paymob', payload, {}, headers);

    expect(result.success).toBe(false);
    expect(result.status).toBe('RECONCILIATION_FAILED');
    expect(result.mismatchType).toBe('TENANT_MISMATCH');
    expect(mockMainOrderRepo.updateOne).not.toHaveBeenCalled();
    expect(mockEventEmitter.emit).not.toHaveBeenCalledWith('payment.received', expect.anything());
  });

  // =========================================================================
  // SCENARIO 11: Pending transaction (pending: true)
  // =========================================================================
  it('Scenario 11: Pending transaction (pending: true) -> NOT marked PAID, NOT prematurely failed', async () => {
    const payload = createBaseWebhookPayload({
      success: false,
      pending: true,
    });
    const result = await controller.handleWebhook('paymob', payload, {}, headers);

    expect(result.success).toBe(true);
    expect(result.status).toBe('PENDING');
    // Must NOT mark MainOrder as PAID
    expect(mockMainOrderRepo.updateOne).not.toHaveBeenCalled();
    // Must NOT fail payment prematurely
    expect(mockPaymentRepo.updateOne).not.toHaveBeenCalledWith(
      expect.anything(),
      { $set: { status: PaymentStatusEnum.FAILED } },
    );
  });

  // =========================================================================
  // SCENARIO 12: Declined transaction (success: false, pending: false)
  // =========================================================================
  it('Scenario 12: Declined transaction (success: false) -> marks Payment FAILED, order unpaid', async () => {
    const payload = createBaseWebhookPayload({
      success: false,
      pending: false,
      error_occured: false,
    });
    const result = await controller.handleWebhook('paymob', payload, {}, headers);

    expect(result.success).toBe(true);
    expect(result.status).toBe('PROCESSED_FAILED');
    expect(mockPaymentRepo.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ _id: validPaymentId }),
      expect.objectContaining({ $set: expect.objectContaining({ status: PaymentStatusEnum.FAILED }) }),
      expect.anything(),
    );
    expect(mockMainOrderRepo.updateOne).not.toHaveBeenCalled();
  });

  // =========================================================================
  // SCENARIO 13: Failed transaction (error_occured: true)
  // =========================================================================
  it('Scenario 13: Failed transaction (error_occured: true) -> marks Payment FAILED', async () => {
    const payload = createBaseWebhookPayload({
      success: false,
      pending: false,
      error_occured: true,
    });
    const result = await controller.handleWebhook('paymob', payload, {}, headers);

    expect(result.success).toBe(true);
    expect(result.status).toBe('PROCESSED_FAILED');
    expect(mockPaymentRepo.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ _id: validPaymentId }),
      expect.objectContaining({ $set: expect.objectContaining({ status: PaymentStatusEnum.FAILED }) }),
      expect.anything(),
    );
    expect(mockMainOrderRepo.updateOne).not.toHaveBeenCalled();
  });

  // =========================================================================
  // SCENARIO 14: Successful transaction with valid financial data
  // =========================================================================
  it('Scenario 14: Successful transaction with valid financial data -> fully fulfilled', async () => {
    const payload = createBaseWebhookPayload({
      metadata: {
        sellingEntityId: validVendorId.toString(),
      },
    });
    const result = await controller.handleWebhook('paymob', payload, {}, headers);

    expect(result.success).toBe(true);
    expect(result.status).toBe('PROCESSED_SUCCESS');
    expect(mockPaymentRepo.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ _id: validPaymentId }),
      expect.objectContaining({ $set: expect.objectContaining({ status: PaymentStatusEnum.CAPTURED }) }),
      expect.anything(),
    );
    expect(mockMainOrderRepo.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ _id: validOrderId }),
      expect.objectContaining({ $set: expect.objectContaining({ status: MainOrderStatusEnum.PAID }) }),
      expect.anything(),
    );
    expect(mockEntityOrderRepo.updateMany).toHaveBeenCalledWith(
      { mainOrderId: validOrderId },
      { $set: { status: EntityOrderStatusEnum.CONFIRMED } },
      expect.anything(),
    );
  });

  // =========================================================================
  // SCENARIO 15: Mismatch does NOT credit vendor wallet / confirm sub-orders
  // =========================================================================
  it('Scenario 15: Financial mismatch does NOT confirm vendor sub-orders or trigger escrow', async () => {
    const payload = createBaseWebhookPayload({ amount_cents: 10000 }); // underpayment
    await controller.handleWebhook('paymob', payload, {}, headers);

    expect(mockEntityOrderRepo.updateMany).not.toHaveBeenCalled();
  });

  // =========================================================================
  // SCENARIO 16: Mismatch does NOT emit payment.received events
  // =========================================================================
  it('Scenario 16: Financial mismatch does NOT emit payment.received event', async () => {
    const payload = createBaseWebhookPayload({ amount_cents: 20000 }); // underpayment
    await controller.handleWebhook('paymob', payload, {}, headers);

    expect(mockEventEmitter.emit).not.toHaveBeenCalledWith('payment.received', expect.anything());
  });

  // =========================================================================
  // SCENARIO 17: Mismatch does NOT fulfill order
  // =========================================================================
  it('Scenario 17: Financial mismatch never marks MainOrder as PAID', async () => {
    const payload = createBaseWebhookPayload({ amount_cents: 15000 }); // underpayment
    await controller.handleWebhook('paymob', payload, {}, headers);

    expect(mockMainOrderRepo.updateOne).not.toHaveBeenCalled();
    expect(mockMainOrder.status).toBe(MainOrderStatusEnum.PENDING_PAYMENT);
  });
});
