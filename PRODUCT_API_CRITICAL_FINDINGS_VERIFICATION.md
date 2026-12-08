# PRODUCT API — CRITICAL FINDINGS VERIFICATION REPORT

> **Execution Date:** 2026-11-26  
> **Baseline Git Checkpoint:** `7697a83c762d5635d55bd5e86c1920057f6f6f56`  
> **Execution Mode:** STRICT READ-ONLY INDEPENDENT VERIFICATION  
> **Methodology:** Static Code & Schema Inspection Only (Zero Network, Zero DB Mutations, Zero Test Runs)  
> **Final Verdict:** **`VERIFICATION_COMPLETE`**  

---

## 1. Executive Summary

This independent verification gate was executed to statically and conclusively substantiate the critical findings raised in Phase 1 regarding HTTP test coverage, live database test risks, API contract collisions, variant/order/return lifecycles, and test plan numbering drift.

### Summary of Authoritative Determinations

| Investigation Area | Verified Classification | Key Conclusive Finding |
|---|---|---|
| **Investigation A: HTTP Coverage Claims** | **`CORRECTED_METRICS`** | Inside `src/modules/product/`: **0.0%** HTTP coverage. Across entire repository: Exactly **1 negative 403 test** in `brand-real-e2e.spec.ts` hits `POST /products`. **0.0%** HTTP tests cover successful product creation or `TC-P39`. |
| **Investigation B: Test Database Safety** | **`LIVE_DATABASE_RISK_CONFIRMED`** | `brand-real-e2e.spec.ts` and `graphql-architecture.spec.ts` import `AppModule`, connect to `process.env.DB_URL` (MongoDB Atlas), use hardcoded Atlas ObjectIds, and mutate live collections via `insertOne`. |
| **Investigation C: Approval API Contract** | **`CONFIRMED_CONTRACT_COLLISION`** | `@Patch([':id/approval', ':id/status'])` hits the same handler. Global `ValidationPipe` rejects `status`, rendering `ProductService` fallback dead. Frontend only calls `/approval`. |
| **Investigation D: Variant & Order Lifecycle** | **`CONFIRMED_OPERATIONAL_RISK`** | Order snapshots protect historical financial records, but variant omission/deletion while active orders exist strands customer returns in `RETIRED_VARIANT_CUSTODY`, permanently blocking sellable restock. |
| **Investigation E: Test Plan Numbering** | **`NUMBERING_DRIFT_IDENTIFIED`** | Original plan collapsed `TC-P187 - P192` into a single bullet and contained 10 unnumbered cases in Section 11 (`POST /inventory/reserve`). |

---

## 2. Investigation A — Correct HTTP Coverage Claims

### 2.1 Static Evidence Across Test Suites

1. **All 10 Product Spec Files (`src/modules/product/`):**
   - `product.controller.spec.ts`
   - `product.service.spec.ts`
   - `tests/product-validation-group1.spec.ts`
   - `tests/product-authorization-group2.spec.ts`
   - `tests/product-integrity-group3a.spec.ts`
   - `tests/product-variants-group3b.spec.ts`
   - `tests/product-variants-group3c.spec.ts`
   - `tests/product-transactions-group3d.spec.ts`
   - `tests/product-inventory-aggregation.spec.ts`
   - `tests/storefront-product-restrictions.spec.ts`
   - **Static Finding:** **0 out of 10 files** import `supertest` or invoke `createNestApplication()`. All 282 tests invoke TypeScript classes and methods directly in memory.

2. **External Test: `test/brand-real-e2e.spec.ts` (Lines 331–373):**
   - Issues Supertest HTTP request to `POST /products` (line 351).
   - **Scenario Tested:** *"should reject Seller A creating a product with Seller B's private brand (403 Forbidden)"*.
   - **Payload Sent:** Includes valid title, desc, `categoryId`, Seller B's `brandId`, and variants.
   - **Expected Status:** `403 Forbidden` (`Specified brand does not belong to your selling entity`).
   - In lines 393 and 439, it creates products for brand deletion tests by calling **raw MongoDB `connection.collection('products').insertOne(...)`**, completely bypassing the `POST /products` HTTP endpoint.

