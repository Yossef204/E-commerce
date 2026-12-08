import {
  Injectable,
  Inject,
  Optional,
  ConflictException,
  ServiceUnavailableException,
  Logger,
} from '@nestjs/common';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import type { Cache } from 'cache-manager';
import * as crypto from 'crypto';
import { REDIS_CLIENT } from '../../cache/custom-cache.module';

export interface IdempotencyRecord<T = any> {
  status: 'PENDING' | 'RESOLVED' | 'FAILED';
  response?: T;
  error?: string;
  createdAt: number;
}

export interface LockResult {
  acquired: boolean;
  ownerToken: string;
}

@Injectable()
export class IdempotencyService {
  private readonly logger = new Logger(IdempotencyService.name);
  private readonly defaultTtlMs = 24 * 60 * 60 * 1000; // 24 hours
  private readonly memoryLocks = new Map<
    string,
    { ownerToken: string; expiresAt: number }
  >();

  constructor(
    @Inject(CACHE_MANAGER) private readonly cacheManager: Cache,
    @Optional()
    @Inject(REDIS_CLIENT)
    private readonly redisClient?: any,
  ) {}

  private buildKey(key: string): string {
    return `idempotency:${key}`;
  }

  private buildLockKey(key: string): string {
    return `lock:${key}`;
  }

  async get<T = any>(key: string): Promise<IdempotencyRecord<T> | null> {
    try {
      const data = await this.cacheManager.get<IdempotencyRecord<T>>(
        this.buildKey(key),
      );
      return data || null;
    } catch (err: any) {
      this.logger.error(`Error reading idempotency key ${key}: ${err.message}`);
      return null;
    }
  }

  /**
   * Acquire a distributed atomic lock using Redis SET key token NX EX ttl (SEC-04).
   * Generates a cryptographically strong unique owner token to prevent unauthorized release.
   * If Redis is unavailable or disconnected, throws ServiceUnavailableException (never bypasses lock).
   */
  async acquireLock(
    key: string,
    ttlSeconds = 60,
    customOwnerToken?: string,
  ): Promise<LockResult> {
    const lockKey = this.buildLockKey(key);
    const ownerToken = customOwnerToken || crypto.randomUUID();

    // 1. Primary Distributed Lock: Real Redis Client with SET NX EX
    if (this.redisClient) {
      try {
        if (!this.redisClient.isOpen && typeof this.redisClient.connect === 'function') {
          await this.redisClient.connect();
        }

        const result = await this.redisClient.set(lockKey, ownerToken, {
          NX: true,
          EX: ttlSeconds,
        });

        const acquired = result === 'OK';
        if (!acquired) {
          this.logger.log(`[ATOMIC LOCK CONFLICT] Key ${lockKey} already held by another worker`);
        }
        return { acquired, ownerToken };
      } catch (err: any) {
        this.logger.error(
          `[ATOMIC LOCK FAILURE] Redis connection error during lock acquisition for key ${key}: ${err.message}`,
        );
        throw new ServiceUnavailableException(
          `Distributed lock service temporarily unavailable: ${err.message}`,
        );
      }
    }

    // 2. In-Memory Atomic Fallback (Unit / Mock testing environments where Redis is not configured)
    const now = Date.now();
    const existing = this.memoryLocks.get(lockKey);
    if (existing && existing.expiresAt > now) {
      this.logger.log(`[MEMORY LOCK CONFLICT] Key ${lockKey} is already active`);
      return { acquired: false, ownerToken: existing.ownerToken };
    }

    this.memoryLocks.set(lockKey, {
      ownerToken,
      expiresAt: now + ttlSeconds * 1000,
    });
    return { acquired: true, ownerToken };
  }

  /**
   * Atomic Compare-and-Expire Lease Renewal.
   * Renews TTL only if `ownerToken` still owns the lock.
   */
  async renewLock(
    key: string,
    ownerToken: string,
    ttlSeconds: number,
  ): Promise<boolean> {
    if (!ownerToken) return false;
    const lockKey = this.buildLockKey(key);

    if (this.redisClient && this.redisClient.isOpen) {
      const LUA_RENEW = `
        if redis.call("get", KEYS[1]) == ARGV[1] then
          return redis.call("expire", KEYS[1], tonumber(ARGV[2]))
        else
          return 0
        end
      `;
      try {
        const result = await this.redisClient.eval(LUA_RENEW, {
          keys: [lockKey],
          arguments: [ownerToken, String(ttlSeconds)],
        });
        return Number(result) === 1;
      } catch (err: any) {
        this.logger.error(
          `[LOCK RENEW ERROR] Redis error renewing lock for key ${key}: ${err.message}`,
        );
        return false;
      }
    }

    const now = Date.now();
    const existing = this.memoryLocks.get(lockKey);
    if (existing && existing.ownerToken === ownerToken && existing.expiresAt > now) {
      existing.expiresAt = now + ttlSeconds * 1000;
      return true;
    }
    return false;
  }

