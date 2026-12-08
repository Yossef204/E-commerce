# PRODUCT API GAP REPORT (TC-P01 to TC-P221)  

> **Execution Date:** 2026-11-26  
> **Baseline Git Checkpoint:** `7697a83c762d5635d55bd5e86c1920057f6f6f56`  
> **Audit Mode:** STRICT READ-ONLY AUDIT  
> **Status:** AUDIT COMPLETE WITH LIMITATIONS  

---

## 1. Executive Summary & Audit Context

An independent, rigorous audit was conducted across the Product Module of the marketplace application, evaluating its implementation against the 221 test cases specified in the Product API Test Plan (`TC-P01` through `TC-P221`).

While previous internal reports noted 282 passing unit tests in `src/modules/product/`, this comprehensive traceability audit reveals a critical architectural gap:
**There is exactly 0.0% real HTTP E2E test coverage across the entire Product API.**

### Exact Test Case Traceability Distribution

| Classification | Count | Percentage | Definition |
|---|---:|---:|---|
| **`HTTP-PASS`** | **0** | **0.0%** | Verified passing via real HTTP Supertest execution against a bootstrapped NestJS application. |
| **`HTTP-FAIL`** | **0** | **0.0%** | Failing via real HTTP Supertest execution against a bootstrapped NestJS application. |
| **`UNIT-ONLY`** | **71** | **32.1%** | Verified passing ONLY at service, controller method, or standalone validation pipe level; never executed over HTTP. |
| **`UNCOVERED`** | **135** | **61.1%** | Zero automated test coverage across both unit and HTTP levels. |
| **`NEEDS-REVIEW`** | **9** | **4.1%** | Ambiguities, silent conversions, or contract collisions requiring domain/design clarification. |
| **`NOT-APPLICABLE`**| **6** | **2.7%** | Scenarios asserting non-existent schema fields (e.g. standalone `isActive`, soft-delete) or unsupported operations (e.g. `SUBTRACT`). |
| **Total** | **221** | **100.0%** | Complete scope of `TC-P01` to `TC-P221`. |

---

## 2. The Zero-HTTP Gap Analysis

### 2.1 The Fallacy of 282 Passing Unit Tests
The 282 passing tests in `src/modules/product/` (spread across 10 spec files) test TypeScript classes via direct JavaScript method invocation. They mock repositories, guards, and decorators.

Consequently, **none of the following critical production HTTP boundary mechanisms are exercised:**
1. **NestJS Routing & Decorator Matching:** Route registration, parameter extraction, and URL pattern matching (e.g. `@Patch([':id/approval', ':id/status'])`).
2. **Global & Controller ValidationPipe:** `ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true })` is completely bypassed in direct service calls. Un-whitelisted fields (such as `status` in `UpdateProductApprovalDto`) pass unnoticed in unit tests but throw `400 Bad Request` over HTTP.
3. **Pipes and Parameter Transformation:** `ParseObjectIdPipe` is not validated for invalid Hex string IDs.
4. **Guards & Authorization Chains:** `AuthenticationGuard`, `ApprovedEntityGuard`, `RolesGuard`, and `PermissionsGuard` are mocked or bypassed, leaving token expiration, blacklisting, and IDOR protection unverified over HTTP.
5. **Exception Filters:** `MongooseExceptionFilter` (translating duplicate key error `E11000` into `409 Conflict`) is unverified over HTTP.
6. **Interceptors:** `AuditLogInterceptor` is bypassed.

---

## 3. Deep Dive: Special Investigation A — Route Collision & P87

### 3.1 The Route Collision: `PATCH :id/approval` vs `PATCH :id/status`
In `first-app/src/modules/product/product.controller.ts` (lines 114–126):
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

### 3.2 The DTO & Pipe Enforcement
`UpdateProductApprovalDto` (`src/modules/product/dto/update-product-approval.dto.ts`):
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
`ProductApprovalStatusEnum` allows ONLY: `'DRAFT' | 'PENDING_APPROVAL' | 'APPROVED' | 'REJECTED'`.

