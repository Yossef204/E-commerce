# PRODUCT API TRACEABILITY MATRIX (TC-P01 to TC-P221)

> **Audit Execution Date:** 2026-11-26  
> **Baseline Git Checkpoint:** >97a83c762d5635d55bd5e86c1920057f6f6f56  
> **Execution Mode:** STRICT READ-ONLY AUDIT  
> **Scope:** Full 221-case traceability mapping against codebase implementation and test suites.

---

# Product API Traceability Audit (TC-P01 to TC-P221)

## 1. Executive Summary & Exact Classification Counts

All 10 specs under `first-app/src/modules/product/` were audited (`product-validation-group1.spec.ts`, `product-authorization-group2.spec.ts`, `product-integrity-group3a.spec.ts`, `product-variants-group3b.spec.ts`, `product-variants-group3c.spec.ts`, `product-transactions-group3d.spec.ts`, `product-inventory-aggregation.spec.ts`, `storefront-product-restrictions.spec.ts`, `product.service.spec.ts`, `product.controller.spec.ts`).

**Critical Finding:** None of the 10 product specs execute Supertest HTTP requests against a bootstrapped NestJS application (`0` HTTP-level tests). Therefore, **no test case qualifies as `HTTP-PASS` or `HTTP-FAIL`**.

| Classification | Count | Percentage |
|---|---:|---:|
| `HTTP-PASS` | 0 | 0.0% |
| `HTTP-FAIL` | 0 | 0.0% |
| `UNIT-ONLY` | 71 | 32.1% |
| `UNCOVERED` | 135 | 61.1% |
| `BLOCKED` | 0 | 0.0% |
| `NEEDS-REVIEW` | 9 | 4.1% |
| `NOT-APPLICABLE` | 6 | 2.7% |
| **Total** | **221** | **100.0%** |

*(Note: Section 11 `POST /products/inventory/reserve` in the test plan contains unnumbered bullet cases between TC-P133 and TC-P134; `ReserveInventoryDto` validation and `reserveStockAtomic` business rules are unit/pipe-tested in `product-validation-group1.spec.ts` and `product-variants-group3c.spec.ts`, while concurrency/idempotency/order-ID checks remain untested.)*

*(Note on external E2E specs outside the 10 product specs: `test/brand-real-e2e.spec.ts` has 1 Supertest test hitting `POST /products` for cross-tenant brand 403, and `test/seller-entity-lifecycle-authorization.e2e-spec.ts` tests `productController.createProduct` through a simulated guard pipeline for pending/approved entities; neither is part of the 10 product specs.)*

---

## 2. Full 221-Case Traceability Matrix

