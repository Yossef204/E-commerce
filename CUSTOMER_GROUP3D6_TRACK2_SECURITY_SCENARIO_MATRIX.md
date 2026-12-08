# PHASE 5 — CUSTOMER GROUP 3D-6 AUDIT LOG
# TRACK 2: SECURITY SCENARIO MATRIX (SCENARIOS A – H)

**Sub-Phase:** Track 2 — Tenant Membership Freshness Audit & Design Lock  
**Execution Mode:** STRICT READ-ONLY AUDIT — ZERO CODE EDITS  
**Baseline Git Checkpoint:** `7697a83c762d5635d55bd5e86c1920057f6f6f56`  
**Purpose:** Exhaustive security, concurrency, and failure analysis of eight critical production scenarios involving tenant membership changes and JWT claims.

---

## 1. Scenario Summary Overview

| Scenario | Scenario Title | Primary Risk | Exploit Window | Severity | Required Mitigation |
| :---: | :--- | :--- | :---: | :---: | :--- |
| **A** | **Seller Removed From Entity** | Cross-tenant data tampering / IDOR | Up to 24 hours | **CRITICAL** | Dual: `$inc: { tokenVersion: 1 }` + Claim check in `AuthenticationGuard` |
| **B** | **Company Suspended (Fan-out)** | Suspended company staff acting commercially | Up to 24 hours | **CRITICAL** | Multi-user atomic fan-out invalidation in transaction |
| **C** | **Ownership Transfer** | Former owner retaining sovereign entity rights | Up to 24 hours | **HIGH** | Invalidate both former and incoming owner tokens |
| **D** | **KYC Rejection** | Rejected merchant continuing onboarding / operations | Variable | **HIGH** | Transition entity to `REJECTED` and revoke tokens |
| **E** | **Redis Sync Failure** | Desynchronized cache permitting revoked sessions | Indefinite | **MEDIUM** | MongoDB authoritative fallback (already verified in `AuthenticationGuard`) |
| **F** | **Concurrent Membership Changes** | Race condition overwriting state / token versions | Concurrency window | **HIGH** | Optimistic locking on `{ _id, status }` / atomic `$inc` |
| **G** | **Login Race** | User logging in during entity suspension | Concurrency window | **MEDIUM** | Authoritative MongoDB reads ensure revoked tokens immediately fail |
| **H** | **Refresh Token Race** | Refreshing tokens while membership is being revoked | Concurrency window | **HIGH** | Token rotation lock + `tokenVersion` check in `refreshTokens` |

---

## 2. Exhaustive Scenario Breakdowns

### Scenario A: Seller Removed From Entity
- **Triggering Event:** An administrator or company owner removes User $U_1$ from `SellingEntity` $E_1$. In MongoDB, $U_1$'s `sellingEntityId` is set to `null` or reassigned to a different entity $E_2$.
- **Affected State:**
  - `User(U1).sellingEntityId`: Was $E_1$, now `null`.
  - In-flight JWT held by $U_1$: Contains `{ sub: U1, sellingEntityId: E1, role: 'seller', tokenVersion: 1 }`.
- **Current Vulnerability:**
  1. $U_1$ sends `POST /products` with their existing JWT.
  2. `AuthenticationGuard` inspects `User(U1)`. Since $U_1$'s `tokenVersion` was not incremented, `incomingTokenVersion (1) === dbVersion (1)`. The guard passes.
  3. `ApprovedEntityGuard` reads `user.sellingEntityId` ($E_1$) from the token. $E_1$ is currently `APPROVED` in Redis/MongoDB. The guard passes.
  4. `ProductController` and `ProductService.createProduct` create the product under `sellingEntityId: E1`.
  5. `AuditLogInterceptor` records the action under tenant $E_1$ with actor $U_1$.
