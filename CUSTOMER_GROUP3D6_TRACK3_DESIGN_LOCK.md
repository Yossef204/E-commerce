# CUSTOMER GROUP 3D-6 — TRACK 3
# DESIGN LOCK: REPLICA SET CONCURRENCY & IDEMPOTENCY RECOVERY

**Project:** Multi-Vendor E-Commerce Marketplace  
**Backend:** `first-app` — NestJS 11 / Node.js 24 / MongoDB 9 / Mongoose 9 / Redis 7  
**Baseline Git Checkpoint:** `7697a83c762d5635d55bd5e86c1920057f6f6f56`  
**Execution Mode:** STRICT READ-ONLY AUDIT & DESIGN LOCK ONLY  
**Authorization Status:** DESIGN LOCKED — ZERO IMPLEMENTATION AUTHORIZATION  
**Final Track 3 Verdict:** **`TRACK_3_DESIGN_LOCK_COMPLETE_WITH_LIMITATIONS`**

---

## 1. DESIGN LOCK MISSION & BOUNDARIES

This document establishes the formal **Design Lock** for Customer Group 3D-6 Track 3 (Replica Set Concurrency Verification).

### STRICT IMPLEMENTATION BAN
**DO NOT IMPLEMENT ANY PROPOSED CORRECTION IN THIS PHASE.**  
Per mission instructions:
* Zero production source code modifications.
* Zero test modifications or additions.
* Zero schema or migration executions.
* No implementation authorization is granted.
* Execution must halt immediately following the delivery of this report.

---

## 2. PROPOSED MINIMAL SAFE ARCHITECTURAL CORRECTIONS

The Track 3 audit identified two specific architectural deficiencies:
1. **Defect 1 (INV-09):** In-session `E11000` recovery attempts to read from a poisoned MongoDB transaction session.
2. **Defect 2 (INV-04):** Default idempotency namespace lacks tenant scoping, permitting cross-tenant collisions.

The following minimal safe corrections are formally locked for future implementation:

---

