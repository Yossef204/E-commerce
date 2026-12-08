# CUSTOMER GROUP 3D-6 — TRACK 3
# FORMAL INVARIANT VERIFICATION MATRIX (INV-01 TO INV-12)

**Project:** Multi-Vendor E-Commerce Marketplace  
**Backend:** `first-app` — NestJS 11 / Node.js 24 / MongoDB 9 / Mongoose 9 / Redis 7  
**Baseline Git Checkpoint:** `7697a83c762d5635d55bd5e86c1920057f6f6f56`  
**Execution Mode:** STRICT READ-ONLY AUDIT  
**Audit Status:** AUDIT COMPLETE — DESIGN LOCK PHASE

---

## 1. INVARIANT EVALUATION SUMMARY

This document provides a systematic, evidence-grounded classification of all 12 required invariants governing MongoDB Replica Set concurrency, idempotency deduplication, cryptographic integrity, and failure recovery.

```
========================================================================================
INVARIANT CLASSIFICATION SUMMARY (TOTAL: 12)
========================================================================================
[====================]                    PROVEN (6) [50%]
[==============       ]                   PARTIALLY_PROVEN (4) [33.3%]
[=======              ]                   FAILED (2) [16.7%]
========================================================================================
```

---

## 2. COMPREHENSIVE INVARIANT MATRIX

