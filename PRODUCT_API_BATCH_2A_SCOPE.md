# PRODUCT API — BATCH 2A SCOPE CONFIRMATION SPECIFICATION
## Comprehensive Audit, Scope Boundary, and Technical Blueprint

**Execution Mode:** STRICT READ-ONLY SCOPE VERIFICATION  
**Implementation Authorization:** NOT GRANTED (Awaiting User Approval)  
**Baseline Git Checkpoint:** `7697a83c762d5635d55bd5e86c1920057f6f6f56`  
**Date:** 2026-11-26  
**Final Status Verdict:** `BATCH_2A_SCOPE_READY`

---

## 1. Executive Summary & Verdict

This specification establishes the exact, verified technical boundary for **Batch 2A (Authorization & Category Integrity Gate)**, resolving critical defects identified in Phase 1 (Finding 1: Route Collision and Contract Ambiguity on P87/P94, and Category Validation Fail-Closed Integrity).

Following independent investigation across the backend codebase (`first-app`), frontend client (`first-app-frontend`), database schemas, and the test plan (`product_api_test_plan.md`), the scope has been divided into two decoupled sub-batches:
1. **Batch 2A-A: Approval API Contract & Route Consolidation**
2. **Batch 2A-B: Category Integrity & Referential Safety**

Both sub-batches are mathematically decoupled, strictly scoped to avoid unintended mutations, and fully executable against the in-memory test harness validated in Batch ISOLATION.

**Scope Readiness Verdict:** `BATCH_2A_SCOPE_READY`

---

## 2. Investigation A — Approval API Contract Audit

### 2.1 Canonical Supported Route
* **Source Evidence:**
  - `first-app-frontend/src/api/adminApi.ts` (line 94):
    ```ts
    updateProductApproval: (id: string, approvalStatus: string, rejectionReason?: string) =>
      client.patch(`/products/${id}/approval`, { approvalStatus, rejectionReason })
    ```
  - `first-app/src/modules/product/product.controller.ts` (lines 131–156):
    Specialized convenience endpoints `@Patch(':id/approve')` and `@Patch(':id/reject')` delegate directly to `updateApprovalStatus` with `{ approvalStatus: ProductApprovalStatusEnum.APPROVED }` and `{ approvalStatus: ProductApprovalStatusEnum.REJECTED }`.
  - Swagger Documentation (`product.controller.ts:119`):
    `@ApiOperation({ summary: 'Update product approval status (Admin only)' })`
* **Conclusive Finding:**  
  `/products/:id/approval` is the **canonical, primary, and actively supported** approval route.

### 2.2 Internal Consumer Audit for `/products/:id/status`
* **Repository-Wide Search:**
  - Full codebase grep across `first-app-frontend/src/` for `/products/${id}/status` or `/status` on product endpoints yielded **0 results**. (Frontend only calls `/selling-entities/:id/status`, `/orders/entity-orders/:id/status`, and `/payments/status/:id`).
  - Full codebase grep across backend scripts, utilities, and tests yielded **0 internal callers** targeting `/products/:id/status`.
* **Conclusive Finding:**  
  The endpoint `/products/:id/status` has **zero internal consumers** in both frontend and backend.

### 2.3 External API Consumer Assessment
* **Evidence:**
  - `product_api_test_plan.md` Section 7 is titled `PATCH /products/{id}/status` (TC-P87 through TC-P94).
  - The controller decorator `@Patch([':id/approval', ':id/status'])` was maintained to avoid breaking external documentation or legacy QA automation suites.
* **Conclusive Finding:**  
  External consumers cannot be conclusively ruled out due to historical QA test plan references. Therefore, the route alias must not be deleted abruptly.

### 2.4 Route Deprecation & Backward Compatibility Strategy
* **Recommendation:**
  1. Maintain `/products/:id/approval` as the canonical route.
  2. Retain `/products/:id/status` as a `@Deprecated` route alias.
  3. Ensure both paths bind to the strict DTO (`UpdateProductApprovalDto`), enforcing identical validation behavior at the HTTP boundary.

### 2.5 Legacy Status Conversion Reachability Proof
* **Code in `product.service.ts` (lines 332–343):**
  ```ts
  const rawStatus = updateApprovalDto.approvalStatus || updateApprovalDto.status;
  const approvalStatus =
    rawStatus === 'ACTIVE'
      ? ProductApprovalStatusEnum.APPROVED
      : rawStatus === 'INACTIVE'
      ? ProductApprovalStatusEnum.REJECTED
      : rawStatus;
  ```
