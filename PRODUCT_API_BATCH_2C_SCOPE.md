# PRODUCT API — BATCH 2C SCOPE DEFINITION

**Execution Mode:** STRICT READ-ONLY AUDIT  
**Baseline Git Checkpoint:** `7697a83c762d5635d55bd5e86c1920057f6f6f56`  
**Target Milestone:** Batch 2C Uncovered Cases Scope Confirmation  
**Status Verdict:** `BATCH_2C_SCOPE_READY`

---

## 1. Executive Summary & Mathematical Baseline Reconciliation

This document establishes the definitive scope boundaries for **Batch 2C (Remaining Uncovered Product API Cases)**.

Every test case has been audited and reconciled directly against the authoritative **221-case Product API baseline** (`TC-P01` through `TC-P221`). No test case IDs have been invented, renumbered, or omitted.

Across the entire 221-case Product API baseline, the progress and remaining workload reconcile with mathematical exactness:

```
  ┌────────────────────────────────────────────────────────────────────────┐
  │                   TOTAL PRODUCT API BASELINE: 221 CASES                │
  └───────────────────────────────────┬────────────────────────────────────┘
                                      │
            ┌─────────────────────────┴─────────────────────────┐
            ▼                                                   ▼
 ┌───────────────────────┐                           ┌─────────────────────┐
 │ VERIFIED & COMPLETED  │                           │   BATCH 2C AUDIT    │
 │   IN PRIOR BATCHES    │                           │   REMAINING SCOPE   │
 │       106 Cases       │                           │      115 Cases      │
 └──────────┬────────────┘                           └──────────┬──────────┘
            │                                                   │
  ┌─────────┴─────────┐                       ┌─────────────────┴────────────────┐
  │ Batch 2A-A:  18   │                       │ 1. Implemented (Needs HTTP): 87  │
  │ Batch 2B:    68   │                       │ 2. Confirmed Defects:        16  │
  │ Batch 2D:    20   │                       │ 3. Not Applicable:            7  │
  │ (Net Unique: 106) │                       │ 4. Blocked by Dependency:     0  │
  └───────────────────┘                       │ 5. Duplicate / Superseded:    5  │
                                              │ (Total Remaining:           115) │
                                              └──────────────────────────────────┘
```

### Exact Numerical Reconciliations:
- **Completed & Verified (Prior Batches):** `106` cases
  - *Batch 2A-A (Approval API Contract):* 18 cases verified (`test/product-approval-contract.e2e-spec.ts`).
  - *Batch 2B (Core Contract HTTP Promotion):* 68 unique cases promoted to HTTP-PASS (`test/product-core-contract.e2e-spec.ts`).
  - *Batch 2D (Variant, Order Snapshot & Deletion Safety):* 20 cases verified (`test/product-lifecycle-safety.e2e-spec.ts` + `product-transactions-group3d.spec.ts`).
- **Remaining Scope for Batch 2C Audit:** `115` cases
  - **Category 1 (Already implemented, needs HTTP coverage only):** `87` cases (75.7%)
  - **Category 2 (Missing implementation — confirmed defect):** `16` cases (13.9%)
  - **Category 3 (Not applicable — feature does not exist):** `7` cases (6.1%)
  - **Category 4 (Blocked by another dependency):** `0` cases (0.0%)
  - **Category 5 (Duplicate or superseded test case):** `5` cases (4.3%)
- **Total:** `106 + 87 + 16 + 7 + 0 + 5 = 221` (Exact 100% reconciliation).

---

## 2. Classification Definitions for Batch 2C

Every remaining test case is classified into exactly one of the five mandatory categories:

1. **Category 1: Already implemented and needs HTTP coverage only**
   - The business logic, DTO decorators, permission guards, and repository operations already exist in the codebase.
   - The endpoint behaves correctly under manual or unit evaluation, but lacks automated Supertest HTTP test assertions against the isolated in-memory ReplSet harness.
   - *Action in Batch 2C Implementation:* Author isolated HTTP E2E tests in dedicated contract test suites.

2. **Category 2: Missing implementation — confirmed defect**
   - Static code inspection reveals a genuine omission, incorrect logic operator, or missing validation decorator in the current codebase that would cause the test to fail or produce corrupted state.
   - Examples include: `price: 0` coerced to `100` via `|| 100`, decimal stock quantities accepted due to missing `@IsInt()`, missing `subCategoryId` cross-validation against the parent category, and lack of integer overflow protection.
   - *Action in Batch 2C Implementation:* Requires narrow, authorized code fixes in DTOs or Service methods accompanied by targeted regression tests.