3. **External Test: `test/seller-entity-lifecycle-authorization.e2e-spec.ts` (Lines 403–408, 536–544, 618–631):**
   - Does **NOT** issue Supertest requests.
   - Uses a custom test helper `runGuardPipeline()` (lines 538, 619) that manually iterates and instantiates `AuthenticationGuard`, `ApprovedEntityGuard`, `RolesGuard`, and `PermissionsGuard` to call `canActivate(context)`.
   - In the test module setup (lines 403–408), `ProductService` is **completely mocked**:
     ```ts
     provide: ProductService,
     useValue: {
       createProduct: jest.fn().mockResolvedValue({ _id: 'prod-123', title: 'Test Product' })
     }
     ```
   - Line 625 invokes `productController.createProduct(dto, req)` directly in Node.js. It does not test HTTP transport, routing, or validation pipes.

4. **External Test: `test/graphql-architecture.spec.ts`:**
   - Issues Supertest requests to `POST /graphql`, not REST `/products`. Products are seeded via direct MongoDB `insertOne` (lines 124, 140).

5. **External Test: `test/audit-logging.e2e-spec.ts`:**
   - Manually executes controller handlers through `AuditLogInterceptor.intercept()` via simulated `ExecutionContext`. No HTTP server.

### 2.2 Answering Key Authorization Questions

- **Is P39 covered by a real HTTP test?**
  - **NO.** `TC-P39` specifies: *"Reject creation if Seller attempts to create product for a different sellingEntityId (V1 creates for E2 -> 403 Forbidden)"*. The test in `brand-real-e2e.spec.ts` (line 351) omits `sellingEntityId` and fails because of private Brand ownership inside `BrandService`, not cross-sellingEntityId mismatch.
- **Does any HTTP test cover the complete Product creation flow (201 Created)?**
  - **NO.** There is exactly zero HTTP tests in the entire repository that assert a successful `201 Created` product creation.

### 2.3 Corrected Formal Coverage Metrics

| Scope | Total Test Cases in Plan | Real HTTP-PASS | Real HTTP-FAIL | Unit / Simulated Only | Uncovered |
|---|---:|---:|---:|---:|---:|
| **Inside `src/modules/product/`** | 221 | **0 (0.0%)** | **0 (0.0%)** | 71 (32.1%) | 135 (61.1%) |
| **Across Entire Repository** | 221 | **0 (0.0%)** | **0 (0.0%)** | 72 (32.6%) | 134 (60.6%) |

*(Note: The previous claim "0% real HTTP E2E coverage" is **100% verified for successful/passing flows (0.0% HTTP-PASS)**. Exactly one external HTTP test touches `POST /products` to assert a brand 403 error).*

---

## 3. Investigation B — Database Test Safety & Risk Classification

### 3.1 Static Evidence of Live Cloud Database Connections

1. **`test/brand-real-e2e.spec.ts` (Lines 5, 23–30, 60–65, 393, 439):**
   - **Line 5:** `import { AppModule } from '../src/app.module';`
   - **Line 60–62:**
     ```ts
     const moduleFixture: TestingModule = await Test.createTestingModule({
       imports: [AppModule],
     }).compile();
     ```
   - **Lines 24–30:** Hardcoded remote MongoDB Atlas ObjectIds:
     ```ts
     // Real entity references from MongoDB Atlas
     const VALID_CATEGORY_ID = '6ab2c7bef84808feea26dd6d'; // Electronics
     const SELLER_A_ENTITY_ID = '6abac731cfd5b2ef7df27056'; // Adidas (ACTIVE)
     const SELLER_A_USER_ID = '6abac730cfd5b2ef7df27055';
     const SELLER_B_ENTITY_ID = '6ac13a540b875416f269ac99'; // Nike (ACTIVE)
     ```
   - **Lines 393, 439:** Mutates live Atlas collections:
     ```ts
     await connection.collection('products').insertOne({ ... });
     ```

2. **`test/graphql-architecture.spec.ts` (Lines 6, 23–29, 65–70, 124, 140):**
   - Imports `AppModule` directly without database override.
   - Reuses identical hardcoded MongoDB Atlas ObjectIds.
   - Directly executes `insertOne` on live `products` collection.

3. **Mongoose Configuration in `src/app.module.ts` (Lines 56–77):**
   - `MongooseModule.forRootAsync` reads `ConfigService.get('DB_URL')` or `process.env.DB_URL`.
   - There is no test-environment interception or sandbox override in `AppModule`.

