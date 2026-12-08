# CUSTOMER GROUP 3D-6 — TRACK 3
# REAL REPLICA SET CONCURRENCY TEST DESIGN

**Project:** Multi-Vendor E-Commerce Marketplace  
**Backend:** `first-app` — NestJS 11 / Node.js 24 / MongoDB 9 / Mongoose 9 / Redis 7  
**Baseline Git Checkpoint:** `7697a83c762d5635d55bd5e86c1920057f6f6f56`  
**Execution Mode:** STRICT READ-ONLY AUDIT & TEST DESIGN ONLY  
**Specialist Assignment:** Agent 7 (Test Architecture Specialist) & Agent 8 (Independent Adversarial Reviewer)  
**Status:** DESIGN COMPLETE — STRICT READ-ONLY COMPLIANCE (NO EXECUTION)

---

## 1. TEST DESIGN MISSION & AUTHORIZATION BOUNDARIES

In strict adherence to the Track 3 authorization boundaries, this document presents the **complete, actionable architectural test plan** for verifying audit idempotency under genuine MongoDB Replica Set transactions.

**STRICT COMPLIANCE DIRECTIVE:**
This test suite is designed for future execution under authorized test phases. **It has NOT been executed against production, staging, or persistent development databases, nor have any test files been modified.**

---

## 2. ISOLATED DISPOSABLE TEST ENVIRONMENT SETUP

To satisfy safety restrictions, any future verification of Track 3 must execute within an isolated, ephemeral in-memory Replica Set:

```typescript
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { Connection, Types } from 'mongoose';

export async function createTrack3IsolatedReplSet(): Promise<{
  replSet: MongoMemoryReplSet;
  uri: string;
}> {
  const replSet = await MongoMemoryReplSet.create({
    replSet: {
      count: 3, // 3-node replica set for genuine raft/oplog replication
      storageEngine: 'wiredTiger',
      name: 'track3-idempotency-test-rs',
    },
    instanceOpts: [
      {
        port: 27099,
        args: ['--setParameter', 'maxTransactionLockRequestTimeoutMillis=1000'],
      },
    ],
  });

  const uri = replSet.getUri();

  // 1. FORENSIC CONNECTION STRING AUDIT
  if (!uri.includes('127.0.0.1') && !uri.includes('localhost')) {
    await replSet.stop();
    throw new Error(
      `[SECURITY_VIOLATION] Disposable Replica Set URI "${uri}" is not local loopback! Execution aborted.`,
    );
  }

  return { replSet, uri };
}
```

### Safety Invariants
1. **Loopback Guard:** Rejects any URI pointing outside `127.0.0.1` / `localhost`.
2. **Ephemeral Ports:** Binds to dynamic or isolated non-standard ports (e.g. `27099`).
3. **No Persistence:** Data directory is created in OS temporary memory and destroyed on `replSet.stop()`.

---

## 3. EXPLICIT INDEX INITIALIZATION BARRIER

A key finding of the Track 3 audit is that Mongoose builds schema indexes asynchronously (`autoIndex: true`), introducing a race condition where tests might execute before index creation completes.

The test setup must explicitly enforce synchronous index readiness:

```typescript
export async function ensureAuditLogIndexesReady(connection: Connection): Promise<void> {
  const auditLogModel = connection.model('AuditLog');

  // Synchronously await full index creation and synchronization
  await auditLogModel.init();

  const indexes = await auditLogModel.collection.indexes();
  const hasIdempotencyIndex = indexes.some(
    (idx) =>
      idx.key.idempotencyNamespace === 1 &&
      idx.key.idempotencyKey === 1 &&
      idx.key.action === 1 &&
      idx.key.targetEntity === 1 &&
      idx.key.targetId === 1 &&
      idx.unique === true,
  );

  if (!hasIdempotencyIndex) {
    throw new Error(
      '[INDEX_VERIFICATION_FAILURE] Compound unique idempotency index was not created by MongoDB!',
    );
  }
}
```

---

## 4. CONCURRENT SYNCHRONIZATION BARRIER HARNESS

To reliably trigger race conditions and observe write conflicts, concurrent requests must not be dispatched sequentially in a simple loop. They must be aligned at a **concurrency release barrier**:

```typescript
export class ConcurrencyBarrier {
  private releasePromise: Promise<void>;
  private releaseResolve!: () => void;
  private arrivedCount = 0;

  constructor(private readonly expectedParticipants: number) {
    this.releasePromise = new Promise<void>((resolve) => {
      this.releaseResolve = resolve;
    });
  }

  public async wait(): Promise<void> {
    this.arrivedCount++;
    if (this.arrivedCount === this.expectedParticipants) {
      // All concurrent requests have reached the barrier; release them simultaneously
      this.releaseResolve();
    }
    return this.releasePromise;
  }
}
```

---

## 5. TEST SCENARIOS IMPLEMENTATION SPECIFICATION

### Test 1: Real Replica Set Concurrent Race (SC-01 / SC-09)
- **Objective:** Dispatch $N$ ($N \in \{2, 10, 50\}$) concurrent requests sharing the exact same `idempotencyKey`, `action`, `targetEntity`, and `targetId` across $N$ distinct Mongoose `ClientSession` transactions.
- **Execution Blueprint:**
  ```typescript
  it('MUST permit exactly 1 committed record and recover identical existing record for all concurrent requests', async () => {
    const N = 10;
    const barrier = new ConcurrencyBarrier(N);
    const idempotencyKey = `CONC_KEY_${Date.now()}`;
    const sharedPayload = {
      action: AuditActionEnum.CREATE,
      targetEntity: 'Order',
      targetId: new Types.ObjectId().toHexString(),
      idempotencyKey,
      idempotencyNamespace: 'TENANT_A:AUDIT',
      newState: { status: 'CONFIRMED', total: 1500 },
    };

    const results = await Promise.allSettled(
      Array.from({ length: N }).map(async (_, index) => {
        const session = await connection.startSession();
        try {
          return await runSafeTransaction(connection, async (sess) => {
            // Align all transactions to hit the database insert simultaneously
            await barrier.wait();
            return await auditService.logAction(sharedPayload as any, { session: sess });
          });
        } finally {
          await session.endSession();
        }
      }),
    );

    // Assertions
    // 1. Verify exactly 1 record exists in MongoDB collection
    const committedCount = await connection.collection('auditlogs').countDocuments({
      idempotencyKey,
    });
    expect(committedCount).toBe(1);

    // 2. Under proper post-abort recovery, ALL N requests resolve successfully
    // with the identical committed _id and HMAC signature
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    expect(fulfilled.length).toBe(N);

    const firstId = (fulfilled[0] as any).value._id.toString();
    for (const res of fulfilled) {
      expect((res as any).value._id.toString()).toBe(firstId);
    }
  });
  ```

### Test 2: Concurrent Conflicting Payload Race (SC-02)
- **Objective:** Submit two concurrent requests with identical keys but diverging payload states (`{ total: 100 }` vs `{ total: 999 }`).
- **Assertion:** Exactly 1 request succeeds (commits). The losing request is rejected with `ConflictException` (409 Conflict). Zero duplicate or corrupted records.

### Test 3: Cross-Tenant Isolation Race (SC-03)
- **Objective:** Tenant A and Tenant B submit identical `idempotencyKey: 'BATCH-01'` on `targetEntity: 'Product'`.
- **Assertion:** Both requests must succeed and create two independent audit records because their tenant namespaces (`TENANT_A:AUDIT` vs `TENANT_B:AUDIT`) are isolated.

### Test 4: HMAC Cryptographic Verification on Winning Record
- **Objective:** Pass the winning recovered record to `auditService.verifyRecordIntegrity()`.
- **Assertion:** Status is `VALID`, `isValid: true`, and signature matches canonical RFC 8785 representation.

---

## 6. OBSERVATION & TELEMETRY PROTOCOL

The test runner captures driver telemetry:
1. **Oplog Inspection:** Querying `local.oplog.rs` to verify exact commit entries and rollback boundaries.
2. **Error Label Logging:** Intercepting error objects to confirm presence of `TransientTransactionError` or lack thereof on `E11000`.
3. **Transaction Metrics:** Tracking `serverStatus().transactions` to observe committed, aborted, and timed-out transaction counts.

---

## 7. CONCLUSION

This test architecture provides an exhaustive, safe, and fully isolated blueprint to validate the Track 3 idempotency subsystem once implementation authorization is granted.
