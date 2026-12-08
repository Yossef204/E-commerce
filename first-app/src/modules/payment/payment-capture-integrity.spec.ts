import { ConfigService } from '@nestjs/config';
import { PaymentService } from './payment.service';
import { PaymentContext } from '../../shared/payment/context/payment.context';
import { PaymentMethod } from '../../shared/payment/enums/payment-method.enum';
import { MockPaymentStrategy } from '../../shared/payment/strategies/mock.strategy';
import { verifyPaymobPostWebhook } from '../../shared/payment/crypto/paymob-crypto.util';
import { PaymentWebhookController } from './payment-webhook.controller';
import { Types } from 'mongoose';

jest.mock('../../models/ledger/ledger.repository', () => ({
  LedgerRepo: class LedgerRepo {},
}));

describe('Payment capture integrity', () => {
  it('rejects unknown payment methods instead of selecting Mock', () => {
    const strategy = {};
    const context = new PaymentContext(
      strategy as any,
      strategy as any,
      strategy as any,
      strategy as any,
      strategy as any,
      strategy as any,
      strategy as any,
      strategy as any,
    );

    expect(() => context.getStrategy('UNKNOWN_METHOD')).toThrow();
  });

  it('rejects explicit Mock payments in production', () => {
    const strategy = {};
    const context = new PaymentContext(
      strategy as any,
      strategy as any,
      strategy as any,
      strategy as any,
      strategy as any,
      strategy as any,
      strategy as any,
      strategy as any,
    );
    const previousNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      expect(() => context.getStrategy(PaymentMethod.MOCK)).toThrow(
        'Mock payments are unavailable in production.',
      );
    } finally {
      process.env.NODE_ENV = previousNodeEnv;
    }
  });

  it('does not execute the Mock strategy in production even when selected by provider config', async () => {
    const strategy = new MockPaymentStrategy();
    const previousNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      await expect(
        strategy.processPayment({ amount: 100, currency: 'EGP', orderId: 'order', customerId: 'customer' }),
      ).rejects.toThrow('Mock payments are unavailable in production.');
    } finally {
      process.env.NODE_ENV = previousNodeEnv;
    }
  });

  it('keeps the legacy process route from creating a captured payment or paid order', async () => {
    const service = Object.create(PaymentService.prototype) as PaymentService;
    await expect(
      service.processPayment(
        { mainOrderId: new Types.ObjectId().toString() } as any,
        new Types.ObjectId().toString(),
      ),
    ).rejects.toThrow('This payment endpoint cannot confirm a provider transaction.');
  });

  it('rejects an invalid Paymob signature', () => {
    const payload = { obj: { id: 123, success: true } };
    expect(verifyPaymobPostWebhook(payload, '', 'test-secret').isValid).toBe(false);
    expect(verifyPaymobPostWebhook(payload, 'a'.repeat(128), 'test-secret').isValid).toBe(false);
  });

  describe('Paymob provider field reconciliation', () => {
    const orderId = new Types.ObjectId();
    const paymentId = new Types.ObjectId();
    const attempt = {
      orderId,
      paymentId,
      provider: 'PAYMOB',
      providerOrderId: '9001',
      merchantOrderReference: 'MO-order-attempt',
      amountCents: 12500,
      currency: 'EGP',
      integrationId: 77,
    };
    const order = { _id: orderId, orderNumber: 'order', totalAmount: 125 };
    const payment = { _id: paymentId, mainOrderId: orderId, currency: 'EGP' };
    const payload = () => ({
      obj: {
        id: 12345,
        amount_cents: 12500,
        currency: 'EGP',
        integration_id: 77,
        success: true,
        pending: false,
        error_occured: false,
        order: { id: 9001, merchant_order_id: 'MO-order-attempt', amount_cents: 12500 },
      },
    });

    const validator = async (
      providerPayload: any,
      paymentAttempt = attempt,
      pmt = payment,
      gateway = 'paymob',
    ) => {
      const controller = Object.create(PaymentWebhookController.prototype) as any;
      controller.configService = {
        get: jest.fn((key: string) =>
          key === 'paymob.integrationIdCard' ? '77' : undefined,
        ),
      } as unknown as ConfigService;
      controller.entityOrderRepo = {
        getAll: jest.fn().mockResolvedValue([{ sellingEntityId: new Types.ObjectId() }]),
      };
      return controller.reconcilePaymentTransaction(
        gateway,
        providerPayload,
        order,
        pmt,
        paymentAttempt,
      );
    };

    it('accepts provider success only when persisted attempt and order fields match', async () => {
      await expect(validator(payload())).resolves.toMatchObject({ isReconciled: true });
    });

    it('rejects capture processing through a gateway without an authoritative validator', async () => {
      await expect(validator(payload(), attempt, payment, 'stripe')).resolves.toMatchObject({
        isReconciled: false,
      });
    });

    it.each([
      ['missing transaction ID', (p: any) => { delete p.obj.id; }],
      ['wrong amount', (p: any) => { p.obj.amount_cents = 12499; }],
      ['wrong currency', (p: any) => { p.obj.currency = 'USD'; }],
      ['wrong order', (p: any) => { p.obj.order.id = 9002; }],
      ['wrong merchant reference', (p: any) => { p.obj.order.merchant_order_id = 'other'; }],
      ['wrong integration', (p: any) => { p.obj.integration_id = 78; }],
    ])('rejects %s', async (_name, mutate) => {
      const invalid = payload();
      mutate(invalid);
      await expect(validator(invalid)).resolves.toMatchObject({ isReconciled: false });
    });

    it('rejects an attempt associated with another order or payment', async () => {
      const wrongOrderAttempt = { ...attempt, orderId: new Types.ObjectId() };
      await expect(validator(payload(), wrongOrderAttempt)).resolves.toMatchObject({
        isReconciled: false,
      });
      const wrongPaymentAttempt = { ...attempt, paymentId: new Types.ObjectId() };
      await expect(validator(payload(), wrongPaymentAttempt)).resolves.toMatchObject({
        isReconciled: false,
      });
    });

    it('rejects missing persisted attempt association', async () => {
      await expect(validator(payload(), null)).resolves.toMatchObject({ isReconciled: false });
    });
  });
});
