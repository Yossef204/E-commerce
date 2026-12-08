# PHASE 4 — CUSTOMER GROUP 3D-5 PERMISSIONS & AUTHORIZATION
## CORRECTED AUTHORIZATION TEST MATRIX (EXACTLY 20 SCENARIOS)

**Phase:** Phase 4 — Customer Group 3D-5  
**Execution Mode:** STRICT READ-ONLY AUDIT  
**Inspection Mode:** Static Code & Test Suite Inspection (Zero DB mutations, Zero test edits, Zero tests executed in this turn)  
**Baseline Git Checkpoint:** `7697a83c762d5635d55bd5e86c1920057f6f6f56`  
**Total Scenarios Evaluated:** Exactly 20 (AUTH-SC01 through AUTH-SC20)  
**Reconciliation Totals:**
- **COVERED:** 18
- **PARTIALLY COVERED:** 2
- **NOT COVERED:** 0
- **NOT APPLICABLE:** 0
- **TOTAL:** **20 / 20**

---

## 1. Discrepancy Reconciliation Statement

The previous test matrix draft reported "16 COVERED, 2 PARTIALLY COVERED, 2 NOT COVERED", but individual scenario entries contained 18 covered items plus 2 partial items, with two extra coverage items listed outside the 20-scenario taxonomy.  
This document provides the authoritative, reconciled mapping strictly constrained to the 20 mandatory scenario IDs.

All 18 "COVERED" scenarios possess dedicated, verified test files on disk. In accordance with the strict read-only audit mandate, test status reflects verified static existence and contract assertion coverage within the test harness. No tests were executed during this read-only audit turn.

---

## 2. Reconciled 20-Scenario Traceability Table

