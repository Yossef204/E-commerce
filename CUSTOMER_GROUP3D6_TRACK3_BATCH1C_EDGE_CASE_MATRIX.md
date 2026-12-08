# CUSTOMER GROUP 3D-6 — TRACK 3
# BATCH 1C — EDGE CASE MATRIX

**Baseline Git Checkpoint:** `7697a83c762d5635d55bd5e86c1920057f6f6f56`

| Category | Edge Case | Verified Behavior |
| :--- | :--- | :--- |
| **SellingEntity** | `updateStatus()` direct write bypass | Eliminated; routes through `AuditService.logAction(..., { session })` |
| **SellingEntity** | Audit failure in transaction | Propagates to `runSafeTransaction`, rolling back status mutation |
| **OrderService** | 1 seller vs >=2 sellers | `SELLING_ENTITY` (1) vs `CROSS_TENANT` (>=2, sorted deduplicated hex) |
| **OrderService** | 0 or invalid seller IDs | Throws `InternalServerErrorException`; never falls back to `GLOBAL` |
| **Central V2** | Caller-supplied `idempotencyNamespace` | Rejected with `BadRequestException` |
| **Repository** | Direct `AuditLogRepo.create` without capability | Rejected with `ForbiddenException` |
| **Replica Set** | Concurrent `E11000` & `UnknownTransactionCommitResult` | 7/7 Replica Set concurrency tests pass |
