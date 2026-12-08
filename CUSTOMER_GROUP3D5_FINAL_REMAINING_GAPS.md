# PHASE 4 — CUSTOMER GROUP 3D-5 PERMISSIONS & AUTHORIZATION
## FINAL REMAINING GAPS & ROLE MODEL NORMALIZATION AUDIT

**Project:** Multi-Vendor Marketplace (NestJS Backend + React Frontend)  
**Phase:** Phase 4 — Customer Group 3D-5  
**Execution Mode:** STRICT READ-ONLY AUDIT  
**Baseline Git Checkpoint:** `7697a83c762d5635d55bd5e86c1920057f6f6f56`  
**Audit Date:** November 2026  

---

## 1. Project Role Model Architecture Clarification

The project owner has authoritatively clarified the platform role model:
- **`ADMIN`** in the database represents the platform's **Super Admin**.
- **`SUPER_ADMIN`** is the conceptual and platform-level name for that same administrative identity.
- **`COMPANY_ADMIN`** represents a commercial company/store administrator.
- **`SELLER`** represents an independent individual vendor.
- **`CUSTOMER`** represents an end-consumer storefront user.

**Critical Architectural Directive:**  
`ADMIN` and `SUPER_ADMIN` are **NOT** two independent business roles. The platform does not implement a tiered separation between an "ordinary admin" and a "super admin". Consequently:
- `DEFAULT_ADMIN_PERMISSIONS = DEFAULT_SUPER_ADMIN_PERMISSIONS` in [permissions.enum.ts](file:///E:/nest/first-app/src/common/enums/permissions.enum.ts#L173) is **INTENTIONAL BY DESIGN**.
- The frontend route guard bypass in [ProtectedRoute.tsx](file:///E:/nest/first-app-frontend/src/routes/ProtectedRoute.tsx#L69-L71) treating both `SUPER_ADMIN` and `ADMIN` as `isSuperAdmin` is **INTENTIONAL BY DESIGN**.

---

## 2. End-to-End Role Normalization Trace

| Layer | Implementation File | Role Representation & Normalization Behavior |
| :--- | :--- | :--- |
| **Database Schema** | [user.schema.ts](file:///E:/nest/first-app/src/models/user/user.schema.ts#L48-L56) | Stored as `role: RolesEnum` (lowercase: `admin`, `super_admin`, `seller`, `company_admin`, `customer`). Platform administrators are stored with `role: 'admin'`. |
| **JWT Generation** | [auth.service.ts](file:///E:/nest/first-app/src/modules/auth/auth.service.ts#L260-L310) | Encodes `role: user.role` (e.g. `'admin'`) and populates `permissions: [...]` via `getDefaultPermissionsForRole('admin')`, which yields `DEFAULT_ADMIN_PERMISSIONS` (containing all permissions including `platform.super_admin`). |
| **SuperAdmin Policy** | [super-admin.policy.ts](file:///E:/nest/first-app/src/common/utils/super-admin.policy.ts#L111-L125) | `isPlatformAdminRole = (dbRole === 'admin')`. Evaluates `isSuperAdmin = Boolean(isActive && (isLegacySuperAdminRole || (isPlatformAdminRole && hasPlatformSuperAdminPerm)))`. Since baseline `admin` has `platform.super_admin`, active admins evaluate as Super Admin. |
| **AuthenticationGuard** | [authentication.guard.ts](file:///E:/nest/first-app/src/common/guards/authentication.guard.ts#L80-L120) | Validates JWT signature, checks `tokenVersion`, extracts `req.user.role` and `req.user.permissions`. |
| **RolesGuard** | [roles.guard.ts](file:///E:/nest/first-app/src/common/guards/roles.guard.ts#L52-L80) | Normalizes role to lowercase. Calls `evaluateSuperAdminStatus(user)`. If `evalResult.isSuperAdmin`, bypasses role restrictions immediately. Administrative endpoints decorate `@Roles(RolesEnum.ADMIN, RolesEnum.SUPER_ADMIN)` interchangeably. |
| **PermissionsGuard** | [permissions.guard.ts](file:///E:/nest/first-app/src/common/guards/permissions.guard.ts#L303-L330) | Checks `isVerifiedSuperAdmin`. If true, hydrates `DEFAULT_SUPER_ADMIN_PERMISSIONS`. If false (e.g. customer, seller, company admin), strips `platform.super_admin`. |
| **PermissionsService** | [permissions.service.ts](file:///E:/nest/first-app/src/modules/permissions/permissions.service.ts#L160-L190) | Restricts non-superadmin users from granting `platform.super_admin` or modifying permissions outside their own delegation scope. |
| **Frontend Auth Store** | [useAuthStore.ts](file:///E:/nest/first-app-frontend/src/store/useAuthStore.ts) | Extracts `role` and `permissions` from decoded JWT payload. |
| **Frontend Route Guard** | [ProtectedRoute.tsx](file:///E:/nest/first-app-frontend/src/routes/ProtectedRoute.tsx#L68-L76) | Evaluates `const isSuperAdmin = currentRole === 'SUPER_ADMIN' || currentRole === 'ADMIN'`. Treats both as platform administrators. |

---

## 3. Deep-Dive Audit of Specific Findings

### 3.1 Finding A (DEF-3D5-03): Client-Supplied Tenant Identifier Fallbacks

#### Endpoint 1: `PATCH /orders/vendor/entity-orders/:id/status`
- **Route & Method:** `PATCH /orders/vendor/entity-orders/:id/status` in [order.controller.ts](file:///E:/nest/first-app/src/modules/order/order.controller.ts#L120-L128)
- **Guards:** `@UseGuards(AuthenticationGuard)`, `@permissions(Permission.ORDER_UPDATE_ENTITY_STATUS)`
- **Inspected Code:**
  ```typescript
  async updateEntityOrderStatus(
    @Param('id', ParseObjectIdPipe) id: string,
    @Body() updateDto: UpdateEntityOrderStatusDto,
    @Req() req: any,
    @Body('ownerId') ownerId?: string,
  ) {
    const userId = req.user?.id || req.user?.sub || req.user?._id || ownerId;
    return this.orderService.updateEntityOrderStatus(userId, id, updateDto, req.user);
  }
  ```
- **Analysis:**
  1. `AuthenticationGuard` runs before the controller handler and guarantees that `req.user.id` or `req.user.sub` is populated from the validated JWT.
  2. In the logical OR chain (`req.user?.id || req.user?.sub || req.user?._id || ownerId`), JavaScript evaluates truthiness left-to-right. Because `req.user.id` is always truthy for authenticated callers, `ownerId` is **never reached**.
  3. Inside [order.service.ts](file:///E:/nest/first-app/src/modules/order/order.service.ts#L1796-L1805), `isOwner` validates that the entity order's `sellingEntityId` matches `currentUser.sellingEntityId` or `sellingEntity.primaryOwnerId === userOwnerId`. A client-supplied `ownerId` cannot spoof ownership.
- **Vulnerability Verdict:** **NO VULNERABILITY.** This is legacy code hygiene. Removing `ownerId` is safe for HTTP clients, but unit tests directly invoking `orderService.updateEntityOrderStatus(ownerId, ...)` depend on the service parameter signature.

#### Endpoint 2: `GET /orders/entity/:sellingEntityId`
- **Route & Method:** `GET /orders/entity/:sellingEntityId` in [order.controller.ts](file:///E:/nest/first-app/src/modules/order/order.controller.ts#L199-L214)
- **Guards:** `@UseGuards(AuthenticationGuard)`, `@permissions(Permission.ORDER_READ_ENTITY)`
- **Inspected Code:**
  ```typescript
  async getEntityOrders(
    @Param('sellingEntityId', ParseObjectIdPipe) sellingEntityId: string,
    @Query('ownerId') ownerId: string,
    @Req() req: any,
  ) {
    const effectiveOwnerId = req.user?.id || req.user?.sub || req.user?._id || ownerId;
    return this.orderService.getEntityOrders(effectiveOwnerId, sellingEntityId, req.user);
  }
  ```
- **Analysis:**
  1. `req.user.id` is guaranteed by `AuthenticationGuard`.
  2. The service enforces:
     ```typescript
     if (!isSuperAdmin && !isAdminWithOrderRead) {
       // verifies sellingEntity.primaryOwnerId === userOwnerId || currentUser.sellingEntityId === sellingEntityId
     }
     ```
  3. A caller cannot view another vendor's sub-orders by manipulating `@Query('ownerId')`.
- **Vulnerability Verdict:** **NO VULNERABILITY.** Legacy code hygiene.

#### Endpoint 3: `POST /coupons/vendor` and `POST /coupons`
- **Route & Method:** `POST /coupons/vendor` in [coupon.controller.ts](file:///E:/nest/first-app/src/modules/coupon/coupon.controller.ts#L36-L50)
- **Guards:** `@UseGuards(AuthenticationGuard)`, `@permissions(PermissionEnum.COUPONS_MANAGE_OWN)`
- **Inspected Code:**
  ```typescript
  const sellingEntityId = req.user?.sellingEntityId || req.body?.sellingEntityId;
  if (!sellingEntityId) {
    throw new ForbiddenException('User is not associated with an active selling entity');
  }
  return this.couponService.createVendorCoupon(sellingEntityId, dto);
  ```
- **Analysis:**
  1. For legitimate sellers, `req.user.sellingEntityId` is present in their JWT (or hydrated from DB by `PermissionsGuard`). The left operand evaluates to true; `req.body.sellingEntityId` is ignored.
  2. For users without a selling entity (e.g. customers), they lack `COUPONS_MANAGE_OWN` and are rejected with `403 Forbidden` by `PermissionsGuard`.
  3. Inside [coupon.service.ts](file:///E:/nest/first-app/src/modules/coupon/coupon.service.ts), `merchantEligibilityService.assertEntityEligible(sellingEntityIdStr)` enforces that the entity exists, is active, and is approved.
- **Vulnerability Verdict:** **NO VULNERABILITY.** Legacy code hygiene.

#### Endpoint 4: `GET /coupons/my-coupons` and `GET /coupons/vendor`
- **Route & Method:** `GET /coupons/my-coupons` in [coupon.controller.ts](file:///E:/nest/first-app/src/modules/coupon/coupon.controller.ts#L54-L64)
- **Guards:** `@UseGuards(AuthenticationGuard)`, `@permissions(PermissionEnum.COUPONS_MANAGE_OWN)`
- **Inspected Code:**
  ```typescript
  const sellingEntityId = req.user?.sellingEntityId || req.query?.sellingEntityId;
  ```
- **Analysis:**
  Identical protection profile: `req.user.sellingEntityId` takes strict precedence; callers without a merchant entity and permission cannot query vendor coupons.
- **Vulnerability Verdict:** **NO VULNERABILITY.** Legacy code hygiene.

---

### 3.2 Finding B (TEST-GAP-01): GraphQL Mutation Rejection

- **Schema State:** Confirmed **0 mutations** exist. The NestJS GraphQL schema defines only `Query` types in [storefront.resolver.ts](file:///E:/nest/first-app/src/modules/storefront/storefront.resolver.ts).
- **Introspection Verification:** In [graphql-architecture.spec.ts](file:///E:/nest/first-app/test/graphql-architecture.spec.ts), test `G01` and `G04` prove that any query targeting non-existent fields is rejected by GraphQL schema validation.
- **Mechanism of Rejection:** Because no `Mutation` type is registered, Apollo Server validation rejects any request starting with `mutation { ... }` prior to execution, returning HTTP 400 Bad Request with:
  `"Schema is not configured for mutations"` or `"Cannot query field ... on type 'Mutation'"`.
- **Verdict:** **NOT A SECURITY DEFECT.** It is a **Test Coverage Improvement** (TEST-GAP-01).

---

### 3.3 Finding C (TEST-GAP-02): Frontend/Backend PBAC Consistency

- **Code Path Evidence:** In [ProtectedRoute.tsx](file:///E:/nest/first-app-frontend/src/routes/ProtectedRoute.tsx#L69-L71):
  ```typescript
  const isSuperAdmin = currentRole === 'SUPER_ADMIN' || currentRole === 'ADMIN';
  if (!isSuperAdmin) { ... }
  ```
- **Evaluation under Clarified Role Model:**
  Because `ADMIN` in the database and JWT represents the platform Super Admin identity, treating `ADMIN` as `isSuperAdmin` on the frontend is **conceptually correct and intentional**.
- **Edge Case Analysis:**
  If an individual administrator has custom permission restrictions applied via `PermissionRepo`, the frontend will permit route navigation, but backend endpoints will authoritatively reject unauthorized API requests with `403 Forbidden`.
- **Recommended Refinement (Non-breaking):**
  Instead of bypassing PBAC checks, the frontend can evaluate `getVerifiedPermissions()` for both `ADMIN` and `SUPER_ADMIN`. Since an unrestricted Super Admin possesses all 97 permissions in their JWT, they will satisfy all route permission checks naturally.
- **Verdict:** **NO SECURITY DEFECT.** The backend is authoritative and fail-closed.

---

### 3.4 Finding D (TEST-GAP-03): Explicit Platform Admin Sovereign Access

- **Database Representation:** Platform administrators have `role: 'admin'`, `status: 'ACTIVE'`, and `permissions: [Permission.PLATFORM_SUPER_ADMIN, ...]`.
- **Policy Enforcement:** [super-admin.policy.ts](file:///E:/nest/first-app/src/common/utils/super-admin.policy.ts) asserts `isActive && (isPlatformAdminRole && hasPlatformSuperAdminPerm)`.
- **Anti-Spoofing:** For `CUSTOMER`, `SELLER`, and `COMPANY_ADMIN`, `isPlatformAdminRole` is false. Even with a forged token containing `platform.super_admin`, `PermissionsGuard` strips the permission.
- **Test Gap:** Guard and policy logic are verified in unit tests ([permissions-guard-security.spec.ts](file:///E:/nest/first-app/src/common/guards/tests/permissions-guard-security.spec.ts)), but an HTTP E2E test exercising a sovereign endpoint with 4 distinct role tokens is absent.
- **Verdict:** **COVERAGE IMPROVEMENT.**

---

### 3.5 Finding E (TEST-GAP-04): Direct URL Document Access IDOR

- **Inspected Endpoint:** `GET /verification-documents/:id/view` in [verification-document.controller.ts](file:///E:/nest/first-app/src/modules/verification-document/verification-document.controller.ts#L125-L140)
- **Ownership Verification:** [verification-document.service.ts](file:///E:/nest/first-app/src/modules/verification-document/verification-document.service.ts#L225-L260) calls `assertCanViewDocument(user, document)`:
  - Seller accessing own doc (`doc.ownerId === user.id`): **ALLOWED**
  - Seller A accessing Seller B doc (`doc.ownerId !== user.id`): **`403 Forbidden`**
  - Company Admin accessing own company doc (`doc.ownerId === user.sellingEntityId`): **ALLOWED**
  - Company Admin accessing other company doc: **`403 Forbidden`**
  - Platform Admin: **ALLOWED**
  - Unauthenticated / Customer: Blocked by `AuthenticationGuard` (`401`) and `RolesGuard` (`403`).
- **Storage Key Safety:** The client provides only `:id` (MongoDB ObjectId). The S3 key is read from the verified database record; clients cannot supply or tamper with storage paths. Presigned URLs expire in 15 minutes (900s).
- **Verdict:** **NO IDOR VULNERABILITY.** Rigorously secured in service code. Dedicated HTTP E2E test is a **Coverage Improvement**.
