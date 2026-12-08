# CUSTOMER GROUP 3D-6 — TRACK 3
# FINAL OWNER DECISIONS & CANONICAL TENANT MODEL

**Project:** Multi-Vendor E-Commerce Marketplace  
**Backend:** `first-app` — NestJS 11 / Node.js 24 / MongoDB 9 / Mongoose 9 / Redis 7  
**Baseline Git Checkpoint:** `7697a83c762d5635d55bd5e86c1920057f6f6f56`  
**Execution Mode:** STRICT READ-ONLY — DESIGN CORRECTION ROUND 2  
**Final Verdict:** **`TRACK_3_FINAL_DESIGN_LOCK_APPROVED`**

---

## 1. AUTHORITATIVE OWNER DECISIONS APPLIED

1. **Decision 1 — Same Tenant, Different Actor:**
   - Returns **`409 Conflict`** with a generic message (no disclosure of the other actor's record or payload).
   - Idempotency remains tenant-scoped, not actor-scoped.
   - Validates actor identity, actor type, action, target entity/ID, canonical payload fingerprint, and tenant context.
2. **Decision 2 — Cross-Seller `MainOrder` and `Payment`:**
   - Single aggregate audit record with `tenantScope = 'CROSS_TENANT'` when spanning multiple `SellingEntity` IDs.
   - Never converted to `GLOBAL` or assigned to an arbitrary seller.
   - Derives the complete sorted set of persisted `SellingEntity` IDs; if only 1 seller, uses `SELLING_ENTITY`.
   - Preserves customer/provider as actor; introduces **no** new seller audit-read permissions.
3. **Decision 3 — Legacy V1 Records:**
   - Grandfathered in place; never rewritten, deleted, or re-signed.
   - V1 unique index preserved until a separately verified retirement migration.
4. **Decision 4 — HTTP Audit and Domain Audit:**
   - **Authoritative Domain Audit:** Critical domain mutations (financial, order, payment, refund, payout, seller-status, permission) must persist in the same MongoDB transaction or a durable transactional outbox. `EventEmitter2` alone is **not** durable delivery.
   - **HTTP Diagnostic Audit (`AuditLogInterceptor`):** Diagnostic request-level evidence written independently; failure does not roll back committed business mutations and is never claimed as guaranteed durable delivery.
5. **Decision 5 — `GLOBAL` Authorization:**
   - Missing `sellingEntityId` never establishes `GLOBAL`.
   - Requires persisted valid user identity (`ADMIN` / `PLATFORM_SUPER_ADMIN` or trusted internal server context). Respects existing role model (`ADMIN`, `COMPANY_ADMIN`, `SELLER`, `CUSTOMER`).
6. **Decision 6 — `UNKNOWN` Tenant:**
   - Distinct scope for genuinely anonymous/unresolvable diagnostic events. Never promoted to `GLOBAL` or inferred as a seller tenant. Isolated from `GLOBAL`, `SELLING_ENTITY`, and `CROSS_TENANT` idempotency identities.

---

## 2. CANONICAL SERVER-DERIVED TENANT MODEL

```typescript
type CanonicalTenantContext =
  | { scope: 'GLOBAL'; sellingEntityId: null; canonicalKey: 'GLOBAL' }
  | { scope: 'SELLING_ENTITY'; sellingEntityId: Types.ObjectId; canonicalKey: `SE:${string}` }
  | { scope: 'CROSS_TENANT'; sellingEntityIds: Types.ObjectId[]; canonicalKey: `CT:${string}` } // sorted hex IDs
  | { scope: 'UNKNOWN'; sellingEntityId: null; canonicalKey: 'UNKNOWN' };
```
Untrusted HTTP DTOs, bodies, query params, and client-supplied namespaces are **never** authoritative.
