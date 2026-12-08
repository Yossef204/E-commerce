# PHASE 5 — CUSTOMER GROUP 3D-6 AUDIT LOG
# TRANSACTION INTEGRITY, AUTH PRODUCERS & RELIABILITY REVIEW
## Multi-Document Concurrency, Event Persistence & Data Hygiene Report

- **Document Target:** Deep-Dive Reliability & Event Verification
- **Sub-Phase:** Batch 1A Final Evidence Gate
- **Authoritative Baseline:** `7697a83c762d5635d55bd5e86c1920057f6f6f56`
- **Verification Mode:** STRICT READ-ONLY

---

## 1. TRANSACTIONAL IDEMPOTENCY & WIREDTIGER SESSION MECHANICS

### 1.1 The WiredTiger Duplicate Key Abort Problem
In MongoDB multi-document transactions using WiredTiger storage engine, any operation that violates a unique index constraint raises an error with code `11000` (`E11000 duplicate key error`).

Under WiredTiger transaction semantics:
1. When an `E11000` error occurs inside an active `ClientSession`, the internal transaction state transitions to `TRANSACTION_ABORTED`.
2. Any subsequent write or commit attempt on that `ClientSession` is rejected by the server with `NoSuchTransaction` or `TransactionAborted`.
3. Therefore, simply placing a `try/catch` around `repository.create({ session })` to catch `code === 11000` is **insufficient** if other transactional mutations within the same session must proceed.

---

