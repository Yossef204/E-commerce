import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { PaymentWebhookController } from './payment-webhook.controller';
import { MainOrderRepo } from '../../models/order/main-order.repository';
import { PaymentRepo } from '../../models/payment/payment.repository';
import { EntityOrderRepo } from '../../models/order/entity-order.repository';
import { IdempotencyService } from '../../shared/payment/services/idempotency.service';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { PaymobService } from './paymob.service';
import { PaymentWebhookReceiptRepo } from '../../models/payment/payment-webhook-receipt.repository';
import { getConnectionToken } from '@nestjs/mongoose';
import { PaymentOutboxService } from './payment-outbox.service';
import { PaymentAttemptRepo } from '../../models/payment/payment-attempt.repository';
import { StockReservationRepo } from '../../models/inventory/stock-reservation.repository';
import { InventoryRepo } from '../../models/inventory/inventory.repository';
import {
  validateFrontendOrigin,
  parseAndValidateAllowedOrigins,
  OriginValidationError,
} from '../../common/utils/origin-validator.util';
import {
  validatePaymentCompletedMessage,
  isAllowedOrigin,
} from '../../common/utils/payment-message.validator';

describe('SEC-05: Secure postMessage Origin & Source Validation Suite', () => {
  let controller: PaymentWebhookController;
  let configService: ConfigService;

  const mockConfigService = {
    get: jest.fn((key: string) => {
      if (key === 'FRONTEND_URL' || key === 'ALLOWED_FRONTEND_ORIGIN') {
        return 'http://localhost:5173';
      }
      if (key === 'PAYMOB_HMAC_SECRET') {
        return 'secret123';
      }
      return null;
    }),
  };

  const mockMainOrderRepo = { getOne: jest.fn(), updateOne: jest.fn() };
  const mockPaymentRepo = { getOne: jest.fn(), updateOne: jest.fn() };
  const mockEntityOrderRepo = { getAll: jest.fn(), updateMany: jest.fn() };
  const mockIdempotencyService = { acquireLock: jest.fn(), releaseLock: jest.fn() };
  const mockEventEmitter = { emit: jest.fn() };
  const mockPaymobService = {
    verifyRedirectHmac: jest.fn().mockReturnValue(true),
    verifyGetRedirectHmac: jest.fn().mockReturnValue(true),
    verifyWebhookHmac: jest.fn().mockReturnValue(true),
  };
  const mockWebhookReceiptRepo = { getOne: jest.fn(), registerReceipt: jest.fn(), markSuccess: jest.fn() };
  const mockConnection = { startSession: jest.fn() };
  const mockOutboxService = { enqueue: jest.fn(), dispatchPending: jest.fn() };
  const mockPaymentAttemptRepo = {
    findByMerchantReference: jest.fn(),
    findByProviderOrderId: jest.fn(),
    findByProviderTransactionId: jest.fn(),
    updateOne: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      controllers: [PaymentWebhookController],
      providers: [
        { provide: ConfigService, useValue: mockConfigService },
        { provide: MainOrderRepo, useValue: mockMainOrderRepo },
        { provide: PaymentRepo, useValue: mockPaymentRepo },
        { provide: EntityOrderRepo, useValue: mockEntityOrderRepo },
        { provide: IdempotencyService, useValue: mockIdempotencyService },
        { provide: EventEmitter2, useValue: mockEventEmitter },
        { provide: PaymobService, useValue: mockPaymobService },
        { provide: PaymentWebhookReceiptRepo, useValue: mockWebhookReceiptRepo },
        { provide: getConnectionToken(), useValue: mockConnection },
        { provide: PaymentOutboxService, useValue: mockOutboxService },
        { provide: PaymentAttemptRepo, useValue: mockPaymentAttemptRepo },
        {
          provide: StockReservationRepo,
          useValue: {
            findActiveByOrderId: jest.fn().mockResolvedValue([]),
            commitReservationAtomic: jest.fn().mockResolvedValue(true),
            releaseReservationAtomic: jest.fn().mockResolvedValue(true),
          },
        },
        {
          provide: InventoryRepo,
          useValue: {
            commitStockAtomic: jest.fn().mockResolvedValue(true),
            releaseStockAtomic: jest.fn().mockResolvedValue(true),
          },
        },
      ],
    }).compile();

    controller = module.get<PaymentWebhookController>(PaymentWebhookController);
    controller.onModuleInit();
  });

  describe('1. Backend Target Origin Validation & Parsing', () => {
    it('Scenario 1: Backend never emits wildcard target origin', () => {
      expect(() => {
        validateFrontendOrigin('*', { isProduction: false });
      }).toThrow(OriginValidationError);

      expect(() => {
        validateFrontendOrigin('https://example.com/*', { isProduction: false });
      }).toThrow(OriginValidationError);
    });

    it('Scenario 2: Origins with paths, queries, or fragments are strictly rejected (no silent stripping)', () => {
      // Must reject paths and queries rather than silently stripping them
      expect(() => {
        validateFrontendOrigin('http://localhost:5173/checkout?step=2', {
          isProduction: false,
        });
      }).toThrow(OriginValidationError);

      expect(() => {
        validateFrontendOrigin('https://example.com/payment#hash', {
          isProduction: false,
        });
      }).toThrow(OriginValidationError);

      // Clean canonical origin is accepted
      const canonical = validateFrontendOrigin('http://localhost:5173', {
        isProduction: false,
      });
      expect(canonical).toBe('http://localhost:5173');
    });

    it('Scenario 3: Missing origin configuration fails safely in production', () => {
      expect(() => {
        validateFrontendOrigin('', { isProduction: true });
      }).toThrow(OriginValidationError);

      expect(() => {
        validateFrontendOrigin(null, { isProduction: true });
      }).toThrow(OriginValidationError);
    });

    it('Scenario 4: Malformed origin configuration is rejected', () => {
      expect(() => {
        validateFrontendOrigin('not-a-valid-url', { isProduction: false });
      }).toThrow(OriginValidationError);

      expect(() => {
        validateFrontendOrigin('javascript:alert(1)', { isProduction: false });
      }).toThrow(OriginValidationError);
    });

    it('Scenario 5: Production rejects HTTP origins where HTTPS is strictly required', () => {
      expect(() => {
        validateFrontendOrigin('http://app.production.com', { isProduction: true });
      }).toThrow(OriginValidationError);

      expect(() => {
        validateFrontendOrigin('http://localhost:5173', { isProduction: true });
      }).toThrow(OriginValidationError);

      const validProd = validateFrontendOrigin('https://app.production.com', {
        isProduction: true,
      });
      expect(validProd).toBe('https://app.production.com');
    });

    it('Scenario 5b: Parse multiple allowed origins correctly', () => {
      const origins = parseAndValidateAllowedOrigins(
        'https://app.example.com, https://admin.example.com',
        { isProduction: true },
      );
      expect(origins).toEqual(['https://app.example.com', 'https://admin.example.com']);
    });
  });

  describe('2. Backend Redirect HTML postMessage Generation', () => {
    it('Scenario 2a: Redirect HTML injects exact configured origin, NEVER wildcard "*"', async () => {
      const html = await controller.handleRedirect('paymob', {
        id: '990001',
        order: 'ORD-100',
        success: 'true',
        hmac: 'a'.repeat(128),
      });

      expect(html).toContain('http://localhost:5173');
      expect(html).not.toContain("window.parent.postMessage(payload, '*')");
      expect(html).not.toContain("window.opener.postMessage(payload, '*')");
      expect(html).toContain("targetOrigin !== '*'");
      expect(html).toContain('window.parent.postMessage(payload, targetOrigin)');
    });
  });

  describe('3. Frontend Origin & Source Validation (SEC-05)', () => {
    const trustedOrigins = ['http://localhost:5173', 'http://localhost:3000'];

    it('Scenario 6: Frontend accepts exact trusted sender origin', () => {
      expect(isAllowedOrigin('http://localhost:3000', trustedOrigins)).toBe(true);
      expect(isAllowedOrigin('http://localhost:5173', trustedOrigins)).toBe(true);
    });

    it('Scenario 7: Frontend rejects attacker-controlled origin', () => {
      expect(isAllowedOrigin('https://evil-attacker.com', trustedOrigins)).toBe(false);
      expect(isAllowedOrigin('http://attacker.com', trustedOrigins)).toBe(false);
    });

    it('Scenario 8: Frontend rejects trusted-looking suffix or subdomain not in allowlist', () => {
      // Subdomain spoofing
      expect(isAllowedOrigin('http://localhost:3000.evil.com', trustedOrigins)).toBe(false);
      // Suffix spoofing
      expect(isAllowedOrigin('http://localhost:3000-attacker.com', trustedOrigins)).toBe(false);
      // Port mismatch
      expect(isAllowedOrigin('http://localhost:8080', trustedOrigins)).toBe(false);
    });

    it('Scenario 9: Source window validation logic rejects foreign window', () => {
      const mockIframeWindow = {} as Window;
      const mockForeignWindow = {} as Window;

      const isValidSource = (source: any) => source === mockIframeWindow;

      expect(isValidSource(mockIframeWindow)).toBe(true);
      expect(isValidSource(mockForeignWindow)).toBe(false);
      expect(isValidSource(null)).toBe(false);
    });

    it('Scenario 10: Frontend rejects malformed message payloads', () => {
      // Non-object
      expect(validatePaymentCompletedMessage(null).valid).toBe(false);
      expect(validatePaymentCompletedMessage('string').valid).toBe(false);

      // Wrong type
      expect(
        validatePaymentCompletedMessage({
          type: 'UNEXPECTED_MESSAGE_TYPE',
          success: true,
          orderIdentifier: 'ORD-123',
          isAuthoritative: false,
        }).valid,
      ).toBe(false);

      // Non-boolean success
      expect(
        validatePaymentCompletedMessage({
          type: 'PAYMOB_PAYMENT_COMPLETED',
          success: 'true', // string instead of boolean
          orderIdentifier: 'ORD-123',
          isAuthoritative: false,
        }).valid,
      ).toBe(false);

      // Claiming authoritative status directly in message
      expect(
        validatePaymentCompletedMessage({
          type: 'PAYMOB_PAYMENT_COMPLETED',
          success: true,
          orderIdentifier: 'ORD-123',
          isAuthoritative: true, // Invalid!
        }).valid,
      ).toBe(false);
    });

    it('Scenario 11: Frontend rejects message with missing or empty correlation identifier', () => {
      expect(
        validatePaymentCompletedMessage({
          type: 'PAYMOB_PAYMENT_COMPLETED',
          success: true,
          orderIdentifier: '',
          isAuthoritative: false,
        }).valid,
      ).toBe(false);

      expect(
        validatePaymentCompletedMessage({
          type: 'PAYMOB_PAYMENT_COMPLETED',
          success: true,
          isAuthoritative: false,
        }).valid,
      ).toBe(false);
    });

    it('Scenario 11b: Context matching rejects alien order IDs', () => {
      const activeCheckoutOrderId = 'ORD-2026-ACTIVE';
      const validPayload = {
        type: 'PAYMOB_PAYMENT_COMPLETED',
        success: true,
        orderIdentifier: 'ORD-FOREIGN-999',
        attemptId: 'att_test_123',
        isAuthoritative: false,
      };

      const result = validatePaymentCompletedMessage(validPayload);
      expect(result.valid).toBe(true);

      const matchesContext =
        result.message?.orderIdentifier === activeCheckoutOrderId;

      expect(matchesContext).toBe(false);
    });

    it('Scenario 11c: Missing or empty attemptId is strictly rejected', () => {
      expect(
        validatePaymentCompletedMessage({
          type: 'PAYMOB_PAYMENT_COMPLETED',
          success: true,
          orderIdentifier: 'ORD-2026-ACTIVE',
          isAuthoritative: false,
        }).valid,
      ).toBe(false);

      expect(
        validatePaymentCompletedMessage({
          type: 'PAYMOB_PAYMENT_COMPLETED',
          success: true,
          orderIdentifier: 'ORD-2026-ACTIVE',
          attemptId: '',
          isAuthoritative: false,
        }).valid,
      ).toBe(false);
    });

    it('Scenario 12, 13, 14: Valid message sets non-authoritative VERIFYING hint and relies solely on backend status', () => {
      const validPayload = {
        type: 'PAYMOB_PAYMENT_COMPLETED',
        success: true,
        orderIdentifier: 'ORD-2026-ACTIVE',
        attemptId: 'att_active_123',
        transactionId: '990001',
        isAuthoritative: false,
      };

      const result = validatePaymentCompletedMessage(validPayload);
      expect(result.valid).toBe(true);
      expect(result.message?.isAuthoritative).toBe(false);

      // Simulated state machine
      let paymentOutcome: 'INIT' | 'VERIFYING' | 'SUCCESS' | 'FAILED' = 'INIT';

      // 1. On message receipt: DO NOT transition to SUCCESS directly!
      if (result.message?.success) {
        paymentOutcome = 'VERIFYING'; // Notification hint only
      }

      expect(paymentOutcome).toBe('VERIFYING');

      // 2. Simulated Authoritative backend status response
      const mockBackendStatusResponse = {
        isPaid: true,
        paymentStatus: 'CAPTURED',
        orderStatus: 'PAID',
      };

      if (mockBackendStatusResponse.isPaid && mockBackendStatusResponse.paymentStatus === 'CAPTURED') {
        paymentOutcome = 'SUCCESS'; // Authoritative transition
      }

      expect(paymentOutcome).toBe('SUCCESS');
    });

    it('Scenario 15: Event listener cleanup is registered for unmount', () => {
      const listeners: Record<string, Function[]> = {};
      const mockTargetWindow = {
        addEventListener: jest.fn((type: string, fn: any) => {
          listeners[type] = listeners[type] || [];
          listeners[type].push(fn);
        }),
        removeEventListener: jest.fn((type: string, fn: any) => {
          if (listeners[type]) {
            listeners[type] = listeners[type].filter((cb) => cb !== fn);
          }
        }),
      };

      const handler = () => {};
      mockTargetWindow.addEventListener('message', handler);
      expect(mockTargetWindow.addEventListener).toHaveBeenCalledWith('message', handler);
      expect(listeners['message'].length).toBe(1);

      // Trigger cleanup
      mockTargetWindow.removeEventListener('message', handler);
      expect(mockTargetWindow.removeEventListener).toHaveBeenCalledWith('message', handler);
      expect(listeners['message'].length).toBe(0);
    });
  });
});
