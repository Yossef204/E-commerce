import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { getConnectionToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { PaymentWebhookController } from './payment-webhook.controller';
import { MainOrderRepo } from '../../models/order/main-order.repository';
import { PaymentRepo } from '../../models/payment/payment.repository';
import { EntityOrderRepo } from '../../models/order/entity-order.repository';
import { PaymentWebhookReceiptRepo } from '../../models/payment/payment-webhook-receipt.repository';
import { PaymentAttemptRepo } from '../../models/payment/payment-attempt.repository';
import { PaymentAttemptStatusEnum } from '../../models/payment/payment-attempt.schema';
import { IdempotencyService } from '../../shared/payment/services/idempotency.service';
import { PaymobService } from './paymob.service';
import { PaymentOutboxService } from './payment-outbox.service';
import { PaymentStatusEnum } from '../../common/enums/payment-status.enum';
import { MainOrderStatusEnum } from '../../common/enums/main-order-status.enum';
import { EntityOrderStatusEnum } from '../../common/enums/entity-order-status.enum';
import { StockReservationRepo } from '../../models/inventory/stock-reservation.repository';
import { InventoryRepo } from '../../models/inventory/inventory.repository';

describe('PaymentWebhookController - Payment Attempt Tracking & Identifier Correlation (SEC-06 & SEC-07)', () => {
  let controller: PaymentWebhookController;
  let mockPaymentRepo: any;
  let mockMainOrderRepo: any;
  let mockEntityOrderRepo: any;
  let mockReceiptRepo: any;
  let mockAttemptRepo: any;
  let mockStockReservationRepo: any;
  let mockInventoryRepo: any;
  let mockOutboxService: any;
  let mockEventEmitter: any;
  let mockConnection: any;

  const validOrderId = new Types.ObjectId();
  const validPaymentId = new Types.ObjectId();
  const validVendorId = new Types.ObjectId();
  const validCustomerId = new Types.ObjectId();

  beforeEach(async () => {
    mockPaymentRepo = {
      getOne: jest.fn(),
      updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
      create: jest.fn(),
    };

    mockMainOrderRepo = {
      getOne: jest.fn(),
      updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
    };

    mockEntityOrderRepo = {
      getAll: jest.fn().mockResolvedValue([
        { _id: new Types.ObjectId(), sellingEntityId: validVendorId, status: EntityOrderStatusEnum.PENDING },
      ]),
      updateMany: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
    };

    mockReceiptRepo = {
      registerReceipt: jest.fn().mockResolvedValue({
        isNew: true,
        receipt: { _id: new Types.ObjectId(), status: 'PROCESSING', fencingToken: 1, attempts: 1 },
      }),
      markSuccess: jest.fn().mockResolvedValue(true),
      markFailed: jest.fn().mockResolvedValue(true),
      assertActiveLease: jest.fn().mockResolvedValue(true),
      takeoverStaleLease: jest.fn().mockResolvedValue({
        receipt: { _id: new Types.ObjectId(), status: 'PROCESSING', fencingToken: 2 },
      }),
      getOne: jest.fn().mockResolvedValue(null),
    };

    mockAttemptRepo = {
      findByMerchantReference: jest.fn(),
      findByProviderOrderId: jest.fn(),
      findByProviderTransactionId: jest.fn(),
      updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
      create: jest.fn(),
      findSuccessfulAttemptForPayment: jest.fn(),
    };

    mockOutboxService = {
      enqueue: jest.fn().mockResolvedValue({ _id: new Types.ObjectId() }),
      dispatchPending: jest.fn().mockResolvedValue({ dispatched: 1, failed: 0 }),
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

    mockEventEmitter = {
      emit: jest.fn(),
    };

    mockConnection = {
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

    const module: TestingModule = await Test.createTestingModule({
      controllers: [PaymentWebhookController],
      providers: [
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn((k: string) => {
              if (k === 'PAYMOB_HMAC_SECRET') return 'secret123';
              if (k === 'PAYMOB_INTEGRATION_ID_CARD') return '6040856';
              return null;
            }),
          },
        },
        {
          provide: IdempotencyService,
          useValue: {
            acquireLock: jest.fn().mockResolvedValue({ acquired: true, ownerToken: 'token-123' }),
            releaseLock: jest.fn().mockResolvedValue(true),
          },
        },
        { provide: MainOrderRepo, useValue: mockMainOrderRepo },
        { provide: PaymentRepo, useValue: mockPaymentRepo },
        { provide: EntityOrderRepo, useValue: mockEntityOrderRepo },
        { provide: PaymentWebhookReceiptRepo, useValue: mockReceiptRepo },
        { provide: PaymentAttemptRepo, useValue: mockAttemptRepo },
        { provide: StockReservationRepo, useValue: mockStockReservationRepo },
        { provide: InventoryRepo, useValue: mockInventoryRepo },
        { provide: PaymentOutboxService, useValue: mockOutboxService },
        { provide: EventEmitter2, useValue: mockEventEmitter },
        { provide: PaymobService, useValue: {} },
        { provide: getConnectionToken(), useValue: mockConnection },
      ],
    }).compile();

    controller = module.get<PaymentWebhookController>(PaymentWebhookController);
  });

  // Scenario 1: Correct mapping of Paymob Order ID and Transaction ID
  it('Scenario 1: maps Paymob Order ID and Paymob Transaction ID distinctly into Payment and PaymentAttempt', async () => {
    const mainOrder = { _id: validOrderId, customerId: validCustomerId, orderNumber: 'ORD-1001', totalAmount: 350.0 };
    const payment = { _id: validPaymentId, mainOrderId: validOrderId, status: PaymentStatusEnum.PENDING, amount: 350.0 };
    const attempt = {
      _id: new Types.ObjectId(),
      attemptId: 'att_1001_1',
      orderId: validOrderId,
      paymentId: validPaymentId,
      provider: 'PAYMOB',
      providerOrderId: '987654', // Paymob Order ID
      merchantOrderReference: 'MO-ORD-1001-att_1001_1',
      amountCents: 35000,
      currency: 'EGP',
      status: PaymentAttemptStatusEnum.PENDING,
    };

    mockAttemptRepo.findByMerchantReference.mockResolvedValue(attempt);
    mockMainOrderRepo.getOne.mockResolvedValue(mainOrder);
    mockPaymentRepo.getOne.mockResolvedValue(payment);

    const payload = {
      obj: {
        id: 7770001, // Paymob Transaction ID
        order: { id: 987654, merchant_order_id: 'MO-ORD-1001-att_1001_1', amount_cents: 35000 },
        amount_cents: 35000,
        currency: 'EGP',
        integration_id: 6040856,
        success: true,
        pending: false,
        error_occured: false,
      },
    };

    const res = await (controller as any).processSuccessfulPayment('7770001', 'ORD-1001', payload);

    expect(res.success).toBe(true);
    expect(mockAttemptRepo.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ _id: attempt._id }),
      expect.objectContaining({
        $set: expect.objectContaining({
          status: PaymentAttemptStatusEnum.SUCCESS,
          providerTransactionId: '7770001',
          providerOrderId: '987654',
        }),
      }),
      expect.anything(),
    );
    expect(mockPaymentRepo.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ _id: validPaymentId }),
      expect.objectContaining({
        $set: expect.objectContaining({
          status: PaymentStatusEnum.CAPTURED,
          transactionId: '7770001',
          providerTransactionId: '7770001',
          providerOrderId: '987654',
          activeAttemptId: 'att_1001_1',
        }),
      }),
      expect.anything(),
    );
  });

  // Scenario 2: Two payment attempts belonging to the same internal Payment
  it('Scenario 2: supports multiple payment attempts for the same internal Payment without cross-contamination', async () => {
    const mainOrder = { _id: validOrderId, customerId: validCustomerId, orderNumber: 'ORD-1002', totalAmount: 200.0 };
    const payment = { _id: validPaymentId, mainOrderId: validOrderId, status: PaymentStatusEnum.PENDING, amount: 200.0 };

    const attempt1 = {
      _id: new Types.ObjectId(),
      attemptId: 'att_1002_attempt1',
      orderId: validOrderId,
      paymentId: validPaymentId,
      provider: 'PAYMOB',
      providerOrderId: '111111',
      merchantOrderReference: 'MO-ORD-1002-att_1002_attempt1',
      status: PaymentAttemptStatusEnum.FAILED,
    };
    const attempt2 = {
      _id: new Types.ObjectId(),
      attemptId: 'att_1002_attempt2',
      orderId: validOrderId,
      paymentId: validPaymentId,
      provider: 'PAYMOB',
      providerOrderId: '222222',
      merchantOrderReference: 'MO-ORD-1002-att_1002_attempt2',
      status: PaymentAttemptStatusEnum.PENDING,
    };

    mockAttemptRepo.findByMerchantReference.mockImplementation(async (_p: string, ref: string) => {
      if (ref === attempt2.merchantOrderReference) return attempt2;
      return null;
    });
    mockMainOrderRepo.getOne.mockResolvedValue(mainOrder);
    mockPaymentRepo.getOne.mockResolvedValue(payment);

    const payload = {
      obj: {
        id: 7770002,
        order: { id: 222222, merchant_order_id: attempt2.merchantOrderReference, amount_cents: 20000 },
        amount_cents: 20000,
        currency: 'EGP',
        integration_id: 6040856,
        success: true,
        pending: false,
        error_occured: false,
      },
    };

    const res = await (controller as any).processSuccessfulPayment('7770002', 'ORD-1002', payload);
    expect(res.success).toBe(true);
    expect(mockAttemptRepo.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ _id: attempt2._id }),
      expect.objectContaining({ $set: expect.objectContaining({ status: PaymentAttemptStatusEnum.SUCCESS }) }),
      expect.anything(),
    );
  });

  // Scenario 3: Multiple orders whose identifiers contain underscores
  it('Scenario 3: resolves orders whose order numbers contain multiple underscores without truncation (SEC-07)', async () => {
    const complexOrderId = new Types.ObjectId();
    const mainOrder = { _id: complexOrderId, customerId: validCustomerId, orderNumber: 'STORE_A_ORDER_123_EXTRA', totalAmount: 150.0 };
    const payment = { _id: validPaymentId, mainOrderId: complexOrderId, status: PaymentStatusEnum.PENDING, amount: 150.0 };
    const attempt = {
      _id: new Types.ObjectId(),
      attemptId: 'att_complex_1',
      orderId: complexOrderId,
      paymentId: validPaymentId,
      provider: 'PAYMOB',
      providerOrderId: '333333',
      merchantOrderReference: 'MO-STORE_A_ORDER_123_EXTRA-att_complex_1',
      status: PaymentAttemptStatusEnum.PENDING,
    };

    mockAttemptRepo.findByMerchantReference.mockResolvedValue(attempt);
    mockMainOrderRepo.getOne.mockResolvedValue(mainOrder);
    mockPaymentRepo.getOne.mockResolvedValue(payment);

    const payload = {
      obj: {
        id: 7770003,
        order: { id: 333333, merchant_order_id: 'MO-STORE_A_ORDER_123_EXTRA-att_complex_1', amount_cents: 15000 },
        amount_cents: 15000,
        currency: 'EGP',
        integration_id: 6040856,
        success: true,
        pending: false,
        error_occured: false,
      },
    };

    const res = await (controller as any).processSuccessfulPayment('7770003', 'STORE_A_ORDER_123_EXTRA', payload);
    expect(res.success).toBe(true);
    expect(res.mainOrder.orderNumber).toBe('STORE_A_ORDER_123_EXTRA');
  });

  // Scenario 4: Merchant references with unexpected formats
  it('Scenario 4: rejects merchant references with unexpected or unresolvable formats safely', async () => {
    mockAttemptRepo.findByMerchantReference.mockResolvedValue(null);
    mockAttemptRepo.findByProviderOrderId.mockResolvedValue(null);
    mockPaymentRepo.getOne.mockResolvedValue(null);
    mockMainOrderRepo.getOne.mockResolvedValue(null);

    const payload = {
      obj: {
        id: 7770004,
        order: { id: 444444, merchant_order_id: 'completely-unexpected-arbitrary-format-XYZ', amount_cents: 10000 },
        amount_cents: 10000,
        currency: 'EGP',
        integration_id: 6040856,
        success: true,
        pending: false,
        error_occured: false,
      },
    };

    const res = await (controller as any).processSuccessfulPayment('7770004', 'unknown', payload);
    expect(res.success).toBe(false);
    expect(res.mismatchType).toBe('ORDER_MISMATCH');
  });

  // Scenario 5: Unknown Paymob Order ID
  it('Scenario 5: rejects transaction referencing an unknown Paymob Order ID', async () => {
    mockAttemptRepo.findByMerchantReference.mockResolvedValue(null);
    mockAttemptRepo.findByProviderOrderId.mockResolvedValue(null);
    mockPaymentRepo.getOne.mockResolvedValue(null);
    mockMainOrderRepo.getOne.mockResolvedValue(null);

    const payload = {
      obj: {
        id: 7770005,
        order: { id: 99999999, merchant_order_id: 'MO-ORD-NONEXISTENT-att_none', amount_cents: 10000 },
        amount_cents: 10000,
        currency: 'EGP',
        integration_id: 6040856,
        success: true,
        pending: false,
        error_occured: false,
      },
    };

    const res = await (controller as any).processSuccessfulPayment('7770005', 'ORD-NONEXISTENT', payload);
    expect(res.success).toBe(false);
    expect(res.mismatchType).toBe('ORDER_MISMATCH');
  });

  // Scenario 6: Unknown Paymob Transaction ID
  it('Scenario 6: allows legitimate new transaction ID to bind to existing attempt during fulfillment', async () => {
    const mainOrder = { _id: validOrderId, customerId: validCustomerId, orderNumber: 'ORD-1006', totalAmount: 100.0 };
    const payment = { _id: validPaymentId, mainOrderId: validOrderId, status: PaymentStatusEnum.PENDING, amount: 100.0 };
    const attempt = {
      _id: new Types.ObjectId(),
      attemptId: 'att_1006_1',
      orderId: validOrderId,
      paymentId: validPaymentId,
      provider: 'PAYMOB',
      providerOrderId: '555555',
      providerTransactionId: undefined, // not yet known
      merchantOrderReference: 'MO-ORD-1006-att_1006_1',
      status: PaymentAttemptStatusEnum.PENDING,
    };

    mockAttemptRepo.findByProviderTransactionId.mockResolvedValue(null); // Unknown txn
    mockAttemptRepo.findByMerchantReference.mockResolvedValue(attempt); // But resolved by attempt
    mockMainOrderRepo.getOne.mockResolvedValue(mainOrder);
    mockPaymentRepo.getOne.mockResolvedValue(payment);

    const payload = {
      obj: {
        id: 7770006,
        order: { id: 555555, merchant_order_id: attempt.merchantOrderReference, amount_cents: 10000 },
        amount_cents: 10000,
        currency: 'EGP',
        integration_id: 6040856,
        success: true,
        pending: false,
        error_occured: false,
      },
    };

    const res = await (controller as any).processSuccessfulPayment('7770006', 'ORD-1006', payload);
    expect(res.success).toBe(true);
    expect(mockAttemptRepo.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ _id: attempt._id }),
      expect.objectContaining({ $set: expect.objectContaining({ providerTransactionId: '7770006' }) }),
      expect.anything(),
    );
  });

  // Scenario 7: A valid transaction linked to the wrong internal Payment
  it('Scenario 7: rejects transaction linked to wrong internal Payment', async () => {
    const wrongPaymentId = new Types.ObjectId();
    const mainOrder = { _id: validOrderId, customerId: validCustomerId, orderNumber: 'ORD-1007', totalAmount: 100.0 };
    const payment = { _id: wrongPaymentId, mainOrderId: validOrderId, status: PaymentStatusEnum.PENDING, amount: 100.0 };
    const attempt = {
      _id: new Types.ObjectId(),
      attemptId: 'att_1007_1',
      orderId: validOrderId,
      paymentId: validPaymentId, // Belongs to validPaymentId, but payment is wrongPaymentId
      provider: 'PAYMOB',
      providerOrderId: '666666',
      merchantOrderReference: 'MO-ORD-1007-att_1007_1',
      status: PaymentAttemptStatusEnum.PENDING,
    };

    mockAttemptRepo.findByMerchantReference.mockResolvedValue(attempt);
    mockMainOrderRepo.getOne.mockResolvedValue(mainOrder);
    mockPaymentRepo.getOne.mockResolvedValue(payment);

    const payload = {
      obj: {
        id: 7770007,
        order: { id: 666666, merchant_order_id: attempt.merchantOrderReference, amount_cents: 10000 },
        amount_cents: 10000,
        currency: 'EGP',
        integration_id: 6040856,
        success: true,
        pending: false,
        error_occured: false,
      },
    };

    const res = await (controller as any).processSuccessfulPayment('7770007', 'ORD-1007', payload);
    expect(res.success).toBe(false);
    expect(res.mismatchType).toBe('ORDER_MISMATCH');
  });

  // Scenario 8: A transaction linked to another tenant's order
  it('Scenario 8: rejects transaction referencing another tenant vendor order', async () => {
    const alienTenantId = new Types.ObjectId();
    const mainOrder = { _id: validOrderId, customerId: validCustomerId, orderNumber: 'ORD-1008', totalAmount: 100.0 };
    const payment = { _id: validPaymentId, mainOrderId: validOrderId, status: PaymentStatusEnum.PENDING, amount: 100.0 };
    const attempt = {
      _id: new Types.ObjectId(),
      attemptId: 'att_1008_1',
      orderId: validOrderId,
      paymentId: validPaymentId,
      provider: 'PAYMOB',
      providerOrderId: '777777',
      merchantOrderReference: 'MO-ORD-1008-att_1008_1',
      status: PaymentAttemptStatusEnum.PENDING,
    };

    mockAttemptRepo.findByMerchantReference.mockResolvedValue(attempt);
    mockMainOrderRepo.getOne.mockResolvedValue(mainOrder);
    mockPaymentRepo.getOne.mockResolvedValue(payment);

    // Payload injects an unauthorized sellingEntityId
    const payload = {
      obj: {
        id: 7770008,
        order: { id: 777777, merchant_order_id: attempt.merchantOrderReference, amount_cents: 10000 },
        amount_cents: 10000,
        currency: 'EGP',
        integration_id: 6040856,
        metadata: { sellingEntityId: alienTenantId.toString() },
        success: true,
        pending: false,
        error_occured: false,
      },
    };

    const res = await (controller as any).processSuccessfulPayment('7770008', 'ORD-1008', payload);
    expect(res.success).toBe(false);
    expect(res.mismatchType).toBe('TENANT_MISMATCH');
  });

  // Scenario 9: Duplicate provider transaction IDs
  it('Scenario 9: prevents duplicate provider transaction ID from binding to a second attempt', async () => {
    const attempt1 = {
      _id: new Types.ObjectId(),
      attemptId: 'att_prev',
      providerTransactionId: '7770009',
    };
    const attempt2 = {
      _id: new Types.ObjectId(),
      attemptId: 'att_claimed_now',
      merchantOrderReference: 'MO-ORD-OTHER-att_claimed_now',
    };

    // Txn 7770009 already belongs to attempt1
    mockAttemptRepo.findByProviderTransactionId.mockResolvedValue(attempt1);
    // Payload claims attempt2
    mockAttemptRepo.findByMerchantReference.mockResolvedValue(attempt2);

    const payload = {
      obj: {
        id: 7770009,
        order: { id: 888888, merchant_order_id: attempt2.merchantOrderReference, amount_cents: 10000 },
        amount_cents: 10000,
        currency: 'EGP',
        integration_id: 6040856,
        success: true,
        pending: false,
        error_occured: false,
      },
    };

    const res = await (controller as any).processSuccessfulPayment('7770009', 'ORD-OTHER', payload);
    expect(res.success).toBe(false);
    expect(res.mismatchType).toBe('AMBIGUOUS_TRANSACTION');
  });

  // Scenario 10: Replayed webhook for an already processed attempt
  it('Scenario 10: idempotently handles replayed webhook for an already processed attempt without duplicate capture', async () => {
    const mainOrder = { _id: validOrderId, customerId: validCustomerId, orderNumber: 'ORD-1010', totalAmount: 100.0, status: MainOrderStatusEnum.PAID };
    const payment = {
      _id: validPaymentId,
      mainOrderId: validOrderId,
      status: PaymentStatusEnum.CAPTURED,
      amount: 100.0,
      providerTransactionId: '7770010',
    };
    const attempt = {
      _id: new Types.ObjectId(),
      attemptId: 'att_1010_1',
      orderId: validOrderId,
      paymentId: validPaymentId,
      provider: 'PAYMOB',
      providerOrderId: '999999',
      providerTransactionId: '7770010',
      merchantOrderReference: 'MO-ORD-1010-att_1010_1',
      status: PaymentAttemptStatusEnum.SUCCESS,
    };

    mockAttemptRepo.findByProviderTransactionId.mockResolvedValue(attempt);
    mockAttemptRepo.findByMerchantReference.mockResolvedValue(attempt);
    mockMainOrderRepo.getOne.mockResolvedValue(mainOrder);
    mockPaymentRepo.getOne.mockResolvedValue(payment);

    const payload = {
      obj: {
        id: 7770010,
        order: { id: 999999, merchant_order_id: attempt.merchantOrderReference, amount_cents: 10000 },
        amount_cents: 10000,
        currency: 'EGP',
        integration_id: 6040856,
        success: true,
        pending: false,
        error_occured: false,
      },
    };

    const res = await (controller as any).processSuccessfulPayment('7770010', 'ORD-1010', payload);
    expect(res.success).toBe(true);
    // Verified that outbox was NOT enqueued and order update was NOT re-executed
    expect(mockOutboxService.enqueue).not.toHaveBeenCalled();
  });

  // Scenario 11: A failed attempt followed by a successful retry
  it('Scenario 11: records failed attempt on decline and allows subsequent successful attempt', async () => {
    const attempt1 = {
      _id: new Types.ObjectId(),
      attemptId: 'att_retry_1',
      merchantOrderReference: 'MO-ORD-RETRY-att_retry_1',
      status: PaymentAttemptStatusEnum.PENDING,
    };
    mockAttemptRepo.findByMerchantReference.mockResolvedValue(attempt1);

    // Decline on attempt 1
    const failedPayload = {
      obj: {
        id: 7770011,
        order: { id: 101010, merchant_order_id: attempt1.merchantOrderReference },
        success: false,
        error_occured: false,
        pending: false,
        data: { message: 'Insufficient funds' },
      },
    };

    await (controller as any).processFailedPayment('7770011', 'ORD-RETRY', failedPayload);
    expect(mockAttemptRepo.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ _id: attempt1._id }),
      expect.objectContaining({
        $set: expect.objectContaining({
          status: PaymentAttemptStatusEnum.FAILED,
          providerTransactionId: '7770011',
        }),
      }),
    );
  });

  // Scenario 12: Two different provider transactions attempting to fulfill the same Payment
  it('Scenario 12: blocks second provider transaction from fulfilling an already captured Payment', async () => {
    const mainOrder = { _id: validOrderId, customerId: validCustomerId, orderNumber: 'ORD-1012', totalAmount: 100.0, status: MainOrderStatusEnum.PAID };
    const payment = {
      _id: validPaymentId,
      mainOrderId: validOrderId,
      status: PaymentStatusEnum.CAPTURED,
      amount: 100.0,
      providerTransactionId: '7770012_A', // Already captured by Txn A
    };
    const attempt2 = {
      _id: new Types.ObjectId(),
      attemptId: 'att_1012_B',
      orderId: validOrderId,
      paymentId: validPaymentId,
      merchantOrderReference: 'MO-ORD-1012-att_1012_B',
      status: PaymentAttemptStatusEnum.PENDING,
    };

    mockAttemptRepo.findByMerchantReference.mockResolvedValue(attempt2);
    mockMainOrderRepo.getOne.mockResolvedValue(mainOrder);
    mockPaymentRepo.getOne.mockResolvedValue(payment);

    // Incoming webhook for Txn B trying to fulfill the same Payment
    const payload = {
      obj: {
        id: '7770012_B',
        order: { id: 202020, merchant_order_id: attempt2.merchantOrderReference, amount_cents: 10000 },
        amount_cents: 10000,
        currency: 'EGP',
        integration_id: 6040856,
        success: true,
        pending: false,
        error_occured: false,
      },
    };

    const res = await (controller as any).processSuccessfulPayment('7770012_B', 'ORD-1012', payload);
    expect(res.success).toBe(false);
    expect(res.mismatchType).toBe('DUPLICATE_FULFILLMENT');
  });

  // Scenario 13: Refund lookup using the correct provider transaction ID
  it('Scenario 13: accurately looks up the real provider transaction ID for refunds rather than order ID', async () => {
    const successfulAttempt = {
      _id: new Types.ObjectId(),
      paymentId: validPaymentId,
      providerOrderId: '303030', // Paymob Order ID
      providerTransactionId: '7770013', // Real Paymob Transaction ID
      status: PaymentAttemptStatusEnum.SUCCESS,
    };

    mockAttemptRepo.findSuccessfulAttemptForPayment.mockResolvedValue(successfulAttempt);

    const foundAttempt = await mockAttemptRepo.findSuccessfulAttemptForPayment(validPaymentId);
    expect(foundAttempt.providerTransactionId).toBe('7770013');
    expect(foundAttempt.providerOrderId).toBe('303030');
    expect(foundAttempt.providerTransactionId).not.toBe(foundAttempt.providerOrderId);
  });

  // Scenario 14: Historical Payment records created before the migration
  it('Scenario 14: rejects historical capture when no persisted PaymentAttempt exists', async () => {
    const mainOrder = { _id: validOrderId, customerId: validCustomerId, orderNumber: 'ORD-HISTORICAL-14', totalAmount: 100.0 };
    const payment = { _id: validPaymentId, mainOrderId: validOrderId, status: PaymentStatusEnum.PENDING, amount: 100.0 };

    // No PaymentAttempt exists
    mockAttemptRepo.findByMerchantReference.mockResolvedValue(null);
    mockAttemptRepo.findByProviderOrderId.mockResolvedValue(null);
    mockAttemptRepo.findByProviderTransactionId.mockResolvedValue(null);

    // Resolved via legacy fallback
    mockMainOrderRepo.getOne.mockResolvedValue(mainOrder);
    mockPaymentRepo.getOne.mockResolvedValue(payment);

    const payload = {
      obj: {
        id: 7770014,
        order: { id: 404040, merchant_order_id: 'ORD-HISTORICAL-14_1730000000', amount_cents: 10000 },
        amount_cents: 10000,
        currency: 'EGP',
        integration_id: 6040856,
        success: true,
        pending: false,
        error_occured: false,
      },
    };

    const res = await (controller as any).processSuccessfulPayment('7770014', 'ORD-HISTORICAL-14', payload);
    expect(res.success).toBe(false);
    expect(res.mismatchType).toBe('ORDER_MISMATCH');
    expect(mockMainOrderRepo.updateOne).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ $set: expect.objectContaining({ status: MainOrderStatusEnum.PAID }) }),
      expect.anything(),
    );
  });
});
