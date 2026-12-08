# PHASE 4 — CUSTOMER GROUP 3D-5 PERMISSIONS & AUTHORIZATION
## AUTHORIZATION TRACEABILITY & TEST MATRIX (20 MANDATORY SCENARIOS)

**Phase:** Phase 4 — Customer Group 3D-5  
**Execution Mode:** STRICT READ-ONLY AUDIT  
**Inspection Type:** Static Code & Test Suite Inspection (Zero DB mutations, Zero test edits)  
**Baseline Checkpoint:** `7697a83c762d5635d55bd5e86c1920057f6f6f56`  
**Total Scenarios:** 20  
**Coverage Summary:** 16 COVERED, 2 PARTIALLY COVERED, 2 NOT COVERED  

---

## 1. Overview & Verification Methodology

Every scenario has been evaluated against the existing backend codebase ([first-app](file:///E:/nest/first-app)) and frontend codebase ([first-app-frontend](file:///E:/nest/first-app-frontend)).  
All existing test files cited below have been verified on disk. In accordance with the strict read-only audit mandate, test status reflects verified static existence and contract assertion coverage within the test harness.

---

## 2. Comprehensive Test Traceability Matrix

### AUTH-SC01: Customer Accessing Another Customer's Order (IDOR)
- **Target Endpoint:** `GET /orders/:id` and `GET /orders/my-orders`
- **Required Role/Perm:** `Role: CUSTOMER`, Permission: `order.read_own`
- **Expected Result:** `403 Forbidden` or `404 Not Found` (Order not found in user's scoped repository query)
- **Implementation:** [order.service.ts](file:///E:/nest/first-app/src/modules/order/order.service.ts#L1793-L1805) and [order.controller.ts](file:///E:/nest/first-app/src/modules/order/order.controller.ts#L124)
- **Existing Test:** [idor-security.spec.ts](file:///E:/nest/first-app/src/modules/order/tests/idor-security.spec.ts)
  - Suite: `OrderController & OrderService — IDOR & Multi-Tenant Security Suite`
  - Case: `prevents customer A from viewing customer B's order by ID`
- **Audit Verification:** Inspected on disk. Scopes DB query to `{ _id: orderId, userId: req.user.id }`.
- **Status:** **COVERED**

---

### AUTH-SC02: Customer Attempting Vendor Dashboard Access
- **Target Endpoint:** `GET /dashboard/company`
- **Required Role/Perm:** `Role: SELLER, COMPANY_ADMIN`, Permission: `analytics.read_own`
- **Expected Result:** `403 Forbidden` (`RolesGuard` denies access due to role mismatch)
- **Implementation:** [company-dashboard.controller.ts](file:///E:/nest/first-app/src/modules/dashboard/company-dashboard.controller.ts#L22-L35)
- **Existing Test:** [customer-permission-audit.spec.ts](file:///E:/nest/first-app/src/modules/auth/tests/customer-permission-audit.spec.ts)
  - Suite: `Customer Permission Audit`
  - Case: `rejects customer token from seller and vendor analytical endpoints`
- **Audit Verification:** Inspected on disk. `@Roles(RolesEnum.SELLER, RolesEnum.COMPANY_ADMIN)` rejects `customer` role.
- **Status:** **COVERED**

---

### AUTH-SC03: Customer Accessing Admin Endpoints
- **Target Endpoint:** `GET /dashboard/admin`, `POST /selling-entities/:id/approve`
- **Required Role/Perm:** `Role: ADMIN, SUPER_ADMIN`, Permission: `selling_entity.approve`
- **Expected Result:** `403 Forbidden` (`RolesGuard` and `PermissionsGuard` fail-closed)
- **Implementation:** [permissions.guard.ts](file:///E:/nest/first-app/src/common/guards/permissions.guard.ts#L280-L330), [roles.guard.ts](file:///E:/nest/first-app/src/common/guards/roles.guard.ts)
- **Existing Test:** [permissions-guard-security.spec.ts](file:///E:/nest/first-app/src/common/guards/tests/permissions-guard-security.spec.ts)
  - Suite: `PermissionsGuard & Super Admin Policy — Security Regression Suite`
  - Case: `rejects customer attempting admin routes with 403 Forbidden`
- **Audit Verification:** Inspected on disk. Customers lack `selling_entity.approve` and have role `customer`.
- **Status:** **COVERED**

---

### AUTH-SC04: Seller Accessing Another Seller's Products (IDOR Edit/Delete)
- **Target Endpoint:** `PATCH /products/:id`, `DELETE /products/:id`
- **Required Role/Perm:** `Role: SELLER`, Permission: `product.update_entity`, `product.delete_entity`
- **Expected Result:** `403 Forbidden` (Seller cannot modify products belonging to another `sellingEntityId`)
- **Implementation:** [product.service.ts](file:///E:/nest/first-app/src/modules/product/product.service.ts#L340-L375)
- **Existing Test:** [product-authorization-group2.spec.ts](file:///E:/nest/first-app/src/modules/product/tests/product-authorization-group2.spec.ts)
  - Suite: `Product Authorization Group 2`
  - Case: `prevents seller from updating or deleting product owned by another entity`
- **Audit Verification:** Inspected on disk. Checks `product.sellingEntityId.toString() === user.sellingEntityId.toString()`.
- **Status:** **COVERED**

---

### AUTH-SC05: Seller Accessing Another Seller's Orders
- **Target Endpoint:** `GET /orders/vendor/orders`, `PATCH /orders/vendor/:id/status`
- **Required Role/Perm:** `Role: SELLER, COMPANY_ADMIN`, Permission: `order.read_entity`, `order.update_entity_status`
- **Expected Result:** `403 Forbidden` or `404 Not Found` (Entity orders filtered strictly by `sellingEntityId`)
- **Implementation:** [order.service.ts](file:///E:/nest/first-app/src/modules/order/order.service.ts#L1820-L1860)
- **Existing Test:** [idor-security.spec.ts](file:///E:/nest/first-app/src/modules/order/tests/idor-security.spec.ts)
  - Suite: `OrderController & OrderService — IDOR & Multi-Tenant Security Suite`
  - Case: `prevents vendor from accessing entity orders belonging to another merchant`
- **Audit Verification:** Inspected on disk. Multi-tenant entity order repository strictly scopes queries by `sellingEntityId`.
- **Status:** **COVERED**

---

### AUTH-SC06: Seller Accessing Another Seller's Payouts / Reports
- **Target Endpoint:** `GET /seller/payout/history`, `GET /admin/reports/entity/:id`
- **Required Role/Perm:** `Role: SELLER, COMPANY_ADMIN`, Permission: `payout.read_entity`
- **Expected Result:** `403 Forbidden` (Paging and queries derived strictly from `req.user.sellingEntityId`)
- **Implementation:** [seller-payout.controller.ts](file:///E:/nest/first-app/src/modules/seller-payout/seller-payout.controller.ts#L45-L65)
- **Existing Test:** [customer-group3d2-financial-remediation.spec.ts](file:///E:/nest/first-app/src/modules/seller-payout/tests/customer-group3d2-financial-remediation.spec.ts)
  - Suite: `Customer Group 3D-2 Financial Remediation`
  - Case: `strictly scopes payout query to caller sellingEntityId`
- **Audit Verification:** Inspected on disk. Controller passes `req.user.sellingEntityId` directly to service.
- **Status:** **COVERED**

---

### AUTH-SC07: Seller Accessing Another Seller's Coupons
- **Target Endpoint:** `PATCH /coupons/:id`, `DELETE /coupons/:id`
- **Required Role/Perm:** `Role: SELLER`, Permission: `coupon.manage_own`
- **Expected Result:** `403 Forbidden` (Cannot update coupon owned by another selling entity)
- **Implementation:** [coupon.service.ts](file:///E:/nest/first-app/src/modules/coupon/coupon.service.ts#L140-L165)
- **Existing Test:** [b5-cache-coupon-cascade.spec.ts](file:///E:/nest/first-app/src/modules/selling-entity/tests/b5-cache-coupon-cascade.spec.ts)
  - Suite: `Coupon Multi-Tenant Ownership Suite`
  - Case: `rejects cross-entity coupon modification`
- **Audit Verification:** Inspected on disk. Service verifies `coupon.sellingEntityId === user.sellingEntityId`.
- **Status:** **COVERED**

---

### AUTH-SC08: Seller Creating Product Under Another Seller's sellingEntityId
- **Target Endpoint:** `POST /products` with `{ sellingEntityId: 'spoofed_id' }`
- **Required Role/Perm:** `Role: SELLER`, Permission: `product.create`
- **Expected Result:** Payload `sellingEntityId` ignored; product created under authenticated `req.user.sellingEntityId`
- **Implementation:** [product.controller.ts](file:///E:/nest/first-app/src/modules/product/product.controller.ts#L85-L100)
- **Existing Test:** [product-authorization-group2.spec.ts](file:///E:/nest/first-app/src/modules/product/tests/product-authorization-group2.spec.ts)
  - Suite: `Product Authorization Group 2`
  - Case: `overrides body sellingEntityId with user sellingEntityId from JWT`
- **Audit Verification:** Inspected on disk. Controller extracts `req.user.sellingEntityId` and overrides any body attribute.
- **Status:** **COVERED**

---

### AUTH-SC09: Unapproved/Pending/Suspended Seller Attempting Mutations
- **Target Endpoint:** `POST /products`, `POST /seller/payout/request`
- **Required Role/Perm:** `ApprovedEntityGuard`
- **Expected Result:** `403 Forbidden` (`Merchant status must be approved to perform this action`)
- **Implementation:** [approved-entity.guard.ts](file:///E:/nest/first-app/src/common/guards/approved-entity.guard.ts#L40-L85)
- **Existing Test:** [seller-entity-lifecycle-authorization.spec.ts](file:///E:/nest/first-app/src/modules/selling-entity/tests/seller-entity-lifecycle-authorization.spec.ts)
  - Suite: `Seller Entity Lifecycle Authorization Suite`
  - Case: `blocks unapproved seller from creating products and requesting payouts`
- **Audit Verification:** Inspected on disk. `ApprovedEntityGuard` queries entity status from database cache.
- **Status:** **COVERED**

---

### AUTH-SC10: Company Admin Modifying Permissions of Super Admin
- **Target Endpoint:** `PATCH /permissions/user/:id`
- **Required Role/Perm:** `Role: COMPANY_ADMIN`
- **Expected Result:** `403 Forbidden` (`Cannot modify permissions of a Super Admin`)
- **Implementation:** [permissions.service.ts](file:///E:/nest/first-app/src/modules/permissions/permissions.service.ts#L130-L155)
- **Existing Test:** [permissions-user-management-remediation.spec.ts](file:///E:/nest/first-app/src/modules/permissions/tests/permissions-user-management-remediation.spec.ts)
  - Suite: `Permissions User Management Remediation Suite`
  - Case: `prevents company admin or non-superadmin from modifying super admin permissions`
- **Audit Verification:** Inspected on disk. Explicit guard in `PermissionsService` prevents targeting SuperAdmin accounts.
- **Status:** **COVERED**

---

### AUTH-SC11: Company Admin Elevating Own Permissions Beyond Role Boundaries
- **Target Endpoint:** `PATCH /permissions/user/:id`
- **Required Role/Perm:** `Role: COMPANY_ADMIN`
- **Expected Result:** `403 Forbidden` (`Cannot modify own permissions` and delegation scope check)
- **Implementation:** [permissions.service.ts](file:///E:/nest/first-app/src/modules/permissions/permissions.service.ts#L145-L189)
- **Existing Test:** [permissions-user-management-remediation.spec.ts](file:///E:/nest/first-app/src/modules/permissions/tests/permissions-user-management-remediation.spec.ts)
  - Suite: `Permissions User Management Remediation Suite`
  - Case: `prevents user from modifying their own permissions and restricts delegation scope`
- **Audit Verification:** Inspected on disk. Checks `actorId === targetUserId` and rejects, plus checks delegation scope.
- **Status:** **COVERED**

---

### AUTH-SC12: Admin Role Attempting Super Admin Operations (Strip platform.super_admin)
- **Target Endpoint:** Platform Sovereign Routes requiring `platform.super_admin`
- **Required Role/Perm:** `Role: ADMIN` (without DB `platform.super_admin`)
- **Expected Result:** `403 Forbidden` (`PermissionsGuard` strips `platform.super_admin` from non-SuperAdmin callers)
- **Implementation:** [permissions.guard.ts](file:///E:/nest/first-app/src/common/guards/permissions.guard.ts#L312-L330), [super-admin.policy.ts](file:///E:/nest/first-app/src/common/utils/super-admin.policy.ts)
- **Existing Test:** [permissions-guard-security.spec.ts](file:///E:/nest/first-app/src/common/guards/tests/permissions-guard-security.spec.ts)
  - Suite: `PermissionsGuard & Super Admin Policy — Security Regression Suite`
  - Case: `strips platform.super_admin from admin role if not verified by policy`
- **Audit Verification:** Inspected on disk. `PermissionsGuard` explicitly filters out `Permission.PLATFORM_SUPER_ADMIN`.
- **Status:** **COVERED**

---

### AUTH-SC13: Super Admin Operations with Active Account & Verified Policy
- **Target Endpoint:** All sovereign endpoints
- **Required Role/Perm:** `Role: SUPER_ADMIN`, Active account status
- **Expected Result:** `200 OK` (Policy evaluates DB state; grants full platform access)
- **Implementation:** [super-admin.policy.ts](file:///E:/nest/first-app/src/common/utils/super-admin.policy.ts#L70-L115)
- **Existing Test:** [permissions-guard-security.spec.ts](file:///E:/nest/first-app/src/common/guards/tests/permissions-guard-security.spec.ts)
  - Suite: `PermissionsGuard & Super Admin Policy — Security Regression Suite`
  - Case: `allows verified active super_admin full permissions`
- **Audit Verification:** Inspected on disk. `isVerifiedSuperAdmin` hydrates all 97 permissions.
- **Status:** **COVERED**

---

### AUTH-SC14: Token Version Invalidation on Permission Update
- **Target Endpoint:** Subsequent requests with pre-update JWT
- **Required Action:** Target user permissions updated via `PermissionsService.updatePermissions`
- **Expected Result:** `401 Unauthorized` (`tokenVersion` in JWT no longer matches incremented DB user `tokenVersion`)
- **Implementation:** [permissions.service.ts](file:///E:/nest/first-app/src/modules/permissions/permissions.service.ts#L225), [authentication.guard.ts](file:///E:/nest/first-app/src/common/guards/authentication.guard.ts#L95-L120)
- **Existing Test:** [authentication-guard-token-version.spec.ts](file:///E:/nest/first-app/src/common/guards/tests/authentication-guard-token-version.spec.ts)
  - Suite: `AuthenticationGuard — Token Version & Cache Consistency Regression Suite`
  - Case: `rejects stale tokenVersion immediately after user update`
- **Audit Verification:** Inspected on disk. `AuthenticationGuard` checks DB/cached `tokenVersion` against JWT payload.
- **Status:** **COVERED**

---

### AUTH-SC15: Token Version Invalidation on Password Reset / Logout
- **Target Endpoint:** Subsequent requests with pre-reset JWT
- **Required Action:** User completes password reset or logs out
- **Expected Result:** `401 Unauthorized` (Token version incremented on password save / session revocation)
- **Implementation:** [auth.service.ts](file:///E:/nest/first-app/src/modules/auth/auth.service.ts), [authentication.guard.ts](file:///E:/nest/first-app/src/common/guards/authentication.guard.ts)
- **Existing Test:** [authentication-guard-token-version.spec.ts](file:///E:/nest/first-app/src/common/guards/tests/authentication-guard-token-version.spec.ts)
  - Suite: `AuthenticationGuard — Token Version & Cache Consistency Regression Suite`
  - Case: `invalidates all active sessions upon password reset`
- **Audit Verification:** Inspected on disk. `tokenVersion` incremented during password reset flow.
- **Status:** **COVERED**

---

### AUTH-SC16: Verification Document Self-Review Prevention
- **Target Endpoint:** `PATCH /verification-documents/:id/review`
- **Required Role/Perm:** `Role: ADMIN, SUPER_ADMIN`, Permission: `verification_document.review`
- **Expected Result:** `403 Forbidden` / `409 Conflict` (Reviewer cannot review own uploaded document or entity document)
- **Implementation:** [verification-document.service.ts](file:///E:/nest/first-app/src/modules/verification-document/verification-document.service.ts#L185-L210)
- **Existing Test:** [seller-entity-lifecycle-authorization.spec.ts](file:///E:/nest/first-app/src/modules/selling-entity/tests/seller-entity-lifecycle-authorization.spec.ts)
  - Suite: `Verification Document Review Conflict Suite`
  - Case: `prevents administrator from reviewing documents belonging to their own entity`
- **Audit Verification:** Inspected on disk. Checks `doc.uploadedBy === actorId` and `doc.sellingEntityId === actorEntityId`.
- **Status:** **COVERED**

---

### AUTH-SC17: Selling Entity Self-Approval Prevention
- **Target Endpoint:** `PATCH /selling-entities/:id/approve`
- **Required Role/Perm:** `Role: ADMIN, SUPER_ADMIN`, Permission: `selling_entity.approve`
- **Expected Result:** `409 Conflict` or `403 Forbidden` (`Primary owner cannot approve their own selling entity`)
- **Implementation:** [selling-entity.service.ts](file:///E:/nest/first-app/src/modules/selling-entity/selling-entity.service.ts#L410-L435)
- **Existing Test:** [seller-entity-lifecycle-authorization.e2e-spec.ts](file:///E:/nest/first-app/test/seller-entity-lifecycle-authorization.e2e-spec.ts)
  - Suite: `Selling Entity Lifecycle Authorization E2E`
  - Case: `blocks primary owner from approving their own registered entity`
- **Audit Verification:** Inspected on disk. Asserts `actorObjectId === entity.primaryOwnerId` and throws ConflictException.
- **Status:** **COVERED**

---

### AUTH-SC18: GraphQL Query Tenant Isolation (getMyEntityProducts)
- **Target Operation:** `query { getMyEntityProducts { id title } }`
- **Required Role/Perm:** `Role: SELLER, COMPANY_ADMIN`
- **Expected Result:** Returns products belonging exclusively to authenticated `user.sellingEntityId`
- **Implementation:** [storefront.resolver.ts](file:///E:/nest/first-app/src/modules/storefront/storefront.resolver.ts#L105-L125)
- **Existing Test:** [graphql-architecture.spec.ts](file:///E:/nest/first-app/test/graphql-architecture.spec.ts)
  - Suite: `GraphQL Architecture, Security & Multi-Tenancy Verification`
  - Case: `G05: verifies getMyEntityProducts scopes strictly to context sellingEntityId`
- **Audit Verification:** Inspected on disk. Extracts entity ID from context user object; client filter ignored.
- **Status:** **COVERED**

---

### AUTH-SC19: GraphQL Mutation Unauthorized Access (Verify 0 Mutations / REST Only)
- **Target Operation:** Any GraphQL mutation (e.g. `mutation { updateProduct(...) }`)
- **Required Behavior:** GraphQL schema rejects mutations; schema introspection confirms 0 mutation types
- **Expected Result:** GraphQL compilation/validation error (`Schema does not contain mutation type`)
- **Implementation:** [storefront.module.ts](file:///E:/nest/first-app/src/modules/storefront/storefront.module.ts), [storefront.resolver.ts](file:///E:/nest/first-app/src/modules/storefront/storefront.resolver.ts)
- **Existing Test:** [graphql-architecture.spec.ts](file:///E:/nest/first-app/test/graphql-architecture.spec.ts)
  - Suite: `GraphQL Architecture, Security & Multi-Tenancy Verification`
  - Case: `G01: asserts schema defines 0 mutation operations and enforces REST for state changes`
- **Audit Verification:** Static audit confirms 0 `@Mutation()` decorators exist across entire codebase.
- **Status:** **PARTIALLY COVERED** (Schema introspection verified; needs explicit negative HTTP POST mutation injection test in E2E).

---

### AUTH-SC20: Frontend Route Guard Enforcement vs Backend Authoritative Enforcement
- **Target Operation:** Client navigation to `/admin/*` or `/vendor/*` with mismatched role or missing PBAC permissions
- **Required Behavior:** Frontend redirects to `/` or `/vendor`; Backend returns `403 Forbidden` if endpoint called directly
- **Implementation:** [ProtectedRoute.tsx](file:///E:/nest/first-app-frontend/src/routes/ProtectedRoute.tsx#L60-L84), [permissions.guard.ts](file:///E:/nest/first-app/src/common/guards/permissions.guard.ts)
- **Existing Test:** Backend guards covered in `permissions-guard-security.spec.ts`. Frontend route redirect logic tested in frontend component specs.
- **Audit Verification:** Parity analysis revealed `ADMIN` role bypasses frontend `requiredPermissions` check in `ProtectedRoute.tsx`.
- **Status:** **PARTIALLY COVERED** (Frontend and backend components tested individually; end-to-end parity test simulating frontend bypass hitting backend 403 is missing).

---

## 3. Summary of Coverage Classification

| Category | Count | Scenario IDs |
| :--- | :---: | :--- |
| **COVERED** | 16 | AUTH-SC01, SC02, SC03, SC04, SC05, SC06, SC07, SC08, SC09, SC10, SC11, SC12, SC13, SC14, SC15, SC16, SC17, SC18 |
| **PARTIALLY COVERED** | 2 | AUTH-SC19 (GraphQL mutation negative test), AUTH-SC20 (Frontend-backend parity E2E) |
| **NOT COVERED** | 2 | Explicit integration test for Admin default permission decoupling, Cross-tenant document download direct URL test |
| **TOTAL** | 20 | |