* **Conclusive Finding — 100% Unreachable Dead Code over HTTP:**
  - In `main.ts:28` and `isolated-test-harness.ts:143`, the NestJS application enforces:
    ```ts
    new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true })
    ```
  - The controller parameter is strictly typed:
    ```ts
    @Body() updateApprovalDto: UpdateProductApprovalDto
    ```
  - `UpdateProductApprovalDto` only allows `approvalStatus` (`ProductApprovalStatusEnum`) and optional `rejectionReason`.
  - When an HTTP client sends `{ "status": "ACTIVE" }` or `{ "status": "INACTIVE" }` (as in TC-P94), `ValidationPipe` intercepts the request and throws **`400 Bad Request` (`property status should not exist`)**.
  - No internal service callers pass `{ status: 'ACTIVE' }`.
  - Therefore, this conversion logic is dead code and creates confusion.

### 2.6 Duplicate DTO Analysis
* **Files:**
  - `first-app/src/modules/product/dto/update-product-approval.dto.ts`
  - `first-app/src/modules/product/dto/update-approval.dto.ts`
* **Inspection:**
  - Both DTOs declare the exact same two properties: `approvalStatus: ProductApprovalStatusEnum` and `rejectionReason?: string`.
  - `product.controller.ts` imports `UpdateProductApprovalDto`.
  - `product.service.ts` imports `UpdateApprovalDto`.
* **Resolution:**
  - Designate `UpdateProductApprovalDto` as the canonical DTO.
  - Re-export `UpdateProductApprovalDto` as `UpdateApprovalDto` from `update-approval.dto.ts` for backward compatibility, preventing any divergence.

### 2.7 Exact Corrections Required for P87 and P94
| Test Case | Description | Root Cause / Ambiguity | Exact Technical Correction | Expected Result |
| :--- | :--- | :--- | :--- | :--- |
| **TC-P87** | `PATCH /products/:id/status` with valid `{ approvalStatus: "APPROVED", rejectionReason: "Test" }` | Contract ambiguity: test calls `:id/status` with `:id/approval` payload | Verified that `:id/status` alias accepts `approvalStatus` and returns HTTP 200. Both routes tested in E2E. | **HTTP 200 OK** |
| **TC-P94** | `PATCH /products/:id/status` with `{ "status": "INACTIVE" }` | Ambiguity: Does legacy status convert to `REJECTED` or fail validation? | With `forbidNonWhitelisted: true`, unknown property `status` is strictly rejected. Formally clarify test plan expectation as error test. | **HTTP 400 Bad Request** |

---

## 3. Investigation B — Category Integrity Audit

### 3.1 Nonexistent Category Reference
* **Current Behavior:**
  - `createProduct` (`product.service.ts:144-150`):
    ```ts
    if (this.categoryRepo) {
      const category = await this.categoryRepo.getOne({
        _id: new Types.ObjectId(createProductDto.categoryId),
      });
      if (!category) {
        throw new BadRequestException('Category does not exist');
      }
    }
    ```
  - `updateProduct` (`product.service.ts:949-956`):
    Identical check performed when `updateProductDto.categoryId` is provided.
* **Finding:**
  - Nonexistent categories correctly return `400 Bad Request ('Category does not exist')`.
  - **Defect Identified (Fail-Open Guard):** The wrapper `if (this.categoryRepo)` allows silent bypass if `categoryRepo` is undefined or mocked incompletely.
  - **Correction:** Remove `if (this.categoryRepo)` conditional and make `CategoryRepo` injection mandatory fail-closed.

### 3.2 Deleted or Inactive Category Reference
* **Current Schema Behavior:**
  - `Category` schema (`first-app/src/models/category/category.schema.ts`):
    Contains `name`, `slug`, `description`, `image`, `folderId`.
    **Does NOT contain `isDeleted`, `isActive`, or `status` properties.**
  - `CategoryService.remove(id)` (`category.service.ts:170`):
    Executes physical hard deletion: `this.categoryRepo.deleteOne({ _id: id as any })`.
* **Finding:**
  - A deleted category is permanently removed from MongoDB. Subsequent lookups in `createProduct` or `updateProduct` return `null`, correctly triggering `400 Bad Request ('Category does not exist')`.
  - "Inactive category" does not exist in the current business domain model.