### Section 2: `POST /products` — Create Product Draft (TC-P01 to TC-P44)
| Case ID | Endpoint & Method | Expected Status / Behavior | Existing Test File & Test Name | Test Level | Classification |
|---|---|---|---|---|---|
| P01 | `POST /products` | 201; SIMPLE draft created, `PENDING_APPROVAL`, linked to E1, stock 20, no unnecessary variants | `product.service.spec.ts`: "should create a product with PENDING_APPROVAL status and correct sellingEntityId for sellers"; `product-integrity-group3a.spec.ts`: "SIMPLE with zero variants (omitted): auto-generates 1 default variant", "SIMPLE with one variant: successfully created"; `product.controller.spec.ts`: "should delegate to productService.createProduct with user context and dto" | Unit / Controller | `UNIT-ONLY` |
| P02 | `POST /products` | 201; VARIABLE product with per-SKU variants, stock, prices | `product-integrity-group3a.spec.ts`: "VARIABLE with multiple variants: successfully created"; `product-variants-group3c.spec.ts`: "seeds availableStock with initialStock upon product creation", "sets variantId as string representation of variant._id during product creation"; `product-transactions-group3d.spec.ts`: "TX-P01: createProduct passes active session to productRepo.create and inventoryRepo.create" | Unit | `UNIT-ONLY` |
| P03 | `POST /products` | 400 (empty body `{}`) | None | None | `UNCOVERED` |
| P04 | `POST /products` | 400 (missing `title`) | None | None | `UNCOVERED` |
| P05 | `POST /products` | 400 (`title: ""`) | None | None | `UNCOVERED` |
| P06 | `POST /products` | 400 (`title: "   "` whitespace) — DTO `@IsNotEmpty()` allows whitespace; factory trims to `""` | None | None | `NEEDS-REVIEW` |
| P07 | `POST /products` | 400 (`title: 123`) | None | None | `UNCOVERED` |
| P08 | `POST /products` | 400 (`desc: 123`) | None | None | `UNCOVERED` |
| P09 | `POST /products` | 400 (`categoryId: "abc"`) | None | None | `UNCOVERED` |
| P10 | `POST /products` | 404 or 400 (non-existent `categoryId` ObjectId) — service throws 400 | `product.service.spec.ts`: "should throw BadRequestException if category does not exist"; `product-transactions-group3d.spec.ts`: "TX-P03: Pre-transaction validation aborts before session start" | Unit | `UNIT-ONLY` |
| P11 | `POST /products` | 400 (`subCategoryId` from different Category `<SUB2>`) — service never validates `subCategoryId` | None | None | `NEEDS-REVIEW` |
| P12 | `POST /products` | 404 or 400 (non-existent `brandId` ObjectId) — service throws 404 | None | None | `UNCOVERED` |
| P13 | `POST /products` | 400 (`productType: "UNKNOWN"`) | None | None | `UNCOVERED` |
| P14 | `POST /products` | Reject lowercase `productType: "simple"` | None | None | `UNCOVERED` |
| P15 | `POST /products` | 400 (`price: -100`) | None | None | `UNCOVERED` |
| P16 | `POST /products` | `price: 0` — DTO allows `@Min(0)`, but `product.service.ts` line 220 (`price || 100`) silently turns `0` into `100` for SIMPLE products | None | None | `NEEDS-REVIEW` |
| P17 | `POST /products` | 400 (`price: "1500"`) | None | None | `UNCOVERED` |
| P18 | `POST /products` | `price: 1500.5` (decimal) | None | None | `UNCOVERED` |
| P19 | `POST /products` | 400 (`initialStock: -5`) | None | None | `UNCOVERED` |
| P20 | `POST /products` | 400 (`initialStock: 2.5`) — DTO uses `@IsNumber()` without `@IsInt()` | None | None | `UNCOVERED` |
| P21 | `POST /products` | 400 (`initialStock: "20"`) | None | None | `UNCOVERED` |
| P22 | `POST /products` | 400 (`initialStock: 9007199254740992`) — DTO lacks `@Max(Number.MAX_SAFE_INTEGER)` | None | None | `UNCOVERED` |
| P23 | `POST /products` | 400 (`image: 123`) | None | None | `UNCOVERED` |
| P24 | `POST /products` | 400 (`images: "image.jpg"` not array) | None | None | `UNCOVERED` |
| P25 | `POST /products` | 400 (`images: [123]`) | None | None | `UNCOVERED` |
| P26 | `POST /products` | URL validation on `images: ["not-a-url"]` | None | None | `UNCOVERED` |
| P27 | `POST /products` | 400 (`variants: {}` not array) | None | None | `UNCOVERED` |
| P28 | `POST /products` | `variants: []` per VARIABLE/SIMPLE rules | `product-integrity-group3a.spec.ts`: "SIMPLE with zero variants (empty array): auto-generates 1 default variant", "VARIABLE with zero variants (empty array): throws BadRequestException" | Unit | `UNIT-ONLY` |
| P29 | `POST /products` | 400 (`variants: [null]`) | None | None | `UNCOVERED` |
| P30 | `POST /products` | 400 (variant without `sku`) | None | None | `UNCOVERED` |
| P31 | `POST /products` | 400 (variant without `price`) | None | None | `UNCOVERED` |
| P32 | `POST /products` | 400 (variant without `initialStock`) | `product-variants-group3c.spec.ts`: "4. rejects create variant payload without required initialStock" | Pipe (class-validator) | `UNIT-ONLY` |
| P33 | `POST /products` | 400 (variant `price: -1`) | None | None | `UNCOVERED` |
| P34 | `POST /products` | 400 (variant `initialStock: -1`) | None | None | `UNCOVERED` |
| P35 | `POST /products` | 400 (variant `initialStock: 1.5`) — `CreateVariantDto` lacks `@IsInt()` | None | None | `UNCOVERED` |
| P36 | `POST /products` | 400 (variant `attributes: "Red"` not object) | `product-integrity-group3a.spec.ts`: "rejects non-object attributes (arrays, primitives) with BadRequestException" | Unit | `UNIT-ONLY` |
| P37 | `POST /products` | 400 (variant `isActive: "true"` string) | None | None | `UNCOVERED` |
| P38 | `POST /products` | 400 or 409 (duplicate SKU in request) — throws 409 | `product.service.spec.ts`: "should throw ConflictException if duplicate SKUs are present in the creation request" | Unit | `UNIT-ONLY` |
| P39 | `POST /products` | 403 (V1 creates for E2, no product/inventory created) | `product.service.spec.ts`: "should reject if seller attempts to create product with different sellingEntityId" | Unit | `UNIT-ONLY` |
| P40 | `POST /products` | Reject non-existent `sellingEntityId` ObjectId | None | None | `UNCOVERED` |
| P41 | `POST /products` | Reject vendor of Pending/Deactivated entity | None (in 10 product specs) | None | `UNCOVERED` |
| P42 | `POST /products` | 403/401 (Customer C1 creates product) | None | None | `UNCOVERED` |
| P43 | `POST /products` | 401 (no token) | None | None | `UNCOVERED` |
| P44 | `POST /products` | Reject/strip extra fields (`approvalStatus`, `createdBy`) | None (top-level extra fields untested; only nested variant `_id` tested in group3b) | None | `UNCOVERED` |

### Section 3: `GET /products` — Admin Product Listing (TC-P45 to TC-P56)
| Case ID | Endpoint & Method | Expected Status / Behavior | Existing Test File & Test Name | Test Level | Classification |
|---|---|---|---|---|---|
| P45 | `GET /products` | No query parameters (both optional in `ListProductsQueryDto` -> 200 all) | `product-validation-group1.spec.ts`: "should allow omitted query parameters (both optional)", "should query MongoDB with no filter when status is ALL or omitted", "should handle omitted query in findAll without throwing"; `product.controller.spec.ts`: "should call productService.findAllForAdmin with no parameters" | Pipe / Unit / Controller | `UNIT-ONLY` |
| P46 | `GET /products` | `?status=ACTIVE` (without `approvalStatus`) | `product-validation-group1.spec.ts`: "should accept valid status query values", "should query MongoDB with approvalStatus: APPROVED when status is ACTIVE", "should handle ListProductsQueryDto with status alias in findAll"; `product.controller.spec.ts`: "should call productService.findAllForAdmin with status alias query" | Pipe / Unit / Controller | `UNIT-ONLY` |
| P47 | `GET /products` | `?approvalStatus=APPROVED` (without `status`) | `product-validation-group1.spec.ts`: "should accept valid approvalStatus enum values", "should query MongoDB with approvalStatus: APPROVED when status is APPROVED", "should handle ListProductsQueryDto with approvalStatus in findAll"; `product.controller.spec.ts`: "should call productService.findAllForAdmin with status query" | Pipe / Unit / Controller | `UNIT-ONLY` |
| P48 | `GET /products` | `?approvalStatus=APPROVED&status=ACTIVE` (combined query) | None (tested separately, not combined in one request) | None | `UNCOVERED` |
| P49 | `GET /products` | 400 (`?approvalStatus=UNKNOWN&status=ACTIVE`) | `product-validation-group1.spec.ts`: "should reject invalid approvalStatus enum values with BadRequestException", "should reject invalid status with BadRequestException when called directly" | Pipe / Unit | `UNIT-ONLY` |
| P50 | `GET /products` | 400 (`?approvalStatus=APPROVED&status=UNKNOWN`) | `product-validation-group1.spec.ts`: "should reject invalid status query values with BadRequestException" | Pipe | `UNIT-ONLY` |
| P51 | `GET /products` | Lowercase normalized (`?approvalStatus=approved&status=active`) | `product-validation-group1.spec.ts`: "should normalize lowercase approvalStatus to uppercase", "should normalize lowercase status to uppercase" | Pipe | `UNIT-ONLY` |
| P52 | `GET /products` | 400 (`?approvalStatus=&status=` empty strings) | `product-validation-group1.spec.ts`: "should reject empty approvalStatus query (?approvalStatus=)", "should reject empty status query (?status=)" | Pipe | `UNIT-ONLY` |
| P53 | `GET /products` | Duplicate query param (`?approvalStatus=APPROVED&approvalStatus=DRAFT&status=ACTIVE`) | None | None | `UNCOVERED` |
| P54 | `GET /products` | 401 (Admin without token) | None | None | `UNCOVERED` |
| P55 | `GET /products` | 403 (Vendor accesses `GET /products`) | `product-authorization-group2.spec.ts`: "RolesGuard strictly rejects SELLER and CUSTOMER with ForbiddenException on findAll" | Unit | `UNIT-ONLY` |
| P56 | `GET /products` | 403 (Customer accesses `GET /products`) | `product-authorization-group2.spec.ts`: "RolesGuard strictly rejects SELLER and CUSTOMER with ForbiddenException on findAll" | Unit | `UNIT-ONLY` |