Because `main.ts` and `ProductController` configure:
```ts
new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true })
```
Any HTTP client sending:
- `{ "status": "ACTIVE" }` (as tested in `TC-P94`)
- `{ "status": "INACTIVE" }`
- `{ "approvalStatus": "ACTIVE" }`
- `{ "approvalStatus": "APPROVED", "status": "ACTIVE" }`

is **immediately rejected with 400 Bad Request** at the `ValidationPipe` before reaching the controller or service.

### 3.3 Dead Code in `ProductService.updateApprovalStatus`
In `first-app/src/modules/product/product.service.ts` (lines 332–343):
```ts
const rawStatus = updateApprovalDto.approvalStatus || updateApprovalDto.status;
let approvalStatus = rawStatus;

if (rawStatus === 'ACTIVE') {
  approvalStatus = ProductApprovalStatusEnum.APPROVED;
} else if (rawStatus === 'INACTIVE') {
  approvalStatus = ProductApprovalStatusEnum.REJECTED;
}
```
Because the DTO strictly forbids `status` and the enum excludes `'ACTIVE'` / `'INACTIVE'`, this normalization logic is **100% dead code over HTTP**.

### 3.4 Underlying ProductSchema Design
In `first-app/src/models/product/product.schema.ts`:
- There is **no persisted `status` or `isActive` field** on the `Product` document.
- Only `approvalStatus` is stored in MongoDB.
- `status` and `isActive` are virtual getters:
  ```ts
  ProductSchema.virtual('isActive').get(function () {
    return this.approvalStatus === ProductApprovalStatusEnum.APPROVED;
  });
  ProductSchema.virtual('status').get(function () {
    if (this.approvalStatus === ProductApprovalStatusEnum.APPROVED) return 'ACTIVE';
    if (this.approvalStatus === ProductApprovalStatusEnum.REJECTED) return 'INACTIVE';
    return this.approvalStatus;
  });
  ```

### 3.5 Conclusion for Investigation A
This is an **API contract collision**. Exposing `:id/status` as an alias to `:id/approval` misleads consumers into expecting an operational lifecycle endpoint, while the underlying model only supports administrative approval status.

---

## 4. Deep Dive: Special Investigation B — Variant Deletion, Reservations & Active Orders (P189–P192)

### 4.1 The Inventory Reservation Lifecycle
1. **Checkout:** `OrderService.checkout` calls `InventoryRepo.reserveStockAtomic(sku, quantity)`:
   - Increments `reservedStock: +q` and decrements `availableStock: -q`.
   - Creates a `StockReservation` with status `RESERVED` (15-minute TTL).
2. **Payment Capture / COD Confirmation:**
   - Synchronous payment capture, asynchronous webhooks, payment reconciliation, or COD OTP verification invoke `InventoryRepo.commitStockAtomic(sku, quantity)`:
     ```ts
     $inc: { reservedStock: -quantity, __v: 1 }
     ```
   - Transitions `StockReservation` to `COMMITTED`.
   - Transitions `MainOrder` to `PAID` / `CONFIRMED` and `EntityOrder` to `CONFIRMED`.
3. **Fulfillment:**
   - `EntityOrder` progresses `CONFIRMED -> PROCESSING -> SHIPPED -> DELIVERED`.
   - At `DELIVERED`, a 14-day customer return window opens.

### 4.2 Proof of the Vulnerability
Upon payment capture, `commitStockAtomic` returns `reservedStock` to **`0`**.
Throughout fulfillment (`CONFIRMED`, `PROCESSING`, `SHIPPED`, `DELIVERED`), **`reservedStock === 0`**!

In `ProductService.updateProduct` (lines 1270–1273) and `deleteProduct` (lines 1404–1414):
```ts
const fenceFilter = { _id: inv._id, reservedStock: 0 };
```
The service **only verifies that `reservedStock === 0`**!

