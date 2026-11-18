import * as crypto from 'crypto';
import {
  validateHmacFormat,
  timingSafeHexEqual,
  computeStandard20FieldHmac,
  computeClassic14FieldHmac,
  computeAlphabeticalQueryHmac,
  verifyPaymobPostWebhook,
  verifyPaymobGetRedirect,
} from './paymob-crypto.util';

describe('Paymob Cryptographic Verification (Phase 1 — SEC-01 & SEC-08)', () => {
  const testSecret = 'secret_test_key_0123456789abcdef0123456789abcdef0123456789abcdef';

  const validTransactionObj = {
    amount_cents: 25000,
    created_at: '2026-11-06T19:00:00.000000',
    currency: 'EGP',
    error_occured: false,
    has_parent_transaction: false,
    id: 99887766,
    integration_id: 6040856,
    is_3d_secure: true,
    is_auth: false,
    is_capture: false,
    is_refunded: false,
    is_standalone_payment: true,
    is_voided: false,
    order: { id: 55443322, merchant_order_id: 'ORD_TEST_001_1793999999999' },
    owner: 102938,
    pending: false,
    source_data: {
      pan: '2346',
      sub_type: 'MasterCard',
      type: 'card',
    },
    success: true,
  };

  let validStandardHmac: string;

  beforeAll(() => {
    validStandardHmac = computeStandard20FieldHmac(validTransactionObj, testSecret);
    expect(validStandardHmac).toHaveLength(128);
  });

  describe('validateHmacFormat', () => {
    it('should accept valid 128-character lowercase hex string', () => {
      const res = validateHmacFormat(validStandardHmac);
      expect(res.valid).toBe(true);
      expect(res.normalized).toBe(validStandardHmac.toLowerCase());
    });

    it('should accept uppercase hex string and normalize to lowercase', () => {
      const upper = validStandardHmac.toUpperCase();
      const res = validateHmacFormat(upper);
      expect(res.valid).toBe(true);
      expect(res.normalized).toBe(validStandardHmac.toLowerCase());
    });

    it('should reject missing signature (undefined / null)', () => {
      expect(validateHmacFormat(undefined).valid).toBe(false);
      expect(validateHmacFormat(null).valid).toBe(false);
    });

    it('should reject empty signature ("" / whitespace)', () => {
      expect(validateHmacFormat('').valid).toBe(false);
      expect(validateHmacFormat('   ').valid).toBe(false);
    });

    it('should reject incorrect signature lengths', () => {
      // 10 chars
      expect(validateHmacFormat('abcdef1234').valid).toBe(false);
      // 64 chars (SHA-256 length instead of SHA-512)
      expect(validateHmacFormat('a'.repeat(64)).valid).toBe(false);
      // 127 chars
      expect(validateHmacFormat('a'.repeat(127)).valid).toBe(false);
      // 129 chars
      expect(validateHmacFormat('a'.repeat(129)).valid).toBe(false);
    });

    it('should reject non-hex characters in 128-char string', () => {
      const malformed = 'z'.repeat(128);
      const res = validateHmacFormat(malformed);
      expect(res.valid).toBe(false);
      expect(res.error).toContain('non-hex');
    });
  });

  describe('timingSafeHexEqual', () => {
    it('should return true for identical hex hashes', () => {
      expect(timingSafeHexEqual(validStandardHmac, validStandardHmac)).toBe(true);
      expect(timingSafeHexEqual(validStandardHmac, validStandardHmac.toUpperCase())).toBe(true);
    });

    it('should return false for different hex hashes of equal length', () => {
      const altered = validStandardHmac.substring(0, 127) + (validStandardHmac[127] === '0' ? '1' : '0');
      expect(timingSafeHexEqual(validStandardHmac, altered)).toBe(false);
    });

    it('should return false safely without throwing when lengths differ', () => {
      expect(timingSafeHexEqual(validStandardHmac, 'short')).toBe(false);
      expect(timingSafeHexEqual('', validStandardHmac)).toBe(false);
    });
  });

  describe('verifyPaymobPostWebhook (Authoritative POST Webhook)', () => {
    it('should accept valid standard 20-field transaction processed payload', () => {
      const payload = { obj: validTransactionObj };
      const res = verifyPaymobPostWebhook(payload, validStandardHmac, testSecret);
      expect(res.isValid).toBe(true);
    });

    it('should reject modified amount_cents (Price Tampering Defense)', () => {
      const tamperedObj = { ...validTransactionObj, amount_cents: 100 }; // 1.00 EGP instead of 250.00 EGP
      const res = verifyPaymobPostWebhook({ obj: tamperedObj }, validStandardHmac, testSecret);
      expect(res.isValid).toBe(false);
      expect(res.reason).toContain('mismatch');
    });

    it('should reject modified order ID', () => {
      const tamperedObj = { ...validTransactionObj, order: { id: 99999999 } };
      const res = verifyPaymobPostWebhook({ obj: tamperedObj }, validStandardHmac, testSecret);
      expect(res.isValid).toBe(false);
    });

    it('should reject modified currency', () => {
      const tamperedObj = { ...validTransactionObj, currency: 'USD' };
      const res = verifyPaymobPostWebhook({ obj: tamperedObj }, validStandardHmac, testSecret);
      expect(res.isValid).toBe(false);
    });

    it('should reject forged signature', () => {
      const forged = 'ba'.repeat(64);
      const res = verifyPaymobPostWebhook({ obj: validTransactionObj }, forged, testSecret);
      expect(res.isValid).toBe(false);
    });

    it('should reject missing or empty signature', () => {
      expect(verifyPaymobPostWebhook({ obj: validTransactionObj }, '', testSecret).isValid).toBe(false);
      expect(verifyPaymobPostWebhook({ obj: validTransactionObj }, undefined as any, testSecret).isValid).toBe(false);
    });

    it('should reject malformed signature length or characters', () => {
      expect(verifyPaymobPostWebhook({ obj: validTransactionObj }, 'malformed_non_hex', testSecret).isValid).toBe(false);
      expect(verifyPaymobPostWebhook({ obj: validTransactionObj }, '0'.repeat(64), testSecret).isValid).toBe(false);
    });

    it('should reject unsupported payload format (null, string, empty object)', () => {
      expect(verifyPaymobPostWebhook(null, validStandardHmac, testSecret).isValid).toBe(false);
      expect(verifyPaymobPostWebhook('invalid_string', validStandardHmac, testSecret).isValid).toBe(false);
      expect(verifyPaymobPostWebhook({}, validStandardHmac, testSecret).isValid).toBe(false);
    });

    it('SEC-08: must NOT allow alphabetical query fallback on POST payload', () => {
      // Craft an arbitrary payload where keys are sorted alphabetically
      const customPayload = {
        amount: '100',
        id: '99887766',
        success: 'true',
      };
      const sortedConcat = '10099887766true';
      const customSig = crypto.createHmac('sha512', testSecret).update(sortedConcat).digest('hex');

      // POST webhook verification MUST reject custom alphabetical concatenation!
      const res = verifyPaymobPostWebhook(customPayload, customSig, testSecret);
      expect(res.isValid).toBe(false);
    });

    it('should support legacy classic 14-field fallback when standard 20 fields are absent', () => {
      const classicObj = {
        amount_cents: 10000,
        created_at: '2026-11-06T19:00:00.000000',
        currency: 'EGP',
        error_occured: false,
        has_parent_transaction: false,
        id: 12345,
        integration_id: 6040856,
        is_3d_secure: true,
        is_auth: false,
        is_capture: false,
        is_refunded: false,
        is_standalone_payment: true,
        is_voided: false,
        order: 98765,
      };
      const classicSig = computeClassic14FieldHmac(classicObj, testSecret);
      const res = verifyPaymobPostWebhook({ obj: classicObj }, classicSig, testSecret);
      expect(res.isValid).toBe(true);
    });
  });

  describe('verifyPaymobGetRedirect (Browser GET Redirect Callback)', () => {
    it('should verify valid query parameters with alphabetical sorting', () => {
      const redirectQuery = {
        amount_cents: '25000',
        created_at: '2026-11-06T19:00:00.000000',
        currency: 'EGP',
        error_occured: 'false',
        has_parent_transaction: 'false',
        id: '99887766',
        integration_id: '6040856',
        is_3d_secure: 'true',
        is_auth: 'false',
        is_capture: 'false',
        is_refunded: 'false',
        is_standalone_payment: 'true',
        is_voided: 'false',
        order: '55443322',
        owner: '102938',
        pending: 'false',
        success: 'true',
      };
      const sig = computeAlphabeticalQueryHmac(redirectQuery, testSecret);
      const res = verifyPaymobGetRedirect(redirectQuery, sig, testSecret);
      expect(res.isValid).toBe(true);
    });

    it('should reject tampered query parameters', () => {
      const redirectQuery = { id: '123', success: 'true' };
      const sig = computeAlphabeticalQueryHmac(redirectQuery, testSecret);
      const tamperedQuery = { id: '123', success: 'false' };
      const res = verifyPaymobGetRedirect(tamperedQuery, sig, testSecret);
      expect(res.isValid).toBe(false);
    });
  });
});
