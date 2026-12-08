# PRODUCT API — BATCH DEPENDENCY & SPECIFICATION MATRIX

> **Baseline Checkpoint:** `7697a83c762d5635d55bd5e86c1920057f6f6f56`  
> **Execution Mode:** STRICT READ-ONLY SPECIFICATION  

---

## 1. Global Batch Overview & Dependency Hierarchy

| Batch Identifier | Scope & Title | Core Technical Objective | Hard Dependencies | Risk Level |
|---|---|---|---|---|
| **Batch ISOLATION** | Test Infrastructure Safety | Decouple E2E tests from live MongoDB Atlas; enforce fail-closed DB guard | None | Low (Test infra only) |
| **Batch 2A** | Approval API Contract | Resolve `:id/approval` vs `:id/status` collision; remove dead code | None | Low |
| **Batch 2D** | Variant / Order / Return Fencing | Guard variant omission & product deletion against active orders & returns | Batch ISOLATION | Medium (Core inventory logic) |
| **Batch 2B** | HTTP E2E Test Promotion | Promote 71 `UNIT-ONLY` cases to verified `HTTP-PASS` via Supertest | Batch ISOLATION, 2A, 2D | Low |
| **Batch 2C** | 135 Uncovered Cases Coverage | Implement automated test suites for remaining 135 uncovered cases | Batch 2B | Medium (Large test volume) |

---

## 2. Detailed Batch Specifications

### 2.1 Batch ISOLATION — Test Database Safety & Isolation

- **File Scope:**
  - `first-app/test/fixtures/isolated-test-harness.ts` (New shared test bootstrap)
  - `first-app/test/brand-real-e2e.spec.ts` (Migrate to isolated harness)
  - `first-app/test/graphql-architecture.spec.ts` (Migrate to isolated harness)
  - `first-app/test/app.e2e-spec.ts` (Migrate to isolated harness)
  - `first-app/test/jest-e2e.json` (Configure isolated environment setup)
- **Confirmed Findings Addressed:**
  - Finding B-01: Direct connection of `AppModule` to remote MongoDB Atlas (`process.env.DB_URL`).
  - Finding B-02: Hardcoded Atlas ObjectIds in `brand-real-e2e.spec.ts` and `graphql-architecture.spec.ts`.
  - Finding B-03: Direct `insertOne` mutation on live cloud collections.
- **Proposed Narrow Changes:**
  1. Create a fail-closed connection validator: Throws fatal error if connection URI contains `mongodb+srv`, `cluster`, or does not match local loopback/in-memory patterns.
  2. Implement an ephemeral `MongoMemoryReplSet` (WiredTiger) test fixture dynamically providing `uri` to `AppModule`.
  3. Replace hardcoded Atlas ObjectIds with dynamic in-memory seed helpers (`seedCategory`, `seedSellerEntity`, `seedUser`).
- **Dependencies:** None.
- **Risks:** In-memory MongoDB startup latency during test execution (~5–10s one-time per run).
- **Required Tests:** Existing `brand-real-e2e.spec.ts` (19 tests), `graphql-architecture.spec.ts` (12 tests), and `app.e2e-spec.ts` (1 test) must pass 100% against local memory.
- **Acceptance Criteria:**
  - Zero outgoing network traffic to MongoDB Atlas during `npm run test:e2e`.
  - Hardcoded Atlas IDs removed.
  - Abrupt test termination leaves zero residual cloud data.
- **Explicit Exclusions:** Product controller and service source code.

---

### 2.2 Batch 2A — Approval API Contract & Routing Alignment

- **File Scope:**
  - `first-app/src/modules/product/product.controller.ts`
  - `first-app/src/modules/product/product.service.ts`
  - `first-app/src/modules/product/dto/update-product-approval.dto.ts`
  - `first-app/src/modules/product/dto/update-approval.dto.ts` (DELETED)
  - `first-app/src/modules/product/product.service.spec.ts`
  - `first-app/src/modules/product/product.controller.spec.ts`