### Section 4: `GET /products/admin/pending` (TC-P57 to TC-P62)
| Case ID | Endpoint & Method | Expected Status / Behavior | Existing Test File & Test Name | Test Level | Classification |
|---|---|---|---|---|---|
| P57 | `GET /products/admin/pending` | 200; only `PENDING_APPROVAL` products | `product.controller.spec.ts`: "should call productService.findAllForAdmin with PENDING_APPROVAL status"; `product-authorization-group2.spec.ts`: "findPending should have Roles metadata configured for ADMIN and SUPER_ADMIN" | Controller / Unit | `UNIT-ONLY` |
| P58 | `GET /products/admin/pending` | 200 + empty array when no pending products | None | None | `UNCOVERED` |
| P59 | `GET /products/admin/pending` | 403 (Vendor access) | `product-authorization-group2.spec.ts`: "findPending should have Roles metadata configured for ADMIN and SUPER_ADMIN" (metadata check only) | Unit | `UNIT-ONLY` |
| P60 | `GET /products/admin/pending` | 403 (Customer access) | `product-authorization-group2.spec.ts`: "findPending should have Roles metadata configured for ADMIN and SUPER_ADMIN" (metadata check only) | Unit | `UNIT-ONLY` |
| P61 | `GET /products/admin/pending` | 401 (no token) | None | None | `UNCOVERED` |
| P62 | `GET /products/admin/pending` | Approved/Rejected excluded from pending results | None (`findAllForAdmin('PENDING_APPROVAL')` query filter not tested in service specs) | None | `UNCOVERED` |

### Section 5: `GET /products/all` (TC-P63 to TC-P69)
| Case ID | Endpoint & Method | Expected Status / Behavior | Existing Test File & Test Name | Test Level | Classification |
|---|---|---|---|---|---|
| P63 | `GET /products/all` | 200 (Admin gets all products) | `product.controller.spec.ts`: "should call productService.findAllForAdmin with no parameters"; `product-authorization-group2.spec.ts`: "getAllProducts should have Roles metadata configured for ADMIN and SUPER_ADMIN"; `product-inventory-aggregation.spec.ts`: "should call findByProductIds once for multiple products" | Controller / Unit | `UNIT-ONLY` |
| P64 | `GET /products/all` | 403 (Vendor) | `product-authorization-group2.spec.ts`: "getAllProducts should have Roles metadata configured for ADMIN and SUPER_ADMIN" (metadata check only) | Unit | `UNIT-ONLY` |
| P65 | `GET /products/all` | 403 (Customer) | `product-authorization-group2.spec.ts`: "getAllProducts should have Roles metadata configured for ADMIN and SUPER_ADMIN" (metadata check only) | Unit | `UNIT-ONLY` |
| P66 | `GET /products/all` | 401 (no token) | None | None | `UNCOVERED` |
| P67 | `GET /products/all` | 200 + empty array on empty DB | `product-inventory-aggregation.spec.ts`: "should not call findByProductIds when product list is empty" | Unit | `UNIT-ONLY` |
| P68 | `GET /products/all` | Products from multiple entities visible to Admin | None | None | `UNCOVERED` |
| P69 | `GET /products/all` | Soft-deleted products policy | None (`ProductSchema` has no soft-delete; `deleteProduct` hard-deletes) | None | `NOT-APPLICABLE` |

