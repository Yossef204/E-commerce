# CUSTOMER GROUP 3D-6 — TRACK 3
# READ-ONLY AUDIT: AUDIT LOG IDEMPOTENCY EXECUTION TRACE

**Project:** Multi-Vendor E-Commerce Marketplace  
**Backend:** `first-app` — NestJS 11 / Node.js 24 / MongoDB 9 / Mongoose 9 / Redis 7  
**Baseline Git Checkpoint:** `7697a83c762d5635d55bd5e86c1920057f6f6f56`  
**Execution Mode:** STRICT READ-ONLY AUDIT  
**Audit Status:** AUDIT COMPLETE — DESIGN LOCK PHASE

---

## 1. MISSION & AUDIT OBJECTIVE

This document establishes the forensic, read-only implementation trace of the Audit Log idempotency and cryptographic signing subsystem under real MongoDB Replica Set transaction semantics.

The audit was executed to determine whether concurrent requests utilizing identical idempotency identities can lead to:
1. Duplicate audit records.
2. Duplicate or conflicting HMAC-signed envelopes.
3. Unhandled transaction aborts on MongoDB `E11000` duplicate key errors.
4. Broken duplicate-request recovery.
5. Cross-tenant idempotency collisions.
6. Actor or tenant spoofing.
7. Unsafe transaction retries.

---

## 2. SYSTEM ARCHITECTURE & COMPONENT OVERVIEW

The audit log subsystem consists of five interconnected layers:

```
[ HTTP Client Request ]
         │
         ▼
[ 1. AuditLogInterceptor ] (Extracts context, handles success/failure streams)
         │
         ▼
[ 2. AuditService.logAction ] (Preflight check, HMAC sign, persistence, E11000 catch)
         │
   ┌─────┴────────────────────────┐
   ▼                              ▼
[ 3. runSafeTransaction ]   [ 4. AuditLogRepo / Mongoose Model ]
(Session, RS Retry, Abort)   (Partial unique index, Schema immutability hooks)
                                  │
                                  ▼
                     [ 5. MongoDB WiredTiger Storage ]
                     (WiredTiger MVCC, WAL, Replica Set Oplog)
```

---

## 3. STEP-BY-STEP EXECUTION TRACE

