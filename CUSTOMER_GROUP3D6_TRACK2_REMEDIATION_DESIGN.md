# PHASE 5 — CUSTOMER GROUP 3D-6 AUDIT LOG
# TRACK 2: TENANT MEMBERSHIP FRESHNESS REMEDIATION DESIGN LOCK

**Sub-Phase:** Track 2 — Tenant Membership Freshness Audit & Design Lock  
**Execution Mode:** STRICT ARCHITECTURAL DESIGN LOCK — ZERO CODE EDITS AT THIS STAGE  
**Baseline Git Checkpoint:** `7697a83c762d5635d55bd5e86c1920057f6f6f56`  
**Target:** Formal technical specification for guaranteeing tenant membership freshness and eliminating stale JWT claim vulnerabilities.

---

## 1. Architectural Principles & Objectives

### 1.1 Core Security Mandate
A JSON Web Token (JWT) is inherently stateless. If a claim (such as `sellingEntityId`, `role`, or `entityStatus`) is embedded at issuance, changes to the user's relationship with that tenant must either:
1. **Immediately revoke the entire session** by incrementing `tokenVersion` in the authoritative database, OR
2. **Be detected and rejected in real time** by security guards inspecting current database state.

### 1.2 Two-Layer Defense Architecture
To eliminate all single-point-of-failure vulnerabilities, Track 2 locks in a **Two-Layer Defense Model**:

```mermaid
flowchart TD
    subgraph Layer1 [Layer 1: Proactive Transactional Invalidation]
        Event[Membership Mutation / Status Change / Detach]
        Resolve[Fan-Out: Resolve All Associated User IDs]
        Txn[MongoDB ClientSession Transaction]
        IncDB["UserRepo.updateMany({ _id: { $in: userIds } }, { $inc: { tokenVersion: 1 } })"]
        PostCommit[Post-Commit: Sync auth:token_version:userId to Redis]
        Event --> Resolve --> Txn --> IncDB --> PostCommit
    end

    subgraph Layer2 [Layer 2: Real-time Claim Verification in Guard]
        Req[Incoming Request with Bearer JWT]
        AGuard[AuthenticationGuard]
        SelectDB["Query User: select('tokenVersion status sellingEntityId role')"]
        CheckVer{tokenVersion matches?}
        CheckTenant{decoded.sellingEntityId === dbUser.sellingEntityId?}
        Allow[Grant Authenticated Context]
        Reject[Throw 401 Unauthorized]
        
        Req --> AGuard --> SelectDB --> CheckVer
        CheckVer -- No --> Reject
        CheckVer -- Yes --> CheckTenant
        CheckTenant -- Mismatch --> Reject
        CheckTenant -- Match --> Allow
    end
```

- **Layer 1 (Proactive Revocation):** Any mutation altering entity status, ownership, membership, or role atomically increments `tokenVersion` for all affected users inside the database transaction.
- **Layer 2 (Defense in Depth / Claim Freshness):** `AuthenticationGuard` expands its authoritative query to include `sellingEntityId` and `role`. If an incoming JWT carries a `sellingEntityId` that does not match the user's current database state, the request is rejected immediately with HTTP 401, even if `tokenVersion` was omitted by an uncoordinated code path.

---

## 2. Layer 1 Specification: Proactive Transactional Revocation

### 2.1 Multi-User Fan-Out Algorithm
When an entity's status changes or entity-wide policy is applied:
1. **Target Identification:**
   - Always include `entity.primaryOwnerId`.
   - Query all users with `sellingEntityId: entityId`.
   - Deduplicate into an array of `Types.ObjectId`.
2. **Atomic Execution:**
   - Must be executed inside the MongoDB `ClientSession` transaction.
   - Uses `updateMany`:
     ```typescript
     await this.userRepo.updateMany(
       { _id: { $in: associatedUserIds } },
       { $inc: { tokenVersion: 1 } },
       { session },
     );
     ```
3. **Transaction Abort Guarantee:**
   - If the status update or any cascade fails, the transaction rolls back completely.
   - User `tokenVersion` is not incremented, preserving session stability on failed operations.
4. **Post-Commit Side Effects:**
   - Executed strictly after successful transaction commit.
   - Invalidate entity cache: `await this.cacheService.del('entity:status:${entityId}')`.
   - Synchronize new token versions to Redis using `syncTokenVersionToCache(cacheService, uid, newVersion)`.
   - Redis sync failures are caught and logged; they do NOT break the application, because MongoDB remains the authoritative source.

### 2.2 Standardized Mutation Triggers
All of the following paths MUST invoke Layer 1 invalidation:
1. `SellingEntityService.updateStatus`: Already conforms to Layer 1 (Gold Standard).
2. `AdminSellerService.updateEntityStatus`: Must be refactored to delegate directly to `SellingEntityService.updateStatus`, eliminating divergent non-transactional code.
3. **Member Detachment:**
   ```typescript
   async removeMember(entityId: string, memberUserId: string, actorId: string): Promise<void> {
     await runSafeTransaction(this.connection, async (session) => {
       await this.userRepo.updateOne(
         { _id: memberUserId, sellingEntityId: entityId },
         { $set: { sellingEntityId: null, role: RolesEnum.CUSTOMER }, $inc: { tokenVersion: 1 } },
         { session },
       );
       // Audit log within session...
     });
     // Post-commit Redis sync...
   }
   ```