### Section 6: `PATCH /products/{id}/approval` (TC-P70 to TC-P86)
| Case ID | Endpoint & Method | Expected Status / Behavior | Existing Test File & Test Name | Test Level | Classification |
|---|---|---|---|---|---|
| P70 | `PATCH /products/{id}/approval` | 200 (`approvalStatus: "APPROVED"`) | `product.service.spec.ts`: "should approve product and make it active on store upon admin approval"; `product.controller.spec.ts`: "should call productService.updateApprovalStatus" | Unit / Controller | `UNIT-ONLY` |
| P71 | `PATCH /products/{id}/approval` | 200 (`REJECTED` + `rejectionReason` saved, hidden from public) | `product.service.spec.ts`: "should reject product and store rejection reason upon admin rejection" | Unit | `UNIT-ONLY` |
| P72 | `PATCH /products/{id}/approval` | Transition to `DRAFT` | None | None | `UNCOVERED` |
| P73 | `PATCH /products/{id}/approval` | 400 (empty body `{}`) | None | None | `UNCOVERED` |
| P74 | `PATCH /products/{id}/approval` | 400 (missing `approvalStatus`) | None | None | `UNCOVERED` |
| P75 | `PATCH /products/{id}/approval` | 400 (invalid `approvalStatus`) | None | None | `UNCOVERED` |
| P76 | `PATCH /products/{id}/approval` | 400 (`approvalStatus: null`) | None | None | `UNCOVERED` |
| P77 | `PATCH /products/{id}/approval` | 400 (`rejectionReason` number) | None | None | `UNCOVERED` |
| P78 | `PATCH /products/{id}/approval` | 400 (empty `rejectionReason` with `REJECTED`) | `product.service.spec.ts`: "should throw BadRequestException if rejection reason is missing when rejecting" | Unit | `UNIT-ONLY` |
| P79 | `PATCH /products/{id}/approval` | `rejectionReason` sent with `APPROVED` | None | None | `UNCOVERED` |
| P80 | `PATCH /products/{id}/approval` | 400 (invalid ID) | None | None | `UNCOVERED` |
| P81 | `PATCH /products/{id}/approval` | 404 (non-existent ID) | None | None | `UNCOVERED` |
| P82 | `PATCH /products/{id}/approval` | Approve already Approved product (idempotent/reject) | None | None | `UNCOVERED` |
| P83 | `PATCH /products/{id}/approval` | 404/reject approving deleted product | None | None | `UNCOVERED` |
| P84 | `PATCH /products/{id}/approval` | 403 (Vendor) | None | None | `UNCOVERED` |
| P85 | `PATCH /products/{id}/approval` | 403 (Customer) | None | None | `UNCOVERED` |
| P86 | `PATCH /products/{id}/approval` | 401 (no token) | None | None | `UNCOVERED` |

### Section 7: `PATCH /products/{id}/status` (TC-P87 to TC-P94)
| Case ID | Endpoint & Method | Expected Status / Behavior | Existing Test File & Test Name | Test Level | Classification |
|---|---|---|---|---|---|
| P87 | `PATCH /products/{id}/status` | Valid `{ approvalStatus: "APPROVED", rejectionReason: "Test" }` | None | None | `UNCOVERED` |
| P88 | `PATCH /products/{id}/status` | 400 (`approvalStatus: "INVALID_STATUS"`) | None | None | `UNCOVERED` |
| P89 | `PATCH /products/{id}/status` | Change status after approval | None | None | `UNCOVERED` |
| P90 | `PATCH /products/{id}/status` | Change status while Pending | None | None | `UNCOVERED` |
| P91 | `PATCH /products/{id}/status` | 404 (non-existent product) | None | None | `UNCOVERED` |
| P92 | `PATCH /products/{id}/status` | 403 (Vendor non-owner) | None | None | `UNCOVERED` |
| P93 | `PATCH /products/{id}/status` | 403 (Customer) | None | None | `UNCOVERED` |
| P94 | `PATCH /products/{id}/status` | `{ "status": "INACTIVE" }` instead of `approvalStatus` — `ValidationPipe` (`forbidNonWhitelisted`) rejects `status` with 400 despite dead fallback in `ProductService`; endpoint aliases `/approval` | None | None | `NEEDS-REVIEW` |

### Section 8: `PATCH /products/{id}/approve` (TC-P95 to TC-P103)
| Case ID | Endpoint & Method | Expected Status / Behavior | Existing Test File & Test Name | Test Level | Classification |
|---|---|---|---|---|---|
| P95 | `PATCH /products/{id}/approve` | 200 (Admin approves Pending product) | `product.controller.spec.ts`: "should approve product status via service" | Controller | `UNIT-ONLY` |
| P96 | `PATCH /products/{id}/approve` | Admin approves Approved product (idempotent/reject) | None | None | `UNCOVERED` |
| P97 | `PATCH /products/{id}/approve` | Admin approves Rejected product | None | None | `UNCOVERED` |
| P98 | `PATCH /products/{id}/approve` | 400 (invalid ID) | None | None | `UNCOVERED` |
| P99 | `PATCH /products/{id}/approve` | 404 (non-existent ID) | None | None | `UNCOVERED` |
| P100 | `PATCH /products/{id}/approve` | Reject deleted product (404) | None | None | `UNCOVERED` |
| P101 | `PATCH /products/{id}/approve` | 403 (Vendor) | None | None | `UNCOVERED` |
| P102 | `PATCH /products/{id}/approve` | 403 (Customer) | None | None | `UNCOVERED` |
| P103 | `PATCH /products/{id}/approve` | 401 (no token) | None | None | `UNCOVERED` |

### Section 9: `PATCH /products/{id}/reject` (TC-P104 to TC-P111)
| Case ID | Endpoint & Method | Expected Status / Behavior | Existing Test File & Test Name | Test Level | Classification |
|---|---|---|---|---|---|
| P104 | `PATCH /products/{id}/reject` | 200 (Reject Pending product with `rejectionReason`) | `product.controller.spec.ts`: "should reject product status with reason via service" | Controller | `UNIT-ONLY` |
| P105 | `PATCH /products/{id}/reject` | Reject Approved product | None | None | `UNCOVERED` |
| P106 | `PATCH /products/{id}/reject` | Reject already Rejected product | None | None | `UNCOVERED` |
| P107 | `PATCH /products/{id}/reject` | 400 (invalid ID) | None | None | `UNCOVERED` |
| P108 | `PATCH /products/{id}/reject` | 404 (non-existent ID) | None | None | `UNCOVERED` |
| P109 | `PATCH /products/{id}/reject` | 403 (Vendor) | None | None | `UNCOVERED` |
| P110 | `PATCH /products/{id}/reject` | 403 (Customer) | None | None | `UNCOVERED` |
| P111 | `PATCH /products/{id}/reject` | 401 (no token) | None | None | `UNCOVERED` |

