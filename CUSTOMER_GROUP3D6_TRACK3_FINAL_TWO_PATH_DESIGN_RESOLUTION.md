# CUSTOMER GROUP 3D-6 — TRACK 3
# FINAL TWO-PATH DESIGN RESOLUTION

**Project:** Multi-Vendor E-Commerce Marketplace  
**Backend:** `first-app` — NestJS 11 / Node.js 24 / MongoDB 9 / Mongoose 9 / Redis 7  
**Baseline Git Checkpoint:** `7697a83c762d5635d55bd5e86c1920057f6f6f56`  
**Execution Mode:** STRICT READ-ONLY DESIGN AND SOURCE VERIFICATION  
**Final Verdict:** **`TWO_PATH_DESIGN_RESOLVED`**

---

## 1. EXACT SOURCE EVIDENCE

### Finding A — `SellingEntityService.updateStatus` (`first-app/src/modules/selling-entity/selling-entity.service.ts:862-897`)
- Executes inside `runSafeTransaction` with `options = { session }`.
- Constructs `auditLogData` manually (without `hmacSignature`, `keyVersion`, `signedAt`, or V2 `idempotencyNamespace`) and persists via:
  - `await this.auditLogRepo.create(auditLogData, options)` (L891), or
  - Fallback `await auditLogModel.create([auditLogData], options)` (L896).
- **Gap:** Bypasses `AuditService.logAction()`, leaving the record unsigned and outside V2 identity/idempotency enforcement.

### Finding B — `OrderService` (`first-app/src/modules/order/order.service.ts:1622, 1885, 2754`)
All three sites emit `'audit.log'` via `this.eventEmitter.emit('audit.log', new AuditLogEvent(...))` **after** `runSafeTransaction` has already committed, with no `session`, no `sellingEntityId`, and no `CROSS_TENANT` scope.

---

## 2. PER-EVENT CLASSIFICATION MATRIX (`OrderService`)

| Site | Business Operation & Target | Persisted Sellers | Tenant Scope | Criticality | Current Behavior | Required Future Behavior |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **L1622–1635** | COD order placed, awaiting OTP (`MainOrder`) | `sellerEntityIds` from `createdMainOrder` | `SELLING_ENTITY` (1) or `CROSS_TENANT` (>1) | **Critical Domain Audit** | `EventEmitter2` post-commit (non-durable, no tenant) | Same-session `AuditService.logAction(..., { session })` inside `runSafeTransaction` |
| **L1885–1900** | Order created & confirmed (`MainOrder`) | `sellerEntityIds` (already at L1881) | `SELLING_ENTITY` (1) or `CROSS_TENANT` (>1) | **Critical Domain Audit** | `EventEmitter2` post-commit (non-durable, no tenant) | Same-session `AuditService.logAction(..., { session })` inside `runSafeTransaction` |
| **L2754–2767** | COD order cancelled due to ineligible merchant (`MainOrder`) | `sellerEntityIds` from `mainOrder` | `SELLING_ENTITY` (1) or `CROSS_TENANT` (>1) | **Critical Domain Audit** | `EventEmitter2` post-commit (non-durable, no tenant) | Same-session `AuditService.logAction(..., { session })` inside `runSafeTransaction` |

---

## 3. RECOMMENDED TRANSACTION & CENTRAL ENFORCEMENT DESIGN

1. **Finding A (`SellingEntityService.updateStatus`):**
   - Inject `AuditService` into `SellingEntityService` and remove `auditLogRepo.create` and `auditLogModel.create` fallback.
   - Call `await this.auditService.logAction(dto, { session: options.session })` inside the existing `runSafeTransaction` callback.
   - If `logAction` throws, `runSafeTransaction` aborts the transaction so the `SellingEntity` status mutation cannot commit without the signed V2 audit record.
2. **Finding B (`OrderService`):**
   - Move all 3 `MainOrder` audit writes inside their respective `runSafeTransaction` callbacks using `await this.auditService.logAction(..., { session })`.
   - Derive `tenantScope` from the complete sorted, deduplicated `sellerEntityIds`: `SELLING_ENTITY` if length === 1, `CROSS_TENANT` if length > 1.
3. **Central Enforcement (`AuditService` & `AuditLogRepo`):**
   - `AuditService.logAction` must ignore caller-supplied `idempotencyNamespace` and derive `v2:<canonicalTenantKey>:<subNs>` centrally, enforcing `identityVersion: 2`.
   - Restrict `AuditLogRepo.create` (e.g., internal symbol/token or module-private export) so no production service outside `AuditService` can call `AuditLogRepo.create` directly.
4. **V1/V2 Coexistence & Failure Semantics:**
   - V1 historical records and V1 index remain untouched; `v2:<canonicalTenantKey>:<subNs>` satisfies both V1 and V2 unique indexes.
   - `E11000` aborts the losing transaction and recovers outside the aborted session.

---

## 4. IMPLEMENTATION TASKS (SEPARATED BY FILE — DO NOT EXECUTE NOW)

- `first-app/src/modules/audit/audit.service.ts`: Enforce server-derived `v2:<canonicalTenantKey>:<subNs>`, `identityVersion: 2`, and post-abort `E11000` recovery.
- `first-app/src/models/audit-log/audit-log.repository.ts`: Gate `create()` against direct external callers.
- `first-app/src/modules/selling-entity/selling-entity.service.ts`: Replace L890–897 direct `create` / `auditLogModel.create` with `this.auditService.logAction(..., { session: options.session })`.
- `first-app/src/modules/order/order.service.ts`: Replace L1622, L1885, L2754 `eventEmitter.emit('audit.log')` with in-transaction `this.auditService.logAction(..., { session })`.

---

## 5. PRESERVATION & FINAL VERDICT

- **Git HEAD:** `7697a83c762d5635d55bd5e86c1920057f6f6f56` (unchanged).
- **Modified:** `135`, **Deleted:** `1` (`first-app/src/modules/product/tests/product.service.spec.ts`), **Untracked:** `163` + `1` new report = `164`.
- **Final Verdict:** **`TWO_PATH_DESIGN_RESOLVED`**
