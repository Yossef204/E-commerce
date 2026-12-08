# CUSTOMER GROUP 3D-6 — TRACK 3
# HTTP AUDIT CONSISTENCY DECISION

**Project:** Multi-Vendor E-Commerce Marketplace  
**Backend:** `first-app` — NestJS 11 / Node.js 24 / MongoDB 9 / Mongoose 9 / Redis 7  
**Baseline Git Checkpoint:** `7697a83c762d5635d55bd5e86c1920057f6f6f56`  
**Execution Mode:** STRICT READ-ONLY — DESIGN CORRECTION ONLY

---

## 1. ARCHITECTURAL ALTERNATIVES

### Alternative A: Transactional Audit Participation
- **Mechanism:** Propagate a request-scoped `ClientSession` (e.g., via `AsyncLocalStorage`) from `AuditLogInterceptor` into controllers, services, and `AuditService.logAction`.
- **Consistency Guarantees:** Strict all-or-nothing atomicity between the business mutation and the audit log.
- **Failure Semantics:** If the business operation fails (4xx/5xx), the transaction aborts and **the audit log is rolled back**—destroying forensic records of failed/unauthorized attempts.
- **Session Propagation & Retry:** High complexity; `AuditLogInterceptor` wraps RxJS observables, making session lifecycle management across async boundaries fragile.
- **Operational Consequences:** Increases transaction duration and lock hold times on WiredTiger.

### Alternative B: Independent Durable Audit Delivery
- **Mechanism:** `AuditLogInterceptor` executes `auditService.logAction(auditPayload)` outside the business transaction, while critical service-level mutations (e.g., `AuthService`, `SellingEntityService`) explicitly pass `{ session }` when atomic coupling is required.
- **Consistency Guarantees:** Eventual/independent durability for HTTP-level audits; strict atomicity preserved for service-level transactional audits.
- **Failure Semantics:** Failed HTTP requests (`catchError` in `AuditLogInterceptor` lines 142-200) **are durably persisted** as `FAILED` audit records even when the business operation aborts.
- **Duplicate Handling:** Handled via `idempotencyKey` and unique index without poisoning the business transaction.

---

## 2. SELECTED ARCHITECTURE

**Decision:** **Alternative B (Independent Durable Audit Delivery)** is selected for `AuditLogInterceptor`.  
**Justification:** `AuditLogInterceptor` is explicitly designed to capture both successful mutations and failed/rejected HTTP requests (`status: 'FAILED'`). Tying it to the business transaction (Alternative A) would roll back failure audits, violating security observability requirements.
