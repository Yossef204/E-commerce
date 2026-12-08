# PRODUCT API — BATCH 2A TEST TRACEABILITY & VERIFICATION MATRIX

**Execution Mode:** STRICT READ-ONLY SCOPE VERIFICATION  
**Scope:** Batch 2A (Sub-Batch 2A-A: Approval Contract & Sub-Batch 2A-B: Category Integrity)  
**Baseline Checkpoint:** `7697a83c762d5635d55bd5e86c1920057f6f6f56`  
**Date:** 2026-11-26  
**Execution Environment:** Isolated In-Memory ReplSet (`isolated-test-harness.ts`)

---

## 1. Test Matrix Overview

This matrix maps all test cases affected by, or introduced in, **Batch 2A**. It reconciles test cases from `product_api_test_plan.md` (Sections 1, 7, 11, and 12) with the isolated HTTP E2E execution harness established in Batch ISOLATION.

```
+----------------------------------------------------------------------------------------------------+
|                                    BATCH 2A TEST SUITE COVERAGE                                    |
+----------------------------------------------------------------------------------------------------+
| Sub-Batch 2A-A (Approval API):                                                                     |
| - TC-P87 to TC-P94 (Approval status mutation via canonical /approval and legacy alias /status)    |
| - TC-P95 to TC-P103 (/approve convenience endpoint)                                                |
| - TC-P104 to TC-P111 (/reject convenience endpoint)                                               |
|                                                                                                    |
| Sub-Batch 2A-B (Category Integrity):                                                              |
| - TC-P09 to TC-P11 (Product creation category validation & subcategory domain reconciliation)      |
| - TC-P134 to TC-P139 (Category-scoped product listing & filtering)                                |
| - TC-P170 to TC-P171 (Product update category mutation & referential constraints)                  |
| - Category Deletion Referential Integrity Guard (CategoryService.remove vs Product association)    |
+----------------------------------------------------------------------------------------------------+
```

---

## 2. Sub-Batch 2A-A: Approval API Contract Test Cases

| Case ID | Route & Method | Caller Role / Auth | Test Payload / Query | Expected Status | Detailed Assertion / Error Message | Target Suite |
| :--- | :--- | :--- | :--- | :---: | :--- | :--- |
| **TC-P87** | `PATCH /products/:id/status` | `SUPER_ADMIN` | `{"approvalStatus": "APPROVED", "rejectionReason": "Valid"}` | **200 OK** | Legacy route alias accepts canonical payload; updates `approvalStatus: APPROVED` | `product-approval-contract.e2e-spec.ts` |
| **TC-P87-CANON** | `PATCH /products/:id/approval` | `SUPER_ADMIN` | `{"approvalStatus": "APPROVED"}` | **200 OK** | Canonical route accepts payload; sets `approvalStatus: APPROVED`, clears `rejectionReason` | `product-approval-contract.e2e-spec.ts` |
| **TC-P88** | `PATCH /products/:id/approval` | `SUPER_ADMIN` | `{"approvalStatus": "REJECTED", "rejectionReason": "Poor image quality"}` | **200 OK** | Product rejected; stores `rejectionReason: "Poor image quality"` | `product-approval-contract.e2e-spec.ts` |
| **TC-P89** | `PATCH /products/:id/approval` | `SUPER_ADMIN` | `{"approvalStatus": "REJECTED", "rejectionReason": ""}` | **400 Bad Request** | `Rejection reason is mandatory when rejecting a product` | `product-approval-contract.e2e-spec.ts` |
| **TC-P90** | `PATCH /products/:id/approval` | `SUPER_ADMIN` | `{"approvalStatus": "INVALID_STATUS"}` | **400 Bad Request** | `approvalStatus must be one of the following values: DRAFT, PENDING_APPROVAL, APPROVED, REJECTED` | `product-approval-contract.e2e-spec.ts` |
| **TC-P91** | `PATCH /products/:id/approval` | `SUPER_ADMIN` | `{}` (Empty body) | **400 Bad Request** | `approvalStatus should not be empty` | `product-approval-contract.e2e-spec.ts` |
| **TC-P92** | `PATCH /products/:id/approval` | `SUPER_ADMIN` | Nonexistent `productId` | **404 Not Found** | `Product not found` | `product-approval-contract.e2e-spec.ts` |
| **TC-P93** | `PATCH /products/:id/approval` | `SELLER` | `{"approvalStatus": "APPROVED"}` | **403 Forbidden** | Seller cannot approve own or others' products (missing `PRODUCT_APPROVE`) | `product-approval-contract.e2e-spec.ts` |
| **TC-P94** | `PATCH /products/:id/status` | `SUPER_ADMIN` | `{"status": "INACTIVE"}` | **400 Bad Request** | `property status should not exist` (Strict DTO whitelist rejection) | `product-approval-contract.e2e-spec.ts` |
| **TC-P95** | `PATCH /products/:id/approve` | `SUPER_ADMIN` | None (Parameter only) | **200 OK** | Direct convenience endpoint sets `approvalStatus: APPROVED` | `product-approval-contract.e2e-spec.ts` |
| **TC-P96** | `PATCH /products/:id/approve` | `CUSTOMER` | None | **403 Forbidden** | Customer forbidden from approving | `product-approval-contract.e2e-spec.ts` |
| **TC-P97** | `PATCH /products/:id/approve` | Anonymous (No JWT) | None | **401 Unauthorized** | Missing JWT authentication guard | `product-approval-contract.e2e-spec.ts` |
| **TC-P104** | `PATCH /products/:id/reject` | `SUPER_ADMIN` | `{"rejectionReason": "Prohibited item"}` | **200 OK** | Direct convenience endpoint sets `approvalStatus: REJECTED` | `product-approval-contract.e2e-spec.ts` |
| **TC-P105** | `PATCH /products/:id/reject` | `SELLER` | `{"rejectionReason": "Self reject"}` | **403 Forbidden** | Seller cannot reject products | `product-approval-contract.e2e-spec.ts` |
| **TC-P106** | `PATCH /products/:id/reject` | Anonymous (No JWT) | `{"rejectionReason": "No auth"}` | **401 Unauthorized** | Missing JWT authentication guard | `product-approval-contract.e2e-spec.ts` |

