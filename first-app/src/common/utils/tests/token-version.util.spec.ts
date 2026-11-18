import { UnauthorizedException } from '@nestjs/common';
import { ICache } from '../../../shared/cache/interfaces/cache-service.interface';
import {
  parseAndValidateTokenVersion,
  getCanonicalTokenVersionKey,
  getLegacyTokenVersionKey,
  syncTokenVersionToCache,
  getCachedTokenVersion,
  TOKEN_VERSION_TTL_SECONDS,
  TOKEN_VERSION_TTL_MS,
} from '../token-version.util';

describe('TokenVersion Utilities — Comprehensive Security & Synchronization Tests', () => {
  describe('Strict Token Version Parser (parseAndValidateTokenVersion)', () => {
    // Valid non-negative integer numbers
    it('accepts 0 without converting it to 1', () => {
      expect(parseAndValidateTokenVersion(0)).toBe(0);
    });

    it('accepts 1 as valid tokenVersion', () => {
      expect(parseAndValidateTokenVersion(1)).toBe(1);
    });

    it('accepts 5 as valid tokenVersion', () => {
      expect(parseAndValidateTokenVersion(5)).toBe(5);
    });

    // Valid numeric strings
    it('accepts "0" as valid tokenVersion (0)', () => {
      expect(parseAndValidateTokenVersion('0')).toBe(0);
    });

    it('accepts "5" as valid tokenVersion (5)', () => {
      expect(parseAndValidateTokenVersion('5')).toBe(5);
    });

    // Missing and null baseline default policy (1)
    it('resolves undefined to baseline default (1)', () => {
      expect(parseAndValidateTokenVersion(undefined)).toBe(1);
    });

    it('resolves null to baseline default (1)', () => {
      expect(parseAndValidateTokenVersion(null)).toBe(1);
    });

    // Rejection cases
    it('rejects negative numbers (-1) with UnauthorizedException', () => {
      expect(() => parseAndValidateTokenVersion(-1)).toThrow(UnauthorizedException);
      expect(() => parseAndValidateTokenVersion('-1')).toThrow(UnauthorizedException);
    });

    it('rejects decimals (1.5) with UnauthorizedException', () => {
      expect(() => parseAndValidateTokenVersion(1.5)).toThrow(UnauthorizedException);
      expect(() => parseAndValidateTokenVersion('1.5')).toThrow(UnauthorizedException);
    });

    it('rejects NaN with UnauthorizedException', () => {
      expect(() => parseAndValidateTokenVersion(NaN)).toThrow(UnauthorizedException);
    });

    it('rejects Infinity with UnauthorizedException', () => {
      expect(() => parseAndValidateTokenVersion(Infinity)).toThrow(UnauthorizedException);
      expect(() => parseAndValidateTokenVersion(-Infinity)).toThrow(UnauthorizedException);
    });

    it('rejects empty strings ("") with UnauthorizedException', () => {
      expect(() => parseAndValidateTokenVersion('')).toThrow(UnauthorizedException);
    });

    it('rejects whitespace-only strings ("   ") with UnauthorizedException', () => {
      expect(() => parseAndValidateTokenVersion('   ')).toThrow(UnauthorizedException);
    });

    it('rejects malformed strings ("abc") with UnauthorizedException', () => {
      expect(() => parseAndValidateTokenVersion('abc')).toThrow(UnauthorizedException);
      expect(() => parseAndValidateTokenVersion('12a')).toThrow(UnauthorizedException);
    });

    it('rejects booleans (true / false) with UnauthorizedException', () => {
      expect(() => parseAndValidateTokenVersion(true)).toThrow(UnauthorizedException);
      expect(() => parseAndValidateTokenVersion(false)).toThrow(UnauthorizedException);
    });

    it('rejects arrays ([]) with UnauthorizedException', () => {
      expect(() => parseAndValidateTokenVersion([])).toThrow(UnauthorizedException);
      expect(() => parseAndValidateTokenVersion([0])).toThrow(UnauthorizedException);
      expect(() => parseAndValidateTokenVersion([5])).toThrow(UnauthorizedException);
    });

    it('rejects objects ({}) with UnauthorizedException', () => {
      expect(() => parseAndValidateTokenVersion({})).toThrow(UnauthorizedException);
      expect(() => parseAndValidateTokenVersion({ tokenVersion: 1 })).toThrow(UnauthorizedException);
    });
  });

  describe('Redis Synchronization & Key Consolidation', () => {
    const createMockCache = (overrides: Partial<ICache> = {}): ICache => ({
      get: jest.fn().mockResolvedValue(null),
      set: jest.fn().mockResolvedValue(undefined),
      del: jest.fn().mockResolvedValue(undefined),
      ...overrides,
    });

    it('generates canonical and legacy keys consistently', () => {
      const userId = '650000000000000000000001';
      expect(getCanonicalTokenVersionKey(userId)).toBe(`auth:token_version:${userId}`);
      expect(getLegacyTokenVersionKey(userId)).toBe(`token_version:${userId}`);
    });

    it('1 & 2. synchronization writes only to canonical key, never writes legacy key', async () => {
      const storage = new Map<string, any>();
      const mockCache = createMockCache({
        set: jest.fn().mockImplementation((k, v) => {
          storage.set(k, v);
          return Promise.resolve();
        }),
        get: jest.fn().mockImplementation((k) => Promise.resolve(storage.get(k))),
      });

      await syncTokenVersionToCache(mockCache, 'user123', 0);
      expect(mockCache.set).toHaveBeenCalledTimes(1);
      expect(storage.get('auth:token_version:user123')).toBe(0);
      expect(storage.get('token_version:user123')).toBeUndefined();
    });

    it('3. reads canonical key first when present', async () => {
      const mockCache = createMockCache({
        get: jest.fn().mockImplementation((k) => {
          if (k === 'auth:token_version:user123') return Promise.resolve(3);
          if (k === 'token_version:user123') return Promise.resolve(1);
          return Promise.resolve(null);
        }),
      });
      const version = await getCachedTokenVersion(mockCache, 'user123');
      expect(version).toBe(3);
      expect(mockCache.get).toHaveBeenCalledWith('auth:token_version:user123');
      expect(mockCache.get).not.toHaveBeenCalledWith('token_version:user123');
    });

    it('4. legacy fallback occurs only when canonical key is missing', async () => {
      const mockCache = createMockCache({
        get: jest.fn().mockImplementation((k) => {
          if (k === 'token_version:user123') return Promise.resolve(5);
          return Promise.resolve(null);
        }),
      });
      const version = await getCachedTokenVersion(mockCache, 'user123');
      expect(version).toBe(5);
      expect(mockCache.get).toHaveBeenCalledWith('auth:token_version:user123');
      expect(mockCache.get).toHaveBeenCalledWith('token_version:user123');
    });

    it('5. invalid cached values are rejected safely (returns null to trigger authoritative DB read)', async () => {
      const mockCache = createMockCache({
        get: jest.fn().mockResolvedValue('corrupted_invalid_data'),
      });
      const version = await getCachedTokenVersion(mockCache, 'user123');
      expect(version).toBeNull();
    });

    it('6. cache read failures return null without crashing', async () => {
      const mockCache = createMockCache({
        get: jest.fn().mockRejectedValue(new Error('Redis connection timeout')),
      });
      const version = await getCachedTokenVersion(mockCache, 'user123');
      expect(version).toBeNull();
    });

    it('7. cache write failures do not crash authentication or throw unhandled exceptions', async () => {
      const mockCache = createMockCache({
        set: jest.fn().mockRejectedValue(new Error('Redis readonly replica')),
      });
      await expect(syncTokenVersionToCache(mockCache, 'user123', 2)).resolves.not.toThrow();
    });

    it('8. configured TTL represents exactly 30 days using ICache seconds contract', async () => {
      // 30 days in seconds = 2,592,000
      expect(TOKEN_VERSION_TTL_SECONDS).toBe(30 * 24 * 60 * 60);
      // 30 days in ms = 2,592,000,000
      expect(TOKEN_VERSION_TTL_MS).toBe(30 * 24 * 60 * 60 * 1000);

      // Verify that syncTokenVersionToCache strictly provides TTL in SECONDS per ICache contract
      const mockCache = createMockCache();
      await syncTokenVersionToCache(mockCache, 'user123', 1);
      expect(mockCache.set).toHaveBeenCalledWith(
        'auth:token_version:user123',
        1,
        TOKEN_VERSION_TTL_SECONDS, // 2,592,000 seconds
      );
    });
  });
});


