# PRODUCT API — BATCH 2C TEST MATRIX (REMAINING 115 CASES)

**Execution Mode:** STRICT READ-ONLY AUDIT  
**Baseline Git Checkpoint:** `7697a83c762d5635d55bd5e86c1920057f6f6f56`  
**Scope:** Exhaustive Case-by-Case Traceability of All 115 Remaining Test Cases (from the 221-Case Baseline).

---

## 1. Traceability Matrix Structure

Every remaining test case is reconciled against the original baseline numbering and classified into:
- **Category 1:** Already implemented and needs HTTP coverage only (`87 cases`)
- **Category 2:** Missing implementation — confirmed defect (`16 cases`)
- **Category 3:** Not applicable — feature does not exist (`7 cases`)
- **Category 4:** Blocked by another dependency (`0 cases`)
- **Category 5:** Duplicate or superseded test case (`5 cases`)

---

## 2. Section 2: `POST /products` — Product Creation Draft (33 Remaining Cases)

| Original ID | Endpoint & Expected Behavior | Current Implementation Location | Existing Test Coverage | Actual Gap | Required Action | Classification & Risk |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **TC-P03** | `POST /products`<br/>Empty body `{}` returns 400 | `create-product.dto.ts:16-78`<br/>`@IsNotEmpty()` on `title`, `categoryId` | None at HTTP layer | Needs isolated HTTP request asserting 400 | Add HTTP assertion verifying validation failure response | **Category 1**<br/>Risk: Low |
| **TC-P04** | `POST /products`<br/>Missing `title` returns 400 | `create-product.dto.ts:19`<br/>`@IsString() @IsNotEmpty() title` | None at HTTP layer | Needs isolated HTTP request asserting 400 | Add HTTP test verifying missing `title` rejection | **Category 1**<br/>Risk: Low |
| **TC-P05** | `POST /products`<br/>Empty string `title: ""` returns 400 | `create-product.dto.ts:18`<br/>`@IsNotEmpty()` | None at HTTP layer | Needs isolated HTTP request asserting 400 | Add HTTP test verifying empty string `title` rejection | **Category 1**<br/>Risk: Low |
| **TC-P06** | `POST /products`<br/>Whitespace `title: "   "` returns 400 | `create-product.dto.ts:19`<br/>`product.factory.ts:14` | Unit only in factory | DTO lacks `@Transform(trim)` or `@Matches(/\S/)`; whitespace passes DTO and trims silently in factory | Add `@Transform(({ value }) => typeof value === 'string' ? value.trim() : value)` to `CreateProductDto.title` | **Category 2** (Defect)<br/>Risk: Low |
| **TC-P07** | `POST /products`<br/>Numeric `title: 123` returns 400 | `create-product.dto.ts:17`<br/>`@IsString()` | None at HTTP layer | Needs isolated HTTP request asserting 400 | Add HTTP test verifying numeric `title` rejection | **Category 1**<br/>Risk: Low |
| **TC-P08** | `POST /products`<br/>Numeric `desc: 123` returns 400 | `create-product.dto.ts:21`<br/>`@IsString()` | None at HTTP layer | Needs isolated HTTP request asserting 400 | Add HTTP test verifying numeric `desc` rejection | **Category 1**<br/>Risk: Low |
| **TC-P09** | `POST /products`<br/>Malformed `categoryId: "abc"` returns 400 | `create-product.dto.ts:29`<br/>`@IsMongoId()` | None at HTTP layer | Needs isolated HTTP request asserting 400 | Add HTTP test verifying invalid ObjectId format rejection | **Category 1**<br/>Risk: Low |
| **TC-P11** | `POST /products`<br/>`subCategoryId` from different Category returns 400 | `create-product.dto.ts:33`<br/>`product.service.ts:146` | None | Service never validates `subCategoryId` against `categoryId` hierarchy | Add cross-category validation in `ProductService.createProduct` | **Category 2** (Defect)<br/>Risk: Medium |
| **TC-P12** | `POST /products`<br/>Non-existent `brandId` returns 404 | `product.service.ts:165`<br/>`throw new NotFoundException(...)` | None at HTTP layer | Service throws 404; lacks HTTP verification | Add HTTP test asserting 404 on unknown brand ObjectId | **Category 1**<br/>Risk: Low |
| **TC-P13** | `POST /products`<br/>Invalid `productType: "UNKNOWN"` returns 400 | `create-product.dto.ts:41`<br/>`@IsEnum(ProductTypeEnum)` | None at HTTP layer | Needs isolated HTTP request asserting 400 | Add HTTP test asserting 400 on invalid enum value | **Category 1**<br/>Risk: Low |
| **TC-P14** | `POST /products`<br/>Lowercase `productType: "simple"` returns 400 | `create-product.dto.ts:41`<br/>`@IsEnum(ProductTypeEnum)` | None at HTTP layer | Case-sensitive enum strictly rejects lowercase | Add HTTP test asserting 400 on lowercase enum string | **Category 1**<br/>Risk: Low |
| **TC-P15** | `POST /products`<br/>Negative `price: -100` returns 400 | `create-product.dto.ts:46`<br/>`@Min(0)` | None at HTTP layer | Needs isolated HTTP request asserting 400 | Add HTTP test asserting 400 on negative price | **Category 1**<br/>Risk: Low |
| **TC-P16** | `POST /products`<br/>Boundary `price: 0` creates product with price 0 | `product.service.ts:222`<br/>`price: createProductDto.price \|\| 100` | None | Logic bug: `0 \|\| 100` converts valid 0 price into 100 for SIMPLE products | Replace `\|\| 100` with `?? 100` in `product.service.ts:222` | **Category 2** (Defect)<br/>Risk: Low |
| **TC-P17** | `POST /products`<br/>String `price: "1500"` returns 400 | `create-product.dto.ts:45`<br/>`@IsNumber()` | None at HTTP layer | Needs isolated HTTP request asserting 400 | Add HTTP test asserting 400 on string price | **Category 1**<br/>Risk: Low |
| **TC-P18** | `POST /products`<br/>Decimal `price: 1500.5` accepted (201) | `create-product.dto.ts:45`<br/>`@IsNumber()` | None at HTTP layer | Floating point price is valid currency value | Add HTTP test asserting 201 with decimal price | **Category 1**<br/>Risk: Low |
| **TC-P19** | `POST /products`<br/>Negative `initialStock: -5` returns 400 | `create-product.dto.ts:51`<br/>`@Min(0)` | None at HTTP layer | Needs isolated HTTP request asserting 400 | Add HTTP test asserting 400 on negative stock | **Category 1**<br/>Risk: Low |
| **TC-P20** | `POST /products`<br/>Decimal `initialStock: 2.5` returns 400 | `create-product.dto.ts:50`<br/>`@IsNumber()` | None | DTO lacks `@IsInt()`; allows fractional physical stock | Add `@IsInt()` to `CreateProductDto.initialStock` | **Category 2** (Defect)<br/>Risk: Low |
| **TC-P21** | `POST /products`<br/>String `initialStock: "20"` returns 400 | `create-product.dto.ts:50`<br/>`@IsNumber()` | None at HTTP layer | Needs isolated HTTP request asserting 400 | Add HTTP test asserting 400 on string stock | **Category 1**<br/>Risk: Low |
| **TC-P22** | `POST /products`<br/>Overflow `initialStock > MAX_SAFE_INTEGER` returns 400 | `create-product.dto.ts:50`<br/>No upper bound | None | DTO lacks upper bound constraint | Add `@Max(Number.MAX_SAFE_INTEGER)` to `initialStock` | **Category 2** (Defect)<br/>Risk: Low |
| **TC-P23** | `POST /products`<br/>Numeric `image: 123` returns 400 | `create-product.dto.ts:65`<br/>`@IsString()` | None at HTTP layer | Needs isolated HTTP request asserting 400 | Add HTTP test asserting 400 on non-string image | **Category 1**<br/>Risk: Low |
| **TC-P24** | `POST /products`<br/>String `images: "img.jpg"` not array returns 400 | `create-product.dto.ts:69`<br/>`@IsArray()` | None at HTTP layer | Needs isolated HTTP request asserting 400 | Add HTTP test asserting 400 when images is not array | **Category 1**<br/>Risk: Low |
| **TC-P25** | `POST /products`<br/>Array with numbers `images: [123]` returns 400 | `create-product.dto.ts:70`<br/>`@IsString({ each: true })` | None at HTTP layer | Needs isolated HTTP request asserting 400 | Add HTTP test asserting 400 on invalid array elements | **Category 1**<br/>Risk: Low |
| **TC-P26** | `POST /products`<br/>URL validation on `images: ["not-a-url"]` | `create-product.dto.ts:70`<br/>`@IsString()` | None | DTO lacks URL format enforcement | Add `@IsUrl({}, { each: true })` or document S3 key allowance | **Category 2** (Defect)<br/>Risk: Low |
| **TC-P27** | `POST /products`<br/>Object `variants: {}` not array returns 400 | `create-product.dto.ts:55`<br/>`@IsArray()` | None at HTTP layer | Needs isolated HTTP request asserting 400 | Add HTTP test asserting 400 on non-array variants | **Category 1**<br/>Risk: Low |
| **TC-P29** | `POST /products`<br/>Null elements `variants: [null]` returns 400 | `create-product.dto.ts:57`<br/>`@ValidateNested()` | None at HTTP layer | Needs isolated HTTP request asserting 400 | Add HTTP test asserting 400 on null variant element | **Category 1**<br/>Risk: Low |
| **TC-P30** | `POST /products`<br/>Variant without `sku` returns 400 | `create-variant.dto.ts:18`<br/>`@IsNotEmpty()` | None at HTTP layer | Needs isolated HTTP request asserting 400 | Add HTTP test asserting 400 on missing variant SKU | **Category 1**<br/>Risk: Low |
| **TC-P31** | `POST /products`<br/>Variant without `price` returns 400 | `create-variant.dto.ts:26`<br/>`@IsNumber() @Min(0)` | None at HTTP layer | Needs isolated HTTP request asserting 400 | Add HTTP test asserting 400 on missing variant price | **Category 1**<br/>Risk: Low |
| **TC-P33** | `POST /products`<br/>Variant negative `price: -1` returns 400 | `create-variant.dto.ts:27`<br/>`@Min(0)` | None at HTTP layer | Needs isolated HTTP request asserting 400 | Add HTTP test asserting 400 on negative variant price | **Category 1**<br/>Risk: Low |
| **TC-P34** | `POST /products`<br/>Variant negative `initialStock: -1` returns 400 | `create-variant.dto.ts:37`<br/>`@Min(0)` | None at HTTP layer | Needs isolated HTTP request asserting 400 | Add HTTP test asserting 400 on negative variant stock | **Category 1**<br/>Risk: Low |
| **TC-P35** | `POST /products`<br/>Variant decimal `initialStock: 1.5` returns 400 | `create-variant.dto.ts:36`<br/>`@IsNumber()` | None | DTO lacks `@IsInt()`; allows fractional variant stock | Add `@IsInt()` to `CreateVariantDto.initialStock` | **Category 2** (Defect)<br/>Risk: Low |
| **TC-P37** | `POST /products`<br/>Variant string `isActive: "true"` returns 400 | `create-variant.dto.ts:54`<br/>`@IsBoolean()` | None at HTTP layer | Needs isolated HTTP request asserting 400 | Add HTTP test asserting 400 on string boolean | **Category 1**<br/>Risk: Low |
| **TC-P40** | `POST /products`<br/>Non-existent `sellingEntityId` returns 404 | `product.service.ts:120`<br/>`throw new NotFoundException(...)` | None at HTTP layer | Service checks entity existence; throws 404 | Add HTTP test asserting 404 on unknown entity | **Category 1**<br/>Risk: Low |
| **TC-P44** | `POST /products`<br/>Strip/reject extra fields (`approvalStatus`) | Global `ValidationPipe`<br/>`whitelist: true` | Unit only in group3b | Needs isolated HTTP test asserting field stripping | Add HTTP test verifying extra fields are stripped/ignored | **Category 1**<br/>Risk: Low |