- **Confirmed Findings Addressed:**
  - Finding C-01: Multi-route collision `@Patch([':id/approval', ':id/status'])`.
  - Finding C-02: Global `ValidationPipe` rejecting `status: ACTIVE` with 400 Bad Request.
  - Finding C-03: Dead normalization code in `ProductService.updateApprovalStatus` (lines 332–343).
  - Finding C-04: Unused duplicate DTO `UpdateApprovalDto`.
- **Proposed Narrow Changes:**
  1. Remove `:id/status` from `@Patch([':id/approval', ':id/status'])` on line 114; keep `PATCH :id/approval` as canonical.
  2. Add a separate, explicit `@Patch(':id/status')` handler decorated with `@ApiOperation({ deprecated: true, summary: 'Deprecated alias for PATCH :id/approval' })` delegating to `updateApprovalStatus`.
  3. Change signature `updateApprovalDto: any` on `ProductService.updateApprovalStatus` (line 319) to `UpdateProductApprovalDto`.
  4. Remove dead lines 332–343 from `ProductService.updateApprovalStatus`.
  5. Delete `update-approval.dto.ts` and remove import on line 22 of `product.service.ts`.
- **Dependencies:** None.
- **Risks:** None; frontend (`adminApi.ts`) already calls `/approval`.
- **Required Tests:**
  - Unit tests verifying `PATCH :id/approval` succeeds with valid `approvalStatus` and `rejectionReason`.
  - Unit test verifying non-whitelisted fields fail with `400 Bad Request` at `ValidationPipe`.
- **Acceptance Criteria:**
  - Type-safe signatures across controller and service.
  - Zero dead code in `updateApprovalStatus`.
  - All existing unit tests pass.
- **Explicit Exclusions:** Product creation, variant updates, inventory reservations.

---

### 2.3 Batch 2D — Variant, Order & Return Lifecycle Fencing (P189–P192)

- **File Scope:**
  - `first-app/src/modules/product/product.module.ts`
  - `first-app/src/modules/product/product.service.ts`
  - `first-app/src/modules/product/tests/product-variants-group3c.spec.ts`
  - `first-app/src/modules/product/tests/product-transactions-group3d.spec.ts`
- **Confirmed Findings Addressed:**
  - Finding D-01: `commitStockAtomic` returning `reservedStock` to 0 upon payment, allowing variant omission while orders remain active.
  - Finding D-02: `updateProduct` and `deleteProduct` checking ONLY `reservedStock === 0`.
  - Finding D-03: Lack of `EntityOrderRepo` and `ReturnRequestRepo` in `ProductModule`.
  - Finding D-04: Customer returns hitting `RETIRED_VARIANT_CUSTODY`, permanently blocking sellable restock.
- **Proposed Narrow Changes:**
  1. Import shared `OrderMongoModule` and `ReturnMongoModule` into `ProductModule` (lines 15–30).
  2. Inject `EntityOrderRepo` and `ReturnRequestRepo` into `ProductService` constructor.
  3. Implement private method `assertNoActiveOrdersOrReturnsForSku(sku: string, session?: ClientSession)`:
     - Checks active `EntityOrder`s: `status: { $in: ['CONFIRMED', 'PROCESSING', 'SHIPPED'] }`.
     - Checks recent `EntityOrder`s: `status: 'DELIVERED', updatedAt: { $gte: fourteenDaysAgo }`.
     - Checks open `ReturnRequest`s: `status: { $in: ['REQUESTED', 'APPROVED', 'ITEM_RECEIVED', 'INSPECTED'] }`.
     - Throws `409 ConflictException` if any match is found.
  4. Call `assertNoActiveOrdersOrReturnsForSku` inside `executeUpdate` transaction for each omitted variant.
  5. In `deleteProduct`, wrap deletion in a transaction and call the fence for all product variant SKUs.
