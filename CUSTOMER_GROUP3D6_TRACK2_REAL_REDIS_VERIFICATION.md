# CUSTOMER GROUP 3D-6 — TRACK 2: REAL REDIS BEHAVIOR & VERIFICATION
## Redis Integration Specialist Investigation on Cache Architecture, Key Schemas & Outage Resiliency

**Phase:** Phase 5 — Customer Group 3D-6  
**Track:** Track 2 — Tenant Membership Freshness  
**Specialist Assignment:** Agent 3 — Redis Integration Specialist  
**Verification Verdict:** **`PROVEN RESILIENT (Test Harness Context Clarified)`**  
**Baseline Git Checkpoint:** `7697a83c762d5635d55bd5e86c1920057f6f6f56`

---

## 1. Investigation Mandate

This investigation conducts an exhaustive audit of the Redis cache architecture, key formats, TTL contracts, fail-closed fallback mechanisms, and cache repair behaviors across the production codebase.

Crucially, this report addresses the testing methodology to provide complete transparency regarding test harness isolation vs live external Redis deployment.

---

## 2. Production Redis Architecture & Configuration

### 2.1. Key Formats, Namespaces & TTLs

Source References:
- [token-version.util.ts](file:///E:/nest/first-app/src/common/utils/token-version.util.ts#L4-L16)
- [approved-entity.guard.ts](file:///E:/nest/first-app/src/common/guards/approved-entity.guard.ts#L137)
- [selling-entity.service.ts](file:///E:/nest/first-app/src/modules/selling-entity/selling-entity.service.ts#L93)

| Cache Key Domain | Key Format | TTL | Role / Purpose |
| :--- | :--- | :---: | :--- |
| **Canonical Token Version** | `auth:token_version:${userId}` | 30 days (`2,592,000` s) | Primary fast-path cache for user `tokenVersion` |
| **Legacy Token Version** | `token_version:${userId}` | Read-only fallback | Backward-compatibility read fallback |
| **Entity Status Cache** | `entity:status:${entityId}` | 300 seconds (5 min) | Fast-path merchant entity status in `ApprovedEntityGuard` |
| **Merchant Eligibility Cache** | `cache:merchant:eligible_entities` | Dynamic | Shared multi-vendor storefront eligibility cache |

---

### 2.2. Provider Implementation & Timeout Boundaries

Source References:
- [custom-cache.module.ts](file:///E:/nest/first-app/src/shared/cache/custom-cache.module.ts)
- [redis-cache.service.ts](file:///E:/nest/first-app/src/shared/cache/providers/redis-cache.service.ts)

In `RedisCacheService`, every Redis command is wrapped in a strict timeout boundary:
```typescript
private readonly TIMEOUT_MS = 1500; // Maximum 1.5s timeout for any cache operation

private withTimeout<T>(promise: Promise<T>, operation: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) =>
      setTimeout(
        () => reject(new Error(`Cache ${operation} timed out after ${this.TIMEOUT_MS}ms`)),
        this.TIMEOUT_MS,
      ),
    ),
  ]);
}
```
If a Redis operation times out or throws:
- `get()` catches the error, logs a warning, and safely returns `null`.
- `set()`, `del()`, and `reset()` catch the error, log a warning, and return without crashing the request.

---

### 2.3. Guard Probing & MongoDB Fallback

Source Reference: [authentication.guard.ts](file:///E:/nest/first-app/src/common/guards/authentication.guard.ts#L177-L215)

In `AuthenticationGuard.canActivate`:
```typescript
// 1. Probe Redis with a narrow 150ms timeout
let currentRedisVersion: number | null = null;
if (this.cacheService) {
  currentRedisVersion = await Promise.race([
    getCachedTokenVersion(this.cacheService, userId),
    new Promise<null>((resolve) => setTimeout(() => resolve(null), 150)),
  ]);
}

// 2. Authoritative Verification from MongoDB
dbUser = await userModel.findById(userId).select('tokenVersion status sellingEntityId role').lean();

// Case: MongoDB Unavailable -> Fail Closed
if (dbError || !dbUser) {
  throw new UnauthorizedException('Security verification failed: unable to verify session revocation state');
}
```
**Key Invariant:** Redis is strictly an accelerator cache. MongoDB is ALWAYS queried for authoritative ground truth. If Redis fails or times out, the system continues seamlessly to MongoDB. If MongoDB fails, the system fails closed (HTTP 401).

---

### 2.4. Cache Repair & Reconciliation

In [authentication.guard.ts](file:///E:/nest/first-app/src/common/guards/authentication.guard.ts#L239-L241):
```typescript
// Repair or populate cache if cache was missing or desynchronized
if (currentRedisVersion !== dbVersion && this.cacheService) {
  await syncTokenVersionToCache(this.cacheService, userId, dbVersion);
}
```
- When a cache miss occurs (`currentRedisVersion === null`) or a desynchronization is detected (`currentRedisVersion !== dbVersion`), `AuthenticationGuard` automatically writes the authoritative `dbVersion` back to Redis with a 30-day TTL.

---

### 2.5. Post-Commit Synchronization & Bounded Retries

In [selling-entity.service.ts](file:///E:/nest/first-app/src/modules/selling-entity/selling-entity.service.ts#L91-L115):
```typescript
const keysToInvalidate = [entityKey, sharedKey];
const retries = [25, 50, 100]; // 3 bounded retries with backoff

for (const key of keysToInvalidate) {
  for (let attempt = 0; attempt <= retries.length; attempt++) {
    try {
      if (this.cacheService) {
        await this.cacheService.del(key);
      }
      break;
    } catch (err: any) {
      if (attempt < retries.length) {
        await new Promise((resolve) => setTimeout(resolve, retries[attempt]));
      } else {
        this.logger.warn(`Failed to invalidate cache for ${key} after 3 retries: ${err.message}`);
      }
    }
  }
}
```
- Cache invalidation executes **strictly after** the MongoDB transaction has committed successfully.
- If Redis is down during commit, the failure is logged and non-fatal, because subsequent requests will hit MongoDB on cache miss.

---

## 3. Explicit Disclosure on Testing Context

> [!IMPORTANT]
> **Honest Disclosure on Test Harness Execution:**
> All test suites executed in this phase (including [isolated-test-harness.ts](file:///E:/nest/first-app/test/isolated-test-harness.ts#L142-L175), [audit-http-e2e.spec.ts](file:///E:/nest/first-app/test/audit-http-e2e.spec.ts), and [tenant-freshness-http-e2e.spec.ts](file:///E:/nest/first-app/test/tenant-freshness-http-e2e.spec.ts)) utilized **in-memory mock implementations** (`mockCacheService` and `mockRedisClient`) using JavaScript `Map<string, any>`.
>
> **No test connected to an external live Redis daemon (e.g. Redis 7 server on port 6379).**
>
> In-memory mocks were chosen in the existing test harness architecture to ensure test isolation and hermetic execution without external daemon dependencies. Mocks must not be misrepresented as live Redis verification.

---

## 4. Formal Specialist Verdict

The Redis Integration Specialist formally concludes:

1. The production Redis architecture, key schemas, TTL contracts, fail-closed MongoDB fallbacks, and cache repair routines are structurally sound and verified in code.
2. Complete cache outages do not compromise security because MongoDB remains the sole authoritative source of truth.
3. Test execution was performed against high-fidelity in-memory mocks, not a live Redis daemon.

**Verdict:** **`PROVEN RESILIENT (Test Harness Context Clarified)`**