---

## 3. Section 3: `GET /products` — Admin Product Listing (3 Remaining Cases)

| Original ID | Endpoint & Expected Behavior | Current Implementation Location | Existing Test Coverage | Actual Gap | Required Action | Classification & Risk |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **TC-P48** | `GET /products`<br/>Combined query `?approvalStatus=APPROVED&status=ACTIVE` (200) | `list-products-query.dto.ts`<br/>`product.service.ts:480-485` | Tested separately in 2B | Needs single HTTP request combining both query params | Add HTTP test with combined query string | **Category 1**<br/>Risk: Low |
| **TC-P53** | `GET /products`<br/>Duplicate query param `?approvalStatus=APPROVED&approvalStatus=DRAFT` returns 400 | Global `ValidationPipe`<br/>Express array parser | None at HTTP layer | Duplicate param parses as array; `@IsEnum()` rejects | Add HTTP test asserting 400 on duplicate query keys | **Category 1**<br/>Risk: Low |
| **TC-P54** | `GET /products`<br/>Unauthenticated call without token returns 401 | `product.controller.ts:105`<br/>`AuthenticationGuard` | None at HTTP layer for this route | Needs isolated HTTP request asserting 401 | Add HTTP test without Authorization header | **Category 1**<br/>Risk: Low |