- **Security Impact:** Complete Cross-Tenant IDOR and Unauthorized Data Creation.
- **Lock Rule:**
  1. Any mutation modifying `User.sellingEntityId` MUST atomically execute `{ $inc: { tokenVersion: 1 } }` in the same transaction.
  2. `AuthenticationGuard` MUST select `sellingEntityId` from MongoDB and verify:
     ```typescript
     if (decoded.sellingEntityId && dbUser.sellingEntityId?.toString() !== decoded.sellingEntityId.toString()) {
       throw new UnauthorizedException('Tenant membership claim is stale. Please authenticate again.');
     }
     ```

---

### Scenario B: Company Suspended (Multi-User Fan-Out)
- **Triggering Event:** Platform Super Admin suspends Company $E_1$ due to policy violations.
- **Affected State:**
  - `SellingEntity(E1).status`: Transitions from `APPROVED` to `SUSPENDED`.
  - Associated Users: Primary owner $U_{\text{owner}}$ + 3 staff members $U_1, U_2, U_3$ where `sellingEntityId === E1`.
- **Code Execution Path:**
  - `SellingEntityService.updateStatus` resolves all 4 user IDs via `associatedUserIds`.
  - Inside the transaction:
    ```typescript
    await this.userRepo.updateMany(
      { _id: { $in: associatedUserIds } },
      { $inc: { tokenVersion: 1 } },
      options,
    );
    ```
  - Post-commit: Iterates over the 4 IDs and calls `syncUserTokenVersionPostCommit(uid)`.
- **Race Condition Analysis:**
  - If $U_2$ sends a request before their specific Redis key is updated:
    `AuthenticationGuard` queries MongoDB directly (`User.findById`), sees `dbVersion = 2`, compares against incoming `tokenVersion = 1`, and throws 401 Unauthorized.
- **Verdict:** **SECURE** under `SellingEntityService.updateStatus`.
- **Requirement:** Ensure all administrative entry points route through `SellingEntityService.updateStatus` rather than uncoordinated repository writes.

---

### Scenario C: Ownership Transfer
- **Triggering Event:** Entity $E_1$'s ownership is transferred from User $A$ (former owner) to User $B$ (new owner).
- **Affected State:**
  - `SellingEntity(E1).primaryOwnerId`: Changes from $A$ to $B$.
  - User $A$: May be demoted to regular member, customer, or detached.
  - User $B$: `sellingEntityId` set to $E_1$, role promoted to `COMPANY_ADMIN` / `SELLER`.
- **Vulnerability if Uncoordinated:**
  - User $A$'s JWT still has sovereign claims. If User $A$'s token is not revoked, User $A$ can access `GET /selling-entities/profile/:ownerId` or delete products.
  - User $B$'s existing JWT lacks the new ownership/tenant claims until they log in again.
- **Lock Rule:**
  - Transaction MUST atomically update:
    1. `SellingEntity.updateOne({ _id: E1 }, { primaryOwnerId: B })`.
    2. `User.updateOne({ _id: A }, { role: newRoleA, sellingEntityId: newEntityA, $inc: { tokenVersion: 1 } })`.
    3. `User.updateOne({ _id: B }, { role: RolesEnum.COMPANY_ADMIN, sellingEntityId: E1, $inc: { tokenVersion: 1 } })`.
  - Both users have active tokens revoked, forcing re-authentication with fresh claims.

---

### Scenario D: KYC Rejection
- **Triggering Event:** Compliance officer reviews KYC documents submitted for $E_1$ and rejects them.
- **Current Behavior in Code:**
  - `VerificationDocumentService.reviewDocument` sets `VerificationDocument.status = REJECTED`.
  - Reconciliation is bypassed (lines 559-570 in `verification-document.service.ts` only reconcile on `APPROVED`).
  - $E_1$ remains in `PENDING_APPROVAL`.
  - Merchant tokens are not revoked; merchant continues to poll endpoints or upload additional files.
- **Lock Rule:**
  - When compliance rejection is final (all KYC documents rejected), `VerificationDocumentService` must invoke `SellingEntityService.updateStatus(entityId, { status: EntityStatusEnum.REJECTED, rejectionReason: ... })`.
  - Triggers standard fan-out: entity marked `REJECTED`, all associated users' `tokenVersion` incremented, brand deactivated.