### Section 10: `PATCH /products/inventory/stock` (TC-P112 to TC-P133)
| Case ID | Endpoint & Method | Expected Status / Behavior | Existing Test File & Test Name | Test Level | Classification |
|---|---|---|---|---|---|
| P112 | `PATCH /products/inventory/stock` | 200 (`operation: "ADD"`, stock +10) | `product.service.spec.ts`: "should update stock for a specific SKU/variant successfully with ADD operation atomically"; `product.controller.spec.ts`: "should call productService.updateInventoryStock" | Unit / Controller | `UNIT-ONLY` |
| P113 | `PATCH /products/inventory/stock` | 200 (`operation: "SUBTRACT"`, stock -5) — `UpdateInventoryDto` only supports `'ADD' | 'SET'` | None | None | `NOT-APPLICABLE` |
| P114 | `PATCH /products/inventory/stock` | 400 (empty body `{}`) | None | None | `UNCOVERED` |
| P115 | `PATCH /products/inventory/stock` | 400 (missing `sku`) | None | None | `UNCOVERED` |
| P116 | `PATCH /products/inventory/stock` | 400 (`sku: ""`) | None | None | `UNCOVERED` |
| P117 | `PATCH /products/inventory/stock` | 404 (non-existent `sku`) | None | None | `UNCOVERED` |
| P118 | `PATCH /products/inventory/stock` | 400 (`quantity: 0`) | None | None | `UNCOVERED` |
| P119 | `PATCH /products/inventory/stock` | 400 (`quantity < 0`) | `product.service.spec.ts`: "should throw BadRequestException on negative stock values" | Unit | `UNIT-ONLY` |
| P120 | `PATCH /products/inventory/stock` | 400 (`quantity` decimal) | None | None | `UNCOVERED` |
| P121 | `PATCH /products/inventory/stock` | 400 (`quantity` string) | None | None | `UNCOVERED` |
| P122 | `PATCH /products/inventory/stock` | 400 (`quantity > MAX_SAFE_INTEGER`) | None | None | `UNCOVERED` |
| P123 | `PATCH /products/inventory/stock` | 400 (invalid `operation`) | None | None | `UNCOVERED` |
| P124 | `PATCH /products/inventory/stock` | Lowercase `operation` | None | None | `UNCOVERED` |
| P125 | `PATCH /products/inventory/stock` | 400 (`sku` number) | None | None | `UNCOVERED` |
| P126 | `PATCH /products/inventory/stock` | Extra fields rejected/ignored | None | None | `UNCOVERED` |
| P127 | `PATCH /products/inventory/stock` | Reject subtract > available stock — `SUBTRACT` operation does not exist | None | None | `NOT-APPLICABLE` |
| P128 | `PATCH /products/inventory/stock` | Reject `ADD` causing `MAX_SAFE_INTEGER` overflow | None | None | `UNCOVERED` |
| P129 | `PATCH /products/inventory/stock` | 403 (Vendor updates foreign entity SKU) | None | None | `UNCOVERED` |
| P130 | `PATCH /products/inventory/stock` | 403 (Customer updates stock) | None | None | `UNCOVERED` |
| P131 | `PATCH /products/inventory/stock` | Admin updates stock permissions | None | None | `UNCOVERED` |
| P132 | `PATCH /products/inventory/stock` | Update stock of inactive variant | None | None | `UNCOVERED` |
| P133 | `PATCH /products/inventory/stock` | 10 concurrent subtract requests — `SUBTRACT` operation does not exist on this endpoint (`SET` uses `__v` optimistic locking; `POST /inventory/reserve` handles atomic deductions) | None | None | `NOT-APPLICABLE` |

### Section 12: `GET /products/public` (TC-P134 to TC-P150)
| Case ID | Endpoint & Method | Expected Status / Behavior | Existing Test File & Test Name | Test Level | Classification |
|---|---|---|---|---|---|
| P134 | `GET /products/public` | 200 (valid `categoryId`) | `product.controller.spec.ts`: "should call productService.findApprovedProducts with categoryId"; `storefront-product-restrictions.spec.ts`: "TC-3DB-CAT-01: findPublicProducts should query only products from eligible merchants" | Controller / Unit | `UNIT-ONLY` |
| P135 | `GET /products/public` | Without `categoryId` (optional -> 200) | `product-authorization-group2.spec.ts`: "SEC-04: strictly omits historical rejectionReason from findPublicProducts responses"; `product-inventory-aggregation.spec.ts`: "should not enrich public product variants with availableStock or reservedStock" | Unit | `UNIT-ONLY` |
| P136 | `GET /products/public` | 400 (`?categoryId=` empty) — codebase silently ignores empty `categoryId` and returns 200 | None | None | `NEEDS-REVIEW` |
| P137 | `GET /products/public` | 400 (`?categoryId=abc` invalid) — codebase silently ignores invalid ObjectId and returns 200 | None | None | `NEEDS-REVIEW` |
| P138 | `GET /products/public` | 404 or empty array for non-existent Category | None | None | `UNCOVERED` |
| P139 | `GET /products/public` | 200 + empty array for Category with no products | None | None | `UNCOVERED` |
| P140 | `GET /products/public` | Pending products hidden | `storefront-product-restrictions.spec.ts`: "TC-3DB-CAT-01: findPublicProducts should query only products from eligible merchants" | Unit | `UNIT-ONLY` |
| P141 | `GET /products/public` | Rejected products hidden | `storefront-product-restrictions.spec.ts`: "TC-3DB-CAT-01: findPublicProducts should query only products from eligible merchants"; `product-authorization-group2.spec.ts`: "SEC-04: strictly omits historical rejectionReason from findPublicProducts responses" | Unit | `UNIT-ONLY` |
| P142 | `GET /products/public` | Draft products hidden | `storefront-product-restrictions.spec.ts`: "TC-3DB-CAT-01: findPublicProducts should query only products from eligible merchants" | Unit | `UNIT-ONLY` |
| P143 | `GET /products/public` | Approved products visible | `storefront-product-restrictions.spec.ts`: "TC-3DB-CAT-01: findPublicProducts should query only products from eligible merchants" | Unit | `UNIT-ONLY` |
| P144 | `GET /products/public` | Inactive products hidden (`ProductSchema` has no standalone `isActive` field; `isActive` is a virtual of `approvalStatus === 'APPROVED'`) | None | None | `NOT-APPLICABLE` |
| P145 | `GET /products/public` | Products from unapproved/suspended Entity hidden | `storefront-product-restrictions.spec.ts`: "TC-3DB-CAT-01: findPublicProducts should query only products from eligible merchants", "TC-3DB-CAT-01b: findPublicProducts with specific suspended store filter should return empty list" | Unit | `UNIT-ONLY` |
| P146 | `GET /products/public` | Inactive variants excluded from purchasable options | None (`findPublicProducts` inactive-variant filter not unit-tested) | None | `UNCOVERED` |
| P147 | `GET /products/public` | Out-of-stock products display policy | None | None | `UNCOVERED` |
| P148 | `GET /products/public` | Customer without token (truly public) | None | None | `UNCOVERED` |
| P149 | `GET /products/public` | Admin calls Public Catalog -> public approved only | None | None | `UNCOVERED` |
| P150 | `GET /products/public` | Unapproved product unreachable via Public Catalog | `storefront-product-restrictions.spec.ts`: "TC-3DB-CAT-01: findPublicProducts should query only products from eligible merchants" | Unit | `UNIT-ONLY` |

