# CUSTOMER GROUP 3D-6 — TRACK 3
# DETERMINISTIC INDEX READINESS SPECIFICATION

**Project:** Multi-Vendor E-Commerce Marketplace  
**Backend:** `first-app` — NestJS 11 / Node.js 24 / MongoDB 9 / Mongoose 9 / Redis 7  
**Baseline Git Checkpoint:** `7697a83c762d5635d55bd5e86c1920057f6f6f56`  
**Execution Mode:** STRICT READ-ONLY — DESIGN CORRECTION ONLY

---

## 1. SCHEMA INDEX VS TEST ENVIRONMENT VERIFICATION

- **Schema Index (`audit-log.schema.ts` L73-85):**
  `{ idempotencyNamespace: 1, idempotencyKey: 1, action: 1, targetEntity: 1, targetId: 1 }` with `{ unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } } }`.
- **Test Harness Gap (`isolated-test-harness.ts` L203):**
  `await app.init()` boots NestJS, but Mongoose `autoIndex` runs asynchronously in the background. Concurrent tests starting immediately after `app.init()` can race against index creation, allowing duplicate writes before the unique constraint is active.

---

## 2. DETERMINISTIC TEST SETUP PROTOCOL

1. **Await `model.init()`:** Call `await connection.model('AuditLog').init()` in `beforeAll` (after `app.init()`).
2. **Assert Index Existence:** Query `await connection.model('AuditLog').collection.indexes()` and verify the exact compound unique partial index exists with `unique: true` and `partialFilterExpression`. Fail fast if absent.
3. **Concurrent Test Startup & Cleanup Isolation:**
   - Each test case uses a unique `idempotencyKey` (e.g., `CONC_${testId}_${Date.now()}`) and unique `targetId`.
   - `afterEach` / `afterAll` cleans up only test-scoped documents in the disposable `MongoMemoryReplSet` (never touching persistent databases).
