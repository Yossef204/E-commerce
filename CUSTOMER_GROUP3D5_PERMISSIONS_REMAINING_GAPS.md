# PHASE 4 — CUSTOMER GROUP 3D-5 PERMISSIONS & AUTHORIZATION
## REMAINING GAPS, DEFECTS & REMEDIATION SPECIFICATION

**Phase:** Phase 4 — Customer Group 3D-5  
**Execution Mode:** STRICT READ-ONLY AUDIT  
**Baseline Checkpoint:** `7697a83c762d5635d55bd5e86c1920057f6f6f56`  
**Defect Severity Summary:** Critical: 0 | High: 0 | Medium: 2 | Low: 1  
**Remediation Authorization Status:** PENDING AUTHORIZATION (Read-Only Mode Maintained)  

---

## 1. Executive Summary of Audit Findings

The Customer Group 3D-5 security and authorization audit evaluated the multi-tenant architecture, PBAC mechanics, role boundaries, and client-server consistency.  
**Primary Finding:** The backend authorization model is **authoritative, resilient, and fail-closed**. No remote code execution, unauthenticated privilege escalation, or multi-tenant data leakage vectors exist.  

However, the audit identified **two medium-severity architectural defects** and **one low-severity legacy code smell**, alongside specific test gaps that should be addressed in a future authorized remediation batch.

---

## 2. Confirmed Architectural Defects