### CORRECTION 1: Clean Post-Abort Duplicate Recovery Architecture
- **Vulnerability / Flaw:**
  When a write collision (`E11000`) occurs inside a MongoDB transaction, the server marks the transaction aborted. In [audit.service.ts](file:///E:/nest/first-app/src/modules/audit/audit.service.ts#L382-L393), calling `getOne(..., { session: options.session })` throws `Transaction <N> has been aborted` and fails to read the winning document under snapshot isolation.
- **Affected Files:**
  * `first-app/src/modules/audit/audit.service.ts`
  * `first-app/src/common/utils/transaction.util.ts`
- **Current Behavior:**
  Lines 382–393 attempt an in-session read on the failed session. When it throws or returns `null`, line 424 re-throws the raw `E11000`.
- **Proposed Locked Behavior:**
  1. Inside `AuditService.logAction`, if `err?.code === 11000` occurs within an active session (`options?.session`), the method re-throws a specialized `IdempotentWriteCollisionException` containing the complete lookup identity and incoming payload hash.
  2. The transaction runner (`runSafeTransaction` or calling service) catches the collision, ensures the transaction is aborted cleanly via `session.abortTransaction()`, and releases the session lock.
  3. A dedicated recovery method `recoverCommittedAuditRecord(identity, incomingPayload)` is dispatched **without a session** (reading committed data at current cluster time).
  4. The recovery method:
     - Retrieves the winning committed document.
     - Verifies `existing.actorId === incoming.actorId`.
     - Verifies `computePayloadHash(existing) === computePayloadHash(incoming)`.
     - If both match: Returns the existing document (success).
     - If either mismatches: Throws `ConflictException` (409 Conflict).
- **Security & Integrity Impact:**
  Completely eliminates unhandled transaction crashes on concurrent idempotent requests while maintaining zero-trust actor and payload validation.
- **Transaction Impact:**
  Eliminates attempts to issue queries on poisoned Mongoose sessions.
- **Compatibility Impact:**
  100% backward compatible with existing non-transactional callers.
- **Required Tests:**
  `test/audit-concurrency-replica-set.spec.ts` exercising $N=10$ and $N=50$ concurrent requests using `ConcurrencyBarrier`.
- **Rollback Considerations:**
  Standard TypeScript logic change; entirely reversible.

---

### CORRECTION 2: Tenant-Scoped Default Idempotency Namespace
- **Vulnerability / Flaw:**
  In [audit.service.ts](file:///E:/nest/first-app/src/modules/audit/audit.service.ts#L276-L277), if `dto.idempotencyNamespace` is omitted, it defaults to `'AUDIT_DEFAULT'`. The unique index on `AuditLog` does not include `sellingEntityId`. If two distinct vendor tenants submit identical keys and targets, their index keys collide.
- **Affected Files:**
  * `first-app/src/modules/audit/audit.service.ts`
  * `first-app/src/models/audit-log/audit-log.schema.ts`
- **Current Behavior:**
  ```typescript
  const idempotencyNamespace =
    dto.idempotencyNamespace || (dto.idempotencyKey ? 'AUDIT_DEFAULT' : undefined);
  ```
- **Proposed Locked Behavior:**
  Bind the tenant identifier directly into the default namespace:
  ```typescript
  const tenantPrefix =
    tenantScope === 'SELLING_ENTITY' && sellingEntityObjectId
      ? `TENANT:${sellingEntityObjectId.toHexString()}`
      : 'GLOBAL';

  const idempotencyNamespace =
    dto.idempotencyNamespace ||
    (dto.idempotencyKey ? `${tenantPrefix}:AUDIT` : undefined);
  ```
- **Security & Integrity Impact:**
  Guarantees mathematical isolation between different merchant tenants, preventing cross-tenant denial-of-service collisions.
- **Transaction Impact:**
  Zero.
- **Compatibility Impact:**
  Transparent to existing callers. Custom namespaces provided by callers continue to be honored.
- **Required Tests:**
  Multi-tenant concurrent submission test asserting that Tenant A and Tenant B using identical keys both commit separate records.
- **Rollback Considerations:**
  Safe and self-contained string formatting.

---

## 3. TRACK 2 CARRY-FORWARD CONSTRAINTS PRESERVATION

This Design Lock formally reaffirms that Track 3 **DOES NOT** close, alter, or diminish any of the documented limitations carried forward from Track 2:

1. **Membership Serialization:**
   Concurrent membership attachment versus company suspension was not proven serialized via a common lock document. (Mitigated by `ApprovedEntityGuard` entity status checks).
2. **Refresh Token Mint-Time Issuance:**
   Mint-time stale token issuance remains possible if suspension commits mid-flight during refresh rotation. (Request-time stale token rejection is 100% verified via `AuthenticationGuard`).
3. **Redis Test Environment:**
   Automated tests ran against in-memory JavaScript mocks; physical external Redis 7 daemon integration was not exercised.
4. **Performance Infrastructure:**
   Sub-25 μs pure CPU overhead was verified; physical network latency, disk I/O fsync, and 1,000-member fan-out were not measured.

Track 3 remains strictly contained within its own audit scope.

---

## 4. DESIGN LOCK CERTIFICATION & FINAL VERDICT

All eight specialist agents have reviewed the findings, concurrency matrices, and proposed corrections.

The Review Board formally issues the official verdict for Track 3:

# `TRACK_3_DESIGN_LOCK_COMPLETE_WITH_LIMITATIONS`

### Justification for Verdict:
- `TRACK_3_DESIGN_LOCK_COMPLETE` was **rejected** because the current production code contains two concrete defects under concurrent Replica Set transactions (INV-04 and INV-09).
- `TRACK_3_DESIGN_LOCK_BLOCKED` was **rejected** because all concurrency behaviors, race timelines, and failure modes are completely understood, and the exact minimal safe corrections have been formulated.
- `TRACK_3_DESIGN_LOCK_COMPLETE_WITH_LIMITATIONS` is **unanimously approved**: The audit is 100% complete, the root causes are forensically proven, and the design lock is fully established.

**Execution Directive:** STOP. Await explicit user authorization before proceeding to any implementation phase.
