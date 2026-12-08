# PHASE 4 — CUSTOMER GROUP 3D-5 PERMISSIONS & AUTHORIZATION
## REMEDIATION DESIGN LOCK & NARROW IMPLEMENTATION PLAN

**Phase:** Phase 4 — Customer Group 3D-5  
**Execution Mode:** STRICT READ-ONLY AUDIT  
**Baseline Git Checkpoint:** `7697a83c762d5635d55bd5e86c1920057f6f6f56`  
**Implementation Authorization:** NOT GRANTED (Design Specification Only)  

---

## 1. Categorization of Audit Findings

### Category 1: Confirmed Security Defects
- **Total Count: 0**
- *Finding Evaluation:*
  - No remote code execution, unauthenticated bypass, or cross-tenant privilege escalation vulnerabilities were identified.
  - The fallback expressions in `order.controller.ts` and `coupon.controller.ts` cannot be exploited because `req.user.id` and `req.user.sellingEntityId` take strict precedence over client payloads for authenticated requests.
  - The GraphQL schema exposes 0 mutation fields; Apollo Server validation rejects any mutation operation prior to execution.
  - Verification document presigned view URLs are protected by `assertCanViewDocument`, preventing cross-vendor access.

---

### Category 2: Authorization & Architecture Inconsistencies
- **Total Count: 1**
- **Finding ARCH-01:** Frontend Route Guard Dynamic PBAC Evaluation for Platform Administrators
  - *Current Behavior:* In [ProtectedRoute.tsx](file:///E:/nest/first-app-frontend/src/routes/ProtectedRoute.tsx#L69-L71), `isSuperAdmin` is defined as `currentRole === 'SUPER_ADMIN' || currentRole === 'ADMIN'`. This bypasses the client-side `requiredPermissions` check for any user with role `ADMIN`.
  - *Context:* Because `ADMIN` is the database representation of the platform Super Admin identity, this bypass is conceptually aligned with the role model. However, if an administrator has had individual permissions restricted in their database `Permission` document, the frontend permits route navigation (while backend endpoints fail-closed with `403 Forbidden`).
  - *Proposed Refinement:* In [ProtectedRoute.tsx](file:///E:/nest/first-app-frontend/src/routes/ProtectedRoute.tsx), evaluate `getVerifiedPermissions()` for `ADMIN` as well, since an unrestricted Super Admin naturally possesses all permissions and passes, while a restricted administrator is redirected on the frontend.
  - *Necessity:* **Optional Enhancement** (not blocking Phase 4 closure; backend authoritatively prevents unauthorized operations).

---

### Category 3: Test Coverage Improvements
- **Total Count: 4**

#### IMPROV-01: Explicit GraphQL Mutation Rejection Test (TEST-GAP-01)
- **Target File:** [test/graphql-architecture.spec.ts](file:///E:/nest/first-app/test/graphql-architecture.spec.ts)
- **Proposed Change:** Add test case `G13`:
  ```typescript
  it('G13: should reject any GraphQL mutation request with a validation error', async () => {
    const res = await request(app.getHttpServer())
      .post('/graphql')
      .send({
        query: `mutation { updateProduct(id: "123") { id } }`,
      });
    expect([200, 400]).toContain(res.status);
    expect(res.body.errors).toBeDefined();
    expect(res.body.errors[0].message).toMatch(/mutation|Cannot query/i);
  });
  ```
- **Necessity:** **Recommended for Phase 4 Closure** (completes AUTH-SC19).

#### IMPROV-02: Frontend-Backend PBAC Parity Integration Test (TEST-GAP-02)
- **Target File:** [first-app/test/authorization-parity.spec.ts](file:///E:/nest/first-app/test) (new test spec)
- **Proposed Change:** Verify that an admin token lacking a specific permission (e.g. `payout.approve`) receives `403 Forbidden` from backend controllers even if frontend navigation allows the view.
- **Necessity:** **Recommended for Phase 4 Closure** (completes AUTH-SC20).

#### IMPROV-03: Sovereign Route Access Matrix E2E Test (TEST-GAP-03)
- **Target File:** [test/sovereign-access-contract.e2e-spec.ts](file:///E:/nest/first-app/test) (new test spec)
- **Proposed Change:** Test an administrative sovereign endpoint (e.g. `POST /selling-entities/:id/approve` or `PATCH /permissions/user/:id`) with 4 distinct tokens:
  1. Platform `ADMIN` token -> `200 OK`
  2. `COMPANY_ADMIN` token -> `403 Forbidden`
  3. `SELLER` token -> `403 Forbidden`
  4. `CUSTOMER` token -> `403 Forbidden`
- **Necessity:** **Recommended for Phase 4 Closure** (strengthens AUTH-SC12/SC13).

#### IMPROV-04: Verification Document Presigned URL IDOR E2E Test (TEST-GAP-04)
- **Target File:** [test/verification-document-access.e2e-spec.ts](file:///E:/nest/first-app/test) (new test spec)
- **Proposed Change:** Test `GET /verification-documents/:id/view` across 4 caller contexts:
  1. Document Owner (Seller A) -> `200 OK` with presigned URL
  2. Cross-tenant Seller B -> `403 Forbidden`
  3. Unauthenticated -> `401 Unauthorized`
  4. Platform `ADMIN` -> `200 OK`
- **Necessity:** **Recommended for Phase 4 Closure** (strengthens AUTH-SC16).

---

### Category 4: Legacy Code Hygiene
- **Total Count: 2**

#### HYGIENE-01: Remove Legacy `ownerId` Fallback in OrderController
- **Target File:** [first-app/src/modules/order/order.controller.ts](file:///E:/nest/first-app/src/modules/order/order.controller.ts#L124-L126)
  - `updateEntityOrderStatus`: Remove `@Body('ownerId') ownerId?: string` and simplify to `const userId = req.user?.id || req.user?.sub || req.user?._id;`.
  - `getEntityOrders`: Remove `@Query('ownerId') ownerId: string` and simplify to `const effectiveOwnerId = req.user?.id || req.user?.sub || req.user?._id;`.
- **Risk Assessment:** Low risk for HTTP clients; unit tests directly invoking service methods will need parameter consistency.
- **Necessity:** **Optional Cleanup** (can be deferred to avoid test harness disruption).

#### HYGIENE-02: Remove Client `sellingEntityId` Fallback in CouponController
- **Target File:** [first-app/src/modules/coupon/coupon.controller.ts](file:///E:/nest/first-app/src/modules/coupon/coupon.controller.ts#L42-L44)
  - Remove `|| req.body?.sellingEntityId` and `|| req.query?.sellingEntityId`.
  - Derive `sellingEntityId` strictly from `req.user?.sellingEntityId`.
- **Risk Assessment:** Zero risk for genuine vendor workflows; ensures strict architectural purity.
- **Necessity:** **Optional Cleanup**.

---

## 2. Explicit Invariants (Must Remain Unchanged)

1. **Role Architecture Invariant:**
   - `ADMIN` and `SUPER_ADMIN` represent the same sovereign platform administrative identity.
   - Do NOT introduce an ordinary admin role.
   - Do NOT decouple `DEFAULT_ADMIN_PERMISSIONS` from `DEFAULT_SUPER_ADMIN_PERMISSIONS` in `permissions.enum.ts`.
2. **Completed Phases Invariant:**
   - Product API Batches (ISOLATION, 2A, 2B, 2C, 2D, Closure Gate) remain closed and immutable.
   - Customer Group 3D-1, 3D-2, and 3D-3B remain closed and immutable.
3. **Storage Security Invariant:**
   - Presigned upload and view URL durations remain strictly server-controlled (15 minutes max for view URLs).

---

## 3. Recommended Phased Implementation Roadmap (Upon User Authorization)

```mermaid
flowchart TD
    subgraph "Batch 1: Coverage Improvements (Non-destructive)"
        T1["Add G13 mutation rejection test in graphql-architecture.spec.ts"]
        T2["Add 4-caller sovereign access contract test"]
        T3["Add verification document view IDOR contract test"]
    end
    
    subgraph "Batch 2: Optional Cleanups (Requires Regression Run)"
        C1["Clean legacy ownerId in order.controller.ts"]
        C2["Clean legacy sellingEntityId in coupon.controller.ts"]
        C3["Refine ProtectedRoute.tsx PBAC check"]
    end
    
    T1 --> T2 --> T3
    T3 -.->|If authorized| C1 --> C2 --> C3
    C3 --> Verify["Full Test Suite & Build Verification"]
```

---

## 4. Required Regression Verification
Before and after any future authorized implementation:
1. Run `npm test -- src/common/guards/tests/permissions-guard-security.spec.ts`
2. Run `npm test -- src/modules/auth/tests/admin-permission-discriminator.spec.ts`
3. Run `npm test -- src/modules/order/tests/idor-security.spec.ts`
4. Run `npm test -- src/modules/selling-entity/tests/seller-entity-lifecycle-authorization.spec.ts`
5. Run `npm run build` (first-app NestJS backend)