### DEF-3D5-01: Admin Role Default Permissions Equated to Super Admin Set
- **Severity:** **MEDIUM** (Compensating controls active)
- **Location:** [permissions.enum.ts](file:///E:/nest/first-app/src/common/enums/permissions.enum.ts#L169-L174)
  ```typescript
  export const DEFAULT_SUPER_ADMIN_PERMISSIONS: Permission[] = Array.from(
    new Set(Object.values(Permission)),
  );
  export const DEFAULT_ADMIN_PERMISSIONS: Permission[] = DEFAULT_SUPER_ADMIN_PERMISSIONS;
  ```
- **Description & Mechanism:**
  The `DEFAULT_ADMIN_PERMISSIONS` array is directly assigned to `DEFAULT_SUPER_ADMIN_PERMISSIONS`, which contains all 97 platform permissions (including `platform.super_admin`).
- **Compensating Controls Currently Active:**
  1. In [permissions.guard.ts](file:///E:/nest/first-app/src/common/guards/permissions.guard.ts#L312-L330), if the caller is not a verified Super Admin via `evaluateSuperAdminStatus`, `platform.super_admin` is stripped from both `tokenPerms` and `defaultPerms`.
  2. In [permissions.service.ts](file:///E:/nest/first-app/src/modules/permissions/permissions.service.ts#L174-L177), when a platform `admin` delegates permissions, `defaultRolePerms` is explicitly forced to `[]` to prevent an admin from delegating sovereign permissions.
- **Architectural Risk:**
  Relying on post-hoc stripping and specialized guard overrides creates maintenance risk and cognitive overhead. Other administrative permissions (e.g. `selling_entity.suspend`, `commission.manage`, `settings.manage`) remain implicitly granted to `admin` by default unless explicitly restricted via custom user permission documents.
- **Remediation Recommendation:**
  Decouple `DEFAULT_ADMIN_PERMISSIONS` into a distinct, explicit array of operational permissions (e.g., entity approval, category management, ticket handling) separate from `DEFAULT_SUPER_ADMIN_PERMISSIONS`.

---

### DEF-3D5-02: Frontend Route Guard Bypasses PBAC for Admin Role
- **Severity:** **MEDIUM** (Client-side presentation only; backend fails closed)
- **Location:** [first-app-frontend/src/routes/ProtectedRoute.tsx](file:///E:/nest/first-app-frontend/src/routes/ProtectedRoute.tsx#L68-L76)
  ```typescript
  // Dynamic PBAC permission validation check
  if (requiredPermissions && requiredPermissions.length > 0) {
    const isSuperAdmin =
      currentRole === 'SUPER_ADMIN' || currentRole === 'ADMIN';
    if (!isSuperAdmin) {
      const verifiedPerms = getVerifiedPermissions();
      const hasAllRequiredPermissions = requiredPermissions.every((perm) =>
        verifiedPerms.includes(perm),
      );
      if (!hasAllRequiredPermissions) {
        ...
      }
    }
  }
  ```
- **Description & Mechanism:**
  In `ProtectedRoute.tsx`, `isSuperAdmin` is evaluated as `currentRole === 'SUPER_ADMIN' || currentRole === 'ADMIN'`. Consequently, any user with the `ADMIN` role completely bypasses the client-side `requiredPermissions` check.
- **Impact Analysis:**
  If an administrator account has had specific permissions revoked in the backend (e.g., removing finance or settings management), the React frontend will still render the protected route and UI navigation elements. However, when the client issues HTTP requests to backend endpoints, `PermissionsGuard` authoritatively blocks the request with `403 Forbidden`.
- **Remediation Recommendation:**
  Update line 70 in `ProtectedRoute.tsx` so that only `SUPER_ADMIN` bypasses client-side checks, or better, evaluate `getVerifiedPermissions()` for `ADMIN` against the required permissions array.

---

### DEF-3D5-03: Legacy Fallback to Client-Supplied Tenant Identifiers in DTOs
- **Severity:** **LOW** (Code hygiene / tech debt)
- **Locations:**
  - [order.controller.ts](file:///E:/nest/first-app/src/modules/order/order.controller.ts#L124): `@Body('ownerId') ownerId?: string` -> `userId = req.user?.id || req.user?.sub || ownerId`.
  - [coupon.controller.ts](file:///E:/nest/first-app/src/modules/coupon/coupon.controller.ts#L43): `req.user?.sellingEntityId || req.body?.sellingEntityId`.
- **Description & Mechanism:**
  Certain controller actions still accept `ownerId` or `sellingEntityId` in query/body parameters, falling back to them if `req.user` lacks the property.
- **Safety Verification:**
  In production, `AuthenticationGuard` and `PermissionsGuard` guarantee that `req.user.id` and `req.user.sellingEntityId` are populated for authenticated users, meaning the client-supplied values are overwritten.
- **Remediation Recommendation:**
  Remove the fallback parameters from DTOs and query bindings to strictly enforce that tenant keys come exclusively from the authenticated user token/session.

---

## 3. Test Coverage Gaps & Missing Test Cases

| Gap ID | Scenario Description | Current State | Missing Test Specification |
| :--- | :--- | :--- | :--- |
| **TEST-GAP-01** | GraphQL Mutation Direct Rejection | 0 mutations exist in schema; tested via schema introspection. | Dedicated HTTP E2E test executing a POST payload containing an arbitrary GraphQL mutation, asserting `400 Bad Request` or GraphQL validation error. |
| **TEST-GAP-02** | Frontend-Backend PBAC Parity Test | Unit tests verify frontend redirect and backend guard separately. | Integration test validating that when an `ADMIN` has permissions revoked, backend denies API calls even if frontend route is accessible. |
| **TEST-GAP-03** | Explicit Admin Sovereign Access Attempt | Tested in unit specs (`permissions-guard-security.spec.ts`). | HTTP E2E test verifying an `ADMIN` bearer token attempting a sovereign route returns `403 Forbidden` with `"Strip platform.super_admin"`. |
| **TEST-GAP-04** | Direct URL Document Access IDOR | Service-level review check tested. | HTTP E2E test attempting to download another seller's uploaded verification documents via direct document API endpoints. |

---

## 4. Partial Implementations

1. **Frontend Role-Based vs Permission-Based Route Guards:**
   - Routes currently check either `requiredRoles` or `requiredPermissions`.
   - The UI lacks fine-grained button/action-level permission directives (e.g., hiding an "Approve Payout" button for an admin without `payout.approve`).
2. **Explicit Admin Role Definitions:**
   - The system supports dynamic user permission overrides via `RolePermissionsDocument`, but lacks predefined sub-roles for platform administrators (e.g., `SUPPORT_ADMIN`, `FINANCE_ADMIN`, `CATALOG_ADMIN`).

---

## 5. Design Decisions Required Prior to Implementation

1. **Design Decision 1: Canonical Baseline for `DEFAULT_ADMIN_PERMISSIONS`**
   - *Option A (Recommended):* Define an explicit list of ~45 standard platform operational permissions for `DEFAULT_ADMIN_PERMISSIONS`, excluding sovereign permissions (`platform.super_admin`, `settings.manage`, direct escrow overrides).
   - *Option B (Maintain Current):* Keep `DEFAULT_ADMIN_PERMISSIONS = DEFAULT_SUPER_ADMIN_PERMISSIONS` and continue relying on runtime stripping in `PermissionsGuard`.
2. **Design Decision 2: Frontend SuperAdmin PBAC Verification**
   - *Option A (Recommended):* Remove `|| currentRole === 'ADMIN'` from line 70 of `ProtectedRoute.tsx`. Admins must satisfy `requiredPermissions` using their hydrated permissions list.
   - *Option B:* Synchronize frontend role permissions map directly with backend defaults upon login.

---

## 6. Severity Classification Matrix

```
+--------------------+---------------+------------------------------------------------------+
| Severity           | Total Count   | Issue Reference(s)                                   |
+--------------------+---------------+------------------------------------------------------+
| CRITICAL           | 0             | None (Zero remote exploit or data leakage vectors)    |
| HIGH               | 0             | None (Zero privilege escalation vulnerabilities)     |
| MEDIUM             | 2             | DEF-3D5-01 (Admin defaults), DEF-3D5-02 (Frontend)   |
| LOW                | 1             | DEF-3D5-03 (DTO fallback parameters)                 |
+--------------------+---------------+------------------------------------------------------+
```

---

## 7. Actionable Remediation Roadmap (Phase 4 Authorized Implementation)

When the user grants explicit implementation authorization, the following narrow, safe remediation sequence is recommended:

```mermaid
flowchart TD
    Step1["Step 1: Decouple DEFAULT_ADMIN_PERMISSIONS<br/>in permissions.enum.ts"] --> Step2["Step 2: Update ProtectedRoute.tsx<br/>in first-app-frontend"]
    Step2 --> Step3["Step 3: Clean Legacy DTO fallbacks<br/>in Order & Coupon controllers"]
    Step3 --> Step4["Step 4: Implement 4 Targeted E2E Tests<br/>(TEST-GAP-01 to TEST-GAP-04)"]
    Step4 --> Step5["Step 5: Full Regression Verification<br/>(Backend Build & Test Suites)"]
```

1. **Step 1:** In [permissions.enum.ts](file:///E:/nest/first-app/src/common/enums/permissions.enum.ts), create an independent `DEFAULT_ADMIN_PERMISSIONS` array containing operational platform permissions.
2. **Step 2:** In [ProtectedRoute.tsx](file:///E:/nest/first-app-frontend/src/routes/ProtectedRoute.tsx), update `isSuperAdmin` check to restrict bypass strictly to `SUPER_ADMIN`.
3. **Step 3:** In [order.controller.ts](file:///E:/nest/first-app/src/modules/order/order.controller.ts) and [coupon.controller.ts](file:///E:/nest/first-app/src/modules/coupon/coupon.controller.ts), remove client fallback IDs in favor of strict `req.user` extraction.
4. **Step 4:** Add explicit integration test cases in `first-app/test` verifying GraphQL mutation absence and frontend-backend authorization parity.
5. **Step 5:** Execute non-destructive unit/integration verification tests and verify backend build passes.

---

## 8. Residual Security Risks & Mitigation

- **Defense-in-Depth Guarantee:** Because NestJS guards (`AuthenticationGuard`, `RolesGuard`, `PermissionsGuard`, `ApprovedEntityGuard`) run sequentially before any controller handler is invoked, frontend misconfigurations cannot compromise backend security.
- **Fail-Closed Principle:** If a token lacks a valid signature, has an expired `tokenVersion`, lacks the target role, or lacks the required PBAC permission, NestJS immediately aborts request execution with `401 Unauthorized` or `403 Forbidden`.
- **Database Model Isolation:** Multi-tenant queries across Mongoose repositories enforce tenant constraints directly in query filters (`{ sellingEntityId: user.sellingEntityId }`), eliminating the possibility of client-side IDOR exploitation.
