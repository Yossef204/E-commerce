# PRODUCT API REMEDIATION PLAN (TC-P01 to TC-P221)

> **Execution Date:** 2026-11-26  
> **Baseline Git Checkpoint:** `7697a83c762d5635d55bd5e86c1920057f6f6f56`  
> **Mode:** STRATEGIC ROADMAP & SPECIFICATION (Strict Read-Only Audit Phase)  
> **Target Status:** 100% Comprehensive HTTP & Unit Verification  
> **Sequencing Strategy:** High-Risk Fencing Prioritized Over Bulk Test Authoring  

---

## 1. Remediation Architecture & Phased Strategy

To remediate all identified gaps systematically and safely without destabilizing the existing passing baseline (610 tests), the remediation is structured into **four distinct, sequential, and independently verifiable batches**.

Following engineering risk analysis, **Variant & Order Lifecycle Fencing (P189–P192)** is prioritized immediately after establishing the HTTP harness, ensuring data integrity is secured before implementing the 135 uncovered edge cases:

```mermaid
flowchart TD
    B2A["Batch 2A: API Contract & Routing Alignment (P87 / P94)"] --> B2B["Batch 2B: HTTP Test Harness & 71 UNIT-ONLY Promotion"]
    B2B --> B2C["Batch 2C: Variant & Order Lifecycle Fencing (P189–P192)"]
    B2C --> B2D["Batch 2D: UNCOVERED Test Cases Coverage (135 Cases)"]
    B2D --> FinalGate["Final 221-Case Full Closure Gate"]
```

---

## 2. Batch 2A — API Contract & Routing Alignment (P87 / P94)

### 2.1 Objectives
- Resolve the contract and routing collision between `PATCH /products/:id/approval` and `PATCH /products/:id/status` (Special Investigation A).
- Eliminate dead normalization code in `ProductService.updateApprovalStatus`.
- Remove redundant, unused DTOs and strictly type controller and service signatures.
- Align Swagger documentation with actual HTTP payload requirements.

### 2.2 Scope of Files
- `first-app/src/modules/product/product.controller.ts`
- `first-app/src/modules/product/product.service.ts`
- `first-app/src/modules/product/dto/update-product-approval.dto.ts`
- `first-app/src/modules/product/dto/update-approval.dto.ts` (remove redundant duplicate DTO)

### 2.3 Proposed Engineering Changes
1. **Canonical Endpoint (`PATCH /products/:id/approval`):**
   - Strictly enforces `UpdateProductApprovalDto` (`approvalStatus: ProductApprovalStatusEnum`, `rejectionReason?: string`).
   - Rejects non-whitelisted properties with `400 Bad Request` via `ValidationPipe`.
2. **Alias Endpoint (`PATCH /products/:id/status`):**
   - If backward compatibility for legacy clients using `{ "status": "ACTIVE" | "INACTIVE" }` is required: Introduce a dedicated `UpdateProductStatusDto` with explicit `@Transform` normalization and class-level validation.
   - If backward compatibility is not required: Separate `:id/status` onto its own handler marked as a deprecated alias pointing to `:id/approval`, returning `400 Bad Request` for non-whitelisted fields.
3. **Type Safety & Cleanup:**
   - Change `updateApprovalDto: any` in `ProductService.updateApprovalStatus` to strict `UpdateProductApprovalDto`.
   - Remove dead fallback `updateApprovalDto.status` and `'ACTIVE'` / `'INACTIVE'` service-level normalization.
   - Delete unused `update-approval.dto.ts` and its unused import in `product.service.ts`.

### 2.4 Acceptance Criteria
- `PATCH /products/:id/approval` accepts valid approval payloads and updates `approvalStatus`.
- Payloads with invalid or forbidden fields fail with `400 Bad Request`.
- All existing 610 baseline tests pass without regression.

---

## 3. Batch 2B — Isolated HTTP Test Harness & Promotion of 71 UNIT-ONLY Cases

### 3.1 Objectives
- Build a dedicated, isolated HTTP Supertest harness for the Product Module that runs without connecting to external cloud infrastructure (live MongoDB Atlas or live Redis).
- Promote all **71 `UNIT-ONLY`** test cases to verified **`HTTP-PASS`** cases.

### 3.2 Scope of Files
- `first-app/test/product/product-api.e2e-spec.ts` (new dedicated E2E test suite)
- `first-app/test/fixtures/product-e2e-harness.ts` (isolated NestJS bootstrap & seed helper)

### 3.3 Proposed Engineering Changes
1. **Decoupled Test Infrastructure:**
   - Utilize `MongoMemoryReplSet` (WiredTiger) for full multi-document transaction support (`session.startTransaction()`).
   - Utilize in-memory Redis (`redis-memory-server`) or mock `CustomCacheModule` / `ICache` to eliminate dependencies on remote Redis.
