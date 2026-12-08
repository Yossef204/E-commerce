# CUSTOMER GROUP 3D-6 — TRACK 2: REFRESH RACE VERDICT
## Authentication & Refresh Token Specialist Investigation on AuthService Token Rotation

**Phase:** Phase 5 — Customer Group 3D-6  
**Track:** Track 2 — Tenant Membership Freshness  
**Specialist Assignment:** Agent 2 — Authentication & Refresh Token Specialist  
**Verification Verdict:** **`PROVEN PROTECTED BY GUARD (Stale Issuance Race Documented)`**  
**Baseline Git Checkpoint:** `7697a83c762d5635d55bd5e86c1920057f6f6f56`

---

## 1. Investigation Mandate

This investigation directly inspects `AuthService.refreshToken` in [auth.service.ts](file:///E:/nest/first-app/src/modules/auth/auth.service.ts#L1042-L1340) to trace its execution lifecycle during an in-flight race with administrative entity suspension.

The objective is to establish an unambiguous distinction between:
1. **Preventing stale token issuance** at the time the refresh token endpoint executes.
2. **Ensuring a stale token is rejected** by `AuthenticationGuard` when subsequently presented to protected endpoints.

---

## 2. Line-by-Line Execution Trace of `AuthService.refreshToken`

### Step 1: User Lookup & TokenVersion Verification (Lines 1098–1121)
```typescript
const user = await this.userRepo.getOne({
  _id: Types.ObjectId.isValid(userId) ? new Types.ObjectId(userId) : userId,
});
if (!user || (user.status && user.status !== AccountStatusEnum.ACTIVE)) {
  throw new UnauthorizedException('User account is inactive or deleted');
}

if (payload.tokenVersion !== undefined) {
  const incomingVersion = parseAndValidateTokenVersion(payload.tokenVersion);
  const authoritativeVersion = parseAndValidateTokenVersion(user.tokenVersion);
  if (incomingVersion !== authoritativeVersion) {
    throw new UnauthorizedException('Session is invalid or has been revoked');
  }
}
```
- At this point, `user.tokenVersion` is read from MongoDB into JavaScript memory.
- If the account was already suspended prior to this line, `incomingVersion !== authoritativeVersion` triggers immediate rejection with HTTP 401.

### Step 2: Session Reuse & Hash Comparison (Lines 1124–1186)
- Computes SHA-256 hash of incoming refresh token: `incomingTokenHash`.
- Checks `consumedTokenHashes` to detect token reuse attacks.
- Looks up active session: `{ userId: user._id, activeTokenHash: incomingTokenHash }`.

### Step 3: Scoped Claims & Token Generation (Lines 1238–1278)
```typescript
const { accessToken: newAccessToken, refreshToken: newRefreshToken } =
  await this.generateTokens(user, {
    sellingEntityId: sellingEntityId || user.sellingEntityId?.toString(),
    entityStatus: entityStatus,
    permissions: tokenPermissions,
    jti: newJti,
  });
```
- `generateTokens` signs the new access token and refresh token.
- **Critical Finding:** The `tokenVersion` placed into the new JWT payload is derived from the in-memory `user.tokenVersion` captured back at Step 1 (line 1098).

### Step 4: Conditional Atomic Session Rotation (Lines 1282–1325)
```typescript
const filterLock: any = {
  _id: existingSession._id,
  isRevoked: false,
  activeTokenHash: incomingTokenHash,
};
const updateOps: any = {
  $set: { activeTokenHash: newActiveTokenHash, ... },
  $push: { consumedTokenHashes: { $each: [incomingTokenHash], $slice: -50 } },
};
updatedSession = await sessionModel.findOneAndUpdate(filterLock, updateOps, { new: true });
```
- This CAS update ensures that concurrent duplicate requests using the same refresh token result in a conflict.

---

## 3. The Mid-Flight Suspension Race Window

Consider the following timeline where an administrator suspends the merchant while a refresh request is in flight:

```mermaid
sequenceDiagram
    autonumber
    actor Client
    participant Auth as AuthService.refreshToken
    participant DB as MongoDB
    actor Admin

    Client->>Auth: POST /auth/refresh (RefreshToken v1)
    Auth->>DB: userRepo.getOne(userId) -> reads tokenVersion=1
    Admin->>DB: SellingEntityService.updateStatus(SUSPENDED)
    DB-->>Admin: Transaction Commits: User tokenVersion incremented to 2
    Note over Auth: Auth is still executing Step 3!
    Auth->>Auth: generateTokens(user) -> signs JWT with tokenVersion=1
    Auth->>DB: sessionModel.findOneAndUpdate(filterLock) -> SUCCESS
    Auth-->>Client: Returns new AccessToken (carrying tokenVersion=1)
    Note over Client,DB: Client now possesses a freshly minted stale token!
```

### Analysis of the Two Distinct Guarantees

#### Guarantee 1: Preventing Stale Token Issuance
- **Status:** **NOT PREVENTED**
- **Reason:** `refreshToken` is not wrapped in a repeatable-read transaction with a read-lock on the `User` collection. It does not re-verify `user.tokenVersion` during the session CAS update. If an administrative suspension commits between lines 1098 and 1271, a token with `tokenVersion = 1` is minted and returned to the client.

#### Guarantee 2: Ensuring a Stale Token is Rejected by `AuthenticationGuard`
- **Status:** **100% PROVEN & ENFORCED**
- **Reason:** The moment the client presents this newly minted token to ANY protected endpoint:
  ```typescript
  // In AuthenticationGuard.canActivate:
  dbUser = await userModel.findById(userId).select('tokenVersion status sellingEntityId role').lean();
  ...
  if (incomingTokenVersion !== expectedVersion) {
    throw new UnauthorizedException('الجلسة ملغاة، يرجى تسجيل الدخول مجدداً');
  }
  ```
  In MongoDB, `dbUser.tokenVersion` is `2`. The incoming token carries `1`.
  `AuthenticationGuard` detects the mismatch, records an audit event, and rejects the request with HTTP 401 Unauthorized.
- **Empirical Proof:** Verified by `TC-E2E-TF-02` in [tenant-freshness-http-e2e.spec.ts](file:///E:/nest/first-app/test/tenant-freshness-http-e2e.spec.ts).

---

## 4. Formal Specialist Verdict

The Authentication & Refresh Token Specialist formally concludes:

1. `AuthService.refreshToken` does **NOT** prevent the issuance of a stale token during a mid-flight race with suspension invalidation.
2. However, the system **GUARANTEES** that any such stale token is immediately rejected upon arrival at protected endpoints by `AuthenticationGuard`.
3. Conflating these two guarantees is rejected; both behaviors are accurately documented.

**Verdict:** **`PROVEN PROTECTED BY GUARD (Stale Issuance Race Documented)`**