---

## 4. Section 4: `GET /products/admin/pending` (3 Remaining Cases)

| Original ID | Endpoint & Expected Behavior | Current Implementation Location | Existing Test Coverage | Actual Gap | Required Action | Classification & Risk |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **TC-P58** | `GET /products/admin/pending`<br/>Returns 200 + empty array when no pending products exist | `product.service.ts:538`<br/>`{ success: true, data: [] }` | None at HTTP layer | Needs test execution against database with 0 pending products | Add HTTP test asserting empty array response | **Category 1**<br/>Risk: Low |
| **TC-P61** | `GET /products/admin/pending`<br/>Unauthenticated call returns 401 | `product.controller.ts:187`<br/>`AuthenticationGuard` | None at HTTP layer | Needs isolated HTTP request asserting 401 | Add HTTP test asserting 401 Unauthorized | **Category 1**<br/>Risk: Low |
| **TC-P62** | `GET /products/admin/pending`<br/>Approved and Rejected products strictly excluded | `product.service.ts:508`<br/>Filter `{ approvalStatus: 'PENDING_APPROVAL' }` | None at HTTP layer | Needs test asserting that approved/rejected products are absent | Add HTTP test seeding all statuses and verifying exclusion | **Category 1**<br/>Risk: Low |

---

## 5. Section 5: `GET /products/all` (3 Remaining Cases)

| Original ID | Endpoint & Expected Behavior | Current Implementation Location | Existing Test Coverage | Actual Gap | Required Action | Classification & Risk |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **TC-P67** | `GET /products/all`<br/>Returns 200 + empty array on clean database | `product.service.ts:538`<br/>`findAllForAdmin` | Unit in aggregation spec | Needs HTTP test on clean database | Add HTTP test asserting 200 with empty data array | **Category 1**<br/>Risk: Low |
| **TC-P68** | `GET /products/all`<br/>Products from multiple selling entities visible to Admin | `product.service.ts:508`<br/>No `sellingEntityId` filter | None at HTTP layer | Needs test seeding Entity 1 and Entity 2 products | Add HTTP test asserting all entity products returned | **Category 1**<br/>Risk: Low |
| **TC-P69** | `GET /products/all`<br/>Soft-deleted products policy | `product.schema.ts`<br/>No `isDeleted` field | Unit only in Brand | Platform uses hard delete with inventory soft-retirement | Exclude; document non-existence of soft-delete product flag | **Category 3** (N/A)<br/>Risk: Zero |