2. **NestJS Application Bootstrap Parity:**
   - Replicate `main.ts` configuration exactly:
     ```ts
     app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
     app.useGlobalFilters(new MongooseExceptionFilter());
     ```
   - Bind real `AuthenticationGuard`, `RolesGuard`, `PermissionsGuard`, and `ApprovedEntityGuard`.
3. **Deterministic Seeding & Auth Fixtures:**
   - Seed Platform Admins, Approved Sellers, Pending Sellers, Categories, Brands, and Products.
   - Generate valid signed JWT tokens matching `process.env.JWT_SECRET`.
4. **Execution of 71 Core Test Cases:**
   - Execute the 71 test cases via `request(app.getHttpServer())`:
     - `POST /products` (P01, P02, P10, P28, P32, P36, P38, P39)
     - `GET /products` (P45, P46, P47, P49, P50, P51, P52, P55, P56)
     - `GET /products/admin/pending` (P57, P59, P60)
     - `GET /products/all` (P63, P64, P65, P67)
     - `PATCH /products/:id/approval` (P70, P71, P78)
     - `PATCH /products/:id/approve` (P95)
     - `PATCH /products/:id/reject` (P104)
     - `PATCH /products/inventory/stock` (P112, P119)
     - `GET /products/public` (P134, P135, P140, P141, P142, P143, P145, P150)
     - `GET /products/entity/:id` (P151, P156, P157, P158)
     - `PATCH /products/:id` (P161, P162, P175, P176, P177, P178, P179, P181, P183, P187, P188, P189, P190, P191)
     - `DELETE /products/:id` (P193, P201, P203)
     - `GET /products/:id` (P206, P209, P210, P212, P214, P215, P216, P217, P218, P220, P221)

### 3.4 Acceptance Criteria
- All 71 cases execute via Supertest against the local in-memory harness.
- Zero connection attempts to live remote Atlas or Redis.
- All 71 tests achieve verified `HTTP-PASS`.

---

## 4. Batch 2C — Variant & Order Lifecycle Fencing (P189–P192)

### 4.1 Objectives
- Resolve the critical data integrity vulnerability where omitted variants can be soft-retired (`variantId: null`) or hard-deleted while active paid orders exist or while delivered orders remain in the 14-day return window (Special Investigation B).
- Wire necessary repository dependencies into `ProductModule` without circular dependencies.
- Ensure returns of retired variants are handled safely, avoiding unintended `RETIRED_VARIANT_CUSTODY` quarantine for legitimate returns.

### 4.2 Scope of Files
- `first-app/src/modules/product/product.module.ts`
- `first-app/src/modules/product/product.service.ts`
- `first-app/src/shared/modules/order.mongo.module.ts` (or export from `OrderMongoModule`)
- `first-app/src/shared/modules/return.mongo.module.ts` (or export `ReturnRequestRepo`)
- `first-app/src/modules/product/tests/product-variants-group3c.spec.ts`
- `first-app/src/modules/product/tests/product-transactions-group3d.spec.ts`
- `first-app/test/product/product-order-lifecycle.e2e-spec.ts`

### 4.3 Proposed Engineering Changes
1. **Dependency Injection:**
   - Import `OrderMongoModule` and `ReturnMongoModule` (or their respective repository tokens) into `ProductModule`.
   - Inject `EntityOrderRepo` and `ReturnRequestRepo` into `ProductService`.
2. **Active Order & Return Fencing Guard:**
   - Implement an authoritative validation guard in `ProductService`:
     ```ts
     private async assertNoActiveOrdersOrReturnsForSku(sku: string, session?: ClientSession): Promise<void>
     ```
   - **Condition A (Active Orders):** Checks whether any `EntityOrder` containing this SKU has status in `['CONFIRMED', 'PROCESSING', 'SHIPPED']`.
   - **Condition B (Delivered in Return Window):** Checks whether any `EntityOrder` containing this SKU with status `'DELIVERED'` was delivered within the last 14 days (`now - deliveredAt <= 14 days`).
   - **Condition C (Open Return Requests):** Checks whether any `ReturnRequest` containing this SKU has status in `['REQUESTED', 'APPROVED', 'ITEM_RECEIVED', 'INSPECTED']`.
   - If any condition is met: throws `ConflictException(409)` with detailed message:
     *"Cannot retire or delete SKU ${sku}: active unfulfilled orders or open return windows exist."*
3. **Integration into Product Update and Deletion:**
   - In `ProductService.updateProduct`: execute guard inside the active MongoDB transaction before updating `Inventory` to `variantId: null`.
   - In `ProductService.deleteProduct`: execute guard before deleting inventories or products.