4. **Execution Scripts in `package.json` (Line 21) & `test/jest-e2e.json`:**
   - `npm run test:e2e` executes `jest --config ./test/jest-e2e.json`.
   - `jest-e2e.json` matches `".*\\.(e2e-spec|spec)\\.ts$"`.
   - Any execution of `npm run test:e2e` automatically runs `brand-real-e2e.spec.ts` and `graphql-architecture.spec.ts`, connecting directly to whatever `DB_URL` is defined in `.env`.

### 3.2 Test Suite Safety Classification

| Test Suite File | Database Connection Mode | Hardcoded Remote IDs? | Mutates Database? | Isolation Classification |
|---|---|---|---|---|
| **`test/brand-real-e2e.spec.ts`** | Connects to `process.env.DB_URL` via `AppModule` | **YES** (Lines 24–30) | **YES** (HTTP POST + direct `insertOne`) | **`LIVE_DATABASE_RISK_CONFIRMED`** |
| **`test/graphql-architecture.spec.ts`** | Connects to `process.env.DB_URL` via `AppModule` | **YES** (Lines 23–29) | **YES** (Direct `insertOne` on live collection) | **`LIVE_DATABASE_RISK_CONFIRMED`** |
| **`test/app.e2e-spec.ts`** | Connects to `process.env.DB_URL` via `AppModule` | NO | NO (Read-only `GET /`) | **`LIVE_DATABASE_RISK_CONFIRMED`** |
| **`test/seller-entity-lifecycle-authorization.e2e-spec.ts`** | In-memory Maps + mocked repos | NO | NO (Isolated in-memory) | **`ISOLATED_BY_DESIGN`** |
| **`test/audit-logging.e2e-spec.ts`** | Mocked repos + in-memory array | NO | NO (Isolated in-memory) | **`ISOLATED_BY_DESIGN`** |
| **`test/brand-remediation.e2e-spec.ts`** | Mocked repos (`jest.fn()`) | NO | NO (Isolated in-memory) | **`ISOLATED_BY_DESIGN`** |
| **`test/auth-reset-flow-security.e2e-spec.ts`** | Mocked repos (`jest.fn()`) | NO | NO (Isolated in-memory) | **`ISOLATED_BY_DESIGN`** |
| **`src/modules/product/tests/product-transactions-group3d.spec.ts`** | `MongoMemoryReplSet` (local in-memory binary) | NO | Local in-memory replica set only | **`ISOLATED_BY_DESIGN`** |

> [!CAUTION]
> **Prohibition Justified:** Running `npm run test:e2e` without test database overrides poses a confirmed risk of data mutation and cluttering on the remote MongoDB Atlas database. The instruction to prohibit test execution until test-database isolation is implemented was essential.

---

## 4. Investigation C — Approval API Contract Verification

### 4.1 Static Evidence

1. **Route Collision (`product.controller.ts:114-126`):**
   ```ts
   @Patch([':id/approval', ':id/status'])
   @Auditable({ action: AuditAction.UPDATE, resource: AuditResource.PRODUCT })
   @UseGuards(AuthenticationGuard, RolesGuard, PermissionsGuard)
   @Roles(Role.ADMIN, Role.SUPER_ADMIN)
   @Permissions(Permission.PRODUCT_APPROVE)
   async updateApprovalStatus(
     @Param('id', ParseObjectIdPipe) id: string,
     @Body() updateApprovalDto: UpdateProductApprovalDto,
   ) {
     return this.productService.updateApprovalStatus(id, updateApprovalDto);
   }
   ```
   Both routes bind to the identical handler, identical guards, identical DTO, and identical service call.

2. **DTO Definition (`update-product-approval.dto.ts:6-14`):**
   ```ts
   export class UpdateProductApprovalDto {
     @IsEnum(ProductApprovalStatusEnum)
     @IsNotEmpty()
     approvalStatus: ProductApprovalStatusEnum;

     @IsOptional()
     @IsString()
     rejectionReason?: string;
   }
   ```
   `ProductApprovalStatusEnum` defines: `'DRAFT' | 'PENDING_APPROVAL' | 'APPROVED' | 'REJECTED'`.
   The field `status` is completely absent.

