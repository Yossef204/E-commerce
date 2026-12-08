# CUSTOMER GROUP 3D-6 — TRACK 3
# IDEMPOTENCY ARCHITECTURE & DUPLICATE-KEY RECOVERY VERDICT

**Project:** Multi-Vendor E-Commerce Marketplace  
**Backend:** `first-app` — NestJS 11 / Node.js 24 / MongoDB 9 / Mongoose 9 / Redis 7  
**Baseline Git Checkpoint:** `7697a83c762d5635d55bd5e86c1920057f6f6f56`  
**Execution Mode:** STRICT READ-ONLY AUDIT  
**Specialist Assignments:** Agent 2 (Idempotency Architecture Specialist) & Agent 6 (Failure-Recovery Specialist)  
**Verdict:** **`CURRENT RECOVERY FLAWED; CLEAN POST-ABORT RECOVERY ARCHITECTURE REQUIRED`**

---

## 1. INVESTIGATION SCOPE

Agents 2 and 6 conducted an independent forensic evaluation of:
1. Idempotency identity formulation and compound unique index definition.
2. Tenant namespace scoping and cross-tenant collision vectors.
3. Actor isolation and fingerprint matching.
4. Recovery behavior when MongoDB returns `E11000 duplicate key error`.
5. Post-failure recovery boundaries inside and outside transaction sessions.

---

## 2. THE ANATOMY OF IDEMPOTENCY IDENTITY

In the current production implementation, an audit log's idempotency identity is defined across two distinct levels:

### Level 1: Database Storage Index (Schema)
Declared in [audit-log.schema.ts](file:///E:/nest/first-app/src/models/audit-log/audit-log.schema.ts#L73-L85):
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

### Level 2: Application Code Construction
Defined in [audit.service.ts](file:///E:/nest/first-app/src/modules/audit/audit.service.ts#L276-L277):
```typescript
const idempotencyNamespace =
  dto.idempotencyNamespace || (dto.idempotencyKey ? 'AUDIT_DEFAULT' : undefined);
```

### Architectural Flaw in Identity Construction:
- **Tenant Scope Is Absent:** Notice that neither `sellingEntityId` nor `tenantScope` is present in the compound unique index!
- **Default Namespace Lacks Scoping:** If the caller does not supply `idempotencyNamespace`, the service defaults to `'AUDIT_DEFAULT'`.
- **Cross-Tenant Collision Risk:** If Seller A and Seller B simultaneously perform actions using the same `idempotencyKey` (`"CHECKOUT-1"`) on their respective orders with identical IDs (`"ord-1"`), both records map to the exact same index tuple:
  `['AUDIT_DEFAULT', 'CHECKOUT-1', 'CREATE', 'Order', 'ord-1']`
- **Result:** Seller B's legitimate audit log is rejected with a duplicate key collision, causing cross-tenant denial of service.

---

## 3. FORENSIC EVALUATION OF CURRENT `E11000` RECOVERY

In [audit.service.ts](file:///E:/nest/first-app/src/modules/audit/audit.service.ts#L376-L425), lines 382–400 attempt to handle duplicate key errors:

```typescript
    } catch (err: any) {
      if (err?.code === 11000 && dto.idempotencyKey) {
        this.logger.warn(`Duplicate audit log detected on write...`);

        const existing = options?.session
          ? await this.auditLogRepo.getOne(..., { session: options.session })
          : await this.auditLogRepo.getOne({ ... });
```

### Why This Recovery Logic Fails:
1. **The Poisoned Session Trap:**
   When MongoDB encounters an `E11000` inside a transaction, the transaction is irrevocably aborted on the server. The client cannot reuse `options.session` for any further commands.
2. **Snapshot Read Lag:**
   Even if the server allowed read queries, the snapshot of `options.session` was established before the winning transaction committed. It cannot read the winning document.
3. **The Silent Failure:**
   `existing` evaluates to `null` (or throws an unhandled `MongoServerError`). Consequently, the safety checks (actor match, payload hash match) never run, and line 424 re-throws the raw `E11000`.

---

## 4. THE 5-STAGE POST-ABORT RECOVERY ARCHITECTURE

To ensure that duplicate requests under high concurrency recover the winning document without failing, recovery **MUST** execute outside the aborted transaction session:

```
[ Client Request ]
       │
       ▼
[ runSafeTransaction ] ──(Catches E11000)──► [ session.abortTransaction() ]
       │                                                    │
       ▼                                                    ▼
(Transaction Fails Cleanly)                      [ Start Fresh Read Context ]
                                                 (Outside any session, T_now)
                                                            │
                                                            ▼
                                                 [ Read Winning Record ]
                                                 (Verify namespace + key + action)
                                                            │
                                             ┌──────────────┴──────────────┐
                                             ▼                             ▼
                                     [ Actor Mismatch ]           [ Payload Mismatch ]
                                     (Throw 409 Conflict)         (Throw 409 Conflict)
                                             │                             │
                                             └──────────────┬──────────────┘
                                                            │ (Both Match)
                                                            ▼
                                             [ Return Winning Audit Record ]
                                             (HTTP 200/201 Success Result)
```

### The Five Mandatory Recovery Stages:
1. **Stage 1 — Explicit Write Collision Detection:**
   Recognize `E11000` as a deterministic concurrency signal, not an unhandled defect.
2. **Stage 2 — Transaction Abort & Session Release:**
   Immediately abort the losing transaction. Do not attempt in-session reads.
3. **Stage 3 — Clean Post-Abort Read:**
   Dispatch `auditLogRepo.getOne` with no session (or a newly opened session with a fresh read timestamp).
4. **Stage 4 — Fingerprint & Actor Verification:**
   - Verify `existing.actorId === incoming.actorId`.
   - Verify `computePayloadHash(existing) === computePayloadHash(incoming)`.
   - If either check fails, throw `ConflictException` (409 Conflict).
5. **Stage 5 — Return Established Result:**
   Return the winning record to the client, fulfilling the idempotency guarantee.

---

## 5. FORMAL SPECIALIST VERDICT

The Idempotency Architecture Specialist (Agent 2) and Failure-Recovery Specialist (Agent 6) formally conclude:

1. Application-level preflight lookups provide zero concurrency protection under MongoDB snapshot isolation.
2. The current in-session recovery implementation on `E11000` fails because it queries on a poisoned transaction session.
3. The default idempotency namespace lacks tenant scoping, posing a cross-tenant collision vulnerability.
4. Concurrency safety requires:
   - Tenant-scoped namespace formulation (`${tenantScope}:${sellingEntityId || 'GLOBAL'}:${userNamespace}`).
   - Post-abort recovery executed outside the failed transaction session.

**Verdict:** **`CURRENT RECOVERY FLAWED; CLEAN POST-ABORT RECOVERY ARCHITECTURE REQUIRED`**