### 4.4 Acceptance Criteria
- Omitting a variant belonging to an active unfulfilled order throws `409 Conflict`.
- Omitting a variant delivered 3 days ago throws `409 Conflict`.
- Omitting a variant with an active return request throws `409 Conflict`.
- Deleting a product with active orders or return windows throws `409 Conflict`.
- Retiring variants with zero active orders and expired return windows succeeds cleanly.

---

## 5. Batch 2D — UNCOVERED Test Cases Coverage (135 Cases)

### 5.1 Objectives
Implement automated HTTP and unit test coverage for the 135 currently uncovered test cases across all 14 functional sections of the Product API.

### 5.2 Sub-Batch Breakdown

#### Sub-Batch 2D-1: DTO Validation Boundaries & Types (48 Cases)
- **Scope:** `TC-P03` to `TC-P09`, `TC-P12` to `TC-P27`, `TC-P29` to `TC-P31`, `TC-P33` to `TC-P35`, `TC-P37`, `TC-P73` to `TC-P77`, `TC-P114` to `TC-P118`, `TC-P120` to `TC-P126`, `TC-P166` to `TC-P170`, `TC-P172` to `TC-P174`.
- **Target:** Empty payloads, missing fields, type violations, negative prices/stocks, non-integer stocks, invalid image URLs, non-array variant payloads.
- **Hardening:** Validate that DTOs enforce `@IsInt()`, `@Min(0)`, and `@IsUrl()` properly.

#### Sub-Batch 2D-2: Security, Authentication & Role Isolation (24 Cases)
- **Scope:** `TC-P40` to `TC-P44`, `TC-P54`, `TC-P61`, `TC-P66`, `TC-P84` to `TC-P86`, `TC-P92`, `TC-P93`, `TC-P101` to `TC-P103`, `TC-P109` to `TC-P111`, `TC-P130`, `TC-P159`, `TC-P160`, `TC-P180`, `TC-P182`, `TC-P194` to `TC-P196`.
- **Target:** Missing tokens (401), invalid tokens (401), customer role violations (403), cross-entity vendor manipulation / IDOR (403), unapproved/suspended vendor checks.

#### Sub-Batch 2D-3: Public & Admin Listing Filters & Edge Cases (18 Cases)
- **Scope:** `TC-P48`, `TC-P53`, `TC-P58`, `TC-P62`, `TC-P68`, `TC-P138`, `TC-P139`, `TC-P146` to `TC-P149`, `TC-P152` to `TC-P155`.
- **Target:** Combined query params, duplicate params, empty category results, inactive variant filtering in storefront, out-of-stock product display.

#### Sub-Batch 2D-4: Product Lifecycle & Status Transitions (20 Cases)
- **Scope:** `TC-P72`, `TC-P79` to `TC-P83`, `TC-P87` to `TC-P93`, `TC-P96` to `TC-P100`, `TC-P105` to `TC-P108`, `TC-P184` to `TC-P186`.
- **Target:** Admin approval transitions, re-submission after rejection, idempotency of approval/rejection, invalid ObjectId param handling (400 via `ParseObjectIdPipe`), non-existent products (404).

#### Sub-Batch 2D-5: Product Deletion, Cleanup & Inventory Checks (15 Cases)
- **Scope:** `TC-P197` to `TC-P200`, `TC-P202`, `TC-P204`, `TC-P207`, `TC-P208`, `TC-P211`, `TC-P219`.
- **Target:** Clean cascading inventory deletion, public catalog removal upon deletion, invalid/non-existent IDs.

#### Sub-Batch 2D-6: Review Items (9 Cases Resolution)
- **Scope:** `TC-P06`, `TC-P11`, `TC-P16`, `TC-P94`, `TC-P136`, `TC-P137`, `TC-P164`, `TC-P171`, `TC-P205`.
- **Resolution:** Clarify specifications and document explicit behavior:
  - Whitespace title trimming (`P06`).
  - SubCategory parent category validation (`P11`, `P171`).
  - Price 0 vs default 100 (`P16`).
  - Top-level price update handling (`P164`).
  - Empty/invalid category query param handling (`P136`, `P137`).

### 5.3 Acceptance Criteria
- All 135 cases are codified into automated tests.
- Classification changes from `UNCOVERED` -> `HTTP-PASS`.

---

## 6. Execution Governance & Gating Rules

1. **Authorization Gate:**
   - No code or test files may be edited until explicit user authorization is issued for a specific batch.
2. **Sequential Batch Execution:**
   - Batches must be implemented and verified strictly in sequence: Batch 2A -> Batch 2B -> Batch 2C -> Batch 2D.
3. **Zero Regression Standard:**
   - Before any batch is marked complete, the full regression suite (610 baseline tests) + all newly added tests must pass with 100% success.
4. **Git Checkpoint Preservation:**
   - Baseline Git checkpoint `7697a83c762d5635d55bd5e86c1920057f6f6f56` and existing uncommitted working-tree modifications (104 files) must remain preserved.
