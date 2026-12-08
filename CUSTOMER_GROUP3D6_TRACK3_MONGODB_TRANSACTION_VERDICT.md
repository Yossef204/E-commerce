# CUSTOMER GROUP 3D-6 — TRACK 3
# MONGODB TRANSACTION & REPLICA SET CONCURRENCY VERDICT

**Project:** Multi-Vendor E-Commerce Marketplace  
**Backend:** `first-app` — NestJS 11 / Node.js 24 / MongoDB 9 / Mongoose 9 / Redis 7  
**Baseline Git Checkpoint:** `7697a83c762d5635d55bd5e86c1920057f6f6f56`  
**Execution Mode:** STRICT READ-ONLY AUDIT  
**Specialist Assignments:** Agent 1 (MongoDB Transaction Specialist) & Agent 3 (Mongoose 9 Specialist)  
**Verdict:** **`TRANSACTION ISOLATION SOUND; IN-SESSION E11000 RECOVERY DEFECTIVE`**

---

## 1. INVESTIGATION SCOPE

Agents 1 and 3 conducted an in-depth investigation into MongoDB 9 / WiredTiger multi-document transaction semantics, snapshot isolation, session lifecycle in Mongoose 9, error label propagation, and write conflict behavior under high-concurrency race conditions.

---

## 2. REPLICA SET TRANSACTION & SNAPSHOT ISOLATION SEMANTICS

In MongoDB WiredTiger Replica Sets, multi-document transactions operate under **Snapshot Isolation**:

1. **Snapshot Read Timestamp:**
   When a transaction performs its first read or write operation, MongoDB establishes a logical read timestamp ($T_{read}$) pinned to the cluster time.
   * All subsequent reads within that transaction view data strictly as of $T_{read}$.
   * Writes committed by other concurrent transactions *after* $T_{read}$ are completely invisible to the in-flight transaction.
2. **Write Concurrency & Lock Wait:**
   When two concurrent transactions attempt to insert an identical key into a unique index:
   * Transaction 1 inserts an uncommitted index key and document.
   * Transaction 2 attempts to insert the same index key. WiredTiger halts Transaction 2 in a lock-wait state pending the outcome of Transaction 1.
3. **Commit vs. Abort Resolution:**
   * If Transaction 1 aborts: Transaction 2 proceeds and successfully claims the index slot.
   * If Transaction 1 commits: Transaction 2 detects an immutable unique index conflict and immediately fails with `MongoServerError: E11000 duplicate key error`.

---

## 3. THE ERROR LABEL & TRANSACTION POISONING MECHANICS

A critical distinction exists between transient transaction errors and duplicate key errors:

```
┌──────────────────────────────────────────────────────────────────────────────────┐
│                      MONGODB ERROR CLASSIFICATION IN TRANSACTIONS                │
├─────────────────────────────┬────────────────────────────┬───────────────────────┤
│ Error Condition             │ Driver Error Label         │ Server Action         │
├─────────────────────────────┼────────────────────────────┼───────────────────────┤
│ Write Conflict (non-unique) │ TransientTransactionError  │ Transaction retriable │
│ Network / Primary Failover  │ TransientTransactionError  │ Transaction retriable │
│ Commit Network Timeout      │ UnknownTransactionCommit   │ Commit retriable      │
│ Unique Index Collision      │ NONE (Not Transient)       │ TRANSACTION ABORTED   │
└─────────────────────────────┴────────────────────────────┴───────────────────────┘
```

### The Transaction Poisoning Invariant
When a write operation inside a MongoDB ClientSession encounters an `E11000 duplicate key error`:
1. The MongoDB server marks that transaction as **aborted / poisoned**.
2. **No further operations are permitted on that session.**
3. Any subsequent read or write command issued on the poisoned session (such as `find`, `findOne`, `create`, or `commitTransaction`) immediately fails with:
   `MongoServerError: Transaction <N> has been aborted.`
4. The transaction cannot commit. The only valid driver action is `session.abortTransaction()` followed by `session.endSession()`.