3. **Global ValidationPipe Behavior (`main.ts:26-32`, `product.controller.ts:55`):**
   `ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true })` is registered globally.
   - Payload `{ "status": "INACTIVE" }` (`TC-P94`) -> Rejected with **`400 Bad Request`** (`property status should not exist`).
   - Payload `{ "approvalStatus": "ACTIVE" }` -> Rejected with **`400 Bad Request`** (`approvalStatus must be one of the following values...`).

4. **Dead Service Logic (`product.service.ts:332-343`):**
   ```ts
   const rawStatus = updateApprovalDto.approvalStatus || updateApprovalDto.status;
   let approvalStatus = rawStatus;

   if (rawStatus === 'ACTIVE') {
     approvalStatus = ProductApprovalStatusEnum.APPROVED;
   } else if (rawStatus === 'INACTIVE') {
     approvalStatus = ProductApprovalStatusEnum.REJECTED;
   }
   ```
   Because `ValidationPipe` forbids `status` and rejects `ACTIVE`/`INACTIVE`, this block can **never be executed over HTTP**.

5. **Frontend API Consumer Search (`first-app-frontend/src`):**
   - `src/api/adminApi.ts:94`: Invokes `PUT/PATCH /products/${id}/approval`.
   - `src/api/adminApi.ts:99`: Invokes `PATCH /products/${id}/approve`.
   - `src/api/adminApi.ts:106`: Invokes `PATCH /products/${id}/reject`.
   - Exactly **0 frontend files** call `/products/:id/status`.

### 4.2 Comprehensive Contract Comparison Table

| Contract Element | Current Code Behavior | Existing Consumer Expectation | Evidence Path & Lines | Decision Required |
|---|---|---|---|---|
| **Canonical Route** | `PATCH /products/:id/approval` | Admin approval management | `product.controller.ts:114` | Confirm as primary canonical endpoint |
| **Alias Route** | `PATCH /products/:id/status` | Undocumented / ambiguous alias | `product.controller.ts:114`, Swagger docs | Deprecate alias or remove after verification |
| **Payload Schema** | Accepts ONLY `approvalStatus` & `rejectionReason` | `adminApi.ts` sends `approvalStatus` | `update-product-approval.dto.ts:6-14` | Retain strict DTO typing |
| **Field `status`** | Rejected with `400 Bad Request` by `ValidationPipe` | Tested in `TC-P94` (`{ status: "INACTIVE" }`) | `main.ts:28`, `product_api_test_plan.md:290` | Clarify whether `TC-P94` expectation should be 400 |
| **Values `ACTIVE` / `INACTIVE`** | Rejected with `400 Bad Request` by enum validation | Mapped in dead service code | `product.service.ts:338-343` | Delete dead normalization code from service |
| **Duplicate DTO** | `UpdateApprovalDto` unused | None (imported on `product.service.ts:22`) | `dto/update-approval.dto.ts:1-12` | Delete redundant duplicate file |

**Final Classification:** **`CONFIRMED_CONTRACT_COLLISION`**

---

## 5. Investigation D — Variant, Orders, and Returns Lifecycle

### 5.1 D1: Order Snapshots vs Live Record Queries
- **Snapshot Immutability (`order-item.schema.ts:3-23`, `entity-order.schema.ts:40-75`):**
  - `OrderItem` stores immutable snapshots: `variantId` (string), `sku` (string), `titleSnapshot` (string), `quantity`, `unitPrice`, `totalPrice`.
  - It does **not** store a Mongoose `ref` to `Product`.
  - Fulfillment (`OrderService.updateEntityOrderStatus:1756-1820`): Reads only `EntityOrder` and `MainOrder`. Does **not** query live `Product` or `Inventory` documents.
- **Operations Querying Live Records:**
  - Payment Capture / COD OTP (`commitStockAtomic:222-247`): Decrements `reservedStock: -quantity` by SKU.
  - Order Cancellation (`releaseStockAtomic:188-216`): Increments `availableStock: +quantity`, decrements `reservedStock: -quantity` by SKU.
  - Return Restock (`ReturnService.processRefund:495-560`): Queries `Inventory` by SKU.
  - Restock Reconciliation (`ReturnService.reconcileRestockItem:1000-1050`): Queries both `Inventory` and `Product` by SKU and `productId`.

