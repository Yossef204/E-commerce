# PHASE 5 — CUSTOMER GROUP 3D-6 AUDIT LOG
# TRACK 2: TEST GAP MATRIX & VERIFICATION SPECIFICATIONS

**Sub-Phase:** Track 2 — Tenant Membership Freshness Audit & Design Lock  
**Execution Mode:** STRICT READ-ONLY AUDIT — ZERO CODE EDITS  
**Baseline Git Checkpoint:** `7697a83c762d5635d55bd5e86c1920057f6f6f56`  
**Purpose:** Gap analysis between existing test coverage and necessary test scenarios for full validation of tenant membership freshness.

---

## 1. Existing Test Inventory vs Coverage Gaps

| Test Area | Existing Test File | Current Coverage | Missing / Uncovered Scenarios | Gap Severity |
| :--- | :--- | :--- | :--- | :---: |
| **Token Version Unit Validation** | [token-version.util.spec.ts](file:///E:/nest/first-app/src/common/utils/tests/token-version.util.spec.ts) | Parsing, integer validation, string parsing, type rejections | None (Comprehensive unit coverage) | **NONE** |
| **Auth Guard Token Version** | [authentication-guard-token-version.spec.ts](file:///E:/nest/first-app/src/common/guards/tests/authentication-guard-token-version.spec.ts) | Cache hit, cache repair, fallback to Mongo, account status | **No test for stale `sellingEntityId` claim cross-check** | **HIGH** |
| **Lifecycle Status Transitions** | [seller-entity-lifecycle-authorization.spec.ts](file:///E:/nest/first-app/src/modules/selling-entity/tests/seller-entity-lifecycle-authorization.spec.ts) | Status changes (`updateStatus`), coupon deactivation, no-ops | **No test for member detachment or ownership transfer** | **HIGH** |
| **KYC Document Reconciliation** | [verification-document.service.spec.ts](file:///E:/nest/first-app/src/modules/verification-document/verification-document.service.spec.ts) | Approval reconciliation to `applyKycVerificationApproval` | **No test for rejection cascading to entity & tokens** | **MEDIUM** |
| **Real HTTP Pipeline E2E** | [audit-http-e2e.spec.ts](file:///E:/nest/first-app/test/audit-http-e2e.spec.ts) | Real HTTP requests, HMAC hashing, audit persistence | **No HTTP test simulating post-suspension stale JWT access** | **CRITICAL** |

---

## 2. Target Test Suite Specification (For Implementation Phase)

When implementation is authorized, the following concrete test cases must be added:

### TC-T2-01: Stale JWT Claim Rejection on Member Detachment
- **File:** `first-app/src/common/guards/tests/authentication-guard-tenant-freshness.spec.ts`
- **Type:** Unit / Guard Test
- **Preconditions:**
  - User $U_1$ has database state: `User { _id: U1, sellingEntityId: null, role: 'customer', tokenVersion: 1 }`.
  - In-flight JWT contains: `{ sub: U1, sellingEntityId: E1, role: 'seller', tokenVersion: 1 }`.
- **Action:** Execute `AuthenticationGuard.canActivate(mockContext)`.
- **Expected Assertion:**
  - Throws `UnauthorizedException` with message containing `'Tenant membership is stale or revoked'`.
  - Audit event `TOKEN_REJECTED` recorded with reason `'STALE_TENANT_MEMBERSHIP_CLAIM'`.

---

### TC-T2-02: Multi-User Fan-Out Revocation on Entity Suspension
- **File:** `first-app/src/modules/selling-entity/tests/tenant-freshness-fanout.spec.ts`
- **Type:** Integration / Service Test
- **Preconditions:**
  - Entity $E_1$ has `primaryOwnerId: U_owner`.
  - Two members $U_1, U_2$ have `sellingEntityId: E1`.
  - All three users initially have `tokenVersion: 1`.
- **Action:** Call `SellingEntityService.updateStatus(E1, { status: EntityStatusEnum.SUSPENDED, reason: 'Violation' }, adminId)`.
- **Expected Assertions:**
  - `User(U_owner).tokenVersion === 2`.
  - `User(U1).tokenVersion === 2`.
  - `User(U2).tokenVersion === 2`.
  - Redis cache `auth:token_version:${id}` contains 2 for all 3 users.
  - Entity status in cache `entity:status:E1` is deleted.

---

### TC-T2-03: Dual Invalidation on Ownership Transfer
- **File:** `first-app/src/modules/selling-entity/tests/ownership-transfer-freshness.spec.ts`
- **Type:** Integration / Service Test
- **Preconditions:**
  - Entity $E_1$ owned by $U_A$ (`tokenVersion: 1`).
  - Target user $U_B$ is regular member (`tokenVersion: 1`).
- **Action:** Execute ownership transfer from $U_A$ to $U_B$.
- **Expected Assertions:**
  - `SellingEntity(E1).primaryOwnerId === U_B`.
  - `User(U_A).tokenVersion === 2` and role is `CUSTOMER`.
  - `User(U_B).tokenVersion === 2` and role is `COMPANY_ADMIN` / `SELLER`.
  - Existing JWTs for both users are rejected on subsequent requests.

---

### TC-T2-04: KYC Document Rejection Revocation Flow
- **File:** `first-app/src/modules/verification-document/tests/kyc-rejection-cascade.spec.ts`
- **Type:** Integration / Service Test
- **Preconditions:**
  - Entity $E_1$ is `PENDING_APPROVAL`.
  - Owner $U_1$ has submitted national ID documents.
- **Action:** Compliance officer calls `reviewDocument` with `action: REJECT, rejectionReason: 'Forged documentation'`.
- **Expected Assertions:**
  - Entity transitions to `REJECTED`.
  - `User(U1).tokenVersion` is incremented.
  - Commercial endpoints immediately reject requests from $U_1$.

---

### TC-T2-05: Real HTTP Supertest E2E: Revocation Pipeline Enforcement
- **File:** `first-app/test/tenant-freshness-http-e2e.spec.ts`
- **Type:** Real HTTP Supertest E2E with NestJS Application & Mongo Replica Set
- **Execution Flow:**
  1. Boot live NestJS HTTP test server with `AuthenticationGuard`, `ApprovedEntityGuard`, `PermissionsGuard`, and `AuditLogInterceptor`.
  2. Create test seller $U_1$ and approved entity $E_1$.
  3. Obtain valid signed JWT $T_1$ via `/auth/login`.
  4. Verify $T_1$ can create a product: `POST /products` -> returns HTTP 201 Created.
  5. Administrative call: Suspend entity $E_1$ via `PATCH /selling-entities/:id/status`.
  6. Immediately send second request with token $T_1$: `POST /products`.
  7. **Assert:** HTTP 401 Unauthorized or HTTP 403 Forbidden returned.
  8. **Assert:** Database product collection has NOT created a second product.
  9. **Assert:** Audit log contains `TOKEN_REJECTED` and `STATUS_CHANGE`, but zero unauthorized product creation records.

---

### TC-T2-06: Redis Outage Resilience for Stale Claims
- **File:** `first-app/src/common/guards/tests/tenant-freshness-redis-outage.spec.ts`
- **Type:** Fault Injection Test
- **Preconditions:**
  - Redis cache service mocked to reject all connections / timeout.
  - Entity $E_1$ suspended; `User.tokenVersion` incremented in MongoDB.
- **Action:** Send request with stale JWT.
- **Expected Assertion:**
  - `AuthenticationGuard` falls back to MongoDB within 150ms.
  - Successfully detects version mismatch and returns HTTP 401.

---

## 3. Test Matrix Summary

```mermaid
pie title Required Test Distribution by Type
    "Unit Guard Tests (Layer 2)" : 25
    "Integration Service Tests (Layer 1)" : 40
    "Real HTTP Supertest E2E" : 20
    "Fault Injection & Resilience" : 15
```

All test cases are fully specified and ready for execution upon implementation authorization.
