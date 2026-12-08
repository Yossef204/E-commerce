# PHASE 5 — CUSTOMER GROUP 3D-6 AUDIT LOG
# TRACK 2: TENANT MEMBERSHIP FRESHNESS READ-ONLY AUDIT REPORT

**Sub-Phase:** Track 2 — Tenant Membership Freshness Audit & Design Lock  
**Execution Mode:** STRICT READ-ONLY AUDIT — ZERO CODE EDITS  
**Baseline Git Checkpoint:** `7697a83c762d5635d55bd5e86c1920057f6f6f56`  
**Target Architecture:** NestJS Backend (`first-app`), MongoDB Mongoose Models, Redis Cache, JWT Authentication, Multi-Tenancy Guards.

---

## 1. Executive Summary & Audit Mandate

This report delivers a strict, read-only security audit of **Tenant Membership Freshness** within the marketplace platform. Under the current architecture, authenticated user requests rely on cryptographic JSON Web Tokens (JWTs) embedding authorization claims, specifically `sellingEntityId`, `entityStatus`, `role`, and `tokenVersion`.

### The Core Architectural Problem
When an administrative action or lifecycle event changes a user's relationship with a tenant—such as:
- Removing or detaching a seller from an entity,
- Suspending, deactivating, or rejecting a merchant organization,
- Transferring entity ownership to another user,
- Demoting or revoking a user's merchant role,

any access token previously issued to that user retains the historical `sellingEntityId` and `role` claims for its entire validity period (up to 24 hours). 

If the user's `tokenVersion` is **not atomically incremented in MongoDB** and propagated to the cache during the membership mutation, **the previously issued JWT continues to pass `AuthenticationGuard` and `ApprovedEntityGuard`**. Consequently, the user can continue executing commercial operations (creating products, viewing financial metrics, modifying orders, initiating returns) against a tenant to which they no longer belong, while `AuditLogInterceptor` attributes these actions to the compromised tenant.

### Strict Read-Only Verification
All findings in this report were verified strictly by inspecting the live codebase without modifying any production code, database records, test suites, or Git tracking state.

---

## 2. JWT Issuance & Claims Lifecycle (Agent 1 Audit)

