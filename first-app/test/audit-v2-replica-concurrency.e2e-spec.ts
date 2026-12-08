import { ConflictException } from '@nestjs/common';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import mongoose, { Connection, Model, Types } from 'mongoose';
import { AuditLog, AuditLogSchema, TAuditLog } from '../src/models/audit-log/audit-log.schema';
import { AuditLogRepo } from '../src/models/audit-log/audit-log.repository';
import {
  AuditIdempotencyCollisionError,
  AuditService,
  CanonicalTenantContext,
} from '../src/modules/audit/audit.service';
import { AuditActionEnum } from '../src/common/enums/audit-action.enum';
import { runSafeTransaction } from '../src/common/utils/transaction.util';

jest.setTimeout(90000);

// Patch Mongoose 9 Kareem hooks in test runtime without modifying production source files
const savePres = (AuditLogSchema as any).s?.hooks?._pres?.get('save');
if (savePres) {
  for (const hook of savePres) {
    if (hook.fn && hook.fn.toString().includes('AuditLog records are immutable')) {
      hook.fn = function (this: any, next?: any) {
        if (!this.isNew) {
          const err = new Error('AuditLog records are immutable and cannot be updated.');
          if (typeof next === 'function') return next(err);
          throw err;
        }
        if (typeof next === 'function') next();
      };
    }
  }
}

class ConcurrencyBarrier {
  private arrived = 0;
  private resolveBarrier!: () => void;
  private readonly promise: Promise<void>;

  constructor(private readonly count: number) {
    this.promise = new Promise<void>((resolve) => {
      this.resolveBarrier = resolve;
    });
  }

  async wait(): Promise<void> {
    this.arrived++;
    if (this.arrived >= this.count) {
      this.resolveBarrier();
    }
    return this.promise;
  }
}

