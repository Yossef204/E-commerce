# CUSTOMER GROUP 3D-6 — TRACK 3
# BATCH 1C-R — DURABILITY & EDGE CASE MATRIX

**Baseline Git Checkpoint:** `7697a83c762d5635d55bd5e86c1920057f6f6f56`

| # | Edge Case | Verified Behavior |
| :---: | :--- | :--- |
| **1** | Business transaction commits | `MainOrder` and `CROSS_TENANT` V2 `AuditLog` commit atomically (`batch1cr-order-durability.e2e-spec.ts`) |
| **2** | Business transaction aborts / audit fails | `MainOrder` insert rolls back completely (`orderDoc === null`) |
| **3** | `E11000` in transaction | Throws `AuditIdempotencyCollisionError`; `runSafeTransaction` aborts; recovery reads outside session |
| **4** | `TransientTransactionError` | Retries `work(session)` up to `MAX_TRANSACTION_RETRIES` |
| **5** | `UnknownTransactionCommitResult` | Retries `commitTransaction()` only on same session |
| **6** | Repository bypass | `AuditLogRepo.create()` without `_auditCapability` throws `ForbiddenException` |