---

## 3. Sub-Batch 2A-B: Category Integrity Test Cases

| Case ID | Route & Method | Caller Role / Auth | Test Payload / Query | Expected Status | Detailed Assertion / Error Message | Target Suite |
| :--- | :--- | :--- | :--- | :---: | :--- | :--- |
| **TC-P09** | `POST /products` | `SELLER_A` | `{"categoryId": "abc", ...}` | **400 Bad Request** | `Invalid category ID format` | `product-category-integrity.e2e-spec.ts` |
| **TC-P10** | `POST /products` | `SELLER_A` | `{"categoryId": "600000000000000000000001", ...}` | **400 Bad Request** | `Category does not exist` | `product-category-integrity.e2e-spec.ts` |
| **TC-P11** | `POST /products` | `SELLER_A` | `{"subCategoryId": "600000000000000000000002", ...}` | **400 / N/A** | Classified as `NOT-APPLICABLE` (SubCategory domain entity un-implemented) or rejected if validation added | `product-category-integrity.e2e-spec.ts` |
| **TC-P134** | `GET /products/category/:id` | `CUSTOMER` (Public) | Valid `categoryId` | **200 OK** | Returns array of approved products belonging to category | `product-category-integrity.e2e-spec.ts` |
| **TC-P135** | `GET /products/category/` | `CUSTOMER` (Public) | Missing category ID | **404 Not Found** | Unmatched route (handled by NestJS router) | `product-category-integrity.e2e-spec.ts` |
| **TC-P136** | `GET /products/category/` | `CUSTOMER` (Public) | Empty whitespace `:id` | **400 Bad Request** | `Invalid category ID format` | `product-category-integrity.e2e-spec.ts` |
| **TC-P137** | `GET /products/category/:id` | `CUSTOMER` (Public) | Malformed `:id` (`"invalid-id"`) | **400 Bad Request** | `Invalid category ID format` | `product-category-integrity.e2e-spec.ts` |
| **TC-P138** | `GET /products/category/:id` | `CUSTOMER` (Public) | Nonexistent valid ObjectId | **200 OK** / `[]` | Returns empty array (no products associated) | `product-category-integrity.e2e-spec.ts` |
| **TC-P139** | `GET /products/category/:id` | `CUSTOMER` (Public) | Valid category with 0 products | **200 OK** / `[]` | Returns empty array | `product-category-integrity.e2e-spec.ts` |
| **TC-P170** | `PATCH /products/:id` | `SELLER_A` (Owner) | `{"categoryId": "invalid-id"}` | **400 Bad Request** | `Invalid category ID format` | `product-category-integrity.e2e-spec.ts` |
| **TC-P170-NE** | `PATCH /products/:id` | `SELLER_A` (Owner) | `{"categoryId": "600000000000000000000001"}` | **400 Bad Request** | `Category does not exist` | `product-category-integrity.e2e-spec.ts` |
| **TC-P171** | `PATCH /products/:id` | `SELLER_A` (Owner) | `{"subCategoryId": "600000000000000000000002"}` | **400 / N/A** | Classified as `NOT-APPLICABLE` (SubCategory domain entity un-implemented) | `product-category-integrity.e2e-spec.ts` |
| **TC-CAT-BRAND**| `POST /products` | `SELLER_A` | Valid `categoryId`, but `brandId` belongs to different category | **400 Bad Request** | `Selected brand is not associated with the specified category` | `product-category-integrity.e2e-spec.ts` |
| **TC-CAT-DEL-REF**| `DELETE /category/:id` | `SUPER_ADMIN` | Category has active products | **409 Conflict** | `Cannot delete category because it is associated with existing products` | `product-category-integrity.e2e-spec.ts` |
| **TC-CAT-DEL-OK** | `DELETE /category/:id` | `SUPER_ADMIN` | Category has 0 products | **200 OK** | Deletion succeeds; returns `{ success: true, message: "Category removed successfully" }` | `product-category-integrity.e2e-spec.ts` |

---

## 4. Test Harness Integration Requirements

All test cases in this matrix will be implemented in dedicated E2E test suites inside `first-app/test/`:
1. `first-app/test/product-approval-contract.e2e-spec.ts` (Sub-Batch 2A-A)
2. `first-app/test/product-category-integrity.e2e-spec.ts` (Sub-Batch 2A-B)

### Required Test Harness Hooks
Both suites will utilize the verified `isolated-test-harness.ts`:
- `startIsolatedReplSet()`: Spawns ephemeral in-memory MongoDB replica set.
- `createIsolatedTestApp()`: Boots NestJS application with in-memory Redis/Cache mocks and loopback host assertions.
- `seedDefaultE2EFixtures()`: Pre-seeds authoritative users (`SUPER_ADMIN`, `SELLER_A`, `SELLER_B`, `CUSTOMER`), authorized entities, and base category.
- `stopIsolatedReplSet()`: Shuts down ephemeral replica set cleanly on test teardown.

Zero external connections to MongoDB Atlas or Upstash Redis will occur.