---

## 6. Section 6: `PATCH /products/{id}/approval` (9 Remaining Cases)

| Original ID | Endpoint & Expected Behavior | Current Implementation Location | Existing Test Coverage | Actual Gap | Required Action | Classification & Risk |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **TC-P72** | `PATCH /products/:id/approval`<br/>Transition to `DRAFT` returns 200 | `product.service.ts:340`<br/>`ProductApprovalStatusEnum.DRAFT` | None at HTTP layer | Needs HTTP test asserting transition to DRAFT status | Add HTTP test verifying status transitions to DRAFT | **Category 1**<br/>Risk: Low |
| **TC-P73** | `PATCH /products/:id/approval`<br/>Empty body `{}` returns 400 | `product.service.ts:335`<br/>`throw new BadRequestException(...)` | None at HTTP layer | Needs isolated HTTP request asserting 400 | Add HTTP test asserting 400 on empty body | **Category 1**<br/>Risk: Low |
| **TC-P74** | `PATCH /products/:id/approval`<br/>Missing `approvalStatus` returns 400 | `update-product-approval.dto.ts`<br/>`@IsNotEmpty()` | None at HTTP layer | Needs isolated HTTP request asserting 400 | Add HTTP test asserting 400 on missing status | **Category 1**<br/>Risk: Low |
| **TC-P75** | `PATCH /products/:id/approval`<br/>Invalid `approvalStatus` returns 400 | `update-product-approval.dto.ts`<br/>`@IsEnum(...)` | None at HTTP layer | Needs isolated HTTP request asserting 400 | Add HTTP test asserting 400 on invalid enum value | **Category 1**<br/>Risk: Low |
| **TC-P76** | `PATCH /products/:id/approval`<br/>Null `approvalStatus: null` returns 400 | `update-product-approval.dto.ts`<br/>`@IsNotEmpty()` | None at HTTP layer | Needs isolated HTTP request asserting 400 | Add HTTP test asserting 400 on null status | **Category 1**<br/>Risk: Low |
| **TC-P77** | `PATCH /products/:id/approval`<br/>Numeric `rejectionReason: 123` returns 400 | `update-product-approval.dto.ts`<br/>`@IsString()` | None at HTTP layer | Needs isolated HTTP request asserting 400 | Add HTTP test asserting 400 on numeric reason | **Category 1**<br/>Risk: Low |
| **TC-P79** | `PATCH /products/:id/approval`<br/>`rejectionReason` sent with `APPROVED` is stripped | `product.service.ts:359`<br/>`rejectionReason: isRejected ? ... : null` | None at HTTP layer | Needs HTTP test confirming rejectionReason is null | Add HTTP test asserting reason is stripped on approve | **Category 1**<br/>Risk: Low |
| **TC-P82** | `PATCH /products/:id/approval`<br/>Approve already Approved product is idempotent (200) | `product.service.ts:363`<br/>`updateOne` | None at HTTP layer | Needs HTTP test calling approve twice consecutively | Add HTTP test asserting repeated approval returns 200 | **Category 1**<br/>Risk: Low |
| **TC-P83** | `PATCH /products/:id/approval`<br/>Approving deleted product returns 404 | `product.service.ts:330`<br/>`throw new NotFoundException(...)` | None at HTTP layer | Needs HTTP test on deleted product ID | Add HTTP test asserting 404 on deleted product | **Category 1**<br/>Risk: Low |

---

## 7. Section 8 & 9: `PATCH /products/{id}/approve` & `/reject` (11 Remaining Cases)