- **Dependencies:** Batch ISOLATION (requires transactional MongoDB ReplSet for test execution).
- **Risks:** Additional query latency on variant deletion; mitigated by compound indexing on `items.sku` and `status`.
- **Required Tests:**
  - Test verifying omitting variant with active `CONFIRMED` order throws 409 Conflict.
  - Test verifying omitting variant with order delivered 3 days ago throws 409 Conflict.
  - Test verifying omitting variant with active `ReturnRequest` throws 409 Conflict.
  - Test verifying deleting product under same conditions throws 409 Conflict.
  - Test verifying omitting variant with expired return window (e.g. delivered 30 days ago) succeeds.
- **Acceptance Criteria:**
  - 100% prevention of variant omission/deletion during active order or return lifecycles.
  - Zero circular dependencies introduced.
- **Explicit Exclusions:** Changes to `OrderService` or `ReturnService`.

---

### 2.4 Batch 2B — Isolated Real HTTP Integration Coverage (71 Cases)

- **File Scope:**
  - `first-app/test/product/product-api.e2e-spec.ts` (NEW)
  - `first-app/test/fixtures/product-seed.fixture.ts` (NEW)
- **Confirmed Findings Addressed:**
  - Finding A-01: Zero real HTTP Supertest tests in `src/modules/product/` (282 tests are unit-only).
  - Validation of HTTP boundary, `ValidationPipe`, `ParseObjectIdPipe`, `MongooseExceptionFilter`, and global guards.
- **Proposed Narrow Changes:**
  1. Create `product-api.e2e-spec.ts` using `isolated-test-harness.ts` (`MongoMemoryReplSet` + in-memory Redis).
  2. Implement Supertest tests for all 71 `UNIT-ONLY` cases covering all 14 Product API sections over real HTTP.
  3. Ensure full parity with `main.ts` middleware, pipes, filters, and global guards.
- **Dependencies:** Batch ISOLATION, Batch 2A, Batch 2D.
- **Risks:** Flaky test timeouts if seed helpers are slow; mitigated by in-memory WiredTiger pre-warmed instance.
- **Required Tests:** 71 discrete HTTP Supertest test cases.
- **Acceptance Criteria:**
  - All 71 cases execute via Supertest and pass with `200/201/400/403/404/409`.
  - Classification promoted from `UNIT-ONLY` -> `HTTP-PASS`.
- **Explicit Exclusions:** Authoring tests for the 135 uncovered cases.

---

### 2.5 Batch 2C — Remaining Uncovered Product API Cases (135 Cases)

- **File Scope:**
  - `first-app/test/product/product-boundary-validation.e2e-spec.ts` (Sub-Batch 2C-1)
  - `first-app/test/product/product-security-idor.e2e-spec.ts` (Sub-Batch 2C-2)
  - `first-app/test/product/product-catalog-listing.e2e-spec.ts` (Sub-Batch 2C-3)
  - `first-app/test/product/product-lifecycle-transitions.e2e-spec.ts` (Sub-Batch 2C-4)
  - `first-app/test/product/product-deletion-cascade.e2e-spec.ts` (Sub-Batch 2C-5)
  - `first-app/test/product/product-details-edgecases.e2e-spec.ts` (Sub-Batch 2C-6)
- **Confirmed Findings Addressed:**
  - Complete coverage of the 135 `UNCOVERED` cases identified in the Traceability Matrix.
- **Proposed Narrow Changes:**
  - Implement granular test cases across the 6 sub-batches.
  - Apply minor DTO validation decorators (`@IsInt()`, `@Min(0)`, `@IsUrl()`) where edge cases discover unhandled invalid types.
- **Dependencies:** Batch 2B.
- **Risks:** High test code volume; mitigated by breaking into 6 independent sub-batches.
- **Required Tests:** 135 discrete automated test cases.
- **Acceptance Criteria:**
  - 100% of the 221 test catalog cases achieve `HTTP-PASS`.
  - Zero test regressions across existing 610 baseline tests.
- **Explicit Exclusions:** Architectural redesign or schema modifications.
