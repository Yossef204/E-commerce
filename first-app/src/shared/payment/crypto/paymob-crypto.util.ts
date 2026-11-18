import * as crypto from 'crypto';

export interface HmacValidationResult {
  isValid: boolean;
  reason?: string;
}

/**
 * Validates whether an incoming signature string matches SHA-512 hex encoding (128 characters).
 */
export function validateHmacFormat(signature: unknown): {
  valid: boolean;
  normalized?: string;
  error?: string;
} {
  if (!signature || typeof signature !== 'string') {
    return { valid: false, error: 'Signature is missing or not a string' };
  }

  const trimmed = signature.trim().toLowerCase();
  if (trimmed.length === 0) {
    return { valid: false, error: 'Signature is empty' };
  }

  if (trimmed.length !== 128) {
    return {
      valid: false,
      error: `Invalid signature length: expected 128 hex chars, received ${trimmed.length}`,
    };
  }

  if (!/^[0-9a-f]{128}$/.test(trimmed)) {
    return { valid: false, error: 'Signature contains invalid non-hex characters' };
  }

  return { valid: true, normalized: trimmed };
}

/**
 * Safely compares two hexadecimal hashes using constant-time comparison (crypto.timingSafeEqual).
 * Guarantees that both buffers have identical 64-byte lengths before comparison to prevent exceptions.
 */
export function timingSafeHexEqual(hexA: string, hexB: string): boolean {
  const normA = validateHmacFormat(hexA);
  const normB = validateHmacFormat(hexB);

  if (!normA.valid || !normB.valid || !normA.normalized || !normB.normalized) {
    return false;
  }

  const bufA = Buffer.from(normA.normalized, 'hex');
  const bufB = Buffer.from(normB.normalized, 'hex');

  if (bufA.length !== 64 || bufB.length !== 64) {
    return false;
  }

  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Concatenates and hashes the standard 20 Paymob Transaction Processed fields (HMAC-SHA512).
 * Follows the official Paymob specification for server-to-server POST webhooks.
 */
export function computeStandard20FieldHmac(
  obj: Record<string, any>,
  secret: string,
): string {
  const standardFields = [
    obj.amount_cents,
    obj.created_at,
    obj.currency,
    obj.error_occured,
    obj.has_parent_transaction,
    obj.id,
    obj.integration_id,
    obj.is_3d_secure,
    obj.is_auth,
    obj.is_capture,
    obj.is_refunded,
    obj.is_standalone_payment,
    obj.is_voided,
    obj.order?.id ?? obj['order.id'] ?? obj.order,
    obj.owner,
    obj.pending,
    obj.source_data?.pan ?? obj['source_data.pan'],
    obj.source_data?.sub_type ?? obj['source_data.sub_type'],
    obj.source_data?.type ?? obj['source_data.type'],
    obj.success,
  ]
    .map((val) => (val === undefined || val === null ? '' : String(val)))
    .join('');

  return crypto.createHmac('sha512', secret).update(standardFields).digest('hex');
}

/**
 * Concatenates and hashes legacy classic 14 transaction fields (HMAC-SHA512).
 */
export function computeClassic14FieldHmac(
  obj: Record<string, any>,
  secret: string,
): string {
  const classicFields = [
    obj.amount_cents,
    obj.created_at,
    obj.currency,
    obj.error_occured,
    obj.has_parent_transaction,
    obj.id,
    obj.integration_id,
    obj.is_3d_secure,
    obj.is_auth,
    obj.is_capture,
    obj.is_refunded,
    obj.is_standalone_payment,
    obj.is_voided,
    obj.order?.id ?? obj['order.id'] ?? obj.order ?? obj.order_id,
  ]
    .map((val) => (val === undefined || val === null ? '' : String(val)))
    .join('');

  return crypto.createHmac('sha512', secret).update(classicFields).digest('hex');
}

/**
 * Concatenates and hashes sorted query parameter keys alphabetically (HMAC-SHA512).
 * STRICTLY restricted to browser GET redirect callbacks.
 */
export function computeAlphabeticalQueryHmac(
  query: Record<string, any>,
  secret: string,
): string {
  if (!query || typeof query !== 'object') return '';

  const sortedKeys = Object.keys(query)
    .filter((k) => k.toLowerCase() !== 'hmac')
    .sort();

  const concat = sortedKeys
    .map((k) => (query[k] === undefined || query[k] === null ? '' : String(query[k])))
    .join('');

  return crypto.createHmac('sha512', secret).update(concat).digest('hex');
}

/**
 * Strictly verifies authoritative Server-to-Server POST webhooks.
 * Uses 20-field standard specification (with 14-field classic fallback).
 * Never accepts arbitrary alphabetical parameter concatenation.
 */
export function verifyPaymobPostWebhook(
  payload: any,
  signature: string,
  secret: string,
): HmacValidationResult {
  if (!secret) {
    return { isValid: false, reason: 'HMAC secret is not configured' };
  }

  const format = validateHmacFormat(signature);
  if (!format.valid || !format.normalized) {
    return { isValid: false, reason: format.error || 'Invalid signature format' };
  }

  if (!payload || typeof payload !== 'object') {
    return { isValid: false, reason: 'Webhook payload must be a non-null object' };
  }

  const obj = payload.obj || payload;
  if (!obj || typeof obj !== 'object') {
    return { isValid: false, reason: 'Webhook transaction object (obj) is missing' };
  }

  // 1. Standard 20-field validation
  const standardHmac = computeStandard20FieldHmac(obj, secret);
  if (timingSafeHexEqual(standardHmac, format.normalized)) {
    return { isValid: true };
  }

  // 2. Classic 14-field fallback
  const classicHmac = computeClassic14FieldHmac(obj, secret);
  if (timingSafeHexEqual(classicHmac, format.normalized)) {
    return { isValid: true };
  }

  return { isValid: false, reason: 'Signature mismatch against transaction fields' };
}

/**
 * Verifies non-authoritative Client GET browser redirect callbacks.
 * Uses alphabetical query parameter concatenation.
 */
export function verifyPaymobGetRedirect(
  query: Record<string, any>,
  signature: string,
  secret: string,
): HmacValidationResult {
  if (!secret) {
    return { isValid: false, reason: 'HMAC secret is not configured' };
  }

  const format = validateHmacFormat(signature);
  if (!format.valid || !format.normalized) {
    return { isValid: false, reason: format.error || 'Invalid signature format' };
  }

  if (!query || typeof query !== 'object') {
    return { isValid: false, reason: 'Query parameters must be a non-null object' };
  }

  const alphaHmac = computeAlphabeticalQueryHmac(query, secret);
  if (timingSafeHexEqual(alphaHmac, format.normalized)) {
    return { isValid: true };
  }

  return { isValid: false, reason: 'Signature mismatch against query parameters' };
}