| Original ID | Endpoint & Expected Behavior | Current Implementation Location | Existing Test Coverage | Actual Gap | Required Action | Classification & Risk |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **TC-P98** | `PATCH /products/:id/approve`<br/>Malformed ID returns 400 | `product.controller.ts:139`<br/>`ParseObjectIdPipe` | None at HTTP layer | Needs isolated HTTP request asserting 400 | Add HTTP test asserting 400 on invalid ObjectId | **Category 1**<br/>Risk: Low |
| **TC-P99** | `PATCH /products/:id/approve`<br/>Non-existent ID returns 404 | `product.service.ts:330`<br/>`throw new NotFoundException(...)` | None at HTTP layer | Needs isolated HTTP request asserting 404 | Add HTTP test asserting 404 on unknown ID | **Category 1**<br/>Risk: Low |
| **TC-P100** | `PATCH /products/:id/approve`<br/>Deleted product returns 404 | `product.service.ts:330`<br/>`throw new NotFoundException(...)` | None at HTTP layer | Needs isolated HTTP request asserting 404 | Add HTTP test asserting 404 on deleted product | **Category 1**<br/>Risk: Low |
| **TC-P101** | `PATCH /products/:id/approve`<br/>Vendor calling `/approve` returns 403 | `product.controller.ts:134`<br/>`@permissions(PRODUCT_APPROVE)` | None at HTTP layer | Needs isolated HTTP test with Seller token | Add HTTP test asserting 403 Forbidden for Seller | **Category 1**<br/>Risk: Low |
| **TC-P102** | `PATCH /products/:id/approve`<br/>Customer calling `/approve` returns 403 | `product.controller.ts:134` | Covered in 2A-A (TC-P96) | Duplicate of TC-P96 | Mark as duplicate of TC-P96 | **Category 5** (Duplicate)<br/>Risk: Zero |
| **TC-P103** | `PATCH /products/:id/approve`<br/>Unauthenticated call returns 401 | `product.controller.ts:133` | Covered in 2A-A (TC-P97) | Duplicate of TC-P97 | Mark as duplicate of TC-P97 | **Category 5** (Duplicate)<br/>Risk: Zero |
| **TC-P107** | `PATCH /products/:id/reject`<br/>Malformed ID returns 400 | `product.controller.ts:153`<br/>`ParseObjectIdPipe` | None at HTTP layer | Needs isolated HTTP request asserting 400 | Add HTTP test asserting 400 on invalid ObjectId | **Category 1**<br/>Risk: Low |
| **TC-P108** | `PATCH /products/:id/reject`<br/>Non-existent ID returns 404 | `product.service.ts:330`<br/>`throw new NotFoundException(...)` | None at HTTP layer | Needs isolated HTTP request asserting 404 | Add HTTP test asserting 404 on unknown ID | **Category 1**<br/>Risk: Low |
| **TC-P109** | `PATCH /products/:id/reject`<br/>Vendor calling `/reject` returns 403 | `product.controller.ts:147` | Covered in 2A-A (TC-P105) | Duplicate of TC-P105 | Mark as duplicate of TC-P105 | **Category 5** (Duplicate)<br/>Risk: Zero |
| **TC-P110** | `PATCH /products/:id/reject`<br/>Customer calling `/reject` returns 403 | `product.controller.ts:147`<br/>`@permissions(PRODUCT_APPROVE)` | None at HTTP layer | Needs isolated HTTP test with Customer token | Add HTTP test asserting 403 Forbidden for Customer | **Category 1**<br/>Risk: Low |
| **TC-P111** | `PATCH /products/:id/reject`<br/>Unauthenticated call returns 401 | `product.controller.ts:146` | Covered in 2A-A (TC-P106) | Duplicate of TC-P106 | Mark as duplicate of TC-P106 | **Category 5** (Duplicate)<br/>Risk: Zero |

---

## 8. Section 10: `PATCH /products/inventory/stock` (20 Remaining Cases)