  /**
   * Safe Atomic Lock Release using Lua Compare-and-Delete Script (SEC-04).
   * Asserts stored owner token matches current worker's token before deleting.
   * Prevents Worker A from releasing Worker B's lock if A's lock expired.
   */
  async releaseLock(key: string, ownerToken: string): Promise<boolean> {
    if (!ownerToken) {
      this.logger.warn(`[SAFE RELEASE] Cannot release lock ${key} without owner token`);
      return false;
    }

    const lockKey = this.buildLockKey(key);

    if (this.redisClient && this.redisClient.isOpen) {
      const LUA_RELEASE = `
        if redis.call("get", KEYS[1]) == ARGV[1] then
          return redis.call("del", KEYS[1])
        else
          return 0
        end
      `;

      try {
        const result = await this.redisClient.eval(LUA_RELEASE, {
          keys: [lockKey],
          arguments: [ownerToken],
        });
        const released = Number(result) === 1;
        if (!released) {
          this.logger.warn(
            `[SAFE RELEASE MISMATCH] Key ${lockKey} was not released: token mismatch or expired`,
          );
        }
        return released;
      } catch (err: any) {
        this.logger.error(
          `[SAFE RELEASE ERROR] Redis error releasing lock for key ${key}: ${err.message}`,
        );
        return false;
      }
    }

    // In-memory fallback
    const existing = this.memoryLocks.get(lockKey);
    if (existing && existing.ownerToken === ownerToken) {
      this.memoryLocks.delete(lockKey);
      return true;
    }
    return false;
  }

  /**
   * Backward-compatible lock method (delegates to atomic acquireLock)
   */
  async lock(key: string, lockTtlMs = 60000): Promise<boolean> {
    const ttlSeconds = Math.max(1, Math.ceil(lockTtlMs / 1000));
    const { acquired } = await this.acquireLock(key, ttlSeconds);
    return acquired;
  }

  async saveResult<T = any>(
    key: string,
    response: T,
    ttlMs = this.defaultTtlMs,
  ): Promise<void> {
    const redisKey = this.buildKey(key);
    const record: IdempotencyRecord<T> = {
      status: 'RESOLVED',
      response,
      createdAt: Date.now(),
    };
    await this.cacheManager.set(redisKey, record, ttlMs);
  }

  async release(key: string, ownerToken?: string): Promise<void> {
    if (ownerToken) {
      await this.releaseLock(key, ownerToken);
      return;
    }

    const lockKey = this.buildLockKey(key);
    if (this.redisClient && this.redisClient.isOpen) {
      try {
        await this.redisClient.del(lockKey);
      } catch (err: any) {
        this.logger.warn(`Failed to release lock key ${key}: ${err.message}`);
      }
    }
    this.memoryLocks.delete(lockKey);
  }

  async execute<T>(
    key: string,
    operation: () => Promise<T>,
    ttlMs = this.defaultTtlMs,
  ): Promise<T> {
    if (!key) {
      return operation();
    }

    const cached = await this.get<T>(key);
    if (cached) {
      if (cached.status === 'PENDING') {
        throw new ConflictException(
          'A request with this Idempotency-Key is currently in progress. Please retry shortly.',
        );
      }
      if (cached.status === 'RESOLVED') {
        this.logger.log(`Idempotent hit for key: ${key}`);
        return cached.response as T;
      }
    }

    const ttlSeconds = Math.max(1, Math.ceil(ttlMs / 1000));
    const { acquired, ownerToken } = await this.acquireLock(key, ttlSeconds);
    if (!acquired) {
      throw new ConflictException(
        'Concurrent request detected for this Idempotency-Key.',
      );
    }

    try {
      const result = await operation();
      await this.saveResult(key, result, ttlMs);
      return result;
    } catch (error) {
      await this.releaseLock(key, ownerToken);
      throw error;
    } finally {
      await this.releaseLock(key, ownerToken);
    }
  }
}