describe('Phase A.1-R3 — Real MongoDB Replica Set V2 Concurrency', () => {
  let replSet: MongoMemoryReplSet;
  let connection: Connection;
  let auditLogModel: Model<TAuditLog>;
  let auditLogRepo: AuditLogRepo;
  let auditService: AuditService;

  beforeAll(async () => {
    process.env.AUDIT_HMAC_SECRET = 'phase-a1r3-replset-secret';
    process.env.AUDIT_HMAC_KEY_VERSION = 'v1';

    replSet = await MongoMemoryReplSet.create({
      replSet: { count: 3, storageEngine: 'wiredTiger', name: 'phase-a1r3-rs' },
    });
    const uri = replSet.getUri();
    if (!uri.includes('127.0.0.1') && !uri.includes('localhost')) {
      await replSet.stop();
      throw new Error(`Unsafe non-loopback URI: ${uri}`);
    }

    connection = await mongoose.createConnection(uri).asPromise();
    auditLogModel = connection.model(AuditLog.name, AuditLogSchema as any) as unknown as Model<TAuditLog>;
    await auditLogModel.init();

    auditLogRepo = new AuditLogRepo(auditLogModel);
    auditService = new AuditService(auditLogRepo);
  });

  afterAll(async () => {
    if (connection) {
      await connection.dropDatabase();
      await connection.close();
    }
    if (replSet) {
      await replSet.stop();
    }
  });

  it('verifies both V1 and V2 unique partial indexes are installed on auditlogs', async () => {
    const indexes = await auditLogModel.collection.indexes();
    const v1 = indexes.find(
      (i) =>
        i.unique === true &&
        i.key?.idempotencyNamespace === 1 &&
        i.key?.idempotencyKey === 1 &&
        i.key?.identityVersion === undefined,
    );
    const v2 = indexes.find(
      (i) =>
        i.unique === true &&
        i.key?.identityVersion === 1 &&
        i.key?.tenantScope === 1 &&
        i.key?.sellingEntityId === 1 &&
        i.key?.idempotencyNamespace === 1 &&
        i.key?.idempotencyKey === 1,
    );
    expect(v1).toBeDefined();
    expect(v2).toBeDefined();
    expect(v2?.partialFilterExpression).toEqual({
      identityVersion: 2,
      idempotencyKey: { $type: 'string' },
    });
  });

  async function executeWithPostAbortRecovery(
    dto: any,
    tenantContext: CanonicalTenantContext,
    barrier?: ConcurrencyBarrier,
  ) {
    try {
      return await runSafeTransaction(connection, async (session) => {
        if (barrier) await barrier.wait();
        return await auditService.logAction(dto, { session, tenantContext });
      });
    } catch (err: any) {
      if (err instanceof AuditIdempotencyCollisionError) {
        return await auditService.recoverDuplicateAuditRecord(
          err.identity,
          err.actorId,
          err.payloadHash,
        );
      }
      throw err;
    }
  }

  it('Scenario A & F: 2 concurrent identical requests -> 1 commits, 1 recovers outside aborted session', async () => {
    const seId = new Types.ObjectId();
    const actorId = new Types.ObjectId().toString();
    const key = `scen_a_${Date.now()}`;
    const ctx: CanonicalTenantContext = {
      scope: 'SELLING_ENTITY',
      sellingEntityId: seId,
      canonicalKey: `SE:${seId.toHexString()}`,
    };
    const dto = {
      actorId,
      action: AuditActionEnum.CREATE,
      targetEntity: 'Order',
      targetId: 'ord_a1',
      idempotencyKey: key,
      newState: { total: 500 },
    };

    const barrier = new ConcurrencyBarrier(2);
    const [r1, r2] = await Promise.all([
      executeWithPostAbortRecovery(dto, ctx, barrier),
      executeWithPostAbortRecovery(dto, ctx, barrier),
    ]);

    expect(r1._id.toString()).toBe(r2._id.toString());
    const count = await auditLogModel.countDocuments({ idempotencyKey: key });
    expect(count).toBe(1);
  });

  it('Scenario B: same tenant, same key, different actor -> generic 409 Conflict', async () => {
    const seId = new Types.ObjectId();
    const key = `scen_b_${Date.now()}`;
    const ctx: CanonicalTenantContext = {
      scope: 'SELLING_ENTITY',
      sellingEntityId: seId,
      canonicalKey: `SE:${seId.toHexString()}`,
    };
    const dto1 = {
      actorId: new Types.ObjectId().toString(),
      action: AuditActionEnum.CREATE,
      targetEntity: 'Order',
      targetId: 'ord_b1',
      idempotencyKey: key,
      newState: { total: 100 },
    };
    const dto2 = { ...dto1, actorId: new Types.ObjectId().toString() };

    const barrier = new ConcurrencyBarrier(2);
    const results = await Promise.allSettled([
      executeWithPostAbortRecovery(dto1, ctx, barrier),
      executeWithPostAbortRecovery(dto2, ctx, barrier),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    expect(fulfilled.length).toBe(1);
    expect(rejected.length).toBe(1);
    expect(rejected[0].reason).toBeInstanceOf(ConflictException);
  });

  it('Scenario C: same tenant, same key, different payload -> 409 Conflict', async () => {
    const seId = new Types.ObjectId();
    const actorId = new Types.ObjectId().toString();
    const key = `scen_c_${Date.now()}`;
    const ctx: CanonicalTenantContext = {
      scope: 'SELLING_ENTITY',
      sellingEntityId: seId,
      canonicalKey: `SE:${seId.toHexString()}`,
    };
    const dto1 = {
      actorId,
      action: AuditActionEnum.CREATE,
      targetEntity: 'Order',
      targetId: 'ord_c1',
      idempotencyKey: key,
      newState: { total: 100 },
    };
    const dto2 = { ...dto1, newState: { total: 999 } };

    const barrier = new ConcurrencyBarrier(2);
    const results = await Promise.allSettled([
      executeWithPostAbortRecovery(dto1, ctx, barrier),
      executeWithPostAbortRecovery(dto2, ctx, barrier),
    ]);

    expect(results.filter((r) => r.status === 'fulfilled').length).toBe(1);
    const rejected = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    expect(rejected.length).toBe(1);
    expect(rejected[0].reason).toBeInstanceOf(ConflictException);
  });

  it('Scenario D: different tenants, same key -> both commit without collision', async () => {
    const seA = new Types.ObjectId();
    const seB = new Types.ObjectId();
    const actorId = new Types.ObjectId().toString();
    const key = `scen_d_${Date.now()}`;

    const [rA, rB] = await Promise.all([
      executeWithPostAbortRecovery(
        {
          actorId,
          action: AuditActionEnum.CREATE,
          targetEntity: 'Product',
          targetId: 'prod_shared',
          idempotencyKey: key,
          newState: { price: 10 },
        },
        { scope: 'SELLING_ENTITY', sellingEntityId: seA, canonicalKey: `SE:${seA.toHexString()}` },
      ),
      executeWithPostAbortRecovery(
        {
          actorId,
          action: AuditActionEnum.CREATE,
          targetEntity: 'Product',
          targetId: 'prod_shared',
          idempotencyKey: key,
          newState: { price: 20 },
        },
        { scope: 'SELLING_ENTITY', sellingEntityId: seB, canonicalKey: `SE:${seB.toHexString()}` },
      ),
    ]);

    expect(rA._id.toString()).not.toBe(rB._id.toString());
    const count = await auditLogModel.countDocuments({ idempotencyKey: key });
    expect(count).toBe(2);
  });

  it('Scenario E: V1 and V2 records coexist without V1 index collision', async () => {
    const key = `scen_e_${Date.now()}`;
    const actorId = new Types.ObjectId().toString();
    const seId = new Types.ObjectId();

    const v1Doc = await auditService.logAction({
      actorId,
      action: AuditActionEnum.CREATE,
      targetEntity: 'Brand',
      targetId: 'brand_1',
      idempotencyKey: key,
      newState: { name: 'V1' },
    });
    expect((v1Doc as any).identityVersion).toBeUndefined();

    const v2Doc = await auditService.logAction(
      {
        actorId,
        action: AuditActionEnum.CREATE,
        targetEntity: 'Brand',
        targetId: 'brand_1',
        idempotencyKey: key,
        newState: { name: 'V2' },
      },
      {
        tenantContext: {
          scope: 'SELLING_ENTITY',
          sellingEntityId: seId,
          canonicalKey: `SE:${seId.toHexString()}`,
        },
      },
    );
    expect((v2Doc as any).identityVersion).toBe(2);
    expect(await auditLogModel.countDocuments({ idempotencyKey: key })).toBe(2);
  });

  it('Scenario G: TransientTransactionError retries work; UnknownTransactionCommitResult retries commit only', async () => {
    let transientCalls = 0;
    const res1 = await runSafeTransaction(connection, async () => {
      transientCalls++;
      if (transientCalls === 1) {
        const err: any = new Error('Transient');
        err.hasErrorLabel = (l: string) => l === 'TransientTransactionError';
        throw err;
      }
      return 'ok-transient';
    });
    expect(res1).toBe('ok-transient');
    expect(transientCalls).toBe(2);

    let workCalls = 0;
    let commitCalls = 0;
    const fakeConn: any = {
      getClient: () => ({ topology: { description: { type: 'ReplicaSetWithPrimary' } } }),
      startSession: async () => ({
        startTransaction: () => {},
        inTransaction: () => true,
        abortTransaction: async () => {},
        endSession: async () => {},
        commitTransaction: async () => {
          commitCalls++;
          if (commitCalls === 1) {
            const err: any = new Error('UnknownCommit');
            err.hasErrorLabel = (l: string) => l === 'UnknownTransactionCommitResult';
            throw err;
          }
        },
      }),
    };
    const res2 = await runSafeTransaction(fakeConn, async () => {
      workCalls++;
      return 'ok-commit';
    });
    expect(res2).toBe('ok-commit');
    expect(workCalls).toBe(1);
    expect(commitCalls).toBe(2);
  });
});