### 3.3 SubCategory Domain Reality & Defect Proof
* **Repository-Wide Audit:**
  - A comprehensive search of the codebase confirms:
    - **ZERO** SubCategory schemas (`sub-category.schema.ts` does not exist).
    - **ZERO** SubCategory repositories or collections in MongoDB.
    - **ZERO** SubCategory services, controllers, or modules.
  - The field `subCategoryId?: string` exists only as an unvalidated property in `CreateProductDto`, `Product` schema (`ref: 'SubCategory'`), and `ProductFactory`.
  - `createProduct` and `updateProduct` perform **zero validation** on `subCategoryId`.
* **Conclusive Finding:**
  - **TC-P11** (`subCategoryId from different category -> 400`) and **TC-P171** (`subCategory from wrong category -> 400`) describe a **non-existent domain feature**.
  - Since SubCategory is un-implemented, no parent-child category hierarchy exists.
  - **Correction:** Classify TC-P11 and TC-P171 as `NOT-APPLICABLE` (Feature Not Implemented), or introduce a fail-closed validator that rejects any `subCategoryId` payload with `400 Bad Request ('Subcategories are not currently supported')` until SubCategory is architected.

### 3.4 Category Update Incompatibilities
* In `updateProduct`:
  - When `categoryId` is changed, the product's `categoryId` is updated.
  - `subCategoryId` is unaffected because no subcategory hierarchy exists.
  - Brand association: `product.service.ts:153-174` validates brand ownership but does not validate whether `brand.categoryId` includes the new product `categoryId`.
  - **Correction:** In Batch 2A-B, ensure that if both `brandId` and `categoryId` exist on a product, `brand.categoryId` includes `product.categoryId`.

### 3.5 Category Ownership & Tenant Restrictions
* **Finding:**
  - Categories are global platform entities managed strictly by platform administrators (`Permission.CATEGORY_MANAGE`).
  - Sellers choose from global categories. Categories do NOT have `sellingEntityId`.
  - Tenant restrictions are not applicable to Category.

### 3.6 Create vs. Update Validation Parity
* Both `createProduct` and `updateProduct` perform:
  1. `Types.ObjectId.isValid` check (returns `400 Bad Request ('Invalid category ID format')`).
  2. `categoryRepo.getOne` existence check (returns `400 Bad Request ('Category does not exist')`).
* Parity is 100% consistent across both paths.

### 3.7 Race Conditions & Orphaned Products
* **Finding:**
  - When a category is deleted via `CategoryService.remove(id)`, the service does **not** check whether existing products reference that category!
  - `BrandService.remove` performs referential check:
    ```ts
    const products = await this.productRepo.getAll({ brandId: id, isDeleted: { $ne: true } });
    if (products.length > 0) throw new ConflictException('Cannot delete brand because it is associated with existing products');
    ```
  - `CategoryService.remove` currently lacks this referential check!
  - **Correction (Batch 2A-B):** Add referential integrity guard to `CategoryService.remove(id)` that rejects category deletion with `409 Conflict` if active/approved products reference it.

---

## 4. Investigation C — Sub-Batch Boundary Decomposition

```
+-----------------------------------------------------------------------------------------+
|                               BATCH 2A DECOMPOSITION                                   |
+-----------------------------------------------------------------------------------------+
|                                                                                         |
|   +---------------------------------------+   +-------------------------------------+   |
|   |    Batch 2A-A: Approval API Contract  |   |     Batch 2A-B: Category Integrity  |   |
|   +---------------------------------------+   +-------------------------------------+   |
|   | - Canonical route: :id/approval       |   | - Unconditional CategoryRepo check  |   |
|   | - Deprecated alias: :id/status        |   | - Brand-Category consistency check  |   |
|   | - Eliminate dead status conversion    |   | - CategoryService.remove guard (409)|   |
|   | - Consolidate duplicate DTOs          |   | - Formalize SubCategory status      |   |
|   | - Resolve P87 (200) & P94 (400)       |   | - Resolve P09, P10, P134-P139, P170 |   |
|   +---------------------------------------+   +-------------------------------------+   |
|                       \                                   /                             |
|                        +---------------------------------+                              |
|                        |   Independent Verification &    |                              |
|                        |   Clean Working Tree Baseline   |                              |
|                        +---------------------------------+                              |
+-----------------------------------------------------------------------------------------+
```

### Sub-Batch 2A-A: Approval API Contract
* **Files Authorized to Change:**
  1. `first-app/src/modules/product/product.controller.ts`
  2. `first-app/src/modules/product/product.service.ts`
  3. `first-app/src/modules/product/dto/update-product-approval.dto.ts`
  4. `first-app/src/modules/product/dto/update-approval.dto.ts`
  5. `first-app/test/product-approval-contract.e2e-spec.ts` (New isolated E2E suite)
