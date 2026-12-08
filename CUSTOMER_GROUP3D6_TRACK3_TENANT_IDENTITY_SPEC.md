# CUSTOMER GROUP 3D-6 — TRACK 3
# CANONICAL TENANT-SCOPED IDEMPOTENCY IDENTITY SPECIFICATION

**Project:** Multi-Vendor E-Commerce Marketplace  
**Backend:** `first-app` — NestJS 11 / Node.js 24 / MongoDB 9 / Mongoose 9 / Redis 7  
**Baseline Git Checkpoint:** `7697a83c762d5635d55bd5e86c1920057f6f6f56`  
**Execution Mode:** STRICT READ-ONLY — DESIGN CORRECTION ONLY

---

## 1. CHALLENGE TO INITIAL DESIGN LOCK

The initial Track 3 Design Lock proposed:
```typescript
const idempotencyNamespace =
  dto.idempotencyNamespace || (dto.idempotencyKey ? `${tenantPrefix}:AUDIT` : undefined);
```
**Security Flaw:** Because `dto.idempotencyNamespace` is evaluated *before* `tenantPrefix`, any caller or client-influenced DTO that supplies `idempotencyNamespace` (e.g., `'AUDIT_DEFAULT'` or another tenant's prefix) **bypasses the server-controlled tenant boundary**.

**Corrected Invariant:** The tenant boundary **must be server-controlled**. A client-supplied namespace may only serve as a *sub-namespace* inside the server-enforced tenant prefix.

---

## 2. CANONICAL IDENTITY SPECIFICATION

| Field | Source / Authority | Canonical Rule |
| :--- | :--- | :--- |
| `tenantScope` | Server-derived | `'SELLING_ENTITY'` if trusted `sellingEntityId` is present; otherwise `'GLOBAL'`. |
| `sellingEntityId` | Verified JWT / `req.user` | `Types.ObjectId` or `null`. Never trusted from request body. |
| `idempotencyNamespace` | Server-enforced | `TENANT:<sellingEntityIdHex>:<subNs>` or `GLOBAL:<subNs>`, where `<subNs>` defaults to `'AUDIT'`. |
| `idempotencyKey` | Client/Caller | Trimmed non-empty string when present. |
| `action` | Server/Route | `AuditActionEnum` value. |
| `targetEntity` | Server/Route | Target model/entity name. |
| `targetId` | Server/Route | Stringified target ID or `'N/A'`. |
| `actorId` | Verified JWT / `req.user` | `Types.ObjectId` or `null` (for `ANONYMOUS`). |
| `payloadFingerprint` | Server-computed | `SHA-256(canonicalizeJson(sanitizedNewState \|\| sanitizedPreviousState))`. |

---

## 3. EDGE-CASE ANALYSIS

1. **Same Key Across Two Tenants:**
   - Tenant A (`SE_A`) -> `TENANT:<SE_A>:AUDIT`
   - Tenant B (`SE_B`) -> `TENANT:<SE_B>:AUDIT`
   - **Result:** Completely isolated; both succeed independently.
2. **Same Key Across Two Actors in One Tenant:**
   - Both map to `TENANT:<SE_A>:AUDIT`.
   - **Current Code:** Second actor receives `ConflictException` (409) because `existingActorId !== incomingActorId`.
   - **Unresolved Business Decision:** Confirm whether 409 Conflict is desired or if `actorId` should be included in the unique index.
3. **Same Key Across Global and Tenant Operations:**
   - Global -> `GLOBAL:AUDIT`; Tenant -> `TENANT:<SE_A>:AUDIT`. Isolated.
4. **Null `sellingEntityId`:**
   - Resolves to `tenantScope = 'GLOBAL'` and prefix `GLOBAL:`.
5. **Missing Namespace:**
   - Defaults `<subNs>` to `'AUDIT'`, producing `TENANT:<SE_A>:AUDIT` or `GLOBAL:AUDIT`.
6. **Client-Supplied Namespace:**
   - Sanitized and appended as `<subNs>` *after* the server-controlled `TENANT:<id>:` or `GLOBAL:` prefix. Cannot escape tenant scope.
7. **Legacy Records Using `AUDIT_DEFAULT`:**
   - Existing records in `auditlogs` with `idempotencyNamespace: 'AUDIT_DEFAULT'` will not collide with new `TENANT:...` or `GLOBAL:...` namespaces.
8. **Backward Compatibility & Migration Strategy:**
   - **Option A (Zero-Downtime Grandfathering):** Leave legacy `AUDIT_DEFAULT` records as-is; new writes use `TENANT:` / `GLOBAL:` prefixes.
   - **Option B (Offline Migration):** Backfill `idempotencyNamespace` on legacy records (requires temporary bypass of immutability hooks).

---

## 4. PROPOSED UNIQUE INDEX

```typescript
AuditLogSchema.index(
  {
    idempotencyNamespace: 1,
    idempotencyKey: 1,
    action: 1,
    targetEntity: 1,
    targetId: 1,
  },
  {
    unique: true,
    partialFilterExpression: { idempotencyKey: { $type: 'string' } },
  },
);
```
Because `idempotencyNamespace` is **always** server-prefixed with `TENANT:<sellingEntityId>` or `GLOBAL`, this exact index enforces strict tenant isolation without requiring an index rebuild if `idempotencyNamespace` is server-enforced.
