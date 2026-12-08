# CUSTOMER GROUP 3D-6 — TRACK 3
# ADVERSARIAL REPLICA SET TEST MATRIX

**Project:** Multi-Vendor E-Commerce Marketplace  
**Backend:** `first-app` — NestJS 11 / Node.js 24 / MongoDB 9 / Mongoose 9 / Redis 7  
**Baseline Git Checkpoint:** `7697a83c762d5635d55bd5e86c1920057f6f6f56`  
**Execution Mode:** STRICT READ-ONLY — DESIGN CORRECTION ONLY

---

## 1. ADVERSARIAL TEST SPECIFICATION MATRIX

All tests run against an isolated 3-node `MongoMemoryReplSet` (WiredTiger, loopback-only) after `await auditLogModel.init()` confirms index readiness.

| Test ID | Scenario | Setup & Barrier | Expected Transaction & App Outcome | Committed Count | HMAC & Tenant Verification |
| :--- | :--- | :--- | :--- | :---: | :--- |
| **AT-01** | 2 concurrent identical requests | 2 sessions, `ConcurrencyBarrier(2)` | 1 commits; 1 hits `E11000`, aborts, recovers same record | **1** | `VALID`; `sellingEntityId` matches |
| **AT-02** | 2 concurrent different payloads | 2 sessions, `total: 100` vs `999`, `Barrier(2)` | 1 commits; loser aborts, post-abort read throws `409 Conflict` | **1** | `VALID`; winning payload preserved |
| **AT-03** | 2 tenants sharing same key | `SE_A` & `SE_B`, same `idempotencyKey`, `Barrier(2)` | Both commit (`TENANT:SE_A:AUDIT` vs `TENANT:SE_B:AUDIT`) | **2** | Both `VALID`; isolated `sellingEntityId` |
| **AT-04** | 2 actors sharing same key | `Actor_1` & `Actor_2` in `SE_A`, `Barrier(2)` | Per pending business decision: `409 Conflict` or `2` records | **1** (or 2) | `VALID`; actor attribution preserved |
| **AT-05** | 10 simultaneous requests | 10 sessions, same key/payload, `Barrier(10)` | 1 commits; 9 recover identical `_id` post-abort | **1** | `VALID`; all 10 return same HMAC |
| **AT-06** | 50 simultaneous requests | 50 sessions, same key/payload, `Barrier(50)` | 1 commits; 49 recover identical `_id` post-abort | **1** | `VALID`; all 50 return same HMAC |
| **AT-07** | `E11000` followed by recovery | Force `E11000` in tx, then post-abort read | Poisoned session aborted; fresh read returns winner | **1** | `VALID`; no session-aborted error |
| **AT-08** | Tx abort followed by fresh read | Abort tx after insert, then fresh `getOne` | Aborted write rolled back; fresh read returns `null` | **0** | N/A |
| **AT-09** | `UnknownTransactionCommitResult` | Mock/inject `UnknownTransactionCommitResult` on commit | `runSafeTransaction` retries `commitTransaction()` only | **1** | `VALID`; no duplicate insert |
| **AT-10** | `TransientTransactionError` | Inject `TransientTransactionError` on attempt 1 | `runSafeTransaction` aborts & retries `work(session)` | **1** | `VALID`; deterministic HMAC |
| **AT-11** | Process failure before commit | Kill/abort session before `commitTransaction()` | MongoDB auto-aborts; retry inserts cleanly | **1** | `VALID` |
| **AT-12** | Process failure after commit, before response | Commit succeeds, simulate socket drop, client retries | Preflight `getOne` finds committed record & returns it | **1** | `VALID` |
