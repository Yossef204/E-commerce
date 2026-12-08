# CUSTOMER GROUP 3D-6 — TRACK 3
# PHASE A.1-R3 — REAL MONGODB REPLICA SET CONCURRENCY REPORT

**Project:** Multi-Vendor E-Commerce Marketplace  
**Backend:** `first-app` — NestJS 11 / TypeScript / MongoDB / Mongoose / Redis  
**Baseline Git Checkpoint:** `7697a83c762d5635d55bd5e86c1920057f6f6f56`  
**Execution Mode:** TEST-ONLY IMPLEMENTATION AND EXECUTION  
**Final Verdict:** **`PHASE_A1R3_REPLICA_CONCURRENCY_PASS`**

---

## 1. TEST EXECUTION & FIXTURE DETAILS

- **Test File:** `first-app/test/audit-v2-replica-concurrency.e2e-spec.ts`
- **Replica Set Fixture:** 3-node `MongoMemoryReplSet` (`storageEngine: 'wiredTiger'`, loopback-only URI).
- **Index Readiness:** `await auditLogModel.init()` awaited before any test; both V1 and V2 unique partial indexes verified via `auditLogModel.collection.indexes()`.
- **Synchronization:** `ConcurrencyBarrier(2)` used to align concurrent transactions.
- **Command:**
  ```powershell
  $env:NODE_OPTIONS="--experimental-vm-modules"
  npx.cmd jest --config ./test/jest-e2e.json test/audit-v2-replica-concurrency.e2e-spec.ts --runInBand --no-coverage
  ```
- **Exit Code:** `0`
- **Test Counts:** **7 passed, 0 failed, 0 skipped, 7 total** (`31.584 s`).

---

## 2. TEST-TO-REQUIREMENT MATRIX

| Scenario | Requirement | Result | Evidence |
| :--- | :--- | :---: | :--- |
| **Index Check** | V1 & V2 unique partial indexes installed | **PASS** | `auditLogModel.collection.indexes()` verified both indexes |
| **A & F** | Same identity, actor, payload; `E11000` post-abort recovery | **PASS** | 1 committed record in `auditlogs`, both callers receive identical `_id` |
| **B** | Same tenant, same key, different actor -> `409 Conflict` | **PASS** | 1 fulfilled, 1 rejected with `ConflictException` |
| **C** | Same tenant, same key, different payload -> `409 Conflict` | **PASS** | 1 fulfilled, 1 rejected with `ConflictException` |
| **D** | Different tenants (`SE_A` vs `SE_B`), same key | **PASS** | Both commit (`count = 2`), zero cross-tenant collision |
| **E** | V1 & V2 coexistence without V1 index collision | **PASS** | V1 (`AUDIT_DEFAULT`) and V2 (`v2:SE:...:AUDIT`) both commit (`count = 2`) |
| **G** | `TransientTransactionError` vs `UnknownTransactionCommitResult` | **PASS** | Transient retries `work(session)` (2 calls); UnknownCommit retries `commitTransaction()` only (`workCalls = 1`, `commitCalls = 2`) |

---

## 3. PRESERVATION & FINAL VERDICT

- **Zero Production Changes:** No production source files, configs, dependencies, or Git state were modified.
- **Phase B / Phase C:** Not started.
- **Final Verdict:** **`PHASE_A1R3_REPLICA_CONCURRENCY_PASS`**
