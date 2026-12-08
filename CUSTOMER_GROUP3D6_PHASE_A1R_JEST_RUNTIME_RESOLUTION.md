# CUSTOMER GROUP 3D-6 — TRACK 3
# PHASE A.1-R — JEST ESM RUNTIME COMPATIBILITY RESOLUTION

**Project:** Multi-Vendor E-Commerce Marketplace  
**Backend:** `first-app` — NestJS 11 / TypeScript / MongoDB / Mongoose / Redis  
**Baseline Git Checkpoint:** `7697a83c762d5635d55bd5e86c1920057f6f6f56`  
**Execution Mode:** STRICT READ-ONLY DIAGNOSIS AND TEST EXECUTION  
**Final Verdict:** **`PHASE_A1R_RUNTIME_RESOLVED_TESTS_FAIL`**

---

## 1. RUNTIME & CONFIGURATION EVIDENCE

- **Node.js Version:** `v26.13.0`, **npm Version:** `11.20.0`.
- **Jest Configuration (`first-app/package.json`):** `ts-jest` (`^29.2.5`) with `{ useESM: true }` and `transformIgnorePatterns` whitelisting `@nestjs/event-emitter` (`^12.0.1`).
- **`tsconfig.json`:** `"module": "commonjs"`, `"moduleResolution": "node"`.
- **Root Cause Confirmed:** Running Jest without `NODE_OPTIONS="--experimental-vm-modules"` while `ts-jest` has `useESM: true` caused `@nestjs/event-emitter/dist/eventemitter2.js` (`import eventemitter2 from 'eventemitter2'`) to resolve `eventemitter2` as `undefined`.

---

## 2. INVOCATION & TEST RESULTS

- **Command:**
  ```powershell
  $env:NODE_OPTIONS="--experimental-vm-modules"
  npx.cmd jest src/modules/audit/tests/audit-phase-a-v2.spec.ts --runInBand --no-coverage
  ```
- **Exit Code:** `1`
- **Module Loading:** **SUCCEEDED** (ESM runtime resolved).
- **Test Counts:** **11 total — 10 passed, 1 failed** (44.261 s).
- **Failure Detail:**
  - `4. E11000 Post-Abort Recovery Contract › throws AuditIdempotencyCollisionError without querying aborted session`
  - `expect(jest.fn()).not.toHaveBeenCalled()` received `1` call: `AuditService.logAction` invokes `auditLogRepo.getOne` once during **pre-flight** deduplication (before `create()`), and `0` times after `E11000`. The test asserted `0` total calls instead of `1` pre-flight call.
- **Replica Set Concurrency Tests:** Not executed (halted because the focused test exited `1`).

---

## 3. PRESERVATION INVENTORY

- **Git HEAD:** `7697a83c762d5635d55bd5e86c1920057f6f6f56` (unchanged).
- **Zero Modifications:** No source, test, config, dependency, lockfile, Git, or database mutations occurred.
