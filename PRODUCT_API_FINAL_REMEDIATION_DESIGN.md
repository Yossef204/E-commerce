# PRODUCT API — FINAL REMEDIATION DESIGN LOCK

> **Execution Date:** 2026-11-26  
> **Baseline Git Checkpoint:** `7697a83c762d5635d55bd5e86c1920057f6f6f56`  
> **Execution Mode:** STRICT READ-ONLY DESIGN LOCK  
> **Status:** FINAL DESIGN LOCKED — READY FOR SEQUENTIAL AUTHORIZATION  
> **Verdict:** **`DESIGN_COMPLETE`**  

---

## 1. Executive Summary & Design Foundations

Following the independent verification of findings in Phase 1, this document locks the definitive architectural and engineering design for all confirmed defects, contract collisions, test isolation vulnerabilities, and lifecycle risks across the Product API.

### Core Architectural Decisions Locked in this Design

1. **Mandatory Test Isolation Prerequisite (Batch ISOLATION):**
   - Zero tests may be executed against live remote MongoDB Atlas or Redis clusters.
   - An isolated in-memory testing harness (`MongoMemoryReplSet` + in-memory cache) with a strict fail-closed database guard must be established before running HTTP or E2E integration suites.
2. **Authoritative Approval Contract (Batch 2A):**
   - `PATCH /products/:id/approval` is established as the sole canonical approval endpoint.
   - `PATCH /products/:id/status` is marked as a deprecated alias pointing to the same canonical handler.
   - Dead normalization logic (`status` -> `approvalStatus`) and the redundant `update-approval.dto.ts` are removed.
   - `TC-P94` is reconciled as a `400 Bad Request` validation test (verifying `forbidNonWhitelisted: true`).
3. **Cross-Module Variant & Order Lifecycle Fencing (Batch 2D):**
   - `ProductModule` imports pure data modules `OrderMongoModule` and `ReturnMongoModule` (zero circular service dependencies).
   - `ProductService.updateProduct` and `deleteProduct` enforce an authoritative pre-transaction fence: variant omission and product deletion are rejected with `409 Conflict` if active unfulfilled orders, open return requests, or orders delivered within the 14-day return window exist for the SKU.
4. **Promotion of 71 UNIT-ONLY Test Cases to HTTP-PASS (Batch 2B):**
   - A dedicated Supertest integration suite (`test/product/product-api.e2e-spec.ts`) running against the isolated in-memory harness exercises the full HTTP boundary (routing, `ValidationPipe`, `ParseObjectIdPipe`, `MongooseExceptionFilter`, and Guards).
5. **Comprehensive Coverage of 135 Uncovered Cases (Batch 2C):**
   - Structured implementation across 6 modular sub-batches covering boundary DTO validation, security IDOR isolation, query filtering, and entity lifecycle state transitions.

---

## 2. Master Batch Sequencing Architecture

```mermaid
flowchart TD
    BatchISO["Batch ISOLATION: Test DB Safety & Fail-Closed Guard"] --> Batch2A["Batch 2A: Approval API Contract & Routing Alignment"]
    BatchISO --> Batch2D["Batch 2D: Variant, Order & Return Lifecycle Fencing"]
    Batch2A --> Batch2B["Batch 2B: Isolated Real HTTP Integration (71 Cases)"]
    Batch2D --> Batch2B
    Batch2B --> Batch2C["Batch 2C: Remaining Uncovered Cases (135 Cases)"]
    Batch2C --> FullGate["Final 221-Case Full Closure Gate"]
```

---

## 3. High-Level Summary of Linked Design Specifications

This Master Design Lock synthesizes and references three companion specifications:

1. 📄 **[PRODUCT_API_BATCH_DEPENDENCY_MATRIX.md](file:///E:/nest/PRODUCT_API_BATCH_DEPENDENCY_MATRIX.md):** Defines exact file scopes, confirmed findings, narrow code changes, risks, acceptance criteria, and rollback strategies for each of the 5 remediation batches.
2. 📄 **[PRODUCT_API_TEST_ISOLATION_DESIGN.md](file:///E:/nest/PRODUCT_API_TEST_ISOLATION_DESIGN.md):** Details the fail-closed connection guard, dynamic in-memory replica set architecture, process crash safety, and suite migration plan for `brand-real-e2e.spec.ts` and `graphql-architecture.spec.ts`.
3. 📄 **[PRODUCT_API_VARIANT_RETURN_LIFECYCLE_DESIGN.md](file:///E:/nest/PRODUCT_API_VARIANT_RETURN_LIFECYCLE_DESIGN.md):** Details the 10-state lifecycle matrix, answers to the 7 critical operational questions, transaction boundaries, and the `assertNoActiveOrdersOrReturnsForSku` guard implementation.

---

## 4. Working Tree Preservation & Non-Regression Standard

- **Current Working Tree Baseline:** Exactly 104 modified/deleted files (80 Backend: 79M + 1D; 24 Frontend: 24M) preserved without mutation.
- **Regression Suite Baseline:** All 610 existing passing unit/integration tests must pass with 100% success before and after every batch.
