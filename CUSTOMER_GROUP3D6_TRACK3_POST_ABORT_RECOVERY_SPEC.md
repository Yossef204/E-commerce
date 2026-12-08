# CUSTOMER GROUP 3D-6 — TRACK 3
# E11000 POST-ABORT RECOVERY SPECIFICATION

**Project:** Multi-Vendor E-Commerce Marketplace  
**Backend:** `first-app` — NestJS 11 / Node.js 24 / MongoDB 9 / Mongoose 9 / Redis 7  
**Baseline Git Checkpoint:** `7697a83c762d5635d55bd5e86c1920057f6f6f56`  
**Execution Mode:** STRICT READ-ONLY — DESIGN CORRECTION ONLY

---

## 1. OWNERSHIP BOUNDARIES

1. **Who receives `E11000`?** `AuditLogRepo.create(...)` receives `MongoServerError` (`code: 11000`) from WiredTiger and propagates it to `AuditService.logAction`.
2. **Who aborts the transaction?** `runSafeTransaction` (in `transaction.util.ts`) owns the `ClientSession` lifecycle and calls `await session.abortTransaction()` in its `catch` block.
3. **When is the session no longer used?** Immediately upon `E11000` inside a transaction. `AuditService.logAction` must **never** issue `getOne(..., { session: options.session })` after `E11000`.
4. **When can recovery begin?** Only *after* `runSafeTransaction` has aborted the losing transaction and ended/released the poisoned session.
5. **How is the winning record read?** Via a fresh, non-transactional `auditLogRepo.getOne(identity)` call (no `session` option), reading at current cluster time.
6. **How is the full identity verified?** Exact match on `{ idempotencyNamespace, idempotencyKey, action, targetEntity, targetId }`.
7. **How is the request fingerprint compared?** `computePayloadHash(existing.newState || existing.previousState)` vs `computePayloadHash(incomingSanitizedNewState || incomingSanitizedPreviousState)`.
8. **How are outcomes handled?**
   - **Same actor + same payload hash:** Return `existing` record.
   - **Different actor or different payload hash:** Throw `ConflictException` (409 Conflict).

---

## 2. ERROR CLASSIFICATION & DISTINCTION

| Error / Condition | MongoDB Driver Behavior | Correct Application Action |
| :--- | :--- | :--- |
| **`E11000`** | Write error; poisons active transaction. | Abort transaction; perform **post-abort** read outside session. |
| **`TransientTransactionError`** | Transient lock/network error; labeled by driver. | `runSafeTransaction` aborts and retries `work(session)` (max 3). |
| **`UnknownTransactionCommitResult`** | Commit outcome unknown; labeled by driver. | `runSafeTransaction` retries `commitTransaction()` only (max 3). Never re-run `work()`. |
| **`WriteConflict`** | WiredTiger document-level conflict (`TransientTransactionError`). | Handled by `runSafeTransaction` retry loop. |
| **Network Failure** | Socket drop during `work()` or `commit()`. | Labeled `TransientTransactionError` or `UnknownTransactionCommitResult`; handled by `runSafeTransaction`. |
| **Process Termination** | OS kills Node.js process. | Uncommitted tx auto-aborts on MongoDB; committed tx is durable and recovered on client retry. |