### 5.2 D2: Variant Retirement Mechanics
- **Trigger:** Merchant calls `PATCH /products/:id` omitting an existing variant (`product.service.ts:1198-1206`).
- **Inventory Mutation (`product.service.ts:1270-1278`):**
  - Checks `fenceFilter = { _id: inv._id, reservedStock: 0 }`.
  - Executes: `$set: { variantId: null, availableStock: 0 }, $inc: { __v: 1 }`.
  - Inventory record is **retained**, but with `variantId: null` and `availableStock: 0`.
- **Product Mutation (`product.service.ts:1234, 1359`):**
  - The variant sub-document is **completely deleted** from the `Product.variants` array.
- **Subsequent Impact:**
  - `ReturnService.processRefund` checks `inv.variantId === null` -> tags `RETIRED_VARIANT_CUSTODY`.
  - `ReturnService.reconcileRestockItem` checks `!inv.variantId` -> throws `400 Bad Request` (line 1014).
  - `ProductService.updateInventoryStock` checks `product.variants.find(v => v.sku === sku)` -> throws `400 Bad Request` (line 1450).

### 5.3 D3: Product Deletion Mechanics
- **Execution (`product.service.ts:1390-1426`):**
  - Checks ONLY `inventories.some(inv => (inv.reservedStock || 0) > 0)` (line 1407).
  - When `reservedStock === 0`:
    ```ts
    await this.inventoryRepo.deleteMany({ productId: product._id });
    await this.productRepo.deleteOne({ _id });
    ```
  - **Hard-deletes** both the `Product` and all associated `Inventory` documents without a session transaction.
  - Zero checks for active `MainOrder`, `EntityOrder`, or `ReturnRequest` records.
- **Consequences:**
  - Customer return attempts hit `[MISSING_INVENTORY_RECORD]` (line 508), tagging return items as `RECONCILIATION_REQUIRED`.
  - Manual return reconciliation hits `404 Not Found` (line 1010).

### 5.4 D4: Returns & `RETIRED_VARIANT_CUSTODY` Workflow
- **Monetary Refund Safety:** Customer financial refund is **NOT blocked**. It executes based on `returnDoc.refundAmount` independently of the variant state.
- **Physical Goods Custody:**
  - `RETIRED_VARIANT_CUSTODY` is an **intentional warehouse custody status** designed to prevent automatic restock of discontinued items.
  - However, because `reconcileRestockItem` (lines 1012–1016) explicitly throws `400 Bad Request` if `!inv.variantId`, **returned physical goods cannot be returned to sellable inventory under any circumstances** unless the merchant manually edits the catalog.
  - When variants are retired while orders are in transit or in the return window, physical inventory is unintentionally trapped in custody.

### 5.5 D5: Comprehensive 10-State Order Lifecycle Matrix

| Order / Reservation State | `reservedStock` | Variant Omission Allowed? | Product Deletion Allowed? | Lifecycle Impact on Orders & Returns | Classification |
|---|---|---|---|---|---|
| **1. `RESERVED` (Unpaid Checkout)** | `> 0` | **NO (409 Conflict)** | **NO (409 Conflict)** | Guarded by `reservedStock > 0` check | `SAFE_BY_EXISTING_SNAPSHOT_OR_CONTRACT` |
| **2. `COMMITTED` (Paid / COD Confirmed)** | `= 0` | **YES (200 OK)** | **YES (200 OK)** | Variant erased from catalog; inventory zeroed; order snapshots intact | **`CONFIRMED_OPERATIONAL_RISK`** |
| **3. `CONFIRMED` (Paid & Unfulfilled)** | `= 0` | **YES (200 OK)** | **YES (200 OK)** | Variant can be retired before packing; cancellation cannot restock | **`CONFIRMED_OPERATIONAL_RISK`** |
| **4. `PROCESSING` (Packing / Preparing)** | `= 0` | **YES (200 OK)** | **YES (200 OK)** | Fulfillment proceeds via snapshot; damaged item replacement blocked | **`CONFIRMED_OPERATIONAL_RISK`** |
| **5. `SHIPPED` (In Transit with Courier)** | `= 0` | **YES (200 OK)** | **YES (200 OK)** | Delivery proceeds; failed delivery return cannot restock | **`CONFIRMED_OPERATIONAL_RISK`** |
| **6. `DELIVERED` (Within 14-Day Window)**| `= 0` | **YES (200 OK)** | **YES (200 OK)** | Customer returns diverted to `RETIRED_VARIANT_CUSTODY`; restock blocked | **`CONFIRMED_OPERATIONAL_RISK`** |
| **7. `RETURN_REQUESTED` (Pending Approval)**| `= 0` | **YES (200 OK)** | **YES (200 OK)** | Variant deleted during open return; inspection restock blocked | **`CONFIRMED_DATA_INTEGRITY_DEFECT`** |
| **8. `RETURN_APPROVED` (Item In Transit)** | `= 0` | **YES (200 OK)** | **YES (200 OK)** | Variant deleted while item being returned; restock blocked | **`CONFIRMED_DATA_INTEGRITY_DEFECT`** |
| **9. `RETURNED` / Refunded** | `= 0` | **YES (200 OK)** | **YES (200 OK)** | Historical return complete; restock decision already finalized | `SAFE_BY_EXISTING_SNAPSHOT_OR_CONTRACT` |
| **10. `CANCELLED`** | `= 0` | **YES (200 OK)** | **YES (200 OK)** | Historical cancellation complete; stock already released | `SAFE_BY_EXISTING_SNAPSHOT_OR_CONTRACT` |

