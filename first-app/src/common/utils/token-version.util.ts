import { UnauthorizedException } from '@nestjs/common';
import { ICache } from '../../shared/cache/interfaces/cache-service.interface';

export const CANONICAL_TOKEN_VERSION_PREFIX = 'auth:token_version:';
export const LEGACY_TOKEN_VERSION_PREFIX = 'token_version:';
export const TOKEN_VERSION_TTL_SECONDS = 86400 * 30; // 30 days in seconds = 2,592,000
export const TOKEN_VERSION_TTL_MS = TOKEN_VERSION_TTL_SECONDS * 1000; // 30 days in milliseconds = 2,592,000,000

export function getCanonicalTokenVersionKey(userId: string): string {
  return `${CANONICAL_TOKEN_VERSION_PREFIX}${userId}`;
}

export function getLegacyTokenVersionKey(userId: string): string {
  return `${LEGACY_TOKEN_VERSION_PREFIX}${userId}`;
}

/**
 * Validates and normalizes tokenVersion.
 *
 * Rules:
 * - Missing or null values resolve to documented default (1) per User Schema.
 * - Preserves valid non-negative integer numbers (e.g. 0, 1, 5, 42).
 * - Accepts valid numeric strings representing non-negative integers (e.g. "0", "1", "42").
 * - Strictly rejects booleans (true / false).
 * - Strictly rejects arrays, objects, functions, symbols, and unexpected types.
 * - Strictly rejects negative values (-1, "-1").
 * - Strictly rejects decimals and floating-point values (1.5, "1.5").
 * - Strictly rejects NaN, Infinity, -Infinity.
 * - Strictly rejects empty strings and whitespace-only strings.
 * - Strictly rejects malformed numeric strings ("abc", "12a", "0x10").
 * - Strictly rejects unsafe integers (exceeding Number.MAX_SAFE_INTEGER).
 */
export function parseAndValidateTokenVersion(
  val: any,
  context: string = 'tokenVersion',
): number {
  if (val === undefined || val === null) {
    return 1; // Documented baseline default in user.schema.ts
  }

  // Reject boolean values explicitly (since Number(true) === 1 and Number(false) === 0)
  if (typeof val === 'boolean') {
    throw new UnauthorizedException(`Invalid ${context}: boolean value is not allowed`);
  }

  // Reject objects, arrays, functions, symbols, etc.
  if (typeof val !== 'number' && typeof val !== 'string') {
    throw new UnauthorizedException(`Invalid ${context}: unexpected type (${typeof val})`);
  }

  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (trimmed === '') {
      throw new UnauthorizedException(`Invalid ${context}: empty value`);
    }

    // Must strictly match non-negative integer digits only (e.g., '0', '1', '42')
    // Rejects decimals ('1.5'), negatives ('-1'), alphabetic ('abc'), hex ('0x10'), scientific ('1e5'), etc.
    if (!/^\d+$/.test(trimmed)) {
      throw new UnauthorizedException(`Invalid ${context}: malformed numeric string (${val})`);
    }

    const num = Number(trimmed);
    if (!Number.isSafeInteger(num) || num < 0) {
      throw new UnauthorizedException(`Invalid ${context}: out of safe range (${val})`);
    }

    return num;
  }

  // Number validation
  if (Number.isNaN(val)) {
    throw new UnauthorizedException(`Invalid ${context}: NaN value`);
  }

  if (!Number.isFinite(val)) {
    throw new UnauthorizedException(`Invalid ${context}: non-finite value (${val})`);
  }

  if (!Number.isInteger(val)) {
    throw new UnauthorizedException(`Invalid ${context}: non-integer value (${val})`);
  }

  if (val < 0) {
    throw new UnauthorizedException(`Invalid ${context}: negative value (${val})`);
  }

  if (!Number.isSafeInteger(val)) {
    throw new UnauthorizedException(`Invalid ${context}: out of safe range (${val})`);
  }

  return val;
}

/**
 * Synchronizes authoritative tokenVersion strictly to canonical cache key:
 * auth:token_version:${userId}.
 *
 * Writes exclusively to the canonical key using the injected ICache provider.
 * Follows the ICache TTL contract by supplying TTL in SECONDS (30 days = TOKEN_VERSION_TTL_SECONDS).
 * Underlying providers (e.g. RedisCacheService) handle any necessary conversion to milliseconds.
 *
 * Dependency Inversion:
 * Consumers depend on ICache abstraction without concrete provider detection
 * (no constructor.name, no instanceof, no withTimeout check).
 */
export async function syncTokenVersionToCache(
  cacheClient: ICache | null | undefined,
  userId: string,
  version: number,
): Promise<void> {
  if (!cacheClient || !userId) return;

  const validVersion = parseAndValidateTokenVersion(version, 'syncTokenVersion');
  const canonicalKey = getCanonicalTokenVersionKey(userId);

  try {
    if (typeof cacheClient.set === 'function') {
      await cacheClient.set(canonicalKey, validVersion, TOKEN_VERSION_TTL_SECONDS);
    }
  } catch {
    // Non-fatal cache write failure: authoritative MongoDB remains ground truth
  }
}

/**
 * Reads tokenVersion from cache using canonical key first, falling back to legacy key.
 * If cached value is corrupted or invalid, safely returns null to trigger authoritative MongoDB lookup.
 *
 * Consumers MUST depend on ICache abstraction.
 */
export async function getCachedTokenVersion(
  cacheClient: ICache | null | undefined,
  userId: string,
): Promise<number | null> {
  if (!cacheClient || !userId) return null;

  const canonicalKey = getCanonicalTokenVersionKey(userId);
  const legacyKey = getLegacyTokenVersionKey(userId);

  try {
    let raw: any = null;
    if (typeof cacheClient.get === 'function') {
      raw = await cacheClient.get(canonicalKey);
      if (raw === null || raw === undefined) {
        raw = await cacheClient.get(legacyKey);
      }
    }

    if (raw === null || raw === undefined) {
      return null;
    }

    return parseAndValidateTokenVersion(raw, 'cachedTokenVersion');
  } catch {
    return null;
  }
}
