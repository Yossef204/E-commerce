import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';
import { PaymobPaymentProvider } from './paymob.payment-provider';
import { PaymobPaymentStrategy } from '../strategies/paymob.strategy';
import { PaymentMethod } from '../enums/payment-method.enum';

describe('PaymobPaymentProvider & PaymobPaymentStrategy', () => {
  let provider: PaymobPaymentProvider;
  let strategy: PaymobPaymentStrategy;
  let configService: ConfigService;

  const mockHmacSecret = 'test_secret_hmac_123456';
  const mockConfig: Record<string, any> = {
    'paymob.apiKey': 'mock_api_key',
    'paymob.integrationIdCard': '123456',
    'paymob.integrationIdWallet': '654321',
    'paymob.iframeId': '999999',
    'paymob.hmacSecret': mockHmacSecret,
    'paymob.baseUrl': 'https://accept.paymob.com/api',
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PaymobPaymentProvider,
        PaymobPaymentStrategy,
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn((key: string) => mockConfig[key]),
          },
        },
      ],
    }).compile();

    provider = module.get<PaymobPaymentProvider>(PaymobPaymentProvider);
    strategy = module.get<PaymobPaymentStrategy>(PaymobPaymentStrategy);
    configService = module.get<ConfigService>(ConfigService);
  });

  describe('Unique Merchant Order ID Generation (Duplicate Prevention)', () => {
    it('should generate merchantOrderId combining internal order ID and attempt token (SEC-07)', () => {
      const orderId = 'ORD-987654';
      const merchantOrderId = provider.generateMerchantOrderId(orderId);

      expect(merchantOrderId).toMatch(new RegExp(`^MO-${orderId}-att_\\d+`));
      expect(provider.extractInternalOrderId(merchantOrderId)).toBe(orderId);
    });

    it('should handle order IDs containing underscores without truncation (SEC-07)', () => {
      const complexOrderId = 'STORE_A_ORDER_999_SPECIAL';
      const merchantOrderId = provider.generateMerchantOrderId(complexOrderId);

      expect(provider.extractInternalOrderId(merchantOrderId)).toBe(complexOrderId);
    });

    it('should generate distinct merchantOrderId on retry for the same internal order ID', async () => {
      const orderId = 'ORD-RETRY-TEST';
      const firstAttempt = provider.generateMerchantOrderId(orderId);
      // Wait at least 2ms to ensure timestamp difference
      await new Promise((r) => setTimeout(r, 5));
      const secondAttempt = provider.generateMerchantOrderId(orderId);

      expect(firstAttempt).not.toEqual(secondAttempt);
      expect(provider.extractInternalOrderId(firstAttempt)).toBe(orderId);
      expect(provider.extractInternalOrderId(secondAttempt)).toBe(orderId);
    });
  });

  describe('Internal Order ID Extraction (Webhook Backward Compatibility)', () => {
    it('should extract internalOrderId when merchantOrderId has underscore', () => {
      const internalId = 'ORD-ABC-123';
      const rawMerchantOrderId = `${internalId}_173082938219`;
      const extracted = provider.extractInternalOrderId(rawMerchantOrderId);

      expect(extracted).toBe(internalId);
    });

    it('should return raw ID unchanged if no underscore is present', () => {
      const rawMerchantOrderId = 'ORD-LEGACY-456';
      const extracted = provider.extractInternalOrderId(rawMerchantOrderId);

      expect(extracted).toBe('ORD-LEGACY-456');
    });

    it('should handle empty or null string gracefully', () => {
      expect(provider.extractInternalOrderId('')).toBe('');
      expect(provider.extractInternalOrderId(null as any)).toBe('');
    });
  });

  describe('HMAC-SHA512 Webhook Signature Verification', () => {
    it('should return true for valid 20-field standard transaction processed payload', async () => {
      const testPayload = {
        amount_cents: '5000',
        created_at: '2026-11-05T00:00:00.000Z',
        currency: 'EGP',
        error_occured: 'false',
        has_parent_transaction: 'false',
        id: '998877',
        integration_id: '123456',
        is_3d_secure: 'true',
        is_auth: 'false',
        is_capture: 'false',
        is_refunded: 'false',
        is_standalone_payment: 'true',
        is_voided: 'false',
        order: { id: 112233, merchant_order_id: 'ORD-777_1730829382' },
        owner: '4455',
        pending: 'false',
        source_data: { pan: '2346', sub_type: 'MasterCard', type: 'card' },
        success: 'true',
      };

      const concatenated = [
        testPayload.amount_cents,
        testPayload.created_at,
        testPayload.currency,
        testPayload.error_occured,
        testPayload.has_parent_transaction,
        testPayload.id,
        testPayload.integration_id,
        testPayload.is_3d_secure,
        testPayload.is_auth,
        testPayload.is_capture,
        testPayload.is_refunded,
        testPayload.is_standalone_payment,
        testPayload.is_voided,
        testPayload.order.id,
        testPayload.owner,
        testPayload.pending,
        testPayload.source_data.pan,
        testPayload.source_data.sub_type,
        testPayload.source_data.type,
        testPayload.success,
      ].join('');

      const validSignature = crypto
        .createHmac('sha512', mockHmacSecret)
        .update(concatenated)
        .digest('hex');

      const isValid = await provider.verifyWebhook({ obj: testPayload }, validSignature);
      expect(isValid).toBe(true);

      // Verify strategy also delegates correctly
      const strategyValid = await strategy.verifyWebhook(validSignature, { obj: testPayload });
      expect(strategyValid).toBe(true);
    });

    it('should reject invalid or tampered signature', async () => {
      const testPayload = { id: '123', success: true };
      const isValid = await provider.verifyWebhook(testPayload, 'tampered_invalid_sig');
      expect(isValid).toBe(false);
    });
  });

  describe('PaymobPaymentStrategy (Strategy Pattern Delegation)', () => {
    it('should have method set to PaymentMethod.PAYMOB', () => {
      expect(strategy.method).toBe(PaymentMethod.PAYMOB);
    });

    it('should delegate processPayment to PaymobPaymentProvider', async () => {
      const mockResult = {
        success: true,
        transactionId: 'txn_123',
        provider: 'PAYMOB',
        status: 'PENDING' as const,
        rawResponse: { id: 123 },
      };

      jest.spyOn(provider, 'processPayment').mockResolvedValue(mockResult);

      const res = await strategy.processPayment({
        amount: 250,
        currency: 'EGP',
        customerId: 'cust_1',
        orderId: 'ORD_99',
      });

      expect(provider.processPayment).toHaveBeenCalledWith(
        expect.objectContaining({
          amount: 250,
          currency: 'EGP',
          orderId: 'ORD_99',
        }),
      );
      expect(res.success).toBe(true);
      expect(res.method).toBe(PaymentMethod.PAYMOB);
    });
  });
});

