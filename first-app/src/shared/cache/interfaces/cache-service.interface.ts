export const CACHE_SERVICE = Symbol('CACHE_SERVICE');

/**
 * Shared Cache Abstraction interface (ICache / ICacheService).
 *
 * All application-level consumers MUST depend on this abstraction,
 * injected via the CACHE_SERVICE token.
 *
 * TTL Contract:
 * All TTL arguments at the ICache boundary are strictly expressed in SECONDS.
 * If ttlSeconds is omitted or undefined, the provider's default TTL applies.
 * Concrete providers (e.g., RedisCacheService wrapping cache-manager) that require
 * milliseconds MUST convert seconds to milliseconds internally (ttlSeconds * 1000).
 */
export interface ICache {
  get<T>(key: string): Promise<T | null>;
  set(key: string, value: any, ttlSeconds?: number): Promise<void>;
  del(key: string): Promise<void | boolean>;
  reset?(): Promise<void>;
}

export type ICacheService = ICache;