### 2.1 Token Generation Architecture
Token generation is centralized in [auth.service.ts](file:///E:/nest/first-app/src/modules/auth/auth.service.ts#L165-L240) in `AuthService.generateTokens`:

```typescript
// first-app/src/modules/auth/auth.service.ts:204-221
const accessPayload = {
  id: userIdStr,
  sub: userIdStr,
  email: user.email,
  role: (user.role || RolesEnum.CUSTOMER).toLowerCase().trim(),
  tokenType: 'access',
  sellingEntityId:
    extraPayload?.sellingEntityId ||
    (user.sellingEntityId ? user.sellingEntityId.toString() : undefined),
  entityStatus: extraPayload?.entityStatus || undefined,
  permissions: extraPayload?.permissions || [],
  tokenVersion,
};

const accessToken = await this.jwtService.signAsync(accessPayload, {
  secret: jwtSecret,
  expiresIn: '1d',
});
```

### 2.2 Claim Resolution at Login and Refresh
During `login` ([auth.service.ts:699-734](file:///E:/nest/first-app/src/modules/auth/auth.service.ts#L699-L734)) and `refreshTokens` ([auth.service.ts:1224-1259](file:///E:/nest/first-app/src/modules/auth/auth.service.ts#L1224-L1259)), the system attempts to resolve the merchant's `sellingEntityId` using a two-tier lookup:
1. Lookup by `primaryOwnerId`: `this.sellingEntityRepo.getOne({ primaryOwnerId: user._id })`.
2. Fallback lookup by `user.sellingEntityId`: `this.sellingEntityRepo.getOne({ _id: user.sellingEntityId })`.
3. If an entity is found but `user.sellingEntityId` was null in MongoDB, the database is lazily updated:
   `await this.userRepo.updateOne({ _id: user._id }, { sellingEntityId: sellingEntity._id })`.
4. The resolved `sellingEntityId` and `entityStatus` are baked directly into the signed JWT claims.

### 2.3 Cryptographic Token Lifetime & Survival Window
- **Access Token:** Valid for **1 day (24 hours)**. The token is stateless and verified using asymmetric/symmetric signature verification.
- **Refresh Token:** Valid for **7 days**. Employs session rotation in MongoDB (`SessionRepo`), binding to `activeTokenHash` and `jti`.
- **Survival Window:** Without a revocation mechanism (`tokenVersion` invalidation), an issued access token remains completely trusted by API gateways and guards for up to 86,400 seconds.

---

## 3. AuthenticationGuard Verification Flow (Agent 2 Audit)

The entry point for authenticated requests is [authentication.guard.ts](file:///E:/nest/first-app/src/common/guards/authentication.guard.ts#L76-L252).

```mermaid
sequenceDiagram
    autonumber
    actor Client
    participant AuthGuard as AuthenticationGuard
    participant Redis as Redis Cache (auth:token_version:)
    participant Mongo as MongoDB (User Collection)
    participant NextGuard as Downstream Guards / Controller

    Client->>AuthGuard: HTTP Request (Bearer JWT)
    AuthGuard->>AuthGuard: jwtService.verifyAsync(token)
    AuthGuard->>Redis: getCachedTokenVersion(userId) [150ms timeout]
    alt Redis Hit & Matches Mongo Version
        Redis-->>AuthGuard: cachedVersion
    else Redis Miss or Timeout
        AuthGuard->>Mongo: User.findById(userId).select('tokenVersion status')
        Mongo-->>AuthGuard: dbUser { tokenVersion, status }
        AuthGuard->>Redis: syncTokenVersionToCache(userId, dbVersion)
    end
    AuthGuard->>AuthGuard: Verify dbUser.status === 'ACTIVE'
    AuthGuard->>AuthGuard: Verify incomingTokenVersion === dbVersion
    alt TokenVersion Mismatch
        AuthGuard-->>Client: 401 Unauthorized ('الجلسة ملغاة، يرجى تسجيل الدخول مجدداً')
    else TokenVersion Matches
        AuthGuard->>AuthGuard: req.user = decoded; req[SYMBOL] = true
        AuthGuard->>NextGuard: Proceed to ApprovedEntityGuard
    end
```

### 3.1 Verification Steps in AuthenticationGuard
1. **Signature Verification:** Uses `JwtService.verifyAsync(token, { secret: accessSecret })`.
2. **Subject Validation:** Extracts `userId` (`sub` / `id`) and validates ObjectId format.
3. **Session Revocation Check:**
   - Probes Redis key `auth:token_version:${userId}` with a 150ms timeout ([authentication.guard.ts:148-151](file:///E:/nest/first-app/src/common/guards/authentication.guard.ts#L148-L151)).
   - Always performs authoritative lookup against MongoDB: `userModel.findById(userId).select('tokenVersion status').lean()` ([authentication.guard.ts:163](file:///E:/nest/first-app/src/common/guards/authentication.guard.ts#L163)).
   - Enforces `status === 'ACTIVE'`; throws 403 Forbidden if `BLOCKED`, `SUSPENDED`, or `DEACTIVATED`.
   - Validates `incomingTokenVersion === expectedVersion`.
4. **Context Injection:** Attaches `req.user = decoded` and sets internal symbol `req[AUTHENTICATED_REQUEST_SYMBOL] = true`.

### 3.2 Critical Gap in AuthenticationGuard
> [!CAUTION]
> While `AuthenticationGuard` strictly verifies `tokenVersion` and user account `status`, **it never queries or validates `user.sellingEntityId` or `user.role` from MongoDB**.
> 
> Specifically, line 163 selects only `tokenVersion status`:
> ```typescript
> dbUser = await userModel.findById(userId).select('tokenVersion status').lean();
> ```
> If `user.sellingEntityId` is removed or modified in MongoDB, but `tokenVersion` is not incremented, `AuthenticationGuard` completely ignores the discrepancy and forwards `decoded.sellingEntityId` to downstream components as trusted!

---

## 4. Downstream Guards & Interceptor Analysis (Agent 3 & 4 Audit)

### 4.1 ApprovedEntityGuard Flow
Registered globally in [app.module.ts:147](file:///E:/nest/first-app/src/app.module.ts#L147), [approved-entity.guard.ts](file:///E:/nest/first-app/src/common/guards/approved-entity.guard.ts#L39-L228) inspects merchant requests:
1. Filters for seller roles: `seller` and `company_admin`.
2. Inspects `entityId`:
   ```typescript
   // approved-entity.guard.ts:93-96
   let entityId: string | null =
     user.sellingEntityId?.toString() ||
     user.entityId?.toString() ||
     null;
   ```
3. Queries Redis cache `entity:status:${entityId}` (TTL 300s), falling back to MongoDB `SellingEntity.findById(entityId)`.
4. If entity status is `APPROVED` or `ACTIVE`, access is granted!

> [!WARNING]
> `ApprovedEntityGuard` validates the **status of the entity**, NOT the **validity of the user's membership in that entity**.
> If User U was detached from Company C, but User U holds a JWT with `sellingEntityId: C`, and Company C is currently `APPROVED`, `ApprovedEntityGuard` approves the request!

### 4.2 PermissionsGuard Flow
In [permissions.guard.ts:244-262](file:///E:/nest/first-app/src/common/guards/permissions.guard.ts#L244-L262):
```typescript
if (isSellerRole) {
  if ((!user.sellingEntityId || !user.entityStatus) && userId && this.connection) {
    // Only resolves entity if missing from user payload!
  }
}
```
If `user.sellingEntityId` is already present in the token payload, `PermissionsGuard` skips database resolution entirely.

### 4.3 AuditLogInterceptor Tenant Attribution
In [audit-log.interceptor.ts:220](file:///E:/nest/first-app/src/common/interceptors/audit-log.interceptor.ts#L220), under Batch 1A strict remediation:
```typescript
sellingEntityId: String(req.user.sellingEntityId),
tenantScope: 'SELLING_ENTITY',
```
The interceptor attributes the audit log strictly to `req.user.sellingEntityId`. If this claim is stale, the audit trail is poisoned: unauthorized actions performed by a detached user are recorded under the victim tenant's audit trail!

---

## 5. Token Invalidation Infrastructure (Agent 5 Audit)

Token invalidation is defined in [token-version.util.ts](file:///E:/nest/first-app/src/common/utils/token-version.util.ts):
- **Canonical Cache Key:** `auth:token_version:${userId}`.
- **TTL:** 30 days (`2,592,000` seconds).
- **Authoritative Source:** MongoDB `User.tokenVersion` (integer, default 1).

### 5.1 Invalidation Methods in Codebase
Three primary services implement token invalidation:
1. `AuthService.invalidateUserToken(userId)` ([auth.service.ts:273-304](file:///E:/nest/first-app/src/modules/auth/auth.service.ts#L273-L304)):
   - Atomic `$inc: { tokenVersion: 1 }` on `User`.
   - Post-write call to `syncTokenVersionToCache`.
2. `SellingEntityService.invalidateTokenVersion(userId)` ([selling-entity.service.ts:146-177](file:///E:/nest/first-app/src/modules/selling-entity/selling-entity.service.ts#L146-L177)):
   - Identical standalone implementation.
3. `SellingEntityService.updateStatus` ([selling-entity.service.ts:881-889](file:///E:/nest/first-app/src/modules/selling-entity/selling-entity.service.ts#L881-L889)):
   - **Transactional Fan-Out:** Executes within the MongoDB `ClientSession`:
     ```typescript
     await this.userRepo.updateMany(
       { _id: { $in: associatedUserIds } },
       { $inc: { tokenVersion: 1 } },
       options,
     );
     ```
   - **Post-Commit Sync:** Outside transaction, loops through `associatedUserIds` and synchronizes each to Redis.

---

## 6. Tenant Data Model Relationships (Agent 6 Audit)

Inspection of [user.schema.ts](file:///E:/nest/first-app/src/models/user/user.schema.ts) and [selling-entity.schema.ts](file:///E:/nest/first-app/src/models/selling-entity/selling-entity.schema.ts) confirms:

```mermaid
erDiagram
    SellingEntity ||--o{ User : "associated members (sellingEntityId)"
    SellingEntity ||--|| User : "primary owner (primaryOwnerId)"
    SellingEntity {
        ObjectId _id PK
        string legalName
        string tradeName
        string status "PENDING_APPROVAL | APPROVED | ACTIVE | SUSPENDED | REJECTED | DEACTIVATED"
        ObjectId primaryOwnerId FK "User._id"
        string type "INDEPENDENT_SELLER | COMPANY"
    }
    User {
        ObjectId _id PK
        string email
        string role "CUSTOMER | SELLER | COMPANY_ADMIN | ADMIN | SUPER_ADMIN"
        string status "ACTIVE | BLOCKED | SUSPENDED | DEACTIVATED"
        ObjectId sellingEntityId FK "SellingEntity._id"
        number tokenVersion "Default 1"
    }
```

### Schema Invariants
- There is **no separate `CompanyMembership` table or collection**.
- There is **no `companyId` field**; tenant binding is represented exclusively by `user.sellingEntityId`.
- A `SellingEntity` has exactly one `primaryOwnerId`.
- Multiple users can have `sellingEntityId` pointing to the same `SellingEntity` (e.g. staff or secondary admins of a company).

---

## 7. Concurrency & Transactional Boundary Analysis (Agent 7 Audit)

### 7.1 Transaction Ownership
`SellingEntityService.updateStatus` supports both standalone execution via `runSafeTransaction` and joined execution when an external `session` is supplied in `internalOptions.session`:
- When joining an external transaction, DB operations (`SellingEntity` status update, brand updates, coupon cascade, user `tokenVersion` increment, and audit log creation) are all executed inside the single atomic transaction.
- Post-commit side effects (cache DEL and Redis token sync) are deferred until after commit.

### 7.2 Optimistic Concurrency Control
Line 778 of `selling-entity.service.ts` uses optimistic locking:
```typescript
const updatedEntity = await this.sellingEntityRepo.updateOne(
  { _id: entityId, status: currentStatus },
  updatePayload,
  options,
);
```
If two administrators concurrently modify entity status, the second update fails the filter condition and throws `ConflictException` (409).

---

## 8. Summary of Identified Architectural Vulnerabilities

| Vulnerability ID | Description | Severity | Risk |
| :--- | :--- | :---: | :--- |
| **VULN-T2-01** | `AuthenticationGuard` does not verify `sellingEntityId` against MongoDB. | **CRITICAL** | Stale tenant claims survive membership changes. |
| **VULN-T2-02** | Member detachment / unlinking does not increment `tokenVersion`. | **CRITICAL** | Detached user retains unauthorized tenant access for up to 24h. |
| **VULN-T2-03** | Ownership transfer does not increment `tokenVersion` for old and new owners. | **HIGH** | Former owner retains primary owner privileges until JWT expires. |
| **VULN-T2-04** | Document rejection in `VerificationDocumentService` does not trigger entity rejection or token revocation. | **HIGH** | Resubmission / rejection leaves active tokens uninvalidated. |
| **VULN-T2-05** | `SellerRegisterPage` / `registerCompany` does not increment `tokenVersion` upon linking `sellingEntityId`. | **MEDIUM** | Prior session tokens lack `sellingEntityId` while new tokens have it. |

This concludes the Read-Only Audit. All findings directly inform the remediation design in Track 2.