### 4.3 Missing Architectural Dependencies
`ProductModule` (`src/modules/product/product.module.ts`) imports:
- `ProductMongoModule`, `InventoryMongoModule`, `SellingEntityMongoModule`, `UserMongoModule`, `BrandMongoModule`, `CategoryMongoModule`, `PermissionsModule`, `JwtModule`.
- It does **NOT import `OrderMongoModule` (neither `EntityOrderRepo` nor `MainOrderRepo`)** or `ReturnRequestRepo`.

### 4.4 Severe Production Consequences
Because `ProductService` cannot query active orders or returns:
1. **Unfulfilled Paid Orders Broken:** A merchant can update their product, omit a variant, or delete the product immediately after an order is paid. The variant is soft-retired (`variantId: null, availableStock: 0`) or hard-deleted.
2. **Returns Stranded in Warehouse Custody:** When a customer returns an item for an omitted variant within the 14-day window:
   - `ReturnService.processRefund` executes lines 531–552.
   - It discovers `inv.variantId === null`.
   - It tags the item as `ReturnItemRestockStatusEnum.RETIRED_VARIANT_CUSTODY`, emits `return.restock.retired_variant`, and **aborts restock**.
   - Physical returned goods cannot be restored to sellable inventory.

---

## 5. HTTP Test Infrastructure Assessment

### 5.1 Infrastructure Inventory
- `supertest` (^7.0.0) and `@types/supertest` (^7.0.0) are present in devDependencies.
- `mongodb-memory-server` (^11.3.0) and `redis-memory-server` (^0.17.2) are present in devDependencies.

### 5.2 Critical Flaws in Existing E2E Tests
Existing tests in `test/` (`brand-real-e2e.spec.ts`, `graphql-architecture.spec.ts`) have serious design defects:
- They connect to **live MongoDB Atlas clusters** defined in `.env` (`process.env.DB_URL`).
- They use hardcoded MongoDB ObjectIds belonging to remote cloud databases.
- They lack rollback isolation, mutating remote cloud databases and posing catastrophic risk to production data.

### 5.3 Requirements for a Robust Product HTTP E2E Test Suite
1. **Isolated In-Memory ReplicaSet:** Product transactions require MongoDB ReplicaSet (WiredTiger). Must use `MongoMemoryReplSet` or containerized test database.
2. **Isolated In-Memory Redis:** Decoupled from live Redis; using in-memory mock or `redis-memory-server`.
3. **Exact NestJS App Bootstrap Parity:**
   - `app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }))`
   - `app.useGlobalFilters(new MongooseExceptionFilter())`
   - Full global guards and interceptors registered.
4. **Deterministic Seed Fixtures:** Users, Entities, Categories, Brands, and signed JWTs.

---

## 6. Technical Gap Summary Table

| Gap ID | Component / Area | Description | Impact | Target Remediation Batch |
|---|---|---|---|---|
| **GAP-01** | Test Infrastructure | 0% real HTTP Supertest coverage across Product API | Undetected route, pipe, guard, and filter failures | Batch 2B |
| **GAP-02** | HTTP Routing & DTO | `PATCH :id/approval` vs `:id/status` collision; `status: ACTIVE` fails with 400 | Broken API contract, dead code in service | Batch 2A |
| **GAP-03** | Order / Variant Fencing | `updateProduct` and `deleteProduct` check only `reservedStock === 0` | Variants deleted during active orders/returns; inventory stranded | Batch 2D |
| **GAP-04** | Architecture / DI | `ProductModule` lacks dependencies on `EntityOrderRepo` & `ReturnRequestRepo` | Impossible to verify active orders before variant mutation | Batch 2D |
| **GAP-05** | Validation & DTOs | 135 uncovered validation, security, and edge-case tests | Potential unhandled exceptions, malformed data persistence | Batch 2C |
| **GAP-06** | Test Safety | Existing E2E tests connect to live MongoDB Atlas cluster | Potential remote data corruption during automated test runs | Batch 2B |