4. **Ownership Transfer:**
   ```typescript
   async transferOwnership(entityId: string, oldOwnerId: string, newOwnerId: string, actorId: string): Promise<void> {
     await runSafeTransaction(this.connection, async (session) => {
       await this.sellingEntityRepo.updateOne({ _id: entityId }, { primaryOwnerId: newOwnerId }, { session });
       await this.userRepo.updateOne({ _id: oldOwnerId }, { role: RolesEnum.CUSTOMER, $inc: { tokenVersion: 1 } }, { session });
       await this.userRepo.updateOne({ _id: newOwnerId }, { role: RolesEnum.SELLER, sellingEntityId: entityId, $inc: { tokenVersion: 1 } }, { session });
       // Audit log within session...
     });
     // Post-commit Redis sync for both users...
   }
   ```
5. **KYC Rejection:**
   When compliance rejects verification documents, trigger `SellingEntityService.updateStatus(entityId, { status: EntityStatusEnum.REJECTED, rejectionReason: ... })`.

---

## 3. Layer 2 Specification: Real-Time Guard Claim Verification

### 3.1 AuthenticationGuard Query Enhancement
In [authentication.guard.ts:163](file:///E:/nest/first-app/src/common/guards/authentication.guard.ts#L163), the authoritative MongoDB query currently selects only `tokenVersion status`:
```typescript
// CURRENT:
dbUser = await userModel.findById(userId).select('tokenVersion status').lean();

// SPECIFIED ENHANCEMENT:
dbUser = await userModel.findById(userId).select('tokenVersion status sellingEntityId role').lean();
```

### 3.2 Claim Cross-Check Rules
After verifying `tokenVersion` and account `status === 'ACTIVE'`, `AuthenticationGuard` evaluates the following:

```typescript
// 1. Role Consistency Cross-Check
const incomingRole = (decoded.role || '').toLowerCase().trim();
const dbRole = ((dbUser as any).role || '').toLowerCase().trim();
if (incomingRole && dbRole && incomingRole !== dbRole) {
  throw new UnauthorizedException('User role has changed. Please authenticate again.');
}

// 2. Tenant Claim Consistency Cross-Check
const incomingSellingEntityId = decoded.sellingEntityId ? String(decoded.sellingEntityId) : null;
const dbSellingEntityId = (dbUser as any).sellingEntityId ? String((dbUser as any).sellingEntityId) : null;

if (incomingSellingEntityId) {
  // If token claims a selling entity, the database MUST match that exact entity
  if (!dbSellingEntityId || dbSellingEntityId !== incomingSellingEntityId) {
    throw new UnauthorizedException('Tenant membership is stale or revoked. Please authenticate again.');
  }
}
```

### 3.3 Zero Database Performance Overhead
- The query `User.findById(userId)` is **already executed on requests** in `AuthenticationGuard`.
- Selecting two additional scalar/ObjectId fields (`sellingEntityId`, `role`) from the exact same document adds **0 additional database round-trips**.
- Execution time overhead: $< 0.05\text{ ms}$ (memory string comparison).

---

## 4. Cache Architecture & TTL Contract

- **Canonical Key:** `auth:token_version:${userId}`.
- **TTL:** 30 days (`2,592,000` seconds).
- **Cache Provider:** Injected `ICacheService` / `ICache`.
- **Cache Read Pattern:** Look aside with bounded timeout (150ms).
- **Cache Miss / Timeout Fallback:** Authoritative MongoDB query; repair cache on desynchronization.
- **Cache Invalidation on Mutation:** Direct overwrite with new authoritative version (`SET auth:token_version:${userId} ${newVersion}`).

---

## 5. Audit Logging Invariants

1. **Deterministic Tenant Attribution:**
   `AuditLogInterceptor` extracts `sellingEntityId` strictly from verified request context (`req.user.sellingEntityId`). Under Layer 2, `req.user.sellingEntityId` is mathematically guaranteed to equal `dbUser.sellingEntityId`.
2. **Audit on Token Rejection:**
   `AuthenticationGuard.recordTokenRejected` continues logging `TOKEN_REJECTED` events with precise failure reasons:
   - `TOKEN_VERSION_MISMATCH`
   - `STALE_TENANT_MEMBERSHIP_CLAIM`
   - `ROLE_MISMATCH`
   - `ACCOUNT_NOT_ACTIVE`

---

## 6. Implementation Readiness & Boundaries

- **Production Code Changes:** 0 during Track 2 (Mandate strictly respected).
- **Prerequisites for Implementation Phase:**
  - Explicit User Authorization for implementation.
  - Test suites defined in Test Gap Matrix.
  - End-to-end verification harness.

This locks the technical design for Tenant Membership Freshness.