3. **Category 3: Not applicable — feature does not exist**
   - The test scenario expects behavior for a feature that is architecturally absent or intentionally unsupported in the marketplace platform.
   - Examples include: `SUBTRACT` inventory operation (the platform uses atomic reservations during checkout and dedicated `ADD`/`SET` replenishment operations), soft-delete product flag (products use hard deletion with inventory soft-retirement), and standalone `isActive` flags (derived virtually from `approvalStatus`).
   - *Action in Batch 2C Implementation:* Formally document as non-applicable; exclude from automated HTTP test execution.

4. **Category 4: Blocked by another dependency**
   - The test cannot be executed because it depends on an external or unverified subsystem.
   - *Audit Status:* **0 cases**. All foundational dependencies (Isolated MongoMemoryReplSet harness, Authentication Guard, Selling Entity lifecycle, Brand, Category, and Transaction utils) are fully verified and operational.

5. **Category 5: Duplicate or superseded test case**
   - The test scenario is a semantic duplicate of another numbered test case on the exact same route with identical HTTP credentials and payload.
   - Examples include: redundant 401/403 authorization checks repeated across multiple IDs for `/approve` and `/reject`.
   - *Action in Batch 2C Implementation:* Cross-reference to the canonical primary test case.

---

## 3. Section-by-Section Scope Distribution

| Section | Endpoint & Method | Baseline Range | Total Baseline Cases | Verified in Prior Batches | Category 1 (Needs HTTP) | Category 2 (Defects) | Category 3 (N/A) | Category 5 (Duplicate) | Total Batch 2C Remaining |
| :--- | :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Section 2** | `POST /products` | P01–P44 | 44 | 11 | 26 | 7 | 0 | 0 | 33 |
| **Section 3** | `GET /products` (Admin) | P45–P56 | 12 | 9 | 3 | 0 | 0 | 0 | 3 |
| **Section 4** | `GET /products/admin/pending` | P57–P62 | 6 | 3 | 3 | 0 | 0 | 0 | 3 |
| **Section 5** | `GET /products/all` | P63–P69 | 7 | 4 | 2 | 0 | 1 | 0 | 3 |
| **Section 6** | `PATCH /products/:id/approval` | P70–P86 | 17 | 8 | 9 | 0 | 0 | 0 | 9 |
| **Section 7** | `PATCH /products/:id/status` | P87–P94 | 8 | 8 | 0 | 0 | 0 | 0 | 0 |
| **Section 8** | `PATCH /products/:id/approve` | P95–P103 | 9 | 3 | 4 | 0 | 0 | 2 | 6 |
| **Section 9** | `PATCH /products/:id/reject` | P104–P111 | 8 | 3 | 3 | 0 | 0 | 2 | 5 |
| **Section 10** | `PATCH /products/inventory/stock` | P112–P133 | 22 | 2 | 13 | 3 | 3 | 1 | 20 |
| **Section 12** | `GET /products/public` | P134–P150 | 17 | 11 | 3 | 2 | 1 | 0 | 6 |
| **Section 13** | `GET /products/entity/:id` | P151–P160 | 10 | 5 | 5 | 0 | 0 | 0 | 5 |
| **Section 14** | `PATCH /products/:id` (Update) | P161–P192 | 32 | 17 | 11 | 4 | 0 | 0 | 15 |
| **Section 15** | `DELETE /products/:id` | P193–P205 | 13 | 11 | 1 | 0 | 1 | 0 | 2 |
| **Section 16** | `GET /products/:id` (Details) | P206–P221 | 16 | 11 | 4 | 0 | 1 | 0 | 5 |
| **TOTALS** | **All 14 Product Sections** | **P01–P221** | **221** | **106** | **87** | **16** | **7** | **5** | **115** |

---

## 4. Scope Boundaries & Governance Restrictions

1. **Strict Read-Only Audit:**
   - No source files have been edited.
   - No tests have been executed during this audit.
   - No Git mutations (no commits, resets, stashes) have been made.
2. **Preservation of Existing Checkpoints:**
   - All 104 baseline tracked changes remain preserved.
   - All completed artifacts and isolated test suites from Batches ISOLATION, 2A-A, 2B, and 2D remain intact.
3. **Execution Gate:**
   - Implementation work for Batch 2C is **NOT** authorized.
   - The agent will halt and await explicit user authorization following delivery of these three audit deliverables.
