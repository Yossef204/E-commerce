# CUSTOMER GROUP 3D-6 — TRACK 3
# PHASE A.1-R2 — E11000 ASSERTION CONTRACT VERIFICATION

**Project:** Multi-Vendor E-Commerce Marketplace  
**Backend:** `first-app` — NestJS 11 / TypeScript / MongoDB / Mongoose / Redis  
**Baseline Git Checkpoint:** `7697a83c762d5635d55bd5e86c1920057f6f6f56`  
**Execution Mode:** READ-ONLY ANALYSIS FIRST, THEN TEST-ONLY FIX  
**Final Verdict:** **`PHASE_A1R2_CONCURRENCY_VERIFICATION_INCOMPLETE`**

---

## 1. STAGE 1 — CONTRACT VERIFICATION

1. **Pre-Flight `getOne()`:** `AuditService.logAction` invokes `auditLogRepo.getOne()` once **before** `create()` for pre-flight deduplication.
2. **Post-`E11000` Behavior:** When `create()` throws `E11000` inside an active `options.session`, `AuditService.logAction` immediately throws `AuditIdempotencyCollisionError` without issuing any `getOne()` query through the aborted session.
3. **Conclusion:** The original assertion `expect(mockRepo.getOne).not.toHaveBeenCalled()` in `audit-phase-a-v2.spec.ts` was incorrect because it failed to distinguish the 1 pre-flight `getOne()` call from 0 post-`E11000` recovery calls.

---

## 2. STAGE 2 & 3 — TEST-ONLY CORRECTION & FOCUSED TEST EXECUTION

- **Modified File (Test-Only):** `first-app/src/modules/audit/tests/audit-phase-a-v2.spec.ts` (asserts `expect(mockRepo.getOne).toHaveBeenCalledTimes(1)` and `expect(mockRepo.create).toHaveBeenCalledTimes(1)`). Zero production files were modified.
- **Command:**
  ```powershell
  $env:NODE_OPTIONS="--experimental-vm-modules"
  npx.cmd jest src/modules/audit/tests/audit-phase-a-v2.spec.ts --runInBand --no-coverage
  ```
- **Exit Code:** `0`
- **Test Counts:** **11 passed, 0 failed, 11 total** (`12.942 s`).

---

## 3. STAGE 4 — REPLICA SET CONCURRENCY SUITE

- No dedicated Track 3 V2 Replica Set concurrency test file currently exists in `first-app/test/` (only `audit-http-e2e.spec.ts` and `audit-logging.e2e-spec.ts` exist, which do not exercise concurrent `E11000` V2 idempotency races).
- Therefore, real Replica Set concurrency verification remains **incomplete** until a dedicated Replica Set concurrency test is authorized and executed.

---

## 4. PRESERVATION & FINAL VERDICT

- **Git HEAD:** `7697a83c762d5635d55bd5e86c1920057f6f6f56` (unchanged).
- **Phase B / Phase C:** Not started.
- **Final Verdict:** **`PHASE_A1R2_CONCURRENCY_VERIFICATION_INCOMPLETE`** (All 11 focused unit tests pass; dedicated Replica Set concurrency test execution pending).