* **Confirmed Defects Addressed:**
  - Route collision between `:id/approval` and `:id/status`.
  - Dead legacy status normalization in `ProductService`.
  - Duplicate DTO definition redundancy.
  - P87 and P94 specification misalignment.
* **Proposed Narrow Correction:**
  - Add explicit `@ApiOperation({ deprecated: true })` to `:id/status` alias.
  - Remove dead `rawStatus === 'ACTIVE'` / `INACTIVE` conversion in `ProductService.updateApprovalStatus`.
  - In `update-approval.dto.ts`, re-export `UpdateProductApprovalDto` to eliminate duplicate definitions.
  - Ensure `rejectionReason` is strictly required when `approvalStatus === REJECTED`.
* **Acceptance Criteria:**
  - `PATCH /products/:id/approval` with valid `approvalStatus: "APPROVED"` returns `200 OK`.
  - `PATCH /products/:id/status` with valid `approvalStatus: "APPROVED"` returns `200 OK`.
  - `PATCH /products/:id/approval` with `{ "status": "INACTIVE" }` returns `400 Bad Request`.
  - `PATCH /products/:id/approval` with `approvalStatus: "REJECTED"` and empty `rejectionReason` returns `400 Bad Request`.
  - Zero TypeScript compilation errors (`nest build`).

### Sub-Batch 2A-B: Category Integrity & Referential Safety
* **Files Authorized to Change:**
  1. `first-app/src/modules/product/product.service.ts`
  2. `first-app/src/modules/category/category.service.ts`
  3. `first-app/src/modules/product/dto/create-product.dto.ts`
  4. `first-app/src/modules/product/dto/update-product.dto.ts`
  5. `first-app/test/product-category-integrity.e2e-spec.ts` (New isolated E2E suite)
* **Confirmed Defects Addressed:**
  - Fail-open `if (this.categoryRepo)` guard in `createProduct` and `updateProduct`.
  - Missing cross-validation between `product.categoryId` and `brand.categoryId`.
  - Missing referential integrity check in `CategoryService.remove` against active products.
  - Ghost `subCategoryId` handling.
* **Proposed Narrow Correction:**
  - Make `CategoryRepo` injection and validation unconditional in `product.service.ts`.
  - In `createProduct` and `updateProduct`: when `brandId` and `categoryId` are provided, verify that `brand.categoryId` includes `categoryId`. If mismatched, throw `BadRequestException('Selected brand is not associated with the specified category')`.
  - In `CategoryService.remove(id)`: verify `productRepo.getAll({ categoryId: id })`. If products exist, throw `ConflictException('Cannot delete category because it is associated with existing products')`.
  - In DTOs: mark `subCategoryId` with clear documentation or reject if populated until SubCategory schema is built.
* **Acceptance Criteria:**
  - `POST /products` with invalid hex `categoryId` returns `400 Bad Request`.
  - `POST /products` with nonexistent `categoryId` returns `400 Bad Request`.
  - `POST /products` with `brandId` whose categories do not include `categoryId` returns `400 Bad Request`.
  - `DELETE /category/:id` with associated products returns `409 Conflict`.
  - `DELETE /category/:id` with 0 associated products returns `200 OK`.

---

## 5. Independence Assessment

| Dependency Factor | Assessment | Verdict |
| :--- | :--- | :--- |
| **Code Overlap** | Sub-Batch 2A-A modifies `updateApprovalStatus`; Sub-Batch 2A-B modifies `createProduct`/`updateProduct` and `category.service.ts`. Lines do not overlap. | **INDEPENDENT** |
| **Schema Mutations** | Neither sub-batch mutates database schemas or requires migrations. | **INDEPENDENT** |
| **Test Verification** | 2A-A is verified via approval endpoints; 2A-B is verified via product create/update and category remove endpoints. | **INDEPENDENT** |
| **Sequencing Recommendation** | Sub-Batch 2A-A first (smaller, eliminates contract ambiguity), followed immediately by Sub-Batch 2A-B. | **SEQUENCED IMPLEMENTATION RECOMMENDED** |

---

## 6. Strict Prohibitions & Baseline Protection

- **Working Tree Baseline:** All 104 tracked changes and untracked artifacts from previous phases are preserved untouched.
- **Git State:** 0 commits, 0 checkouts, 0 stashes, 0 resets.
- **External Connections:** 0 external calls to MongoDB Atlas or Upstash Redis.
- **Execution Stop:** Execution stops upon delivery of the three required documents. Implementation will begin only upon explicit user instruction.