| Invariant ID | Formal Invariant Statement | Implementation Reference | Evidence Quality | Concurrency / Failure Analysis | Final Classification |
| :---: | :--- | :--- | :--- | :--- | :---: |
| **INV-01** | One committed record per complete idempotency identity | [audit-log.schema.ts](file:///E:/nest/first-app/src/models/audit-log/audit-log.schema.ts#L73-L85) | **Strong** | Storage engine guarantees exactly 1 write on unique compound index `{ idempotencyNamespace, idempotencyKey, action, targetEntity, targetId }`. | **`PROVEN`** |
| **INV-02** | Same identity + same payload returns deterministic logical result | [audit.service.ts](file:///E:/nest/first-app/src/modules/audit/audit.service.ts#L288-L334) | **Moderate** | Preflight returns existing record for sequential calls. For concurrent transactions, losing transaction aborts on poisoned session instead of recovering record. | **`PARTIALLY_PROVEN`** |
| **INV-03** | Same identity + different payload is rejected | [audit.service.ts](file:///E:/nest/first-app/src/modules/audit/audit.service.ts#L323-L330) | **Strong** | `computePayloadHash` compares incoming payload vs existing. Mismatches throw `ConflictException` (409 Conflict). | **`PROVEN`** |
| **INV-04** | Different tenant namespaces cannot collide | [audit.service.ts](file:///E:/nest/first-app/src/modules/audit/audit.service.ts#L276-L277) | **Limited** | Default namespace `'AUDIT_DEFAULT'` lacks `sellingEntityId`. The unique index does not include tenant fields. Collisions occur across distinct tenants. | **`FAILED`** |
| **INV-05** | Actor attribution cannot be spoofed | [audit.service.ts](file:///E:/nest/first-app/src/modules/audit/audit.service.ts#L314-L321) | **Strong** | Verified user identity from JWT is bound to record. Preflight and catch blocks reject mismatched actor IDs with `ConflictException`. | **`PROVEN`** |
| **INV-06** | HMAC verification remains valid after transaction retries | [audit.service.ts](file:///E:/nest/first-app/src/modules/audit/audit.service.ts#L156-L207) | **Strong** | Signable envelope excludes `signedAt`. RFC 8785 canonicalization ensures identical signature generation across transaction retries. | **`PROVEN`** |
| **INV-07** | Aborted transactions leave no committed partial audit record | [transaction.util.ts](file:///E:/nest/first-app/src/common/utils/transaction.util.ts#L414-L432) | **Strong** | WiredTiger WAL and MVCC rollback ensure all uncommitted writes of an aborted transaction are discarded. | **`PROVEN`** |
| **INV-08** | Unknown commit results do not cause duplicate logical records | [transaction.util.ts](file:///E:/nest/first-app/src/common/utils/transaction.util.ts#L386-L412) | **Strong** | `runSafeTransaction` catches `UnknownTransactionCommitResult` and retries `commitTransaction()` up to 3 times without re-running work. | **`PROVEN`** |
| **INV-09** | Duplicate-key recovery never relies on an aborted transaction | [audit.service.ts](file:///E:/nest/first-app/src/modules/audit/audit.service.ts#L382-L393) | **Critical** | Line 392 calls `getOne(..., { session: options.session })` on the session that just suffered `E11000`. The server rejects commands on aborted sessions. | **`FAILED`** |
| **INV-10** | Index enforcement exists in the actual test environment | [isolated-test-harness.ts](file:///E:/nest/first-app/test/isolated-test-harness.ts#L180-L217) | **Moderate** | Schema declares index, but test harness does not explicitly await `auditLogModel.init()`, creating a race condition against index creation. | **`PARTIALLY_PROVEN`** |
| **INV-11** | Session propagation is complete | [audit-log.interceptor.ts](file:///E:/nest/first-app/src/common/interceptors/audit-log.interceptor.ts#L115) | **Moderate** | Supported when `options.session` is passed manually, but HTTP `AuditLogInterceptor` calls `logAction` without passing session. | **`PARTIALLY_PROVEN`** |
| **INV-12** | Concurrent bursts have deterministic outcomes | [audit.service.ts](file:///E:/nest/first-app/src/modules/audit/audit.service.ts#L368-L425) | **Moderate** | In non-transactional bursts, 1 wins and 49 recover. In transactional bursts on Replica Set, 1 commits and 49 abort with unhandled errors. | **`PARTIALLY_PROVEN`** |

---

## 3. DEEP TECHNICAL DIVE ON FAILED & PARTIALLY PROVEN INVARIANTS

### INV-04: Cross-Tenant Namespace Collision (Status: FAILED)
- **Root Cause Analysis:**
  [audit-log.schema.ts](file:///E:/nest/first-app/src/models/audit-log/audit-log.schema.ts#L73-L85) indexes:
  `{ idempotencyNamespace: 1, idempotencyKey: 1, action: 1, targetEntity: 1, targetId: 1 }`
  In [audit.service.ts](file:///E:/nest/first-app/src/modules/audit/audit.service.ts#L276-L277):
  ```typescript
  const idempotencyNamespace =
    dto.idempotencyNamespace || (dto.idempotencyKey ? 'AUDIT_DEFAULT' : undefined);
  ```
  Neither the index nor the fallback namespace incorporates `sellingEntityId`.
- **Adversarial Failure:**
  If Tenant 1 and Tenant 2 use the same key (`"ORD-001"`) on their respective orders (`targetEntity: "Order"`, `targetId: "001"`), the unique index collides. Tenant 2's request is aborted and rejected with `ConflictException` ('different actor').
- **Remediation Specification:**
  Namespace fallback must explicitly prefix the tenant identifier:
  `const idempotencyNamespace = dto.idempotencyNamespace || (dto.idempotencyKey ? `${tenantScope}:${sellingEntityObjectId?.toHexString() || 'GLOBAL'}:AUDIT` : undefined);`

---

### INV-09: Duplicate-Key Recovery Reliance on Aborted Session (Status: FAILED)
- **Root Cause Analysis:**
  Lines 382–393 of [audit.service.ts](file:///E:/nest/first-app/src/modules/audit/audit.service.ts#L382-L393):
  ```typescript
  if (err?.code === 11000 && dto.idempotencyKey) {
    const existing = options?.session
      ? await this.auditLogRepo.getOne(..., { session: options.session })
      : await this.auditLogRepo.getOne({ ... });
  ```
- **Adversarial Failure:**
  In MongoDB Replica Set transactions, `E11000` is a write error that poisons the transaction. MongoDB marks the session aborted. Executing `getOne` with `{ session: options.session }` throws `Transaction <N> has been aborted`.
  Furthermore, under snapshot isolation, Session B's snapshot cannot see Session A's commit.
- **Remediation Specification:**
  Duplicate key recovery must not be attempted inside the poisoned transaction. The transaction must abort, and recovery must execute in a clean read context outside the transaction.

---

### INV-10: Test Environment Index Readiness (Status: PARTIALLY_PROVEN)
- **Root Cause Analysis:**
  Unit tests in `audit-batch1-integrity.spec.ts` used Jest mocks (`mockRepo.create.mockRejectedValueOnce(mongoDuplicateError)`). E2E tests in `test/` did not explicitly await `await auditLogModel.init()`.
- **Remediation Specification:**
  The test harness must explicitly call `await connection.model('AuditLog').init()` and assert index existence prior to executing concurrency assertions.

---

### INV-11: Interceptor Session Propagation (Status: PARTIALLY_PROVEN)
- **Root Cause Analysis:**
  `AuditLogInterceptor` at lines 115 and 182 calls `await this.auditService.logAction(auditPayload)`. No database session is passed. Audit logging for HTTP requests executes in standalone non-transactional mode outside any business transaction.
- **Architectural Boundary:**
  In NestJS HTTP pipelines, interceptors execute around controller handlers. Propagating a request-scoped transaction across interceptor, controller, and repository requires an explicit AsyncLocalStorage transaction context. This is documented as an architectural boundary.

---

## 4. CONCLUSION

The 12 invariants are formally accounted for. The two failed invariants (INV-04 and INV-09) represent exact, fixable architectural defects that are addressed in the Track 3 Design Lock.