### Step 1: Incoming Request & Interception
- **File:** [audit-log.interceptor.ts](file:///E:/nest/first-app/src/common/interceptors/audit-log.interceptor.ts#L80-L138)
- **Method:** `AuditLogInterceptor.intercept()`
- **Execution Details:**
  * Intercepts route execution via RxJS pipe.
  * Captures `previousState` (if asynchronous promise provided) and `newState` (from controller response or exception).
  * Resolves `actorId` strictly from authenticated `req.user.id` or `req.user.sub`.
  * Resolves `tenantAttribution` from verified `req.user.sellingEntityId`.
  * *Critical Observation:* `AuditLogInterceptor` **does NOT extract or pass an `idempotencyKey`** from HTTP headers (e.g., `X-Idempotency-Key`). The payload constructed at lines 93-113 omits `idempotencyKey` and `idempotencyNamespace`.
  * *Session Propagation:* `AuditLogInterceptor` invokes `await this.auditService.logAction(auditPayload)` **without passing a database session** (`options.session` is undefined).

### Step 2: Idempotency Identity Construction
- **File:** [audit.service.ts](file:///E:/nest/first-app/src/modules/audit/audit.service.ts#L257-L286)
- **Method:** `AuditService.logAction(dto, options)`
- **Execution Details:**
  * Resolves `actorObjectId` and casts to `Types.ObjectId`.
  * Resolves `sellingEntityObjectId` and sets `tenantScope` (`'SELLING_ENTITY'` or `'GLOBAL'`).
  * Resolves `idempotencyNamespace`:
    ```typescript
    const idempotencyNamespace =
      dto.idempotencyNamespace || (dto.idempotencyKey ? 'AUDIT_DEFAULT' : undefined);
    ```
  * *Vulnerability / Limitation:* If the caller does not specify `idempotencyNamespace`, it defaults to `'AUDIT_DEFAULT'`. The tenant's `sellingEntityId` is **NOT** incorporated into `idempotencyNamespace`.

### Step 3: Application-Level Preflight Lookup
- **File:** [audit.service.ts](file:///E:/nest/first-app/src/modules/audit/audit.service.ts#L288-L334)
- **Method:** `AuditService.logAction`
- **Execution Details:**
  * If `dto.idempotencyKey` is present, executes `this.auditLogRepo.getOne(...)`:
    ```typescript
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
    ```
  * *Concurrency Analysis:* Under MongoDB snapshot isolation in concurrent transactions, two simultaneous transactions both find `null` during preflight because neither has committed yet.
  * If found (sequential duplicate):
    - Validates `existingActorId === incomingActorId` (rejects with 409 Conflict on mismatch).
    - Validates payload hash via `computePayloadHash` (rejects with 409 Conflict on mismatch).
    - Returns `existing` record cleanly without write.

### Step 4: Cryptographic Envelope Construction & HMAC Signing
- **File:** [audit.service.ts](file:///E:/nest/first-app/src/modules/audit/audit.service.ts#L156-L207)
- **Method:** `constructSignableEnvelope` and `signEnvelope`
- **Execution Details:**
  * Canonicalizes signable envelope via RFC 8785 conforming `canonicalizeJson`.
  * Envelope fields: `action`, `actorId`, `actorType`, `correlationId`, `idempotencyKey`, `idempotencyNamespace`, `ipAddress`, `newState`, `origin`, `previousState`, `sellingEntityId`, `targetEntity`, `targetId`, `tenantScope`.
  * *Notice:* `signedAt` is **NOT** included in the envelope, ensuring deterministic HMAC generation across retries.
  * Signs envelope using active HMAC secret (`AUDIT_HMAC_SECRET` / keyring version).

### Step 5: Database Insertion & Unique Index Enforcement
- **File:** [audit.service.ts](file:///E:/nest/first-app/src/modules/audit/audit.service.ts#L368-L375)
- **File:** [audit-log.schema.ts](file:///E:/nest/first-app/src/models/audit-log/audit-log.schema.ts#L72-L85)
- **Execution Details:**
  * Issues `this.auditLogRepo.create(docToCreate, { session: options?.session })`.
  * Enforces Compound Unique Partial Index:
    ```typescript
    AuditLogSchema.index(
      {
        idempotencyNamespace: 1,
        idempotencyKey: 1,
        action: 1,
        targetEntity: 1,
        targetId: 1,
      },
      {
        unique: true,
        partialFilterExpression: { idempotencyKey: { $type: 'string' } },
      },
    );
    ```
  * In MongoDB WiredTiger:
    - First transaction writes the index entry.
    - Concurrent transaction on the same tuple blocks on index lock or detects duplicate key.
    - On commit of Transaction 1, Transaction 2 receives `E11000 duplicate key error`.

### Step 6: Duplicate-Key Catch & In-Session Recovery Failure
- **File:** [audit.service.ts](file:///E:/nest/first-app/src/modules/audit/audit.service.ts#L376-L425)
- **Execution Details:**
  * Catches `err?.code === 11000`.
  * Attempts to query existing document:
    ```typescript
    const existing = options?.session
      ? await this.auditLogRepo.getOne(..., { session: options.session })
      : await this.auditLogRepo.getOne({ ... });
    ```
  * *CRITICAL FLAW DISCOVERED:*
    - When `E11000` occurs inside a MongoDB transaction, the server marks the transaction as **aborted**.
    - Querying `getOne(..., { session: options.session })` on an aborted session throws:
      `MongoServerError: Transaction <N> has been aborted.`
    - Furthermore, under snapshot isolation, Session B's snapshot cannot view data committed by Session A after Session B's start time.
    - Result: Recovery inside the transaction **FAILS**. `throw err;` propagates the error out to `runSafeTransaction`, which re-throws the error.

---

## 4. DETAILED EXECUTION TRACE TABLE

| Step # | Stage Name | Source File | Method / Lines | Session Propagated? | Transactional? | Concurrency Failure Mode |
| :---: | :--- | :--- | :--- | :---: | :---: | :--- |
| **1** | HTTP Interception | [audit-log.interceptor.ts](file:///E:/nest/first-app/src/common/interceptors/audit-log.interceptor.ts) | `intercept` (L80-L138) | **No** (undefined) | No | No `idempotencyKey` extracted from headers. |
| **2** | Identity Setup | [audit.service.ts](file:///E:/nest/first-app/src/modules/audit/audit.service.ts) | `logAction` (L257-L286) | Conditional | Conditional | Default namespace `'AUDIT_DEFAULT'` lacks tenant ID. |
| **3** | Preflight Check | [audit.service.ts](file:///E:/nest/first-app/src/modules/audit/audit.service.ts) | `logAction` (L288-L334) | If supplied | If in tx | Concurrent transactions both see `null` (snapshot isolation). |
| **4** | HMAC Signing | [audit.service.ts](file:///E:/nest/first-app/src/modules/audit/audit.service.ts) | `signEnvelope` (L190-L207) | N/A | In-memory | Deterministic; `signedAt` excluded from envelope. |
| **5** | Unique Index Insert | [audit.service.ts](file:///E:/nest/first-app/src/modules/audit/audit.service.ts) | `create` (L368-L375) | Yes | Yes | WiredTiger lock wait; losing transaction receives `E11000`. |
| **6** | Duplicate Recovery | [audit.service.ts](file:///E:/nest/first-app/src/modules/audit/audit.service.ts) | `catch(11000)` (L376-L425) | Yes (poisoned) | Aborted | **Aborted transaction cannot execute `getOne`**. Throws. |
| **7** | Transaction Boundary | [transaction.util.ts](file:///E:/nest/first-app/src/common/utils/transaction.util.ts) | `runSafeTransaction` (L371-L454) | Yes | Yes | `E11000` is not transient; transaction terminates with error. |

---

## 5. AUDIT FINDINGS SUMMARY

1. **Preflight Deduplication is Ineffective Against Concurrency:**
   Preflight `getOne` only prevents duplicate inserts for sequential requests. Concurrent requests bypass preflight completely due to snapshot isolation.
2. **In-Session Recovery on `E11000` is Flawed:**
   The code attempts to recover by reading using `{ session: options.session }` after catching `E11000`. In MongoDB, write errors poison the transaction; subsequent reads on that session are rejected by the database.
3. **Missing Tenant Boundary in Default Idempotency Namespace:**
   The partial unique index does not include `sellingEntityId`. Defaulting `idempotencyNamespace` to `'AUDIT_DEFAULT'` creates a shared namespace where distinct tenants can collide if they use matching keys.
4. **Interceptors Omit Idempotency Headers:**
   `AuditLogInterceptor` does not parse `X-Idempotency-Key` or attach it to the audit payload, meaning HTTP route audits are currently not idempotency-keyed unless directly emitted via service calls.
