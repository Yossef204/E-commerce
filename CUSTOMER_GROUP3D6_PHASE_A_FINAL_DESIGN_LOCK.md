# CUSTOMER GROUP 3D-6 — PHASE A
# FINAL DESIGN LOCK

**Project:** Multi-Vendor E-Commerce Marketplace  
**Backend:** `first-app` — NestJS 11 / Node.js 24 / MongoDB 9 / Mongoose 9 / Redis 7  
**Baseline Git Checkpoint:** `7697a83c762d5635d55bd5e86c1920057f6f6f56`  
**Execution Mode:** STRICT READ-ONLY — DESIGN RESOLUTION ONLY  
**Final Verdict:** **`PHASE_A_DESIGN_RESOLUTION_APPROVED_WITH_EXPLICIT_DECISIONS`**

---

## 1. END-TO-END CONSISTENT DESIGN

This Final Design Lock unifies:
1. **Identity Separation:** Actor (`USER`, `ANONYMOUS`, `SYSTEM`, `WEBHOOK`), Tenant (`VERIFIED_GLOBAL`, `VERIFIED_SELLING_ENTITY`, `CROSS_TENANT`, `UNKNOWN`), and Authorization Proof are strictly separated ([CUSTOMER_GROUP3D6_PHASE_A_ACTOR_AND_SYSTEM_CONTEXT_POLICY.md](file:///E:/nest/CUSTOMER_GROUP3D6_PHASE_A_ACTOR_AND_SYSTEM_CONTEXT_POLICY.md)).
2. **Target Policy:** Every discovered producer and target has an explicit policy ([CUSTOMER_GROUP3D6_PHASE_A_TENANT_TARGET_POLICY_MATRIX.md](file:///E:/nest/CUSTOMER_GROUP3D6_PHASE_A_TENANT_TARGET_POLICY_MATRIX.md)).
3. **V2 Idempotency & Cutover:** Server-enforced `identityVersion: 2` with `tenantScope` and `sellingEntityId` as first-class indexed fields, preserving V1 historical records ([CUSTOMER_GROUP3D6_PHASE_A_LEGACY_WRITER_CUTOVER_PLAN.md](file:///E:/nest/CUSTOMER_GROUP3D6_PHASE_A_LEGACY_WRITER_CUTOVER_PLAN.md), [CUSTOMER_GROUP3D6_PHASE_A_V1_V2_INDEX_MIGRATION_PLAN.md](file:///E:/nest/CUSTOMER_GROUP3D6_PHASE_A_V1_V2_INDEX_MIGRATION_PLAN.md)).
4. **Transaction & `E11000` Recovery:** `E11000` aborts the losing transaction cleanly; recovery reads outside the aborted session. `TransientTransactionError` retries `work(session)`; `UnknownTransactionCommitResult` retries `commitTransaction()` only.
5. **HTTP Interceptor Consistency:** `AuditLogInterceptor` uses Independent Durable Audit Delivery so failed HTTP requests (`FAILED` status) are preserved.

---

## 2. EXPLICIT UNRESOLVED BUSINESS DECISIONS

1. **Same-Tenant, Different-Actor Idempotency:** Confirm `409 Conflict` vs. separate actor-scoped records.
2. **Cross-Seller `MainOrder` / `Payment`:** Confirm single `CROSS_TENANT` aggregate record vs. per-seller fan-out records.
3. **Legacy `AUDIT_DEFAULT` Records:** Confirm grandfathering (recommended) vs. offline migration.
