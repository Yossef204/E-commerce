/**
 * Production boot-time & runtime guards for Payment and Payout providers (PAY-01, PAY-OUT-04).
 */
export function isMockEnvAllowed(): boolean {
  const env = (process.env.NODE_ENV || '').toLowerCase();
  return env === 'test' || env === 'development';
}

export function validateProductionPaymentConfig(env: NodeJS.ProcessEnv = process.env): void {
  if ((env.NODE_ENV || '').toLowerCase() !== 'production') {
    return;
  }

  if (
    env.PAYMENT_PROVIDER?.toLowerCase() === 'mock' ||
    env.PAYOUT_PROVIDER?.toLowerCase() === 'mock' ||
    env.USE_MOCK_PAYMENTS === 'true'
  ) {
    throw new Error(
      '[ProductionGuard] Mock payment/payout providers are strictly forbidden in production.',
    );
  }

  if (!env.PAYMOB_API_KEY || !env.PAYMOB_HMAC_SECRET) {
    throw new Error(
      '[ProductionGuard] Missing required Paymob payment credentials (PAYMOB_API_KEY, PAYMOB_HMAC_SECRET) in production.',
    );
  }

  if (env.PAYMOB_PAYOUT_CALLBACK_VERIFIED === 'true') {
    if (!env.PAYMOB_PAYOUT_API_KEY || !env.PAYMOB_PAYOUT_HMAC_SECRET) {
      throw new Error(
        '[ProductionGuard] PAYMOB_PAYOUT_CALLBACK_VERIFIED=true but Paymob payout credentials (PAYMOB_PAYOUT_API_KEY, PAYMOB_PAYOUT_HMAC_SECRET) are missing.',
      );
    }
  }
}
