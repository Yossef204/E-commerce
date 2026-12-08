# CUSTOMER GROUP 3D-6 — TRACK 3
# BATCH 1C-R — IMPLEMENTATION REPORT

**Project:** Multi-Vendor E-Commerce Marketplace  
**Backend:** `first-app` — NestJS 11 / TypeScript / MongoDB 9 / Mongoose 9 / Redis 7  
**Baseline Git Checkpoint:** `7697a83c762d5635d55bd5e86c1920057f6f6f56`  
**Execution Mode:** AUTHORIZED NARROW REMEDIATION + TESTS  
**Final Verdict:** **`BATCH_1CR_COMPLETE_WITH_DOCUMENTED_LIMITATIONS`**

---

## 1. VERIFICATION RESULTS (NODE v26.13.0)

- **Batch 1C-R Replica Set Durability (`batch1cr-order-durability.e2e-spec.ts`):** **2 passed, 0 failed, 2 total** (`exit code 0`, `28.001 s`) on a 3-node `MongoMemoryReplSet` (WiredTiger).
  - Verified atomic commit of `MainOrder` + `CROSS_TENANT` V2 `AuditLog` (`identityVersion: 2`, `VALID` HMAC) in the same Replica Set transaction.
  - Verified complete rollback of `MainOrder` when in-transaction `AuditService.logAction()` fails.
- **Previously Passed & Preserved Suites:**
  - `audit-phase-a-v2.spec.ts`: **11/11 passed** (`exit code 0`).
  - `audit-v2-replica-concurrency.e2e-spec.ts`: **7/7 passed** (`exit code 0`).
  - `npm.cmd run build`: **PASSED** (`exit code 0`).

---

## 2. KNOWN LIMITATIONS

- **Node.js Runtime:** Executed under Node.js `v26.13.0` with `NODE_OPTIONS="--experimental-vm-modules"` (Node.js 24 not installed on host).
- **Deferred V1 Writers:** `AuthService`, `PermissionsService`, and `VerificationDocumentService` remain on `AuditService.logAction` V1 compatibility mode (with `AuditLogRepo.create` capability protection active) and are documented in the final writer inventory.