| Original ID | Endpoint & Expected Behavior | Current Implementation Location | Existing Test Coverage | Actual Gap | Required Action | Classification & Risk |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **TC-P113** | `PATCH /inventory/stock`<br/>`operation: "SUBTRACT"` returns 200 | `update-inventory.dto.ts:18`<br/>`@IsIn(['ADD', 'SET'])` | None | Feature does not exist; DTO allows only ADD and SET | Exclude; document unsupported operation | **Category 3** (N/A)<br/>Risk: Zero |
| **TC-P114** | `PATCH /inventory/stock`<br/>Empty body `{}` returns 400 | `update-inventory.dto.ts:9-21`<br/>`@IsNotEmpty()` | None at HTTP layer | Needs isolated HTTP request asserting 400 | Add HTTP test asserting 400 on empty body | **Category 1**<br/>Risk: Low |
| **TC-P115** | `PATCH /inventory/stock`<br/>Missing `sku` returns 400 | `update-inventory.dto.ts:11`<br/>`@IsNotEmpty()` | None at HTTP layer | Needs isolated HTTP request asserting 400 | Add HTTP test asserting 400 on missing SKU | **Category 1**<br/>Risk: Low |
| **TC-P116** | `PATCH /inventory/stock`<br/>Empty `sku: ""` returns 400 | `update-inventory.dto.ts:11`<br/>`@IsNotEmpty()` | None at HTTP layer | Needs isolated HTTP request asserting 400 | Add HTTP test asserting 400 on empty string SKU | **Category 1**<br/>Risk: Low |
| **TC-P117** | `PATCH /inventory/stock`<br/>Non-existent `sku` returns 404 | `product.service.ts:1568`<br/>`throw new NotFoundException(...)` | None at HTTP layer | Service checks SKU existence; throws 404 | Add HTTP test asserting 404 on unknown SKU | **Category 1**<br/>Risk: Low |
| **TC-P118** | `PATCH /inventory/stock`<br/>Boundary `quantity: 0` succeeds (200) | `update-inventory.dto.ts:15`<br/>`@Min(0)` | None at HTTP layer | 0 quantity is valid boundary value | Add HTTP test asserting 200 with quantity 0 | **Category 1**<br/>Risk: Low |
| **TC-P120** | `PATCH /inventory/stock`<br/>Decimal `quantity: 2.5` returns 400 | `update-inventory.dto.ts:14`<br/>`@IsInt()` | None at HTTP layer | DTO enforces `@IsInt()`; throws 400 | Add HTTP test asserting 400 on decimal stock | **Category 1**<br/>Risk: Low |
| **TC-P121** | `PATCH /inventory/stock`<br/>String `quantity: "10"` returns 400 | `update-inventory.dto.ts:14`<br/>`@IsInt()` | None at HTTP layer | DTO enforces `@IsInt()`; throws 400 | Add HTTP test asserting 400 on string quantity | **Category 1**<br/>Risk: Low |
| **TC-P122** | `PATCH /inventory/stock`<br/>Overflow `quantity > MAX_SAFE_INTEGER` returns 400 | `update-inventory.dto.ts:14`<br/>No upper bound | None | DTO lacks upper bound constraint | Add `@Max(Number.MAX_SAFE_INTEGER)` to `UpdateInventoryDto` | **Category 2** (Defect)<br/>Risk: Low |
| **TC-P123** | `PATCH /inventory/stock`<br/>Invalid `operation: "MULTIPLY"` returns 400 | `update-inventory.dto.ts:18`<br/>`@IsIn(['ADD', 'SET'])` | None at HTTP layer | DTO rejects invalid operations with 400 | Add HTTP test asserting 400 on invalid operation | **Category 1**<br/>Risk: Low |
| **TC-P124** | `PATCH /inventory/stock`<br/>Lowercase `operation: "add"` returns 400 | `update-inventory.dto.ts:18`<br/>`@IsIn(['ADD', 'SET'])` | None at HTTP layer | Case-sensitive enum rejects lowercase with 400 | Add HTTP test asserting 400 on lowercase operation | **Category 1**<br/>Risk: Low |
| **TC-P125** | `PATCH /inventory/stock`<br/>Numeric `sku: 123` returns 400 | `update-inventory.dto.ts:10`<br/>`@IsString()` | None at HTTP layer | DTO rejects numeric SKU with 400 | Add HTTP test asserting 400 on numeric SKU | **Category 1**<br/>Risk: Low |
| **TC-P126** | `PATCH /inventory/stock`<br/>Extra non-whitelisted fields return 400 | Global `ValidationPipe`<br/>`forbidNonWhitelisted: true` | None at HTTP layer | Pipe rejects unrecognized body properties | Add HTTP test asserting 400 on extra fields | **Category 1**<br/>Risk: Low |
| **TC-P127** | `PATCH /inventory/stock`<br/>Reject subtract > available stock | `update-inventory.dto.ts`<br/>No SUBTRACT operation | None | Feature does not exist on this endpoint | Exclude; document unsupported operation | **Category 3** (N/A)<br/>Risk: Zero |
| **TC-P128** | `PATCH /inventory/stock`<br/>Reject `ADD` causing integer overflow | `inventory.repository.ts:60`<br/>Atomic `$inc` | None | MongoDB `$inc` lacks arithmetic upper ceiling check | Add upper bound validation in service before atomic add | **Category 2** (Defect)<br/>Risk: Medium |
| **TC-P129** | `PATCH /inventory/stock`<br/>Vendor updating foreign entity SKU returns 403 | `product.service.ts:1577`<br/>`assertProductOwnership` | None at HTTP layer | Service enforces seller ownership; throws 403 | Add HTTP test asserting 403 when updating foreign SKU | **Category 1**<br/>Risk: Low |
| **TC-P130** | `PATCH /inventory/stock`<br/>Customer updating stock returns 403 | `product.controller.ts:168` | Covered in 2B (TC-P119) | Duplicate of TC-P119 | Mark as duplicate of TC-P119 | **Category 5** (Duplicate)<br/>Risk: Zero |
| **TC-P131** | `PATCH /inventory/stock`<br/>Admin updating stock succeeds (200) | `product.service.ts:1577`<br/>Admin ownership bypass | None at HTTP layer | Admin has permission to update any merchant stock | Add HTTP test asserting 200 with Admin token | **Category 1**<br/>Risk: Low |
| **TC-P132** | `PATCH /inventory/stock`<br/>Update stock of inactive variant | `product.service.ts:1580`<br/>Checks SKU existence only | None | Service allows updating stock of inactive variant | Add business rule guard or document replenishment behavior | **Category 2** (Defect)<br/>Risk: Medium |
| **TC-P133** | `PATCH /inventory/stock`<br/>10 concurrent subtract requests | None | None | Feature `SUBTRACT` does not exist | Exclude; reservations handled by checkout | **Category 3** (N/A)<br/>Risk: Zero |

---

## 9. Section 12: `GET /products/public` (6 Remaining Cases)

| Original ID | Endpoint & Expected Behavior | Current Implementation Location | Existing Test Coverage | Actual Gap | Required Action | Classification & Risk |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **TC-P136** | `GET /products/public`<br/>Empty `?categoryId=` returns 400 | `product.controller.ts:289`<br/>`findApprovedProducts` | None | Controller treats empty string as undefined; returns all | Add validation rejecting empty string categoryId | **Category 2** (Defect)<br/>Risk: Low |
| **TC-P137** | `GET /products/public`<br/>Malformed `?categoryId=abc` returns 400 | `product.controller.ts:289`<br/>No ParseObjectIdPipe | None | Controller passes malformed string to query without 400 | Add `ParseObjectIdPipe(optional: true)` to query param | **Category 2** (Defect)<br/>Risk: Low |
| **TC-P144** | `GET /products/public`<br/>Inactive products hidden | `product.schema.ts` | None | `ProductSchema` has no standalone `isActive` flag | Exclude; virtual derived from `approvalStatus` | **Category 3** (N/A)<br/>Risk: Zero |
| **TC-P146** | `GET /products/public`<br/>Inactive variants excluded from public list | `product.service.ts:525`<br/>`.filter(v => v.isActive !== false)` | Unit only in group3b | Implemented in service; lacks HTTP verification | Add HTTP test verifying inactive variants stripped | **Category 1**<br/>Risk: Low |
| **TC-P147** | `GET /products/public`<br/>Out-of-stock products display policy | `product.service.ts:577`<br/>`stock: totalStock` | None at HTTP layer | Service returns stock count = 0; lacks HTTP verification | Add HTTP test asserting out-of-stock product serialization | **Category 1**<br/>Risk: Low |
| **TC-P149** | `GET /products/public`<br/>Admin calling public catalog gets public view | `product.controller.ts:289`<br/>`@Public()` route | None at HTTP layer | Public catalog returns sanitized view regardless of caller | Add HTTP test verifying Admin receives public view | **Category 1**<br/>Risk: Low |

