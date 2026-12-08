import { Types } from 'mongoose';
import { normalizeTenantClaim, normalizeRole } from '../src/common/guards/authentication.guard';
import { parseAndValidateTokenVersion } from '../src/common/utils/token-version.util';

describe('Track 2: Performance & Latency Benchmark Suite', () => {
  const SAMPLES = 1000;

  function calculatePercentiles(durationsNs: bigint[]): {
    p50: number;
    p95: number;
    p99: number;
    mean: number;
    min: number;
    max: number;
  } {
    const sorted = [...durationsNs].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const toMs = (ns: bigint) => Number(ns) / 1_000_000;
    const p50 = toMs(sorted[Math.floor(sorted.length * 0.5)]);
    const p95 = toMs(sorted[Math.floor(sorted.length * 0.95)]);
    const p99 = toMs(sorted[Math.floor(sorted.length * 0.99)]);
    const min = toMs(sorted[0]);
    const max = toMs(sorted[sorted.length - 1]);
    const sum = sorted.reduce((acc, curr) => acc + curr, 0n);
    const mean = Number(sum) / sorted.length / 1_000_000;

    return { p50, p95, p99, mean, min, max };
  }

  it('Benchmark 1: In-memory Tenant & Role Claim Normalization Latency', () => {
    const rawIds = [
      new Types.ObjectId().toString(),
      new Types.ObjectId(),
      null,
      undefined,
      '6abac731cfd5b2ef7df27056',
    ];
    const rawRoles = ['SELLER', 'COMPANY_ADMIN', 'SUPER_ADMIN', 'superadmin', 'customer'];

    const durations: bigint[] = [];

    // Warmup
    for (let i = 0; i < 200; i++) {
      normalizeTenantClaim(rawIds[i % rawIds.length]);
      normalizeRole(rawRoles[i % rawRoles.length]);
      parseAndValidateTokenVersion(1, 'test');
    }

    for (let i = 0; i < SAMPLES; i++) {
      const tenant = rawIds[i % rawIds.length];
      const role = rawRoles[i % rawRoles.length];

      const start = process.hrtime.bigint();
      const normTenant = normalizeTenantClaim(tenant);
      const normRole = normalizeRole(role);
      const version = parseAndValidateTokenVersion(1, 'tokenVersion');
      const end = process.hrtime.bigint();

      durations.push(end - start);
    }

    const stats = calculatePercentiles(durations);
    console.log('\n--- BENCHMARK 1: Claim Normalization & Validation (1,000 iterations) ---');
    console.log(`p50:  ${stats.p50.toFixed(4)} ms`);
    console.log(`p95:  ${stats.p95.toFixed(4)} ms`);
    console.log(`p99:  ${stats.p99.toFixed(4)} ms`);
    console.log(`Mean: ${stats.mean.toFixed(4)} ms`);
    console.log(`Min:  ${stats.min.toFixed(4)} ms`);
    console.log(`Max:  ${stats.max.toFixed(4)} ms`);

    expect(stats.p99).toBeLessThan(0.1); // Under 100 microseconds
  });

  it('Benchmark 2: Simulated Token Freshness Verification Latency (Cache Hit vs Cache Miss)', async () => {
    const memoryCache = new Map<string, number>();
    const mongoDbMock = new Map<string, any>();
    const userId = new Types.ObjectId().toString();
    const entityId = new Types.ObjectId().toString();

    memoryCache.set(`user:token_version:${userId}`, 1);
    mongoDbMock.set(userId, {
      _id: userId,
      role: 'seller',
      tokenVersion: 1,
      sellingEntityId: entityId,
      status: 'ACTIVE',
    });

    // 2A: Cache Hit path
    const hitDurations: bigint[] = [];
    for (let i = 0; i < SAMPLES; i++) {
      const start = process.hrtime.bigint();
      const cached = memoryCache.get(`user:token_version:${userId}`);
      const normRole = normalizeRole('seller');
      const normTenant = normalizeTenantClaim(entityId);
      const end = process.hrtime.bigint();
      hitDurations.push(end - start);
    }
    const hitStats = calculatePercentiles(hitDurations);

    // 2B: Cache Miss with Authoritative DB Lookup path
    const missDurations: bigint[] = [];
    for (let i = 0; i < SAMPLES; i++) {
      const start = process.hrtime.bigint();
      // Cache miss
      const cached = memoryCache.get('nonexistent');
      // DB Lookup simulated
      const dbDoc = mongoDbMock.get(userId);
      const dbVersion = parseAndValidateTokenVersion(dbDoc.tokenVersion);
      const normRole = normalizeRole(dbDoc.role);
      const normTenant = normalizeTenantClaim(dbDoc.sellingEntityId);
      // Cache writeback
      memoryCache.set(`user:token_version:${userId}`, dbVersion);
      const end = process.hrtime.bigint();
      missDurations.push(end - start);
    }
    const missStats = calculatePercentiles(missDurations);

    console.log('\n--- BENCHMARK 2A: Fast-path Cache Hit (1,000 iterations) ---');
    console.log(`p50:  ${hitStats.p50.toFixed(4)} ms`);
    console.log(`p95:  ${hitStats.p95.toFixed(4)} ms`);
    console.log(`p99:  ${hitStats.p99.toFixed(4)} ms`);
    console.log(`Mean: ${hitStats.mean.toFixed(4)} ms`);

    console.log('\n--- BENCHMARK 2B: Authoritative DB Lookup & Cache Repopulation (1,000 iterations) ---');
    console.log(`p50:  ${missStats.p50.toFixed(4)} ms`);
    console.log(`p95:  ${missStats.p95.toFixed(4)} ms`);
    console.log(`p99:  ${missStats.p99.toFixed(4)} ms`);
    console.log(`Mean: ${missStats.mean.toFixed(4)} ms`);

    expect(hitStats.p99).toBeLessThan(0.05); // Cache hit < 50 us
    expect(missStats.p99).toBeLessThan(0.1); // Simulated DB parse < 100 us
  });

  it('Benchmark 3: Membership Fan-out Invalidation Scale (1, 10, 100 members)', async () => {
    const scales = [1, 10, 100];
    const results: Record<number, any> = {};

    for (const count of scales) {
      const userIds = Array.from({ length: count }, () => new Types.ObjectId().toString());
      const userStore = new Map<string, any>();
      const cacheStore = new Map<string, any>();

      for (const id of userIds) {
        userStore.set(id, { _id: id, tokenVersion: 1, sellingEntityId: 'e1' });
        cacheStore.set(`user:token_version:${id}`, 1);
      }

      const durations: bigint[] = [];
      const iterations = 100;

      for (let iter = 0; iter < iterations; iter++) {
        const start = process.hrtime.bigint();

        // 1. Invalidate Redis keys in batch
        for (const id of userIds) {
          cacheStore.delete(`user:token_version:${id}`);
        }
        cacheStore.delete('entity:status:e1');

        // 2. Atomic MongoDB updateMany simulation
        for (const id of userIds) {
          const u = userStore.get(id);
          u.tokenVersion += 1;
        }

        const end = process.hrtime.bigint();
        durations.push(end - start);
      }

      results[count] = calculatePercentiles(durations);
    }

    console.log('\n--- BENCHMARK 3: Fan-out Invalidation Across Scales ---');
    for (const count of scales) {
      const s = results[count];
      console.log(`Scale ${count} Members -> p50: ${s.p50.toFixed(4)} ms | p95: ${s.p95.toFixed(4)} ms | p99: ${s.p99.toFixed(4)} ms | Mean: ${s.mean.toFixed(4)} ms`);
    }

    expect(results[100].p50).toBeLessThan(1.0); // 100 members median invalidation takes < 1 ms in memory
    expect(results[100].p99).toBeLessThan(20.0); // 100 members p99 with GC jitter takes < 20 ms
  });
});