**Final Classification for Investigation D:** **`CONFIRMED_OPERATIONAL_RISK`** (with **`CONFIRMED_DATA_INTEGRITY_DEFECT`** for states 7 and 8).

---

## 6. Investigation E — Original Test Plan Numbering & Drift

Static comparison between `product_api_test_plan.md` and `PRODUCT_API_TRACEABILITY_MATRIX.md`:

### 6.1 Reconciliation Table

| Original Case ID | Original Scenario Text | Current Matrix Scenario | Match? | Authoritative Determination |
|---|---|---|---|---|
| **TC-P87** | `Status صحيح: { "approvalStatus": "APPROVED", "rejectionReason": "Test" }` | `Valid { approvalStatus: "APPROVED", rejectionReason: "Test" }` | **MATCH** | Tests `PATCH :id/status` using `:id/approval` DTO body. Confirms contract ambiguity. |
| **TC-P94** | `إرسال حقل status بدل approvalStatus: { "status": "INACTIVE" }` | `{ "status": "INACTIVE" } instead of approvalStatus` | **MATCH** | Tests legacy status payload. Fails with 400 at `ValidationPipe`. |
| **TC-P133** | Concurrency: SKU = 10, 10 concurrent requests of qty 2 | Concurrency: 10 concurrent subtract requests | **MATCH** | Last numbered case of Section 10. |
| **Section 11 (Unnumbered)** | 10 bullet points testing `POST /products/inventory/reserve` | Omitted from numbered rows; noted in section footnote | **DRIFT** | The original plan did not assign TC numbers to the 10 bullets between P133 and P134. |
| **TC-P187 - P192** | Collapsed range: `تأكد أن أي تعديل لا يفسد حجوزات المخزون أو الطلبات` | Expanded into 6 individual test cases: P187, P188, P189, P190, P191, P192 | **EXPANSION** | The original plan wrote `TC-P187 - P192` as a single bullet. The Matrix expanded it into 6 discrete cases. |

---

## 7. Decisions Requiring Product / API Owner Approval

Before authorizing Batch 2A or Batch 2C, the following architectural and domain decisions must be explicitly approved:

1. **Decision on `PATCH /products/:id/status`:**
   - *Option 1 (Recommended):* Mark `:id/status` as a deprecated alias pointing to `:id/approval`, requiring `UpdateProductApprovalDto` and removing dead service normalization.
   - *Option 2:* Maintain backward compatibility by introducing a separate `UpdateProductStatusDto` accepting `status: 'ACTIVE' | 'INACTIVE'` with explicit transformation.
2. **Decision on Active Return Fencing (P189–P192):**
   - Confirm whether `updateProduct` and `deleteProduct` must throw `409 Conflict` when:
     a) Active unfulfilled orders exist (`CONFIRMED`, `PROCESSING`, `SHIPPED`).
     b) Orders delivered within the last 14 days exist (`DELIVERED` with open return window).
     c) Open return requests exist (`RETURN_REQUESTED`, `RETURN_APPROVED`).
3. **Decision on Test Plan Numbering Formalization:**
   - Formally approve maintaining the 221-case sequential numbering (with P187–P192 as discrete rows) and keeping Section 11 as internal checkout reservation logic.