---

## 10. Section 13: `GET /products/entity/{id}` (5 Remaining Cases)

| Original ID | Endpoint & Expected Behavior | Current Implementation Location | Existing Test Coverage | Actual Gap | Required Action | Classification & Risk |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **TC-P152** | `GET /products/entity/:id`<br/>Non-existent Entity returns 200 + empty array | `product.service.ts:556`<br/>`getAll({ sellingEntityId })` | None at HTTP layer | Service returns empty array for entity with 0 products | Add HTTP test asserting empty array response | **Category 1**<br/>Risk: Low |
| **TC-P153** | `GET /products/entity/:id`<br/>Malformed Entity ID returns 400 | `product.service.ts:551`<br/>`throw new BadRequestException(...)` | None at HTTP layer | Service validates ObjectId format; throws 400 | Add HTTP test asserting 400 on invalid ObjectId | **Category 1**<br/>Risk: Low |
| **TC-P155** | `GET /products/entity/:id`<br/>Entity with Pending/Approved/Rejected products (200) | `product.service.ts:556`<br/>No approval filter | None at HTTP layer | Owner can view products in all approval states | Add HTTP test asserting multi-status products returned | **Category 1**<br/>Risk: Low |
| **TC-P159** | `GET /products/entity/:id`<br/>Deactivated Entity products access returns 403 | `product.controller.ts:221`<br/>`ApprovedEntityGuard` | Unit only in selling-entity | Guard rejects suspended/deactivated merchant | Add HTTP test asserting 403 for deactivated merchant | **Category 1**<br/>Risk: Low |
| **TC-P160** | `GET /products/entity/:id`<br/>Unauthenticated call returns 401 | `product.controller.ts:219`<br/>`AuthenticationGuard` | None at HTTP layer | Needs isolated HTTP request asserting 401 | Add HTTP test asserting 401 Unauthorized | **Category 1**<br/>Risk: Low |

---

## 11. Section 14: `PATCH /products/{id}` — Product Updates (15 Remaining Cases)

