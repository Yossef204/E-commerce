# CUSTOMER GROUP 3D-6 — TRACK 3
# FINAL CANONICAL CONTEXT & IDEMPOTENCY CONTRACT

**Project:** Multi-Vendor E-Commerce Marketplace  
**Backend:** `first-app` — NestJS 11 / Node.js 24 / MongoDB 9 / Mongoose 9 / Redis 7  
**Baseline Git Checkpoint:** `7697a83c762d5635d55bd5e86c1920057f6f6f56`  
**Execution Mode:** STRICT READ-ONLY DESIGN VERIFICATION  
**Final Verdict:** **`CANONICAL_CONTEXT_CONTRACT_CLOSED`**

---

## 1. TRUSTED `CanonicalTenantContext` SOURCE & API CONTRACT

### 1.1. Persisted Sources by Writer
- **`SellingEntityService.updateStatus` (`selling-entity.service.ts:862-897`):**
  Derives `CanonicalTenantContext` directly from the persisted `entity._id` (`SellingEntity` document) loaded inside `runSafeTransaction`.
- **`OrderService` (L1622 COD placement, L1885 order creation/confirmation, L2754 COD cancellation):**
  Derives `CanonicalTenantContext` from the persisted `MainOrder` / `EntityOrder` seller membership (`sellerEntityIds`) inside the same MongoDB transaction:
  1. Normalize each seller ID to 24-char lowercase hex (`Types.ObjectId.isValid`).
  2. Deduplicate and sort lexicographically (`Array.from(new Set(hexIds)).sort()`).
  3. Validate all IDs are valid persisted `SellingEntity` references.
  4. `length === 1` -> `SELLING_ENTITY`; `length >= 2` -> `CROSS_TENANT`.
  5. `length === 0` or invalid/incomplete seller IDs -> **never** promote to `GLOBAL`; reject the critical audit & abort the business transaction (`InternalServerErrorException` / `BadRequestException`).

### 1.2. Proposed Service / API Contract
```typescript
export type CanonicalTenantContext =
  | { scope: 'GLOBAL'; sellingEntityId: null; canonicalKey: 'GLOBAL' }
  | { scope: 'SELLING_ENTITY'; sellingEntityId: Types.ObjectId; canonicalKey: `SE:${string}` }
  | { scope: 'CROSS_TENANT'; sellingEntityIds: Types.ObjectId[]; canonicalKey: `CT:${string}` }
  | { scope: 'UNKNOWN'; sellingEntityId: null; canonicalKey: 'UNKNOWN' };

// AuditService.logAction signature:
public async logAction(
  dto: CreateAuditLogDto,
  options: {
    session?: ClientSession;
    tenantContext: CanonicalTenantContext; // Required server-derived context
    subNamespace?: string;                 // Optional server-only sub-namespace
  },
): Promise<TAuditLog>
```
Request DTOs, JWT tenant claims, caller-provided `idempotencyNamespace`, and event payloads are **never** authoritative for `tenantContext`.

---

## 2. COMPLETE `E11000` RECOVERY CONTRACT

1. **Detect `E11000`:** `AuditLogRepo.create` surfaces `MongoServerError` (`code: 11000`) to `AuditService.logAction`.
2. **Abort & Release:** `runSafeTransaction` aborts the poisoned transaction (`await session.abortTransaction()`) and releases the session (`session.endSession()`).
3. **Fresh Post-Abort Read:** Recovery executes **outside** the aborted session via `auditLogRepo.getOne(v2Identity)` (no `session` option).
4. **Match Complete V2 Identity:** `{ identityVersion: 2, tenantScope, sellingEntityId, idempotencyNamespace, idempotencyKey, action, targetEntity, targetId }`.
5. **Validate Ownership:** Compare `existing.actorId` and `computePayloadHash(existing)` against incoming actor and payload.
6. **Outcomes:**
   - **Match:** Return `existing` record.
   - **Mismatch (different actor or payload):** Throw generic `ConflictException` (`409 Conflict`) without disclosing the other actor's record.
7. **No Blind Replay:** `E11000` is never retried as a `TransientTransactionError`, and `UnknownTransactionCommitResult` only retries `commitTransaction()` on the same session.

---

## 3. `AuditLogRepo.create` ENFORCEMENT

To prevent production code outside `AuditService` from calling `AuditLogRepo.create()` directly:
- **Runtime Capability Token:** Define a module-private `AUDIT_WRITE_CAPABILITY = Symbol('AUDIT_WRITE_CAPABILITY')` exported only to `AuditService` (or via an internal `@Injectable()` token), and require `options._auditCapability === AUDIT_WRITE_CAPABILITY` inside `AuditLogRepo.create()`.
- **Fail-Closed:** Any direct call without the runtime Symbol throws `ForbiddenException('Direct AuditLogRepo.create is prohibited; use AuditService.logAction.')`.
- **Test Fixtures:** Integration/E2E tests construct fixtures via `AuditService.logAction()` or by seeding `connection.collection('auditlogs').insertOne(...)` directly in the isolated test harness, without creating a production bypass.

---

## 4. ORDER EVENT COMPLETENESS MATRIX

| Operation (`order.service.ts`) | Persisted Seller Source | Available in Tx? | Zero/Invalid Sellers Behavior | Same Mongo Session? | Audit Failure Behavior |
| :--- | :--- | :---: | :--- | :---: | :--- |
| **COD Order Placement (L1622)** | `createdMainOrder` / `EntityOrder` seller IDs | **Yes** | Reject & abort tx | **Yes** | Aborts `MainOrder` tx |
| **Order Creation/Confirmation (L1885)** | `sellerEntityIds` (persisted `EntityOrder`s) | **Yes** | Reject & abort tx | **Yes** | Aborts `MainOrder` tx |
| **COD Cancellation (L2754)** | `mainOrder` / `EntityOrder` seller IDs | **Yes** | Reject & abort tx | **Yes** | Aborts cancellation tx |

No `EventEmitter2` critical audit write remains as the sole persistence mechanism.

---

## 5. PRESERVATION & FINAL VERDICT

- **Git HEAD:** `7697a83c762d5635d55bd5e86c1920057f6f6f56` (unchanged).
- **Modified:** `136`, **Deleted:** `1` (`first-app/src/modules/product/tests/product.service.spec.ts`), **Untracked:** `165` + `1` new report = `166`.
- **Final Verdict:** **`CANONICAL_CONTEXT_CONTRACT_CLOSED`**
