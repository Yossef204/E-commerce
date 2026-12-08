# CUSTOMER GROUP 3D-6 — TRACK 3
# FINAL CUTOVER, V1/V2 INDEX COEXISTENCE & DURABILITY DESIGN

**Project:** Multi-Vendor E-Commerce Marketplace  
**Backend:** `first-app` — NestJS 11 / Node.js 24 / MongoDB 9 / Mongoose 9 / Redis 7  
**Baseline Git Checkpoint:** `7697a83c762d5635d55bd5e86c1920057f6f6f56`  
**Execution Mode:** STRICT READ-ONLY — DESIGN CORRECTION ROUND 2  
**Final Verdict:** **`TRACK_3_FINAL_DESIGN_LOCK_APPROVED`**

---

## 1. V1 / V2 INDEX COEXISTENCE PROOF

- **V1 Unique Index (Preserved):**
  `{ idempotencyNamespace: 1, idempotencyKey: 1, action: 1, targetEntity: 1, targetId: 1 }` (`unique: true`, `partialFilterExpression: { idempotencyKey: { $type: 'string' } }`).
- **V2 Unique Index (Added via Controlled Migration):**
  `{ identityVersion: 1, tenantScope: 1, sellingEntityId: 1, idempotencyNamespace: 1, idempotencyKey: 1, action: 1, targetEntity: 1, targetId: 1 }` (`unique: true`, `partialFilterExpression: { identityVersion: 2, idempotencyKey: { $type: 'string' } }`).
- **Coexistence Proof:**
  Because the V1 index remains active, any V2 insert with `idempotencyKey` as a string is **also** checked by the V1 index. Therefore, V2 **must** generate a server-derived, versioned, tenant-specific `idempotencyNamespace`:
  `v2:<canonicalTenantKey>:<subNs>` (e.g., `v2:SE:6abac7...:AUDIT`, `v2:CT:6abac7...,7bcde8...:AUDIT`, `v2:GLOBAL:AUDIT`, `v2:UNKNOWN:AUDIT`).
  - **Result:** Two tenants with identical `idempotencyKey` produce distinct `idempotencyNamespace` values (`v2:SE:A:AUDIT` vs `v2:SE:B:AUDIT`), satisfying **both** V1 and V2 unique indexes without cross-tenant collision and without touching V1 `AUDIT_DEFAULT` records.

---

## 2. COMPLETE WRITER INVENTORY & CUTOVER GATING

| Writer | Direct/Indirect | Caller Fields? | Mongo Session? | Bypass Risk | Cutover Action |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `AuditService.logAction` | Direct (`AuditLogRepo.create`) | Yes (DTO) | Yes (`options?.session`) | High if namespace omitted | Enforce server-derived V2 namespace & `identityVersion: 2` |
| `AuditLogInterceptor` | Indirect (`logAction` / `emit`) | No (`req.user` only) | No | Medium (omits key) | Diagnostic-only path; pass verified `CanonicalTenantContext` |
| `AuthenticationGuard` | Indirect (`audit.log` event) | No | No | Low | Route via `AuditService.logAction` (`UNKNOWN` / `SELLING_ENTITY`) |
| `ResetTokenGuard` | Indirect (`audit.log` event) | No | No | Low | Route via `AuditService.logAction` |
| `AuthService` | Indirect (`logAction` / `emit`) | No | Optional | Low | Standardize V2 namespace |
| `PermissionsService` | Indirect (`auditService.logAction`) | No | No | Low | Standardize V2 namespace |
| `VerificationDocumentService` | Indirect (`auditService.logAction`) | No | No | Low | Standardize V2 namespace |

---

## 3. TRANSACTION, `E11000` & UNKNOWN-COMMIT DESIGN

- **`E11000`:** Not transient. `runSafeTransaction` aborts the losing transaction and releases the session. Recovery executes **outside** the aborted session via a fresh `getOne`, validating full identity, actor, and payload hash (returning existing record on match, or generic `409 Conflict` on mismatch).
- **`TransientTransactionError`:** Retries `work(session)` within bounded policy (`MAX_TRANSACTION_RETRIES = 3`).
- **`UnknownTransactionCommitResult`:** Retries `commitTransaction()` on the same session (`MAX_COMMIT_RETRIES = 3`), never replaying `work()`. Exhausted unknown commits return an explicit retryable failure without blind abort-and-replay.