| Original ID | Endpoint & Expected Behavior | Current Implementation Location | Existing Test Coverage | Actual Gap | Required Action | Classification & Risk |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **TC-P163** | `PATCH /products/:id`<br/>Update `image`, `images`, `subImages` (200) | `product.service.ts:1050-1090` | None at HTTP layer | Image field persistence lacks HTTP verification | Add HTTP test updating product image fields | **Category 1**<br/>Risk: Low |
| **TC-P164** | `PATCH /products/:id`<br/>Update top-level `price` `{ price: 2000 }` | `update-product.dto.ts:7`<br/>`product.service.ts:1040` | None | DTO accepts `price`, but service silently ignores it | Update default variant price or remove `price` from DTO | **Category 2** (Defect)<br/>Risk: Low |
| **TC-P165** | `PATCH /products/:id`<br/>Update `categoryId` / `subCategoryId` | `product.service.ts:1030` | None | Service updates `categoryId` but ignores `subCategoryId` | Implement `subCategoryId` update with hierarchy check | **Category 2** (Defect)<br/>Risk: Medium |
| **TC-P166** | `PATCH /products/:id`<br/>Empty body `{}` is safe no-op (200) | `update-product.dto.ts` | None at HTTP layer | Partial DTO allows empty body; returns existing product | Add HTTP test asserting 200 with empty body | **Category 1**<br/>Risk: Low |
| **TC-P167** | `PATCH /products/:id`<br/>Empty string `title: ""` returns 400 | `update-product.dto.ts`<br/>`@IsNotEmpty()` | None at HTTP layer | DTO rejects empty string title with 400 | Add HTTP test asserting 400 on empty title | **Category 1**<br/>Risk: Low |
| **TC-P169** | `PATCH /products/:id`<br/>Decimal variant price `price: 199.99` (200) | `update-variant.dto.ts`<br/>`@IsNumber() @Min(0)` | None at HTTP layer | Floating point variant price is valid currency value | Add HTTP test asserting 200 with decimal price | **Category 1**<br/>Risk: Low |
| **TC-P170** | `PATCH /products/:id`<br/>Malformed `categoryId: "abc"` returns 400 | `update-product.dto.ts`<br/>`@IsMongoId()` | None at HTTP layer | DTO rejects invalid ObjectId with 400 | Add HTTP test asserting 400 on malformed categoryId | **Category 1**<br/>Risk: Low |
| **TC-P171** | `PATCH /products/:id`<br/>`subCategoryId` from wrong category returns 400 | `product.service.ts:1030` | None | Service does not validate `subCategoryId` | Add cross-category validation on update | **Category 2** (Defect)<br/>Risk: Medium |
| **TC-P172** | `PATCH /products/:id`<br/>Invalid image URL returns 400 | `update-product.dto.ts:7` | None | DTO lacks URL format enforcement | Add `@IsUrl()` or document S3 key allowance | **Category 2** (Defect)<br/>Risk: Low |
| **TC-P173** | `PATCH /products/:id`<br/>Non-array `images: "img.jpg"` returns 400 | `update-product.dto.ts`<br/>`@IsArray()` | None at HTTP layer | DTO rejects non-array images with 400 | Add HTTP test asserting 400 on non-array images | **Category 1**<br/>Risk: Low |
| **TC-P174** | `PATCH /products/:id`<br/>Invalid `productType: "INVALID"` returns 400 | `update-product.dto.ts`<br/>`@IsEnum(...)` | None at HTTP layer | DTO rejects unrecognized enum with 400 | Add HTTP test asserting 400 on invalid productType | **Category 1**<br/>Risk: Low |
| **TC-P182** | `PATCH /products/:id`<br/>Prevent ownership forgery (`sellingEntityId`) | `update-product.dto.ts`<br/>Omitted from DTO | None at HTTP layer | `sellingEntityId` omitted from DTO; service enforces | Add HTTP test asserting owner cannot be altered | **Category 1**<br/>Risk: Low |
| **TC-P184** | `PATCH /products/:id`<br/>Update Rejected product resubmits to `PENDING_APPROVAL` | `product.service.ts:1140`<br/>Clears `rejectionReason` | None at HTTP layer | Service resets status and clears rejectionReason | Add HTTP test updating rejected product | **Category 1**<br/>Risk: Low |
| **TC-P185** | `PATCH /products/:id`<br/>Update Pending product stays `PENDING_APPROVAL` | `product.service.ts:1140` | None at HTTP layer | Service maintains pending approval status | Add HTTP test updating pending product | **Category 1**<br/>Risk: Low |
| **TC-P186** | `PATCH /products/:id`<br/>Payload containing `approvalStatus` returns 400 | Global `ValidationPipe`<br/>`forbidNonWhitelisted: true` | None at HTTP layer | Non-whitelisted approvalStatus rejected with 400 | Add HTTP test asserting 400 on approvalStatus | **Category 1**<br/>Risk: Low |

---

## 12. Section 15: `DELETE /products/{id}` (2 Remaining Cases)

| Original ID | Endpoint & Expected Behavior | Current Implementation Location | Existing Test Coverage | Actual Gap | Required Action | Classification & Risk |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **TC-P200** | `DELETE /products/:id`<br/>Deleted product disappears from Public Catalog | `product.service.ts:1543`<br/>Hard-deletes product | Covered deletion in 2D | Needs HTTP test confirming disappearance from public | Add HTTP test: delete product, verify GET /public 404 | **Category 1**<br/>Risk: Low |
| **TC-P205** | `DELETE /products/:id`<br/>Delete unshared product images from storage | None in `product.service.ts` | None | System decouples database records from binary S3 assets | Exclude; document asynchronous asset retention policy | **Category 3** (N/A)<br/>Risk: Zero |

---

## 13. Section 16: `GET /products/{id}` — Product Details (5 Remaining Cases)

| Original ID | Endpoint & Expected Behavior | Current Implementation Location | Existing Test Coverage | Actual Gap | Required Action | Classification & Risk |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **TC-P207** | `GET /products/:id`<br/>Malformed ID returns 400 | `product.controller.ts:272`<br/>`ParseObjectIdPipe` | None at HTTP layer | Pipe rejects invalid ObjectId with 400 | Add HTTP test asserting 400 on malformed ID | **Category 1**<br/>Risk: Low |
| **TC-P208** | `GET /products/:id`<br/>Non-existent ID returns 404 | `product.service.ts:714`<br/>`throw new NotFoundException(...)` | None at HTTP layer | Service checks product existence; throws 404 | Add HTTP test asserting 404 on unknown ID | **Category 1**<br/>Risk: Low |
| **TC-P211** | `GET /products/:id`<br/>Draft product hidden from customer (404) | `product.service.ts:728-735`<br/>Customer visibility filter | None at HTTP layer | Customer cannot view DRAFT product; throws 404 | Add HTTP test asserting 404 for customer on DRAFT | **Category 1**<br/>Risk: Low |
| **TC-P213** | `GET /products/:id`<br/>Inactive product hidden from customer | `product.schema.ts` | None | `ProductSchema` has no standalone `isActive` flag | Exclude; virtual derived from `approvalStatus` | **Category 3** (N/A)<br/>Risk: Zero |
| **TC-P219** | `GET /products/:id`<br/>Deleted product returns 404 | `product.service.ts:714`<br/>`productRepo.model.findById` | None at HTTP layer | Deleted product is null in MongoDB; throws 404 | Add HTTP test asserting 404 after product deletion | **Category 1**<br/>Risk: Low |
