# PHASE 5 — CUSTOMER GROUP 3D-6 AUDIT LOG
# BATCH 1B SCOPE & PHASED REMEDIATION DESIGN LOCK
## Decoupled 4-Phase Architecture, Test Hardening & Policy Lock

- **Phase:** Phase 5 — Customer Group 3D-6 Audit Log
- **Sub-Phase:** Batch 1B Scope & Phased Remediation Design Lock
- **Execution Mode:** STRICT ARCHITECTURAL DESIGN LOCK — ZERO CODE MUTATIONS
- **Baseline Git Checkpoint:** `7697a83c762d5635d55bd5e86c1920057f6f6f56`
- **Target Deliverable:** Comprehensive Scope Partitioning & Policy Design Lock Document

---

## 1. EXECUTIVE FRAMEWORK & SCOPE PARTITIONING

Per the senior architectural directive, the five open conditions identified at the conclusion of Batch 1A (`BATCH_1A_CONDITIONALLY_CLOSED`) are fundamentally distinct in engineering nature. Lumping them into a single monolithic batch would conflate test validation with production security refactoring.

Therefore, the remaining work is formally decoupled into **four independent, sequential execution tracks**:

```
┌────────────────────────────────────────────────────────────────────────────────────────────────────────┐
│                              DECOUPLED 4-PHASE POST-1A ROADMAP                                         │
└──────────────────────────────────────────────────┬─────────────────────────────────────────────────────┘
                                                   │
  ┌────────────────────────────────────────────────┴────────────────────────────────────────────────┐
  │ Track 1: Batch 1B — Test Hardening (Pure Verification — ZERO Business Logic Churn)              │
  │   • Sub-Track 1A: Official RFC 8785 Reference Vector Suite                                      │
  │   • Sub-Track 1B: Real HTTP Supertest E2E across Full NestJS Pipeline (isolated-test-harness)   │
  └────────────────────────────────────────────────┬────────────────────────────────────────────────┘
                                                   │
  ┌────────────────────────────────────────────────┴────────────────────────────────────────────────┐
  │ Track 2: Tenant Freshness Remediation (Production Security Refactoring)                         │
  │   • Exhaustive inventory of vendor membership mutation pathways                                 │
  │   • Atomic User.tokenVersion increment in MongoDB & Redis cache sync                            │
  │   • Verification of immediate rejection of stale JWT claims                                     │
  └────────────────────────────────────────────────┬────────────────────────────────────────────────┘
                                                   │
  ┌────────────────────────────────────────────────┴────────────────────────────────────────────────┐
  │ Track 3: Replica Set Concurrency Verification (Distributed Transaction Infrastructure)          │
  │   • Real concurrency & E11000 duplicate key race testing on MongoDB WiredTiger ReplSet          │
  │   • Concrete proof of transaction safety without invalid session retries                        │
  └────────────────────────────────────────────────┬────────────────────────────────────────────────┘
                                                   │
  ┌────────────────────────────────────────────────┴────────────────────────────────────────────────┐
  │ Track 4: Auth Audit Reliability Engine (Sensitivity-Based Failure Policy & Outbox Architecture) │
  │   • Implementation of locked sensitivity-based failure matrix (Fail-Closed vs Fail-Open)        │
  │   • Transactional Outbox pattern evaluation (bypassing unreliable Redis DLQ defaults)           │
  └─────────────────────────────────────────────────────────────────────────────────────────────────┘
```

---

## 2. TRACK 1: BATCH 1B SCOPE LOCK — TEST HARDENING

Batch 1B is strictly scoped to **Test Hardening & Environmental Verification**. It introduces **zero churn** to core domain services, models, or business logic.

### 2.1 Sub-Track 1A: Official RFC 8785 Reference Vector Suite
- **Objective:** Eliminate the `PARTIAL / NOT FULLY PROVEN` limitation (`FG-01`) by validating `canonicalizeJson()` against official IETF RFC 8785 test vectors without introducing bloated external dependencies.
- **Test Fixture Specifications:**
  A dedicated test suite (`src/modules/audit/tests/rfc8785-conformance.spec.ts`) will encode the official IETF RFC 8785 test suite fixtures covering:
  1. **Unicode Lexicographical Sorting:** BMP code units, UTF-16 surrogate pairs, non-ASCII characters, and reverse alphabetical properties.
  2. **IEEE 754 Number Representation:** Serialization of `-0` to `0`, integer vs float normalization, non-finite values (`null`), and scientific notation exponents.
  3. **Structural Formatting:** Whitespace suppression, nested empty objects/arrays, and property delimiters (`:`, `,`).
  4. **BSON Type Contracts:** Explicit verification of Date ISO UTC strings and MongoDB 24-char ObjectId hex representations.
- **Assertion Standard:** Canonical JSON output must match the exact byte-for-byte strings and SHA-256 HMAC digests mandated by the IETF standard.

---

