# CUSTOMER GROUP 3D-6 — PHASE A
# V1 / V2 INDEX MIGRATION & READINESS PLAN

**Project:** Multi-Vendor E-Commerce Marketplace  
**Backend:** `first-app` — NestJS 11 / Node.js 24 / MongoDB 9 / Mongoose 9 / Redis 7  
**Baseline Git Checkpoint:** `7697a83c762d5635d55bd5e86c1920057f6f6f56`  
**Execution Mode:** STRICT READ-ONLY — DESIGN RESOLUTION ONLY

---

## 1. V1 VS V2 UNIQUE INDEX DEFINITION

- **V1 Index (Existing, Preserved):**
  `{ idempotencyNamespace: 1, idempotencyKey: 1, action: 1, targetEntity: 1, targetId: 1 }` (`unique: true`, `partialFilterExpression: { idempotencyKey: { $type: 'string' } }`).
- **V2 Index (Proposed):**
  `{ identityVersion: 1, tenantScope: 1, sellingEntityId: 1, idempotencyNamespace: 1, idempotencyKey: 1, action: 1, targetEntity: 1, targetId: 1 }`
  - `unique: true`
  - `partialFilterExpression: { identityVersion: 2, idempotencyKey: { $type: 'string' } }`
  - `collation: { locale: 'simple' }` (default binary comparison)
  - **Null Handling:** `sellingEntityId: null` is valid for `GLOBAL` / `CROSS_TENANT` / `UNKNOWN` scopes and uniquely distinguished by `tenantScope`.

---

## 2. INDEX READINESS & MIGRATION SAFETY

1. **Test-Only Deterministic Readiness:**
   - Test harnesses must call `await connection.model('AuditLog').init()` in `beforeAll` and assert the exact V1/V2 index presence via `collection.indexes()` before releasing any concurrency barrier.
2. **Production Migration (No `syncIndexes()` or `autoIndex`):**
   - Production V2 index creation must be executed via an explicit, controlled migration script (`createIndex(..., { background: true })`).
   - Application startup must verify the exact expected V2 index exists (key pattern, `unique: true`, `partialFilterExpression`); if absent or malformed, fail closed on startup.