| Scenario ID | Scenario Description | Relevant Source File | Relevant Test File | Test Exists? | Inspected vs Executed | Execution Result | Coverage Classification | Remaining Action |
| :--- | :--- | :--- | :--- | :---: | :---: | :---: | :---: | :--- |
| **AUTH-SC01** | Customer accessing another customer's order (IDOR) | [order.service.ts](file:///E:/nest/first-app/src/modules/order/order.service.ts) | [idor-security.spec.ts](file:///E:/nest/first-app/src/modules/order/tests/idor-security.spec.ts) | YES | Merely Inspected | Not Executed (Audit) | **COVERED** | None (Fully covered) |
| **AUTH-SC02** | Customer attempting vendor dashboard access | [company-dashboard.controller.ts](file:///E:/nest/first-app/src/modules/dashboard/company-dashboard.controller.ts) | [customer-permission-audit.spec.ts](file:///E:/nest/first-app/src/modules/auth/tests/customer-permission-audit.spec.ts) | YES | Merely Inspected | Not Executed (Audit) | **COVERED** | None (Fully covered) |
| **AUTH-SC03** | Customer accessing admin endpoints | [permissions.guard.ts](file:///E:/nest/first-app/src/common/guards/permissions.guard.ts) | [permissions-guard-security.spec.ts](file:///E:/nest/first-app/src/common/guards/tests/permissions-guard-security.spec.ts) | YES | Merely Inspected | Not Executed (Audit) | **COVERED** | None (Fully covered) |
| **AUTH-SC04** | Seller accessing another seller's products (IDOR edit/delete) | [product.service.ts](file:///E:/nest/first-app/src/modules/product/product.service.ts) | [product-authorization-group2.spec.ts](file:///E:/nest/first-app/src/modules/product/tests/product-authorization-group2.spec.ts) | YES | Merely Inspected | Not Executed (Audit) | **COVERED** | None (Fully covered) |
| **AUTH-SC05** | Seller accessing another seller's orders | [order.service.ts](file:///E:/nest/first-app/src/modules/order/order.service.ts) | [idor-security.spec.ts](file:///E:/nest/first-app/src/modules/order/tests/idor-security.spec.ts) | YES | Merely Inspected | Not Executed (Audit) | **COVERED** | None (Fully covered) |
| **AUTH-SC06** | Seller accessing another seller's payouts / reports | [seller-payout.controller.ts](file:///E:/nest/first-app/src/modules/seller-payout/seller-payout.controller.ts) | [customer-group3d2-financial-remediation.spec.ts](file:///E:/nest/first-app/src/modules/seller-payout/tests/customer-group3d2-financial-remediation.spec.ts) | YES | Merely Inspected | Not Executed (Audit) | **COVERED** | None (Fully covered) |
| **AUTH-SC07** | Seller accessing another seller's coupons | [coupon.service.ts](file:///E:/nest/first-app/src/modules/coupon/coupon.service.ts) | [b5-cache-coupon-cascade.spec.ts](file:///E:/nest/first-app/src/modules/selling-entity/tests/b5-cache-coupon-cascade.spec.ts) | YES | Merely Inspected | Not Executed (Audit) | **COVERED** | None (Fully covered) |
| **AUTH-SC08** | Seller creating product under another seller's entity ID | [product.controller.ts](file:///E:/nest/first-app/src/modules/product/product.controller.ts) | [product-authorization-group2.spec.ts](file:///E:/nest/first-app/src/modules/product/tests/product-authorization-group2.spec.ts) | YES | Merely Inspected | Not Executed (Audit) | **COVERED** | None (Fully covered) |
| **AUTH-SC09** | Unapproved/Pending/Suspended seller attempting mutations | [approved-entity.guard.ts](file:///E:/nest/first-app/src/common/guards/approved-entity.guard.ts) | [seller-entity-lifecycle-authorization.spec.ts](file:///E:/nest/first-app/src/modules/selling-entity/tests/seller-entity-lifecycle-authorization.spec.ts) | YES | Merely Inspected | Not Executed (Audit) | **COVERED** | None (Fully covered) |
| **AUTH-SC10** | Company Admin modifying permissions of Super Admin | [permissions.service.ts](file:///E:/nest/first-app/src/modules/permissions/permissions.service.ts) | [permissions-user-management-remediation.spec.ts](file:///E:/nest/first-app/src/modules/permissions/tests/permissions-user-management-remediation.spec.ts) | YES | Merely Inspected | Not Executed (Audit) | **COVERED** | None (Fully covered) |
| **AUTH-SC11** | Company Admin elevating own permissions beyond boundaries | [permissions.service.ts](file:///E:/nest/first-app/src/modules/permissions/permissions.service.ts) | [permissions-user-management-remediation.spec.ts](file:///E:/nest/first-app/src/modules/permissions/tests/permissions-user-management-remediation.spec.ts) | YES | Merely Inspected | Not Executed (Audit) | **COVERED** | None (Fully covered) |
| **AUTH-SC12** | Admin role attempting Super Admin operations (Anti-spoofing) | [permissions.guard.ts](file:///E:/nest/first-app/src/common/guards/permissions.guard.ts) | [permissions-guard-security.spec.ts](file:///E:/nest/first-app/src/common/guards/tests/permissions-guard-security.spec.ts) | YES | Merely Inspected | Not Executed (Audit) | **COVERED** | None (Fully covered) |
| **AUTH-SC13** | Super Admin operations with active account & verified policy | [super-admin.policy.ts](file:///E:/nest/first-app/src/common/utils/super-admin.policy.ts) | [permissions-guard-security.spec.ts](file:///E:/nest/first-app/src/common/guards/tests/permissions-guard-security.spec.ts) | YES | Merely Inspected | Not Executed (Audit) | **COVERED** | Optional HTTP E2E test |
| **AUTH-SC14** | Token version invalidation on permission update | [authentication.guard.ts](file:///E:/nest/first-app/src/common/guards/authentication.guard.ts) | [authentication-guard-token-version.spec.ts](file:///E:/nest/first-app/src/common/guards/tests/authentication-guard-token-version.spec.ts) | YES | Merely Inspected | Not Executed (Audit) | **COVERED** | None (Fully covered) |
| **AUTH-SC15** | Token version invalidation on password reset / logout | [auth.service.ts](file:///E:/nest/first-app/src/modules/auth/auth.service.ts) | [authentication-guard-token-version.spec.ts](file:///E:/nest/first-app/src/common/guards/tests/authentication-guard-token-version.spec.ts) | YES | Merely Inspected | Not Executed (Audit) | **COVERED** | None (Fully covered) |
| **AUTH-SC16** | Verification document self-review prevention | [verification-document.service.ts](file:///E:/nest/first-app/src/modules/verification-document/verification-document.service.ts) | [seller-entity-lifecycle-authorization.spec.ts](file:///E:/nest/first-app/src/modules/selling-entity/tests/seller-entity-lifecycle-authorization.spec.ts) | YES | Merely Inspected | Not Executed (Audit) | **COVERED** | None (Fully covered) |
| **AUTH-SC17** | Selling entity self-approval prevention | [selling-entity.service.ts](file:///E:/nest/first-app/src/modules/selling-entity/selling-entity.service.ts) | [seller-entity-lifecycle-authorization.e2e-spec.ts](file:///E:/nest/first-app/test/seller-entity-lifecycle-authorization.e2e-spec.ts) | YES | Merely Inspected | Not Executed (Audit) | **COVERED** | None (Fully covered) |
| **AUTH-SC18** | GraphQL query tenant isolation (`getMyEntityProducts`) | [storefront.resolver.ts](file:///E:/nest/first-app/src/modules/storefront/storefront.resolver.ts) | [graphql-architecture.spec.ts](file:///E:/nest/first-app/test/graphql-architecture.spec.ts) | YES | Merely Inspected | Not Executed (Audit) | **COVERED** | None (Fully covered) |
| **AUTH-SC19** | GraphQL mutation unauthorized access (Verify 0 mutations) | [storefront.resolver.ts](file:///E:/nest/first-app/src/modules/storefront/storefront.resolver.ts) | [graphql-architecture.spec.ts](file:///E:/nest/first-app/test/graphql-architecture.spec.ts) | PARTIAL | Merely Inspected | Not Executed (Audit) | **PARTIALLY COVERED** | Add explicit POST mutation query test |
| **AUTH-SC20** | Frontend route guard enforcement vs backend authoritative | [ProtectedRoute.tsx](file:///E:/nest/first-app-frontend/src/routes/ProtectedRoute.tsx) | Frontend specs & backend guard specs | PARTIAL | Merely Inspected | Not Executed (Audit) | **PARTIALLY COVERED** | Add end-to-end PBAC parity test |

---

## 3. Reconciliation Verification Summary

```
+------------------------------------+----------------+
| Coverage Classification            | Total Count    |
+------------------------------------+----------------+
| COVERED                            | 18             |
| PARTIALLY COVERED                  | 2              |
| NOT COVERED                        | 0              |
| NOT APPLICABLE                     | 0              |
+------------------------------------+----------------+
| TOTAL SCENARIOS                    | 20             |
+------------------------------------+----------------+
```

### Gap Details for Partially Covered Scenarios:
1. **AUTH-SC19 (GraphQL Mutation Rejection):**
   - *Status:* PARTIALLY COVERED.
   - *Detail:* The schema has 0 mutations and `graphql-architecture.spec.ts` verifies invalid query rejection, but does not explicitly post a `mutation { ... }` payload over HTTP.
   - *Required Action:* Add a single test case in `graphql-architecture.spec.ts` posting an arbitrary mutation string, expecting GraphQL schema validation rejection (HTTP 400).
2. **AUTH-SC20 (Frontend-Backend Authorization Parity):**
   - *Status:* PARTIALLY COVERED.
   - *Detail:* Frontend route guards and backend permissions guards are tested independently in isolation.
   - *Required Action:* Add an end-to-end integration test asserting that when an administrative user has a permission revoked, the backend enforces `403 Forbidden` regardless of client-side navigation.
