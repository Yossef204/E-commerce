# CUSTOMER GROUP 3D-6 — TRACK 2: CONCURRENCY REPORT
## Concurrency Invariants, Optimistic Locking & Fan-Out Transactional Analysis

**Phase:** Phase 5 — Customer Group 3D-6  
**Track:** Track 2 — Tenant Membership Freshness  
**Status:** VERIFIED & HARDENED  
**Baseline Git Checkpoint:** `7697a83c762d5635d55bd5e86c1920057f6f6f56`

---

## 1. Executive Summary

This report analyzes the concurrency model and transactional guarantees implemented in Track 2 to prevent race conditions during tenant membership changes, entity suspensions, user registrations, and token refreshments.

In multi-tenant distributed architectures, stale access tokens frequently arise when authorization mutations (such as revoking a seller or suspending a merchant) execute asynchronously or without atomic synchronization. Track 2 eliminates these vulnerabilities through rigorous database-level locking and atomic batch mutations.

---

## 2. Concurrency Architecture & Guarantees

### 2.1. Optimistic Locking on Entity Status Updates

In `SellingEntityService.updateStatus`, concurrent modifications are intercepted using MongoDB filter preconditions:

```typescript
const updatedEntity = await this.sellingEntityRepo.updateOne(
  { _id: entityId, status: currentEntity.status },
  updateData,
  { session },
);
if (!updatedEntity) {
  throw new ConflictException(
    'Failed to update entity status due to concurrent modification',
  );
}
```

- **Mechanism:** The update query asserts that the entity's status matches the snapshot observed at the beginning of the transaction.
- **Guarantee:** If another worker thread or administrator concurrently modifies the entity status, the update matches 0 documents and returns `null`, causing the transaction to abort and throw a `409 ConflictException`.
- **Verified by:** `TC-T2-18` in [tenant-fanout-concurrency.spec.ts](file:///E:/nest/first-app/src/modules/selling-entity/tests/tenant-fanout-concurrency.spec.ts).

---

### 2.2. Atomic Fan-Out Token Invalidation

When an entity is suspended, frozen, or rejected, all associated members (owner + staff) must be invalidated atomically:

1. **Member Gathering & Deduplication:**
   ```typescript
   const associatedUsers = await this.userRepo.getAll(
     { sellingEntityId: entityId },
     undefined,
     { session },
   );
   const associatedUserIds = Array.from(
     new Set([
       currentEntity.primaryOwnerId?.toString(),
       ...associatedUsers.map((u: any) => u._id.toString()),
     ]),
   ).filter(Boolean).map((id) => new Types.ObjectId(id));
   ```
   - Deduplicates the primary owner to ensure no user receives multiple increments.

2. **Atomic Batch Increment:**
   ```typescript
   await this.userRepo.updateMany(
     { _id: { $in: associatedUserIds } },
     { $inc: { tokenVersion: 1 } },
     options,
   );
   ```
   - Executes inside the active `ClientSession` transaction.
   - Guaranteed atomic under WiredTiger multi-document transactions.

3. **Post-Commit Accelerator Cache Synchronization:**
   ```typescript
   for (const memberId of associatedUserIds) {
     await this.syncUserTokenVersionPostCommit(memberId);
   }
   await this.cacheService.del(`entity:status:${entityId.toString()}`);
   ```
   - Executes strictly after the MongoDB transaction commits successfully.
   - If Redis is unavailable or times out, MongoDB remains the authoritative ground truth.

---

### 2.3. Refresh Token vs Mutation Race Defense

A classic race condition occurs when a user requests a token refresh at the exact instant an administrator suspends their company:

```mermaid
sequenceDiagram
    autonumber
    actor Admin
    actor Seller
    participant Server as NestJS API
    participant Mongo as MongoDB (ReplicaSet)
    participant Redis as Redis Cache

    Seller->>Server: POST /auth/refresh (RefreshToken)
    Admin->>Server: PATCH /entities/:id/status (SUSPENDED)
    Server->>Mongo: Transaction Start: updateStatus
    Server->>Mongo: updateMany users tokenVersion + 1
    Server->>Mongo: Transaction Commit
    Server->>Redis: Invalidate user:token_version
    Note over Server,Mongo: Even if refresh token was in-flight:
    Server->>Mongo: findById(user).select('tokenVersion status')
    Server-->>Seller: 401 Unauthorized / Forbidden (Account Suspended)
```

- **Invariant:** In `AuthenticationGuard.canActivate`, the check does not rely solely on the token claims; it authoritatively fetches `dbUser.tokenVersion` from MongoDB.
- **Guarantee:** Any token issued prior to the commit timestamp possesses a `tokenVersion` that is strictly less than `dbUser.tokenVersion`, causing immediate rejection.

---

## 3. Concurrency Test Results

| Invariant | Test ID | Description | Result |
| :--- | :--- | :--- | :---: |
| **Optimistic Lock Abort** | TC-T2-18 | Concurrent status change triggers 409 Conflict | **PASS** |
| **Owner Deduplication** | TC-T2-15 | Primary owner in member list updated exactly once | **PASS** |
| **Idempotent No-op** | TC-T2-24 | Target status identical to current status produces 0 writes | **PASS** |
| **Registration Invalidation** | TC-T2-25 | Owner tokenVersion atomically incremented on creation | **PASS** |
| **Real-Time Revocation** | TC-E2E-TF-02 | In-flight tokens rejected on very next HTTP request | **PASS** |

---

## 4. Conclusion

The concurrency controls implemented in Track 2 provide strict transactional consistency, eliminate race conditions, and guarantee real-time revocation across all tenant members.