### Section 13: `GET /products/entity/{id}` (TC-P151 to TC-P160)
| Case ID | Endpoint & Method | Expected Status / Behavior | Existing Test File & Test Name | Test Level | Classification |
|---|---|---|---|---|---|
| P151 | `GET /products/entity/{id}` | 200 (valid Entity) | `product.controller.spec.ts`: "should call productService.findEntityProducts with entity ID"; `product-authorization-group2.spec.ts`: "allows Seller to view their OWN entity products", "allows Platform Admin (ADMIN / SUPER_ADMIN) to view any entity products"; `product-inventory-aggregation.spec.ts`: "should batch-fetch inventory and enrich entity products" | Controller / Unit | `UNIT-ONLY` |
| P152 | `GET /products/entity/{id}` | Non-existent Entity | None | None | `UNCOVERED` |
| P153 | `GET /products/entity/{id}` | 400 (invalid Entity ID) | None | None | `UNCOVERED` |
| P154 | `GET /products/entity/{id}` | 200 + empty array (Entity without products) | None | None | `UNCOVERED` |
| P155 | `GET /products/entity/{id}` | Entity with Pending/Approved/Rejected products | None | None | `UNCOVERED` |
| P156 | `GET /products/entity/{id}` | 403 (Vendor V1 requests E2 products) | `product-authorization-group2.spec.ts`: "strictly forbids Seller from viewing another entity products (IDOR defense)" | Controller | `UNIT-ONLY` |
| P157 | `GET /products/entity/{id}` | 403 (Customer requests Entity products) | `product-authorization-group2.spec.ts`: "strictly forbids Customer from accessing entity products endpoint" | Controller | `UNIT-ONLY` |
| P158 | `GET /products/entity/{id}` | 403 (Vendor without relation to Entity) | `product-authorization-group2.spec.ts`: "strictly forbids Seller with missing or null sellingEntityId" | Controller | `UNIT-ONLY` |
| P159 | `GET /products/entity/{id}` | Deactivated Entity visibility | None | None | `UNCOVERED` |
| P160 | `GET /products/entity/{id}` | 401 (no token) | None | None | `UNCOVERED` |