---

### Scenario E: Redis Synchronization Failure
- **Triggering Event:** Redis cluster outage, network partition, or timeout during `syncTokenVersionToCache`.
- **System Behavior:**
  - MongoDB transaction commits successfully: `User.tokenVersion` is 2.
  - Post-commit Redis write fails or is dropped.
- **Verification in AuthenticationGuard:**
  - Line 148-151: Redis probe times out after 150ms.
  - Line 158-164: Falls back to authoritative MongoDB lookup `User.findById(userId).select('tokenVersion status')`.
  - Line 185-188: Retrieves `dbVersion = 2`.
  - Line 209-211: Repairs Redis cache with authoritative `dbVersion`.
  - Line 219: Rejects incoming token (`tokenVersion = 1`).
- **Verdict:** **HIGH RESILIENCE — VERIFIED**. MongoDB is the authoritative ground truth.

---

### Scenario F: Concurrent Membership Changes
- **Triggering Event:** Admin 1 approves $E_1$ while Admin 2 simultaneously suspends $E_1$.
- **Concurrency Control in Code:**
  - [selling-entity.service.ts:778-788](file:///E:/nest/first-app/src/modules/selling-entity/selling-entity.service.ts#L778-L788):
    ```typescript
    const updatedEntity = await this.sellingEntityRepo.updateOne(
      { _id: entityId, status: currentStatus },
      updatePayload,
      options,
    );
    if (!updatedEntity) {
      throw new ConflictException('The entity status was concurrently modified by another operator. Please refresh and retry.');
    }
    ```
- **Outcome:** The first transaction acquires document lock, modifies status, and increments user token versions. The second transaction fails matching `status: currentStatus`, rolls back cleanly, and returns HTTP 409 Conflict. Zero inconsistent states or partial increments.

---

### Scenario G: Login Race
- **Triggering Event:** User logs in at the exact instant an administrative suspension commits.
- **Sequence Analysis:**
  - **Case 1 (Login reads before suspension commit):**
    - Login generates token with `tokenVersion = 1`.
    - Suspension transaction commits: updates `User.tokenVersion` to 2.
    - When the client uses the newly issued token, `AuthenticationGuard` checks MongoDB -> sees `dbVersion = 2` -> Token with version 1 is immediately rejected (HTTP 401).
  - **Case 2 (Login reads after suspension commit):**
    - Login reads `SellingEntity.status = SUSPENDED`.
    - [auth.service.ts:736-746](file:///E:/nest/first-app/src/modules/auth/auth.service.ts#L736-L746) calls `getScopedPermissionsForEntity`: strips all operational permissions, restricting user to onboarding/profile read only.
    - Token version is 2.
    - Subsequent operational requests are rejected by `ApprovedEntityGuard` and `PermissionsGuard`.
- **Verdict:** **CONCURRENCY SAFE**.

---

### Scenario H: Refresh Token Race
- **Triggering Event:** Client attempts to rotate refresh token (`POST /auth/refresh-token`) while `tokenVersion` is incremented.
- **Protection in Code:**
  - [auth.service.ts:1175-1195](file:///E:/nest/first-app/src/modules/auth/auth.service.ts#L1175-L1195):
    ```typescript
    const incomingTokenVersion = parseAndValidateTokenVersion(decoded.tokenVersion);
    const authoritativeVersion = parseAndValidateTokenVersion(user.tokenVersion);
    if (incomingTokenVersion !== authoritativeVersion) {
      throw new UnauthorizedException('Session invalidated: tokenVersion desynchronized');
    }
    ```
  - If `tokenVersion` was incremented in MongoDB, the refresh token verification fails immediately.
  - If the refresh token succeeds right before the increment, both the old tokens and the newly minted tokens are invalidated the moment the status transaction commits.
- **Verdict:** **CONCURRENCY SAFE**.

---

This completes the Security Scenario Matrix.
