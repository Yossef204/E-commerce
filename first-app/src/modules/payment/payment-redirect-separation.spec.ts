import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { UnauthorizedException } from '@nestjs/common';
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
import { computeAlphabeticalQueryHmac, computeStandard20FieldHmac } from '../../shared/payment/crypto/paymob-crypto.util';

import { PaymentWebhookReceiptRepo } from '../../models/payment/payment-webhook-receipt.repository';
import { WebhookReceiptStatusEnum } from '../../models/payment/payment-webhook-receipt.schema';
import { getConnectionToken } from '@nestjs/mongoose';
import { PaymentOutboxService } from './payment-outbox.service';
import { StockReservationRepo } from '../../models/inventory/stock-reservation.repository';
import { InventoryRepo } from '../../models/inventory/inventory.repository';
import { PaymentAttemptRepo } from '../../models/payment/payment-attempt.repository';

describe('PaymentWebhookController - Redirect Separation & Authoritative POST Flow (SEC-03)', () => {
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
  let mockConnection: any;
  let mockOutboxService: any;

  const validOrderId = new Types.ObjectId();
  const validCustomerId = new Types.ObjectId();
  const validPaymentId = new Types.ObjectId();
  const validVendorId = new Types.ObjectId();
  const orderNumber = 'ORD-2026-REDIRECT-TEST';
  const expectedGrandTotal = 350.0;
  const expectedAmountCents = 35000;
  const authorizedIntegrationId = '6040856';
  const hmacSecret = 'mock_secret_for_redirect_spec';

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
      totalAmount: expectedGrandTotal,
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
          return hmacSecret;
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
      verifyWebhookHmac: jest.fn().mockImplementation((body: any, hmac: string) => {
        return hmac === 'a'.repeat(128) || hmac.length === 128;
      }),
      verifyRedirectHmac: jest.fn().mockImplementation((query: any, hmac: string) => {
        return hmac === 'a'.repeat(128) || hmac.length === 128;
      }),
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

  const createValidGetQuery = (overrides: Record<string, any> = {}) => {
    const raw = {
      id: '888001',
      success: 'true',
      amount_cents: '35000',
      currency: 'EGP',
      order: '999001',
      merchant_order_id: `${orderNumber}_1730000000000`,
      integration_id: authorizedIntegrationId,
      ...overrides,
    };
    const hmac = 'a'.repeat(128); // Valid 128-char hex mock accepted by service
    return { ...raw, hmac };
  };

  // =========================================================================
  // SCENARIO 1: GET with valid HMAC must render HTML but NEVER mutate state
  // =========================================================================
  it('Scenario 1: GET with valid HMAC -> renders safe HTML, ZERO database mutations', async () => {
    const query = createValidGetQuery();
    const html = await controller.handleRedirect('paymob', query, {}, {});

    expect(typeof html).toBe('string');
    expect(html).toContain('<!DOCTYPE html>');
    expect(html).toContain('PAYMOB_PAYMENT_COMPLETED');
    expect(html).toContain('isAuthoritative: false');

    // Assert zero mutations
    expect(mockPaymentRepo.updateOne).not.toHaveBeenCalled();
    expect(mockMainOrderRepo.updateOne).not.toHaveBeenCalled();
    expect(mockEntityOrderRepo.updateMany).not.toHaveBeenCalled();
    expect(mockEventEmitter.emit).not.toHaveBeenCalled();
  });

  // =========================================================================
  // SCENARIO 2: GET with invalid HMAC throws 401 Unauthorized
  // =========================================================================
  it('Scenario 2: GET with invalid HMAC -> rejected with 401 Unauthorized', async () => {
    mockPaymobService.verifyRedirectHmac.mockReturnValueOnce(false);
    const query = createValidGetQuery({ hmac: 'b'.repeat(128) });

    await expect(controller.handleRedirect('paymob', query, {}, {})).rejects.toThrow(
      UnauthorizedException,
    );
    expect(mockPaymentRepo.updateOne).not.toHaveBeenCalled();
    expect(mockMainOrderRepo.updateOne).not.toHaveBeenCalled();
  });

  // =========================================================================
  // SCENARIO 3: GET without HMAC throws 401 Unauthorized
  // =========================================================================
  it('Scenario 3: GET without HMAC -> rejected with 401 Unauthorized', async () => {
    const query = createValidGetQuery();
    delete query.hmac;

    await expect(controller.handleRedirect('paymob', query, {}, {})).rejects.toThrow(
      UnauthorizedException,
    );
    expect(mockPaymentRepo.updateOne).not.toHaveBeenCalled();
    expect(mockMainOrderRepo.updateOne).not.toHaveBeenCalled();
  });

  // =========================================================================
  // SCENARIO 4: GET with forged success=true does NOT mark order PAID
  // =========================================================================
  it('Scenario 4: GET with forged success=true -> does NOT mutate MainOrder or Payment', async () => {
    const query = createValidGetQuery({ success: 'true' });
    await controller.handleRedirect('paymob', query, {}, {});

    expect(mockMainOrder.status).toBe(MainOrderStatusEnum.PENDING_PAYMENT);
    expect(mockPayment.status).toBe(PaymentStatusEnum.PENDING);
    expect(mockMainOrderRepo.updateOne).not.toHaveBeenCalled();
    expect(mockPaymentRepo.updateOne).not.toHaveBeenCalled();
  });

  // =========================================================================
  // SCENARIO 5: GET with forged transaction ID does NOT alter records
  // =========================================================================
  it('Scenario 5: GET with forged transaction ID -> does NOT associate or mutate', async () => {
    const query = createValidGetQuery({ id: 'FORGED_TXN_9999' });
    await controller.handleRedirect('paymob', query, {}, {});

    expect(mockPayment.transactionId).toBe('');
    expect(mockPaymentRepo.updateOne).not.toHaveBeenCalled();
  });

  // =========================================================================
  // SCENARIO 6: GET with forged amount does NOT trigger reconciliation or mutations
  // =========================================================================
  it('Scenario 6: GET with forged amount (1 cent) -> does NOT affect payment or order', async () => {
    const query = createValidGetQuery({ amount_cents: '1' });
    await controller.handleRedirect('paymob', query, {}, {});

    expect(mockMainOrder.status).toBe(MainOrderStatusEnum.PENDING_PAYMENT);
    expect(mockPayment.status).toBe(PaymentStatusEnum.PENDING);
    expect(mockPaymentRepo.updateOne).not.toHaveBeenCalled();
  });

  // =========================================================================
  // SCENARIO 7: GET with forged merchant order ID does NOT affect any order
  // =========================================================================
  it('Scenario 7: GET with forged merchant order ID -> zero mutation on orders', async () => {
    const query = createValidGetQuery({ merchant_order_id: 'ROGUE_ORDER_99999' });
    await controller.handleRedirect('paymob', query, {}, {});

    expect(mockMainOrderRepo.updateOne).not.toHaveBeenCalled();
    expect(mockPaymentRepo.updateOne).not.toHaveBeenCalled();
  });

  // =========================================================================
  // SCENARIO 8: Repeated GET requests do NOT cause duplicate fulfillment
  // =========================================================================
  it('Scenario 8: Repeated GET requests -> 5 consecutive calls cause ZERO mutations', async () => {
    const query = createValidGetQuery();
    for (let i = 0; i < 5; i++) {
      await controller.handleRedirect('paymob', query, {}, {});
    }

    expect(mockMainOrderRepo.updateOne).not.toHaveBeenCalled();
    expect(mockPaymentRepo.updateOne).not.toHaveBeenCalled();
    expect(mockEntityOrderRepo.updateMany).not.toHaveBeenCalled();
    expect(mockEventEmitter.emit).not.toHaveBeenCalled();
  });

  // =========================================================================
  // SCENARIO 9: Browser refresh on redirect URL does NOT mutate state
  // =========================================================================
  it('Scenario 9: Browser refresh simulation -> zero side-effects', async () => {
    const query = createValidGetQuery();
    // First visit
    await controller.handleRedirect('paymob', query, {}, {});
    // User presses refresh (F5)
    await controller.handleRedirect('paymob', query, {}, {});

    expect(mockMainOrderRepo.updateOne).not.toHaveBeenCalled();
    expect(mockPaymentRepo.updateOne).not.toHaveBeenCalled();
  });

  // =========================================================================
  // SCENARIO 10: Simulated crawler or link scanner hitting GET callback
  // =========================================================================
  it('Scenario 10: Simulated crawler/bot -> zero financial mutations', async () => {
    const query = createValidGetQuery();
    const crawlerHeaders = {
      'user-agent': 'Googlebot/2.1 (+http://www.google.com/bot.html)',
      'x-paymob-hmac': 'a'.repeat(128),
    };
    await controller.handleRedirect('paymob', query, crawlerHeaders, {});

    expect(mockMainOrderRepo.updateOne).not.toHaveBeenCalled();
    expect(mockPaymentRepo.updateOne).not.toHaveBeenCalled();
    expect(mockEventEmitter.emit).not.toHaveBeenCalled();
  });

  // =========================================================================
  // SCENARIO 11: GET for a pending payment leaves it PENDING
  // =========================================================================
  it('Scenario 11: GET for pending payment -> Payment and MainOrder remain PENDING', async () => {
    mockPayment.status = PaymentStatusEnum.PENDING;
    mockMainOrder.status = MainOrderStatusEnum.PENDING_PAYMENT;
    const query = createValidGetQuery({ pending: 'true', success: 'false' });

    await controller.handleRedirect('paymob', query, {}, {});

    expect(mockPayment.status).toBe(PaymentStatusEnum.PENDING);
    expect(mockMainOrder.status).toBe(MainOrderStatusEnum.PENDING_PAYMENT);
    expect(mockPaymentRepo.updateOne).not.toHaveBeenCalled();
  });

  // =========================================================================
  // SCENARIO 12: GET for an already paid order leaves it PAID without double credit
  // =========================================================================
  it('Scenario 12: GET for already paid order -> stays PAID, no duplicate event or credits', async () => {
    mockPayment.status = PaymentStatusEnum.CAPTURED;
    mockMainOrder.status = MainOrderStatusEnum.PAID;
    const query = createValidGetQuery();

    const html = await controller.handleRedirect('paymob', query, {}, {});

    expect(typeof html).toBe('string');
    expect(mockPaymentRepo.updateOne).not.toHaveBeenCalled();
    expect(mockMainOrderRepo.updateOne).not.toHaveBeenCalled();
    expect(mockEventEmitter.emit).not.toHaveBeenCalled();
  });

  // =========================================================================
  // SCENARIO 13: Authoritative POST Webhook Completes Legitimate Payment
  // =========================================================================
  it('Scenario 13: Authoritative POST Webhook -> Strictly fulfills payment via Phase 1 & 2', async () => {
    const postPayload = {
      type: 'TRANSACTION',
      obj: {
        id: 7770001,
        amount_cents: expectedAmountCents,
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
      },
    };
    const postHeaders = { 'x-paymob-hmac': 'a'.repeat(128) };

    const result = await controller.handleWebhook('paymob', postPayload, {}, postHeaders);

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
    expect(mockEventEmitter.emit).toHaveBeenCalledWith('payment.received', expect.any(Object));
  });
});