### Section 14: `PATCH /products/{id}` — Update Product (TC-P161 to TC-P192)
| Case ID | Endpoint & Method | Expected Status / Behavior | Existing Test File & Test Name | Test Level | Classification |
|---|---|---|---|---|---|
| P161 | `PATCH /products/{id}` | 200 (update `title`) | `product.service.spec.ts`: "should allow seller to update their own product"; `product-variants-group3b.spec.ts`: "persists metadata without updating variants and returns exact original variants with every field intact"; `product.controller.spec.ts`: "should call productService.updateProduct with id, dto, and user context" | Unit / Controller | `UNIT-ONLY` |
| P162 | `PATCH /products/{id}` | 200 (update `description` / `desc`) | `product-variants-group3b.spec.ts`: "persists metadata without updating variants and returns exact original variants with every field intact" | Unit | `UNIT-ONLY` |
| P163 | `PATCH /products/{id}` | 200 (update `image`, `images`, `subImages`) | None | None | `UNCOVERED` |
| P164 | `PATCH /products/{id}` | Update top-level `price` (`{ price: 2000 }`) — `UpdateProductDto` accepts `price` but `ProductService.updateProduct` ignores top-level `price` | None | None | `NEEDS-REVIEW` |
| P165 | `PATCH /products/{id}` | Update `categoryId` / `subCategoryId` | None | None | `UNCOVERED` |
| P166 | `PATCH /products/{id}` | Empty body `{}` (400 or documented no-op) | None | None | `UNCOVERED` |
| P167 | `PATCH /products/{id}` | 400 (`title: ""`) | None | None | `UNCOVERED` |
| P168 | `PATCH /products/{id}` | 400 (`price: -1`) | None | None | `UNCOVERED` |
| P169 | `PATCH /products/{id}` | `price` decimal | None | None | `UNCOVERED` |
| P170 | `PATCH /products/{id}` | 400 (invalid `categoryId`) | None | None | `UNCOVERED` |
| P171 | `PATCH /products/{id}` | 400 (`subCategoryId` from wrong Category) — `updateProduct` ignores/never validates `subCategoryId` | None | None | `NEEDS-REVIEW` |
| P172 | `PATCH /products/{id}` | Invalid `image` URL | None | None | `UNCOVERED` |
| P173 | `PATCH /products/{id}` | 400 (`images` not array) | None | None | `UNCOVERED` |
| P174 | `PATCH /products/{id}` | 400 (invalid `productType`) | None | None | `UNCOVERED` |
| P175 | `PATCH /products/{id}` | 400 or 409 (duplicate SKU in `variants`) | `product-variants-group3b.spec.ts`: "rejects duplicate SKUs within update request with ConflictException" | Unit | `UNIT-ONLY` |
| P176 | `PATCH /products/{id}` | Change `SIMPLE` -> `VARIABLE` without variants | `product-integrity-group3a.spec.ts`: "ProductType changed on update: SIMPLE (1 variant) changed to VARIABLE succeeds", "VARIABLE product update with empty variants array: throws BadRequestException" | Unit | `UNIT-ONLY` |
| P177 | `PATCH /products/{id}` | Change `VARIABLE` -> `SIMPLE` with variants safely | `product-integrity-group3a.spec.ts`: "ProductType changed on update: VARIABLE (2 variants) changed to SIMPLE without updating variants throws BadRequestException", "ProductType changed on update: VARIABLE (2 variants) changed to SIMPLE while reducing to 1 variant succeeds with soft-retirement when reservedStock === 0 (Group 3D)", "ProductType changed on update: VARIABLE changed to SIMPLE rejects with ConflictException when omitted variant has active reservations (reservedStock > 0)" | Unit | `UNIT-ONLY` |
| P178 | `PATCH /products/{id}` | 200 (Vendor updates own product) | `product.service.spec.ts`: "should allow seller to update their own product" | Unit | `UNIT-ONLY` |
| P179 | `PATCH /products/{id}` | 403 (Vendor updates foreign product) | `product.service.spec.ts`: "should throw ForbiddenException if seller attempts to update another vendor product" | Unit | `UNIT-ONLY` |
| P180 | `PATCH /products/{id}` | 403 (Customer updates product) | None | None | `UNCOVERED` |
| P181 | `PATCH /products/{id}` | 200 (Admin updates any product) | `product.service.spec.ts`: "should allow SUPER_ADMIN to bypass ownership checks" | Unit | `UNIT-ONLY` |
| P182 | `PATCH /products/{id}` | Prevent ownership forgery via update (`sellingEntityId`) | None | None | `UNCOVERED` |
| P183 | `PATCH /products/{id}` | Update Approved product resets to `PENDING_APPROVAL` | `product.service.spec.ts`: "should allow seller to update their own product" | Unit | `UNIT-ONLY` |
| P184 | `PATCH /products/{id}` | Update Rejected product (resubmit for approval) | None | None | `UNCOVERED` |
| P185 | `PATCH /products/{id}` | Update Pending product | None | None | `UNCOVERED` |
| P186 | `PATCH /products/{id}` | Reject `approvalStatus` in update payload | None | None | `UNCOVERED` |
| P187 | `PATCH /products/{id}` | Inventory integrity: variant price change does not alter/corrupt inventory/reservations | `product-variants-group3c.spec.ts`: "ignores initialStock during update of existing variants and does NOT modify inventory stock" | Unit | `UNIT-ONLY` |
| P188 | `PATCH /products/{id}` | Inventory integrity: variant deletion rejected when `reservedStock > 0` | `product-variants-group3c.spec.ts`: "rejects omitting a variant when reservedStock > 0 with ConflictException (409)"; `product-transactions-group3d.spec.ts`: "TX-P06: Reject variant deletion with active reservations throws 409 Conflict and retains variant" | Unit / Real ReplSet | `UNIT-ONLY` |
| P189 | `PATCH /products/{id}` | Inventory integrity: existing variant SKU immutable (409) | `product-variants-group3b.spec.ts`: "rejects explicit-ID SKU rename even to an unused SKU with ConflictException (PT-04)"; `product-variants-group3c.spec.ts`: "rejects SKU rename of an existing variant with ConflictException (409) even if stock is 0" | Unit | `UNIT-ONLY` |
| P190 | `PATCH /products/{id}` | Inventory integrity: concurrent checkout reservation vs variant retirement race fencing | `product-transactions-group3d.spec.ts`: "TX-P09: Concurrent checkout vs variant retirement race fencing serializes safely" | Real ReplSet | `UNIT-ONLY` |
| P191 | `PATCH /products/{id}` | Inventory integrity: transactional rollback on update failure | `product-transactions-group3d.spec.ts`: "TX-P08: Rollback product update when write operation fails inside transaction" | Real ReplSet | `UNIT-ONLY` |
| P192 | `PATCH /products/{id}` | Inventory integrity: existing `Order` records unaffected by product/variant updates | None (no `Order` collection tests in the 10 product specs) | None | `UNCOVERED` |

