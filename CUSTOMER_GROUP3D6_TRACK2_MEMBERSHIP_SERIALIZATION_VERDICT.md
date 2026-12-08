# CUSTOMER GROUP 3D-6 — TRACK 2: MEMBERSHIP SERIALIZATION VERDICT
## MongoDB Concurrency Specialist Investigation on Fan-Out & Transactional Serialization

**Phase:** Phase 5 — Customer Group 3D-6  
**Track:** Track 2 — Tenant Membership Freshness  
**Specialist Assignment:** Agent 1 — MongoDB Concurrency Specialist  
**Serialization Verdict:** **`NOT PROVEN CLOSED (Documented Architectural Limitation)`**  
**Baseline Git Checkpoint:** `7697a83c762d5635d55bd5e86c1920057f6f6f56`

---

## 1. Investigation Mandate

This investigation directly inspects all actual membership mutation paths in the production source code and evaluates the concurrency model of `SellingEntityService.updateStatus` to answer a critical challenge:

> *Can concurrent membership attachment escape token invalidation during entity suspension, and does the system serialize both operations on a common document, revision, or lock?*

---

## 2. Source Code Inspection & Transaction Trace

In [selling-entity.service.ts](file:///E:/nest/first-app/src/modules/selling-entity/selling-entity.service.ts#L734-L906), the fan-out invalidation during `updateStatus` executes in two distinct phases:

### Phase 1: Pre-Transaction Member Enumeration (Lines 734–756)
```typescript
const associatedUserIds: Types.ObjectId[] = [];
if (entity.primaryOwnerId && Types.ObjectId.isValid(entity.primaryOwnerId.toString())) {
  associatedUserIds.push(new Types.ObjectId(entity.primaryOwnerId.toString()));
}
try {
  const users = await this.userRepo.getAll({
    sellingEntityId: entityId,
  } as any);
  for (const u of users) {
    if (u._id && Types.ObjectId.isValid(u._id.toString())) {
      const uId = new Types.ObjectId(u._id.toString());
      if (!associatedUserIds.some((id) => id.toString() === uId.toString())) {
        associatedUserIds.push(uId);
      }
    }
  }
} catch {
  // non-blocking
}
```
**Critical Observation:** This read query (`userRepo.getAll({ sellingEntityId: entityId })`) executes **OUTSIDE** the database transaction!

### Phase 2: Transactional Update & Token Invalidation (Lines 761–906)
Inside `executeTransactionWork(session)`:
```typescript
// 1. Optimistic status check
const updatedEntity = await this.sellingEntityRepo.updateOne(
  { _id: entityId, status: currentStatus },
  updatePayload,
  options,
);
if (!updatedEntity) {
  throw new ConflictException('The entity status was concurrently modified by another operator.');
}

// 2. Token Invalidation
if (shouldIncrementTokenVersion && associatedUserIds.length > 0) {
  await this.userRepo.updateMany(
    { _id: { $in: associatedUserIds } },
    { $inc: { tokenVersion: 1 } },
    options,
  );
}
```
**Critical Observation:** The batch invalidation targets `{ _id: { $in: associatedUserIds } }`. It does NOT execute `{ sellingEntityId: entityId }` inside the transaction.

---

## 3. Analysis of the 5 Required Concurrency Scenarios

### Scenario 1: Attachment Racing with Suspension
- **Theoretical Race Window:**
  1. Thread A (`updateStatus` suspension) reads `userRepo.getAll({ sellingEntityId: E1 })` outside the transaction. Members found: `[Owner, Member1]`.
  2. Thread B attaches `Member2` to `E1`.
  3. Thread A opens a transaction and increments `tokenVersion` for `[Owner, Member1]`.
  4. `Member2` was not in `associatedUserIds`, so `Member2`'s `tokenVersion` is not incremented.
- **Production Ground Truth:**
  - Exhaustive search of all modules, controllers, and services confirms that **no member attachment or invitation endpoint exists in production**.
  - Users are ONLY attached to an entity during initial registration (`registerCompany` and `registerIndependentSeller`).
  - However, because there is no common lock document or shared revision check, this race is theoretically open if member attachment is added in the future.
- **Verdict:** **NOT PROVEN CLOSED (Documented Limitation)**

### Scenario 2: Detachment Racing with Suspension
- **Production Ground Truth:**
  - There is NO endpoint in the production codebase that unlinks or detaches members from an existing selling entity.
  - If a member were unlinked concurrently, their ID would either be included in `associatedUserIds` (and their `tokenVersion` incremented, safely revoking their token) or omitted (in which case [authentication.guard.ts](file:///E:/nest/first-app/src/common/guards/authentication.guard.ts#L268) rejects their stale token because `dbUser.sellingEntityId` is null).
- **Verdict:** **SAFE BY ZERO-TRUST GUARD ENFORCEMENT**

### Scenario 3: Registration Racing with Suspension
- **Execution Path:**
  - `registerCompany` and `registerIndependentSeller` create a NEW entity in `PENDING_APPROVAL` status.
  - A suspension operates on an EXISTING entity. An entity cannot be suspended before its creation transaction commits.
  - Furthermore, `registerCompany` executes within `runSafeTransaction` and atomically increments the owner's `tokenVersion: +1` upon role assignment.
- **Verdict:** **PROVEN SAFE & ISOLATED**

### Scenario 4: Concurrent Status Transitions
- **Execution Path:**
  - Two operators attempt to change entity status simultaneously (e.g., Operator 1 sets `SUSPENDED`, Operator 2 sets `REJECTED`).
  - In `updateStatus`, the query is `{ _id: entityId, status: currentStatus }`.
  - The first transaction to acquire the WiredTiger document write-lock updates the status and commits.
  - The second transaction fails the filter condition, matches 0 documents, returns `null`, and immediately throws `ConflictException` (HTTP 409).
- **Verified by Test:** `TC-T2-18` in [tenant-fanout-concurrency.spec.ts](file:///E:/nest/first-app/src/modules/selling-entity/tests/tenant-fanout-concurrency.spec.ts).
- **Verdict:** **PROVEN CLOSED (Optimistic Locking Verified)**

### Scenario 5: Fan-out Enumeration Followed by Concurrent Membership Change
- **Analysis:**
  - Because `associatedUserIds` is evaluated prior to `runSafeTransaction`, any membership mutation occurring between line 743 and line 901 escapes the array.
  - The implementation **lacks a common serialization document, entity revision counter, or pessimistic lock**.
- **Mitigating Architecture:**
  - Even if a user escaped the array, [approved-entity.guard.ts](file:///E:/nest/first-app/src/common/guards/approved-entity.guard.ts#L214-L219) queries the `SellingEntity` status directly from MongoDB (`status: SUSPENDED`) and throws HTTP 403 Forbidden on the HTTP request pipeline.
- **Verdict:** **NOT PROVEN CLOSED at the tokenVersion level (Mitigated at ApprovedEntityGuard level)**

---

## 4. Formal Specialist Verdict

The MongoDB Concurrency Specialist formally concludes:

Because `SellingEntityService.updateStatus` enumerates `associatedUserIds` outside the transaction session and updates users via `{ _id: { $in: associatedUserIds } }` without a common serialization document or version lock:

**Verdict:** **`NOT PROVEN CLOSED`** (Classified as a Documented Architectural Limitation).
