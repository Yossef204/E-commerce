# CUSTOMER GROUP 3D-6 — TRACK 3
# ADVERSARIAL CONCURRENCY SCENARIO MATRIX (SC-01 TO SC-10)

**Project:** Multi-Vendor E-Commerce Marketplace  
**Backend:** `first-app` — NestJS 11 / Node.js 24 / MongoDB 9 / Mongoose 9 / Redis 7  
**Baseline Git Checkpoint:** `7697a83c762d5635d55bd5e86c1920057f6f6f56`  
**Execution Mode:** STRICT READ-ONLY AUDIT  
**Audit Status:** AUDIT COMPLETE — DESIGN LOCK PHASE

---

## 1. SCENARIO EVALUATION OVERVIEW

This matrix evaluates 10 rigorous adversarial concurrency scenarios (SC-01 through SC-10) to determine how the audit log idempotency subsystem behaves under genuine MongoDB Replica Set transaction mechanics, snapshot isolation, and race conditions.

---

## 2. ADVERSARIAL SCENARIO EVALUATION MATRIX

### SC-01: Same Identity, Two Concurrent Requests
- **Adversarial Setup:** Two independent HTTP sessions submit identical requests simultaneously with the same `idempotencyKey` (`KEY_1`), `action` (`CREATE`), `targetEntity` (`Order`), `targetId` (`ord_999`), and identical payload.
- **Execution Timeline:**
  * `T0`: Session A and Session B both initiate multi-document transactions via `runSafeTransaction`.
  * `T1`: Both sessions execute preflight lookup: `auditLogRepo.getOne(...)`.
  * `T2`: Under MongoDB snapshot isolation, neither transaction has committed; both preflight queries return `null`.
  * `T3`: Session A issues `auditLogRepo.create(...)` with Session A. The WiredTiger storage engine records the uncommitted index write.
  * `T4`: Session B issues `auditLogRepo.create(...)` with Session B. WiredTiger detects index contention and pauses Session B in a lock-wait state.
  * `T5`: Session A successfully commits the transaction. The index entry becomes globally visible.
  * `T6`: Session B unblocks; MongoDB detects duplicate key on the unique index `{ idempotencyNamespace, idempotencyKey, action, targetEntity, targetId }`. MongoDB server marks Session B's transaction as **aborted** and returns error `E11000`.
  * `T7`: Session B catches `err.code === 11000` at line 377 of [audit.service.ts](file:///E:/nest/first-app/src/modules/audit/audit.service.ts#L377).
  * `T8`: Session B attempts to read the winning document using:
    `await this.auditLogRepo.getOne(..., { session: options.session })`.
  * `T9`: **FAILURE:** Because Session B's transaction was aborted on the server by the write error, executing a query on `options.session` throws `MongoServerError: Transaction has been aborted` (or returns `null` under snapshot read timestamp).
  * `T10`: Session B executes `throw err;`, bubbling `E11000` out to `runSafeTransaction`. `runSafeTransaction` does not treat `E11000` as transient, so Session B terminates with an unhandled exception rather than returning the existing record.
- **Outcome:** **FAILED (Losing transaction aborts with unhandled error).**

---

### SC-02: Same Identity, Different Payload
- **Adversarial Setup:** Two concurrent requests use the same `idempotencyKey` (`KEY_2`), but Request 1 submits `{ total: 100 }` and Request 2 submits `{ total: 999 }`.
- **Execution Timeline:**
  * If Request 1 has already committed:
    - Request 2's preflight `getOne` finds the committed record.
    - Lines 323-330 compute `computePayloadHash` for both states.
    - The hashes mismatch (`existingHash !== incomingHash`).
    - Throws `ConflictException('Idempotency conflict: existing audit log with same key has conflicting payload.')`.
  * If Request 1 and Request 2 run simultaneously in parallel transactions:
    - Both pass preflight. Request 1 commits.
    - Request 2 encounters `E11000` write conflict.
    - Due to SC-01 failure, Request 2's recovery query fails, propagating `E11000` or `ConflictException`.
- **Outcome:** **PROVEN SAFE AGAINST SILENT REUSE** (Request 2 cannot overwrite or reuse Request 1's record).

---

### SC-03: Same Actor, Different Tenants
- **Adversarial Setup:** An administrative or multi-organization user (`Actor_1`) submits two requests with the same `idempotencyKey` (`KEY_3`), but one targets Tenant A (`sellingEntityId: SE_A`) and the other targets Tenant B (`sellingEntityId: SE_B`).
- **Execution Timeline:**
  * `idempotencyNamespace` is not explicitly passed by caller; [audit.service.ts](file:///E:/nest/first-app/src/modules/audit/audit.service.ts#L277) defaults both to `'AUDIT_DEFAULT'`.
  * Unique index fields: `{ idempotencyNamespace: 'AUDIT_DEFAULT', idempotencyKey: 'KEY_3', action: 'CREATE', targetEntity: 'Product', targetId: 'p_1' }`.
  * **CROSS-TENANT COLLISION:** The unique index does not include `sellingEntityId`. The two requests collide on the same index tuple despite belonging to different vendor tenants!
  * The second tenant's request is rejected, causing cross-tenant denial of service.
- **Outcome:** **FAILED (Cross-tenant collision vulnerability due to missing tenant in unique index/namespace).**

---

### SC-04: Different Actors, Same Tenant
- **Adversarial Setup:** User 1 and User 2 belong to the same merchant tenant (`sellingEntityId: SE_A`). Both submit requests with the same `idempotencyKey` (`KEY_4`).
- **Execution Timeline:**
  * Request 1 from User 1 commits.
  * Request 2 from User 2 arrives. Preflight finds existing record.
  * Lines 314-321:
    ```typescript
    const existingActorId = existing.actorId ? existing.actorId.toString() : null;
    const incomingActorId = actorObjectId ? actorObjectId.toString() : null;
    if (existingActorId !== incomingActorId) {
      throw new ConflictException(
        'Idempotency conflict: existing audit log with same key belongs to a different actor.',
      );
    }
    ```
  * User 2's request is rejected with `ConflictException` (409 Conflict).
- **Outcome:** **PROVEN STRICT ACTOR-ISOLATED** (Idempotency keys cannot be shared across different actors).

---

### SC-05: Transaction Retry Under Transient Failure
- **Adversarial Setup:** A transient network or lock conflict occurs inside `runSafeTransaction` (`TransientTransactionError`).
- **Execution Timeline:**
  * `runSafeTransaction` in [transaction.util.ts](file:///E:/nest/first-app/src/common/utils/transaction.util.ts#L433-L448) catches `TransientTransactionError`.
  * Bounded retry loop aborts the failed attempt and re-runs `work(session)` (up to 3 retries).
  * In the retried attempt:
    - Preflight runs again (finds `null` because previous attempt aborted cleanly).
    - `constructSignableEnvelope` creates a deterministic envelope.
    - `signEnvelope` generates a valid HMAC signature.
    - `auditLogRepo.create` inserts and commits cleanly.
  * Only one final committed document exists. Zero partial records remain from aborted attempts.
- **Outcome:** **PROVEN FULLY SAFE & DETERMINISTIC**.

---

### SC-06: Unknown Commit Result
- **Adversarial Setup:** MongoDB returns `UnknownTransactionCommitResult` on `session.commitTransaction()`.
- **Execution Timeline:**
  * [transaction.util.ts](file:///E:/nest/first-app/src/common/utils/transaction.util.ts#L391-L408) explicitly captures `commitErr.hasErrorLabel('UnknownTransactionCommitResult')`.
  * Retries `commitTransaction()` with exponential backoff up to 3 times without re-executing `work()`.
  * Does not re-insert the audit record. Exactly one record is committed.
- **Outcome:** **PROVEN FULLY SAFE**.

---

### SC-07: Process Failure / Crash Analysis
- **Adversarial Setup:** Process terminates abruptly at four distinct points:
  1. *Crash before insert:* Zero writes in database. Next client retry inserts cleanly.
  2. *Crash after insert but before commit:* Transaction in-flight. MongoDB Replica Set detects socket disconnect and automatically aborts the transaction. Zero partial writes committed. Next retry inserts cleanly.
  3. *Crash after commit but before response:* Transaction committed in MongoDB. Client experiences disconnect/timeout. Client retries with same `idempotencyKey`. Preflight `getOne` finds committed record, validates actor and payload hash, and returns existing record.
  4. *Crash after response serialization:* Equivalent to case 3; client retry recovers existing record.
- **Outcome:** **PROVEN DURABLE & RECOVERABLE**.

---

### SC-08: Duplicate-Key Recovery (Inside vs. Outside Aborted Transaction)
- **Adversarial Setup:** An operation encounters `E11000` write collision inside a transaction.
- **Execution Timeline:**
  * *Current Implementation:* Calls `this.auditLogRepo.getOne(..., { session: options.session })`.
  * *Architectural Reality:* The transaction is aborted by the MongoDB server upon write failure. Querying on the aborted session fails.
  * *Required Architecture:*
    1. Transaction must catch `E11000` and immediately abort cleanly.
    2. A fresh read must be executed **OUTSIDE** any transaction session (with a fresh snapshot).
    3. The committed winning document is retrieved.
    4. Actor ID and payload hash are verified.
    5. Existing record is returned or 409 Conflict is thrown.
- **Outcome:** **FAILED IN CURRENT CODE; RESOLVED IN DESIGN LOCK**.

---

### SC-09: Concurrent Same-Key Burst (10 to 50 Simultaneous Requests)
- **Adversarial Setup:** 50 simultaneous threads submit requests with the identical idempotency identity.
- **Execution Timeline:**
  * Exactly 1 request acquires the unique index lock and commits.
  * 49 requests encounter `E11000` duplicate key errors.
  * Under non-transactional execution: All 49 catch `E11000`, query without session, and return the winning record.
  * Under transactional execution on Replica Set: All 49 encounter session poisoning and abort with unhandled exceptions.
- **Outcome:** **PARTIALLY PROVEN (Safe for non-transactional; broken for concurrent transactions)**.

---

### SC-10: Index & Deployment Consistency
- **Adversarial Setup:** Verify that the compound unique index declared in `AuditLogSchema` is actually built in runtime test and production environments.
- **Execution Timeline:**
  * [audit-log.schema.ts](file:///E:/nest/first-app/src/models/audit-log/audit-log.schema.ts#L73-L85) defines the compound index:
    `{ idempotencyNamespace: 1, idempotencyKey: 1, action: 1, targetEntity: 1, targetId: 1 }` with `{ unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } } }`.
  * In Mongoose, schema indexes are built asynchronously via `autoIndex`.
  * In [isolated-test-harness.ts](file:///E:/nest/first-app/test/isolated-test-harness.ts#L180-L217), tests boot the application but do **not** await `auditLogModel.init()`.
  * Tests that execute immediate write operations risk racing against index construction.
- **Outcome:** **PARTIALLY PROVEN (Index declaration is valid; explicit `init()` awaiting is required in test harness)**.

---

## 3. SUMMARY OF SCENARIO VERDICTS

| Scenario ID | Scenario Name | Concurrency Guarantee | Recovery Status |
| :---: | :--- | :---: | :---: |
| **SC-01** | Same Identity, Two Concurrent Requests | 1 Winner Guaranteed | **Recovery Fails (Aborted Session Query)** |
| **SC-02** | Same Identity, Different Payload | Conflict Deterministically Prevented | **Safe (Payload Hash Verified)** |
| **SC-03** | Same Actor, Different Tenants | **Collision Possible** | **Vulnerable (Tenant Missing from Namespace)** |
| **SC-04** | Different Actors, Same Tenant | Strict Actor Isolation | **Safe (409 Conflict Enforced)** |
| **SC-05** | Transaction Retry | Deterministic & Atomic | **Safe (WAL Rollback & HMAC Resign)** |
| **SC-06** | Unknown Commit Result | Bounded Commit Retry | **Safe (No Duplicate Records)** |
| **SC-07** | Process Failure (4 Phases) | Complete Durability | **Safe (WiredTiger MVCC & WAL)** |
| **SC-08** | Duplicate-Key Recovery | Requires Clean Post-Abort Read | **Current Implementation Broken** |
| **SC-09** | Concurrent Same-Key Burst (10-50) | 1 Winner Guaranteed | **Non-Tx: Safe / Tx: Fails** |
| **SC-10** | Index & Deployment Consistency | Index Declared in Schema | **Async Race in Test Harness** |