### Section 15: `DELETE /products/{id}` (TC-P193 to TC-P205)
| Case ID | Endpoint & Method | Expected Status / Behavior | Existing Test File & Test Name | Test Level | Classification |
|---|---|---|---|---|---|
| P193 | `DELETE /products/{id}` | 200 (Vendor deletes own product) | `product.service.spec.ts`: "should delete product and cleanup associated inventories"; `product.controller.spec.ts`: "should call productService.deleteProduct with id and user context" | Unit / Controller | `UNIT-ONLY` |
| P194 | `DELETE /products/{id}` | 403 (Vendor deletes foreign product) | None | None | `UNCOVERED` |
| P195 | `DELETE /products/{id}` | 403 (Customer deletes product) | None | None | `UNCOVERED` |
| P196 | `DELETE /products/{id}` | Admin deletes product | None | None | `UNCOVERED` |
| P197 | `DELETE /products/{id}` | 400 (invalid ID) | None | None | `UNCOVERED` |
| P198 | `DELETE /products/{id}` | 404 (non-existent ID) | None | None | `UNCOVERED` |
| P199 | `DELETE /products/{id}` | Delete twice -> 404 or idempotent | None | None | `UNCOVERED` |
| P200 | `DELETE /products/{id}` | Deleted Approved product disappears from Public Catalog | None | None | `UNCOVERED` |
| P201 | `DELETE /products/{id}` | Cleans up Inventory records safely | `product.service.spec.ts`: "should delete product and cleanup associated inventories" | Unit | `UNIT-ONLY` |
| P202 | `DELETE /products/{id}` | Past Orders history not broken | None | None | `UNCOVERED` |
| P203 | `DELETE /products/{id}` | Prevent deletion when active Reservation exists (409) | `product.service.spec.ts`: "should throw ConflictException if product has active reserved stock" | Unit | `UNIT-ONLY` |
| P204 | `DELETE /products/{id}` | Delete multi-variant Product without orphan records | None | None | `UNCOVERED` |
| P205 | `DELETE /products/{id}` | Delete unshared Product images — `deleteProduct` never deletes images from storage | None | None | `NEEDS-REVIEW` |

### Section 16: `GET /products/{id}` — Product Details (TC-P206 to TC-P221)
| Case ID | Endpoint & Method | Expected Status / Behavior | Existing Test File & Test Name | Test Level | Classification |
|---|---|---|---|---|---|
| P206 | `GET /products/{id}` | 200 (existing Product) | `product-authorization-group2.spec.ts`: "APPROVED product: returns 200 OK for anonymous visitor without token"; `product-inventory-aggregation.spec.ts`: "should return stock = availableStock from the Inventory collection"; `product.controller.spec.ts`: "should call productService.findById with product id" | Controller / Unit | `UNIT-ONLY` |
| P207 | `GET /products/{id}` | 400 (invalid ID) | None | None | `UNCOVERED` |
| P208 | `GET /products/{id}` | 404 (non-existent ID) | None | None | `UNCOVERED` |
| P209 | `GET /products/{id}` | Pending product hidden from customer (404) | `product-authorization-group2.spec.ts`: "PENDING_APPROVAL product: returns 404 for anonymous visitor without token", "PENDING_APPROVAL product: returns 404 for customer visitor" | Controller | `UNIT-ONLY` |
| P210 | `GET /products/{id}` | Rejected product hidden from customer (404) | `product-authorization-group2.spec.ts`: "REJECTED product: returns 404 for public and unrelated users" | Controller | `UNIT-ONLY` |
| P211 | `GET /products/{id}` | Draft product hidden from customer (404) | None (`DRAFT` status not explicitly tested in `findById` specs) | None | `UNCOVERED` |
| P212 | `GET /products/{id}` | Approved product visible to customer | `product-authorization-group2.spec.ts`: "APPROVED product: returns 200 OK for customer with valid token"; `storefront-product-restrictions.spec.ts`: "getProductDetails returns product for eligible merchant" | Controller / Unit | `UNIT-ONLY` |
| P213 | `GET /products/{id}` | Inactive product hidden from customer (`ProductSchema` has no standalone `isActive` field; `isActive` is a virtual of `approvalStatus === 'APPROVED'`) | None | None | `NOT-APPLICABLE` |
| P214 | `GET /products/{id}` | Product from unapproved/suspended Entity hidden (404) | `storefront-product-restrictions.spec.ts`: "TC-3DB-DET-01: findById for suspended merchant product should throw 404 for public customer" | Unit | `UNIT-ONLY` |
| P215 | `GET /products/{id}` | Vendor views own product details | `product-authorization-group2.spec.ts`: "PENDING_APPROVAL product: allows Active Owner Seller (Seller A) with current tokenVersion to view product", "REJECTED product: reveals rejectionReason ONLY to product owner and platform admin"; `storefront-product-restrictions.spec.ts`: "TC-3DB-DET-02b: findById should return details to owner merchant even if suspended" | Controller / Unit | `UNIT-ONLY` |
| P216 | `GET /products/{id}` | Vendor requests foreign entity product (404 for non-approved / public-sanitized for approved) | `product-authorization-group2.spec.ts`: "PENDING_APPROVAL product: returns 404 for unrelated seller (Seller B)", "REJECTED product: returns 404 for public and unrelated users"; `storefront-product-restrictions.spec.ts`: "TC-3DB-DET-01b: findById for non-owner vendor should throw 404 for suspended merchant product" | Controller / Unit | `UNIT-ONLY` |
| P217 | `GET /products/{id}` | Customer views public data only (stripped sensitive fields & `rejectionReason`) | `product-authorization-group2.spec.ts`: "APPROVED product: returns 200 OK for customer with valid token", "strictly strips private SellingEntity financial & legal fields from responses" | Controller / Unit | `UNIT-ONLY` |
| P218 | `GET /products/{id}` | Admin views any product details | `product-authorization-group2.spec.ts`: "PENDING_APPROVAL product: allows Active Platform Admin with current tokenVersion to view product", "REJECTED product: reveals rejectionReason ONLY to product owner and platform admin"; `storefront-product-restrictions.spec.ts`: "TC-3DB-DET-02: findById should return full details to platform admin even if merchant is suspended" | Controller / Unit | `UNIT-ONLY` |
| P219 | `GET /products/{id}` | 404 (deleted product) | None | None | `UNCOVERED` |
| P220 | `GET /products/{id}` | Product with Variants returns accurate SKU, price, stock | `product-inventory-aggregation.spec.ts`: "should return stock = sum of availableStock from active variants", "should exclude inactive variant availableStock from the total", "should not mix reservedStock into the stock total" | Unit | `UNIT-ONLY` |
| P221 | `GET /products/{id}` | Product without Variants serializes cleanly | `product-inventory-aggregation.spec.ts`: "should return stock = 0 for a product with empty variants array" | Unit | `UNIT-ONLY` |