---

## 4. ANALYSIS OF `AuditService.logAction` ERROR HANDLING

Lines 376–425 of [audit.service.ts](file:///E:/nest/first-app/src/modules/audit/audit.service.ts#L376-L425) contain the following catch block:

```typescript
    try {
      if (options?.session) {
        return await this.auditLogRepo.create(docToCreate as any, {
          session: options.session,
        });
      }
      return await this.auditLogRepo.create(docToCreate as any);
    } catch (err: any) {
      // Handle MongoDB duplicate key error (code 11000) for idempotency in race condition
      if (err?.code === 11000 && dto.idempotencyKey) {
        this.logger.warn(
          `Duplicate audit log detected on write for idempotencyKey: ${dto.idempotencyKey}`,
        );

        const existing = options?.session
          ? await this.auditLogRepo.getOne(
              {
                idempotencyNamespace,
                idempotencyKey: dto.idempotencyKey,
                action: dto.action,
                targetEntity: dto.targetEntity,
                targetId: String(dto.targetId || 'N/A'),
              },
              undefined,
              { session: options.session }, // <--- FATAL DEFECT
            )
          : await this.auditLogRepo.getOne({ ... });
```

### The Three Fatal Defects in In-Session Recovery:
1. **Defect 1: Session Is Aborted by Server:**
   Passing `{ session: options.session }` causes Mongoose to dispatch `findOne` with the poisoned session ID. MongoDB server rejects the command with `Transaction has been aborted`.
2. **Defect 2: Snapshot Isolation Visibility Barrier:**
   Even if the server allowed read commands on a poisoned session, the session's snapshot read timestamp ($T_{read}$) was established before Transaction 1 committed. Transaction 1's committed document is **invisible** in Transaction 2's snapshot. `getOne` returns `null`.
3. **Defect 3: Unhandled Error Propagation:**
   Because `existing` is `null` (or throws), line 424 executes:
   `throw err;`
   The raw `E11000` is propagated out of `work(session)` into `runSafeTransaction`. Because `E11000` lacks the `TransientTransactionError` label, `runSafeTransaction` aborts the transaction and throws `E11000` to the calling controller.

---

## 5. ANALYSIS OF `runSafeTransaction` IMPLEMENTATION

The transaction runner in [transaction.util.ts](file:///E:/nest/first-app/src/common/utils/transaction.util.ts#L337-L462) was evaluated:

1. **Topology Classification:**
   Correctly identifies Replica Set, Sharded, and LoadBalanced deployments (`classifyMongoTopology`). Prevents production standalone downgrades (fails closed).
2. **Transient Error Retries:**
   Correctly captures `commitErr.hasErrorLabel('UnknownTransactionCommitResult')` and retries commit up to 3 times without re-running work.
3. **Transaction Retries:**
   Correctly captures `err.hasErrorLabel('TransientTransactionError')` and retries with backoff up to 3 times.
4. **Clean Abort Handling:**
   Catches errors, checks `session.inTransaction()`, and calls `await session.abortTransaction()` while preserving the original error.
5. **Session Cleanup:**
   Guarantees `session.endSession()` in a `finally` block.

**Finding:** `runSafeTransaction` is fully compliant with the MongoDB Driver Transaction Specification. The defect lies strictly within `AuditService.logAction`'s assumption that an aborted session can execute a recovery read.

---

## 6. FORMAL SPECIALIST VERDICT

The MongoDB Transaction Specialist (Agent 1) and Mongoose 9 Specialist (Agent 3) formally conclude:

1. MongoDB Replica Set transactions provide absolute write atomicity and prevent duplicate records at the storage engine level.
2. In-session recovery on `E11000` within `AuditService.logAction` **cannot work** under genuine Replica Set transactions due to transaction poisoning and snapshot isolation.
3. Recovery from `E11000` must be architected **outside** the failed transaction session.

**Verdict:** **`TRANSACTION ISOLATION SOUND; IN-SESSION E11000 RECOVERY DEFECTIVE`**
