# CUSTOMER GROUP 3D-6 — TRACK 3
# FINAL DESIGN CORRECTION & SECURITY LOCK CHALLENGE

**Project:** Multi-Vendor E-Commerce Marketplace  
**Backend:** `first-app` — NestJS 11 / Node.js 24 / MongoDB 9 / Mongoose 9 / Redis 7  
**Baseline Git Checkpoint:** `7697a83c762d5635d55bd5e86c1920057f6f6f56`  
**Execution Mode:** STRICT READ-ONLY — DESIGN CORRECTION ONLY  
**Date:** December 3, 2026  
**Final Verdict:** **`TRACK_3_DESIGN_LOCK_APPROVED_WITH_EXPLICIT_DECISIONS_PENDING`**

---

## 1. EXECUTIVE SUMMARY

This document consolidates the independent security and concurrency challenge against the initial Track 3 Design Lock. While the initial Design Lock correctly identified the two failed invariants (`INV-04` and `INV-09`) and two partially proven invariants (`INV-10` and `INV-11`), this challenge uncovered a critical flaw in the initial `INV-04` proposal (`dto.idempotencyNamespace || tenantPrefix`), refined the ownership boundaries for `E11000` post-abort recovery, evaluated HTTP audit consistency alternatives, and established deterministic index readiness and adversarial test specifications.

---

## 2. SUMMARY OF DESIGN CORRECTIONS

### 2.1. Challenge A: Server-Controlled Tenant-Scoped Identity
- **Flaw in Initial Design Lock:** Allowing `dto.idempotencyNamespace || tenantPrefix` permitted a client or caller-supplied `dto.idempotencyNamespace` to override or bypass the server-controlled tenant boundary.
- **Corrected Design:** The server must **always** derive and prepend the authoritative tenant prefix (`TENANT:<sellingEntityId>` or `GLOBAL`) from the verified authentication context (`req.user.sellingEntityId` / `tenantScope`), never trusting a raw client-supplied namespace to escape tenant isolation.
- **Full Specification:** See [CUSTOMER_GROUP3D6_TRACK3_TENANT_IDENTITY_SPEC.md](file:///E:/nest/CUSTOMER_GROUP3D6_TRACK3_TENANT_IDENTITY_SPEC.md).

### 2.2. Challenge B: `E11000` Post-Abort Recovery Ownership
- **Corrected Design:**
  1. `AuditLogRepo.create` / MongoDB driver receives `E11000`.
  2. `runSafeTransaction` (or the transaction owner) aborts the poisoned transaction cleanly and releases the session.
  3. Recovery **never** queries through the aborted `options.session`.
  4. A clean post-abort read executes outside any transaction session, verifies the complete idempotency identity, compares `actorId` and `computePayloadHash`, and either returns the existing record or throws `ConflictException` (409).
- **Full Specification:** See [CUSTOMER_GROUP3D6_TRACK3_POST_ABORT_RECOVERY_SPEC.md](file:///E:/nest/CUSTOMER_GROUP3D6_TRACK3_POST_ABORT_RECOVERY_SPEC.md).

### 2.3. Challenge C: HTTP Audit Session Semantics
- **Evaluated Alternatives:**
  - **Alternative A:** Transactional Audit Participation (atomic with business operation via `AsyncLocalStorage` session).
  - **Alternative B:** Independent Durable Audit Delivery (decoupled from business transaction, preserving failure/4xx/5xx auditability).
- **Decision:** **Alternative B (Independent Durable Audit Delivery)** is selected for `AuditLogInterceptor` because `AuditLogInterceptor` explicitly records failed HTTP requests (`catchError` -> `FAILED` audit records) which would be rolled back if tied to the business transaction, whereas explicit service-level `logAction(..., { session })` calls remain available for atomic business-audit coupling.
- **Full Specification:** See [CUSTOMER_GROUP3D6_TRACK3_HTTP_AUDIT_CONSISTENCY_DECISION.md](file:///E:/nest/CUSTOMER_GROUP3D6_TRACK3_HTTP_AUDIT_CONSISTENCY_DECISION.md).

### 2.4. Challenge D: Deterministic Index Initialization
- **Corrected Design:** Test harnesses must explicitly await `await auditLogModel.init()` and assert the presence of the exact compound unique partial index on `auditlogs` before any concurrency barrier is released.
- **Full Specification:** See [CUSTOMER_GROUP3D6_TRACK3_INDEX_READINESS_SPEC.md](file:///E:/nest/CUSTOMER_GROUP3D6_TRACK3_INDEX_READINESS_SPEC.md).

### 2.5. Challenge E: Adversarial Replica Set Test Matrix
- **Corrected Design:** 12 concrete, barrier-synchronized Replica Set tests covering 2, 10, and 50 concurrent requests, payload conflicts, tenant isolation, actor conflicts, `E11000` post-abort recovery, `UnknownTransactionCommitResult`, `TransientTransactionError`, and process failures.
- **Full Specification:** See [CUSTOMER_GROUP3D6_TRACK3_ADVERSARIAL_TEST_MATRIX.md](file:///E:/nest/CUSTOMER_GROUP3D6_TRACK3_ADVERSARIAL_TEST_MATRIX.md).

---

## 3. EXPLICIT UNRESOLVED BUSINESS DECISIONS

Before implementation authorization is granted, the following business decisions must be explicitly confirmed:

1. **Actor-Scoping Policy for Same-Tenant, Different-Actor Keys:**
   - Currently, `AuditService.logAction` throws `ConflictException` if `existingActorId !== incomingActorId` within the same namespace/key.
   - **Decision Required:** Should different actors within the same `sellingEntityId` be prohibited from sharing an `idempotencyKey` (current 409 behavior), or should `actorId` be part of the unique index so each actor has an independent keyspace?
2. **Legacy `AUDIT_DEFAULT` Records:**
   - **Decision Required:** Should existing records with `idempotencyNamespace: 'AUDIT_DEFAULT'` be left untouched (grandfathered) or migrated to `TENANT:<id>:AUDIT` / `GLOBAL:AUDIT`?

---

## 4. FINAL VERDICT

# `TRACK_3_DESIGN_LOCK_APPROVED_WITH_EXPLICIT_DECISIONS_PENDING`