### 2.2 Sub-Track 1B: Real HTTP Supertest E2E Architecture
- **Objective:** Upgrade the mock-based interceptor verification from `audit-logging.e2e-spec.ts` to genuine network-level HTTP testing across the full NestJS pipeline.
- **Infrastructure Harness:**
  Utilizes the repository's existing, verified in-memory WiredTiger test harness:
  - Source: [isolated-test-harness.ts](file:///E:/nest/first-app/test/isolated-test-harness.ts)
  - Components: `startIsolatedReplSet()`, `createIsolatedTestApp()`, `seedDefaultE2EFixtures()`.
  - Safety Guards: Loopback validation (`assertSafeTestDatabaseUri`) prevents any connection to remote/Atlas environments.
- **Full Pipeline Verification:**
  Supertest HTTP requests (`request(app.getHttpServer())`) will traverse:
  1. **Global Middleware:** Express body parsing and header sanitization.
  2. **Global Exception Filters:** `AllExceptionsFilter` translating exceptions to RFC 7807 problem details.
  3. **Security Guards:**
     - `AuthenticationGuard`: Validating real signed Bearer JWTs, `tokenVersion`, and MongoDB user status.
     - `RolesGuard` and `PermissionsGuard`: Validating granular RBAC scopes.
  4. **Interceptors:** `AuditLogInterceptor` resolving actors from `req.user`, extracting target IDs, and persisting audit records.
- **Mandatory E2E Test Scenarios:**
  - `POST /brands`, `PUT /brands/:id`, `DELETE /brands/:id`
  - `POST /products`, `PUT /products/:id`, `PATCH /products/:id/approval`
  - `POST /orders/checkout`, `PATCH /orders/:id/status`
  - `POST /coupons`
  - `POST /auth/login` (Verifying `LOGIN_SUCCESS` and `LOGIN_FAILED` audit persistence via HTTP)
  - `POST /auth/logout` and `POST /auth/logout-all` (Verifying session audit logs)
  - `GET /audit-logs/entity/:targetEntity` (Verifying tenant partitioning and pagination clamping over HTTP)

---

## 3. TRACK 2: TENANT MEMBERSHIP FRESHNESS REMEDIATION DESIGN LOCK

### 3.1 The Vulnerability: Stale Tenant JWT Claims
`AuthenticationGuard` currently validates user `status` and `tokenVersion` against MongoDB on every request, but extracts `sellingEntityId` from the decrypted JWT payload. If a seller is detached from a merchant or an entity is suspended without incrementing `user.tokenVersion`, the user's active JWT (24-hour TTL) retains the old `sellingEntityId`, creating a cross-tenant privilege window.

### 3.2 Inventory of Vendor Membership & Status Mutation Pathways

| Module / Service | Mutation Pathway | Trigger Condition | Required Atomic Remediation |
| :--- | :--- | :--- | :--- |
| `SellingEntityService` | `updateStatus()` | Admin approves, suspends, or rejects an entity | Atomic `$inc: { tokenVersion: 1 }` on `associatedUserIds` inside ClientSession + post-commit Redis sync (Already partially implemented). |
| `SellingEntityService` | Owner Transfer | Merchant transfers primary ownership to another user | Invalidate both previous and new owner tokens (`invalidateUserToken`). |
| `SellingEntityService` | Member Detach / Removal | Vendor staff member removed from selling entity | Invalidate removed member token (`invalidateUserToken(memberId)`). |
| `AuthService` | Role Downgrade | Admin changes user role from `SELLER` to `CUSTOMER` | Invalidate user token immediately (`invalidateUserToken(userId)`). |
| `VerificationDocument` | KYC Rejection Cascade | KYC docs rejected causing automatic suspension | Invalidate merchant owner token. |

### 3.3 The Atomic Revocation Contract
Every mutation pathway listed above MUST execute the following two-step invalidation:
```typescript
// Step 1: Atomic Database Update (Inside Transaction where applicable)
await this.userRepo.updateOne(
  { _id: userId },
  { $inc: { tokenVersion: 1 } },
  options, // session propagated
);

// Step 2: Post-Commit Cache Synchronization
const updatedUser = await this.userRepo.getOne({ _id: userId });
const nextVersion = parseAndValidateTokenVersion(updatedUser.tokenVersion);
await syncTokenVersionToCache(this.cacheService, userId.toString(), nextVersion);
```
- **Verification Criterion:** An automated test must capture an active JWT issued *before* the membership change and prove that the very next HTTP request using that JWT is rejected with `401 Unauthorized` (`Security verification failed: session revoked`).

---

## 4. TRACK 3: REPLICA SET TRANSACTION CONCURRENCY DESIGN LOCK

### 4.1 The WiredTiger `E11000` Session Abort Mechanism
In MongoDB WiredTiger, if an insert violates a unique compound index:
`{ idempotencyNamespace: 1, idempotencyKey: 1, action: 1, targetEntity: 1, targetId: 1 }`
The database engine raises `code 11000` and immediately sets `session.inTransaction() = false` with internal state `TRANSACTION_ABORTED`.
- **Architectural Fallacy:** Assuming that a `try/catch` catching `11000` allows the caller to continue writing business data in the same `ClientSession`. Any subsequent write on that session will throw `NoSuchTransaction`.

### 4.2 Concurrency Architecture Options
1. **Option A: Pre-Flight Lock / Reservation (In-Session):**
   Rely on optimistic concurrency or pessimistic locking before writing. (High contention overhead).
2. **Option B: Autonomous Audit Outbox (Recommended):**
   Separate the audit log write boundary from the critical financial/business transaction:
   - Within the business transaction session: Write a minimal audit outbox entry to the local MongoDB database.
   - If the business transaction commits, the outbox record is permanently guaranteed.
   - If an idempotency collision occurs, the duplicate check is evaluated prior to outbox emission.

### 4.3 Practical Verification Suite
- Execute a dedicated concurrency test using `MongoMemoryReplSet` running WiredTiger:
  - Spawn 10 simultaneous workers attempting identical idempotent operations (`Promise.all()`).
  - Assert that exactly 1 worker performs the creation, 9 workers receive the existing record, zero unhandled rejections occur, and the primary business transactions are not aborted.

---

## 5. TRACK 4: AUTH AUDIT RELIABILITY ENGINE DESIGN LOCK

### 5.1 Sensitivity-Based Failure Policy Matrix (Approved Policy Lock)

In strict accordance with the user's architectural decision, the system rejects absolute Fail-Closed and absolute Fail-Open paradigms in favor of a **risk-weighted, sensitivity-tiered policy**:

| Auth Security Event | Failure Policy | Justification & Architectural Contract |
| :--- | :---: | :--- |
| **`LOGIN_SUCCESS`** | **Fail-Open (with Durable Fallback)** | User access must not be blocked by temporary telemetry/audit storage degradation, provided the login event is durably committed to a reliable secondary fallback channel. |
| **`LOGIN_FAILED`** | **Fail-Open (with Durable Fallback)** | Blocking failed login handling when audit is degraded could create an unhandled denial-of-service vector against public login endpoints. Must log to durable fallback. |
| **`TOKEN_REJECTED`** | **Fail-Open (with Flood Throttling)** | High-frequency telemetry. Must be Fail-Open with strict rate-limiting / leaky bucket protection to prevent log poisoning and storage exhaustion attacks. |
| **`PASSWORD_RESET_REQUEST`** | **Blocking Durable Confirmation** | Success confirmation / email dispatch must NOT be returned to the client until the reset request event is confirmed durable on disk. |
| **`PASSWORD_RESET_CONFIRM`** | **Fail-Closed** | Critical identity state mutation. If the audit log cannot be durably written to MongoDB, the transaction MUST abort and the password change MUST be rolled back. |
| **`TOKENS_REVOKED`** | **Fail-Closed** | Critical security revocation event. If the system cannot record that all user devices were invalidated, the operation MUST fail closed to prevent silent revocation loss. |
| **`LOGOUT`** | **Tiered Policy** | Single-session logout uses Durable Fallback; all-device logout (`TOKENS_REVOKED`) is Fail-Closed. |

---

### 5.2 Critique of Redis DLQ & The Transactional Outbox Pattern

#### Why Default Redis DLQ is Unacceptable for Financial/Audit Integrity:
1. **In-Memory Volatility:** Default Redis deployments use asynchronous snapshotting (RDB every 60s) or asynchronous AOF. A Redis process restart or node crash loses in-flight DLQ messages.
2. **Missing Delivery Acknowledgment:** Pushing to a Redis List (`LPUSH`) without two-phase commit or transactional consumer group acknowledgments (`XACK`) risks silent message drops.
3. **Network Partition Split-Brain:** If MongoDB is down due to infrastructure failure, Redis may simultaneously experience connection pressure.

#### Approved Architecture: Transactional Outbox Pattern
Where durable fallback is required (e.g. for `LOGIN_SUCCESS` and `LOGIN_FAILED` under primary database degradation):
- **Local Durable Storage:** Audit events are written to a durable disk-backed append-only Outbox (e.g., local write-ahead log or dedicated autonomous MongoDB collection).
- **Asynchronous Worker:** A background daemon drains the outbox to the primary audit log collection once health is restored.
- **Deduplication:** The existing compound idempotency index ensures outbox replay never generates duplicate records.

---

## 6. INVIOLABLE CONSTRAINTS & OPERATIONAL BOUNDARIES

The following boundaries remain absolute throughout all subsequent tracks:
1. **Batch 1A Status:** Remains **`BATCH_1A_CONDITIONALLY_CLOSED`**. It will not be declared fully closed until the evidence from Tracks 1–4 is produced.
2. **Batch 2 Scope:** Root controller redesign and frontend audit viewers remain strictly prohibited until Tracks 1–4 are complete.
3. **Protected Domains:** Paymob, Wallet, Payout, Escrow, and Redis Lua locks must NOT be touched or modified.
4. **Git Operations:** Prohibited (`commit`, `reset`, `amend`, `stash`, `clean`, `restore`).
5. **Database Safety:** Zero permanent database or Redis mutations during test runs. All testing must use ephemeral, isolated in-memory replica sets.
6. **Working Tree Baseline:** Baseline `7697a83c762d5635d55bd5e86c1920057f6f6f56` with exactly 104 modified files and 1 deleted test file (`product.service.spec.ts`) strictly preserved.
