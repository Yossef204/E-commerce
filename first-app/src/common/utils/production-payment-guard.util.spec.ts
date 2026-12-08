import { validateProductionPaymentConfig, isMockEnvAllowed } from './production-payment-guard.util';
import { PaymentModule } from '../../modules/payment/payment.module';

describe('Phase 3: Production Payment & Payout Guards (Test #12)', () => {
  it('Test #12: refuses to boot in production when Paymob payment credentials are missing', () => {
    expect(() =>
      validateProductionPaymentConfig({
        NODE_ENV: 'production',
        PAYMOB_API_KEY: '',
        PAYMOB_HMAC_SECRET: '',
      } as any),
    ).toThrow(/Missing required Paymob payment credentials/);
  });

  it('refuses to boot in production when mock provider is configured', () => {
    expect(() =>
      validateProductionPaymentConfig({
        NODE_ENV: 'production',
        PAYMENT_PROVIDER: 'mock',
        PAYMOB_API_KEY: 'k',
        PAYMOB_HMAC_SECRET: 's',
      } as any),
    ).toThrow(/Mock payment\/payout providers are strictly forbidden/);
  });

  it('refuses to boot in production when payout flag is ON but payout credentials are missing', () => {
    expect(() =>
      validateProductionPaymentConfig({
        NODE_ENV: 'production',
        PAYMOB_API_KEY: 'k',
        PAYMOB_HMAC_SECRET: 's',
        PAYMOB_PAYOUT_CALLBACK_VERIFIED: 'true',
      } as any),
    ).toThrow(/Paymob payout credentials/);
  });

  it('boots in production when payment keys are present and payout flag is OFF', () => {
    expect(() =>
      validateProductionPaymentConfig({
        NODE_ENV: 'production',
        PAYMOB_API_KEY: 'k',
        PAYMOB_HMAC_SECRET: 's',
      } as any),
    ).not.toThrow();
  });

  it('isMockEnvAllowed is false in production and true in test/development', () => {
    const prev = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = 'production';
      expect(isMockEnvAllowed()).toBe(false);
      process.env.NODE_ENV = 'test';
      expect(isMockEnvAllowed()).toBe(true);
      process.env.NODE_ENV = 'development';
      expect(isMockEnvAllowed()).toBe(true);
    } finally {
      process.env.NODE_ENV = prev;
    }
  });

  it('PaymentModule.onModuleInit invokes validateProductionPaymentConfig at startup', () => {
    const prevEnv = process.env.NODE_ENV;
    const prevKey = process.env.PAYMOB_API_KEY;
    const prevSecret = process.env.PAYMOB_HMAC_SECRET;
    try {
      process.env.NODE_ENV = 'production';
      process.env.PAYMOB_API_KEY = '';
      process.env.PAYMOB_HMAC_SECRET = '';
      const mod = new PaymentModule();
      expect(() => mod.onModuleInit()).toThrow(/Missing required Paymob payment credentials/);

      process.env.PAYMOB_API_KEY = 'k';
      process.env.PAYMOB_HMAC_SECRET = 's';
      expect(() => mod.onModuleInit()).not.toThrow();
    } finally {
      process.env.NODE_ENV = prevEnv;
      process.env.PAYMOB_API_KEY = prevKey;
      process.env.PAYMOB_HMAC_SECRET = prevSecret;
    }
  });
});