### 1.2 Two-Phase Defensive Architecture in `logAction`
To prevent the storage engine from aborting transaction sessions during normal idempotent re-deliveries, [audit.service.ts](file:///E:/nest/first-app/src/modules/audit/audit.service.ts#L288-L334) implements a two-phase defense:

#### Phase 1: In-Session Pre-Flight Read Deduplication
```typescript
if (dto.idempotencyKey) {
  const existing = options?.session
    ? await this.auditLogRepo.getOne(
        {
          idempotencyNamespace,
          idempotencyKey: dto.idempotencyKey,
          action: dto.action,
          targetEntity: dto.targetEntity,
          targetId: String(dto.targetId || 'N/A'),
        },
        undefined,
        { session: options.session },
      )
    : await this.auditLogRepo.getOne({ ... });

  if (existing) {
    // Verify actor integrity and payload hash consistency
    if (existing.actorId?.toString() !== actorObjectId?.toString()) {
      throw new ConflictException('Idempotency conflict: different actor.');
    }
    const existingHash = this.computePayloadHash(existing.newState || existing.previousState);
    const incomingHash = this.computePayloadHash(sanitizedNewState || sanitizedPreviousState);
    if (existingHash && incomingHash && existingHash !== incomingHash) {
      throw new ConflictException('Idempotency conflict: conflicting payload.');
    }
    return existing; // Returned safely WITHOUT writing to MongoDB
  }
}
```
- By reading before writing within the active session, sequential retries and duplicate webhooks never execute `insert()`, completely averting the `E11000` condition.

#### Phase 2: Post-Collision Race Recovery
```typescript
try {
  return await this.auditLogRepo.create(docToCreate, options?.session ? { session: options.session } : undefined);
} catch (err: any) {
  if (err?.code === 11000 && dto.idempotencyKey) {
    // Second-chance recovery for concurrent execution threads
    ...
  }
  throw err;
}
```

---

### 1.3 Concurrency Race Condition Limitation (`FG-10`)
- **Concurrent Insertion Race:** If two transactions (Tx A and Tx B) execute Phase 1 simultaneously before either has committed, both pre-flight queries will return `null`. Both will attempt `insert()`. One will succeed; the other will receive `E11000`.
- **Session Fate:** For Tx B, its `ClientSession` will be aborted by WiredTiger. While Tx B catches the error and finds the existing record, any further uncommitted writes in Tx B cannot be committed.
- **Verification Reality:** This distributed concurrency race requires a live multi-node MongoDB Replica Set cluster. Local unit test mocks cannot replicate the WiredTiger storage engine's internal transaction table state. Hence, `FG-10` is classified as **`NOT VERIFIED — CONCURRENCY INFRASTRUCTURE NOT AVAILABLE`**.

---

## 2. AUTHENTICATION SECURITY EVENT PRODUCERS

### 2.1 Complete Lifecycle Event Trace
All seven critical authentication lifecycle events are actively wired with dedicated audit logging in [auth.service.ts](file:///E:/nest/first-app/src/modules/auth/auth.service.ts) and [authentication.guard.ts](file:///E:/nest/first-app/src/common/guards/authentication.guard.ts):

```
┌──────────────────────────┬─────────────────────────────┬───────────────────────────────┬──────────────────────────┐
│ Event Name               │ Source Location             │ Trigger Condition             │ Actor Type & State       │
├──────────────────────────┼─────────────────────────────┼───────────────────────────────┼──────────────────────────┤
│ 1. LOGIN_SUCCESS         │ auth.service.ts:1004        │ Successful user credential    │ USER (userId, role,      │
│                          │                             │ verification & session create │ sessionId, device, ip)   │
├──────────────────────────┼─────────────────────────────┼───────────────────────────────┼──────────────────────────┤
│ 2. LOGIN_FAILED          │ auth.service.ts:804, 826,   │ User not found, bad password, │ ANONYMOUS or USER        │
│                          │ 847, 870                    │ suspended, or unverified email│ (reason, attemptedEmail) │
├──────────────────────────┼─────────────────────────────┼───────────────────────────────┼──────────────────────────┤
│ 3. LOGOUT                │ auth.service.ts:1364        │ Single session termination    │ USER (sessionId,         │
│                          │                             │                               │ revocationReason)        │
├──────────────────────────┼─────────────────────────────┼───────────────────────────────┼──────────────────────────┤
│ 4. TOKENS_REVOKED        │ auth.service.ts:1398        │ Global all-device logout &    │ USER (scope: ALL_SESSIONS│
│                          │                             │ tokenVersion increment        │ tokenVersion incremented)│
├──────────────────────────┼─────────────────────────────┼───────────────────────────────┼──────────────────────────┤
│ 5. PASSWORD_RESET_REQUEST│ auth.service.ts:1473        │ OTP requested for password    │ ANONYMOUS or USER        │
│                          │                             │ reset flow                    │ (email, requestedAt)     │
├──────────────────────────┼─────────────────────────────┼───────────────────────────────┼──────────────────────────┤
│ 6. PASSWORD_RESET_CONFIRM│ auth.service.ts:1761        │ OTP validated, new password   │ USER (email,             │
│                          │                             │ saved, all sessions revoked   │ sessionsRevoked: true)   │
├──────────────────────────┼─────────────────────────────┼───────────────────────────────┼──────────────────────────┤
│ 7. TOKEN_REJECTED        │ authentication.guard.ts:    │ Missing, malformed, expired,  │ ANONYMOUS                │
│                          │ 102, 108, 195, 203          │ or revoked JWT token          │ (reason, ip, path)       │
└──────────────────────────┴─────────────────────────────┴───────────────────────────────┴──────────────────────────┘
```

---

### 2.2 Synchronous Persistence vs Event Bus Delivery (`FG-14`)
In [auth.service.ts](file:///E:/nest/first-app/src/modules/auth/auth.service.ts#L1004), `recordSecurityAudit` is implemented as:
- **Synchronous Write Path:** If `this.auditService` is available, it directly awaits `this.auditService.logAction(payload)`. This provides **synchronous durable persistence** to MongoDB prior to the HTTP request handler returning success to the client.
- **Asynchronous Bus Fallback:** If `auditService` is absent but `eventEmitter` is present, it emits an asynchronous `audit.log` event. In the production NestJS application, `AuditModule` is `@Global()` and `AuditService` is directly injected into `AuthService`, ensuring synchronous durability.

---

### 2.3 Deep Credential & Token Sanitization (`FG-15`)
Audit logs must never become a side-channel vector for credential leakage. In [audit.service.ts](file:///E:/nest/first-app/src/modules/audit/audit.service.ts#L74-L101), `deepSanitizeAuditData()` provides defense-in-depth sanitization:

```typescript
const SENSITIVE_KEY_REGEX = /password|secret|token|otp|authorization|refreshtoken|accesstoken|creditcard/i;

export function deepSanitizeAuditData(data: any, visited = new WeakSet(), depth = 0): any {
  if (!data || typeof data !== 'object') return data;
  if (depth > 6) return '[MAX_DEPTH_REACHED]';
  if (Buffer.isBuffer(data)) return '[BINARY_DATA]';
  if (data instanceof Date || data instanceof Types.ObjectId) return data;
  if (visited.has(data)) return '[CIRCULAR_REF]';
  visited.add(data);

  if (Array.isArray(data)) {
    return data.map((item) => deepSanitizeAuditData(item, visited, depth + 1));
  }

  const sanitized: Record<string, any> = {};
  for (const key of Object.keys(data)) {
    if (SENSITIVE_KEY_REGEX.test(key)) {
      sanitized[key] = '[REDACTED]';
    } else {
      sanitized[key] = deepSanitizeAuditData(data[key], visited, depth + 1);
    }
  }
  return sanitized;
}
```

#### Sanitization Guarantees:
1. **Zero Raw OTP Logging:** In `PASSWORD_RESET_REQUEST`, only the recipient email and timestamp are logged. The raw 6-digit numeric OTP is stored exclusively in Redis as an SHA-256 hash.
2. **Zero Password Logging:** In `LOGIN_FAILED`, passwords are never captured; only `reason` and `attemptedEmail` are stored. In `PASSWORD_RESET_CONFIRM`, passwords are never passed to the audit payload.
3. **Circular Reference Protection:** WeakSets prevent infinite recursion and stack overflow errors on cyclic object graphs.
4. **Binary Buffer Safety:** Replaces large file upload buffers with `[BINARY_DATA]`, preventing memory leaks and log bloat.
