import { InternalServerErrorException } from '@nestjs/common';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import mongoose, { Connection, Model, Types } from 'mongoose';
import { AuditLog, AuditLogSchema, TAuditLog } from '../src/models/audit-log/audit-log.schema';
import { AuditLogRepo } from '../src/models/audit-log/audit-log.repository';
import { AuditService, CanonicalTenantContext } from '../src/modules/audit/audit.service';
import { AuditActionEnum } from '../src/common/enums/audit-action.enum';
import { runSafeTransaction } from '../src/common/utils/transaction.util';

jest.setTimeout(90000);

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

describe('Batch 1C-R — Order & SellingEntity Transactional Audit Durability', () => {
  let replSet: MongoMemoryReplSet;
  let connection: Connection;
  let auditLogModel: Model<TAuditLog>;
  let auditService: AuditService;

  beforeAll(async () => {
    process.env.AUDIT_HMAC_SECRET = 'batch1cr-replset-secret';
    process.env.AUDIT_HMAC_KEY_VERSION = 'v1';

    replSet = await MongoMemoryReplSet.create({
      replSet: { count: 3, storageEngine: 'wiredTiger', name: 'batch1cr-rs' },
    });
    const uri = replSet.getUri();
    if (!uri.includes('127.0.0.1') && !uri.includes('localhost')) {
      await replSet.stop();
      throw new Error(`Unsafe non-loopback URI: ${uri}`);
    }

    connection = await mongoose.createConnection(uri).asPromise();
    auditLogModel = connection.model(AuditLog.name, AuditLogSchema as any) as unknown as Model<TAuditLog>;
    await auditLogModel.init();

    const auditLogRepo = new AuditLogRepo(auditLogModel);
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

  it('commits business document and CROSS_TENANT MainOrder audit atomically in same Replica Set transaction', async () => {
    const seA = new Types.ObjectId('aaaaaaaaaaaaaaaaaaaaaaaa');
    const seB = new Types.ObjectId('bbbbbbbbbbbbbbbbbbbbbbbb');
    const orderId = new Types.ObjectId();
    const actorId = new Types.ObjectId().toString();

    const tenantContext: CanonicalTenantContext = {
      scope: 'CROSS_TENANT',
      sellingEntityIds: [seA, seB],
      canonicalKey: `CT:${seA.toHexString()},${seB.toHexString()}`,
    };

    await runSafeTransaction(connection, async (session) => {
      await connection.collection('mainorders').insertOne(
        { _id: orderId, status: 'CONFIRMED' },
        { session },
      );
      await auditService.logAction(
        {
          actorId,
          actorType: 'USER',
          action: AuditActionEnum.STATUS_CHANGE,
          targetEntity: 'MainOrder',
          targetId: orderId.toString(),
          idempotencyKey: `ord_tx_${orderId.toString()}`,
          newState: { status: 'CONFIRMED' },
        },
        { session, tenantContext, subNamespace: 'ORDER_LIFECYCLE' },
      );
    });

    const orderDoc = await connection.collection('mainorders').findOne({ _id: orderId });
    const auditDoc = await auditLogModel.findOne({ targetId: orderId.toString() });
    expect(orderDoc).not.toBeNull();
    expect(auditDoc).not.toBeNull();
    expect((auditDoc as any).tenantScope).toBe('CROSS_TENANT');
    expect((auditDoc as any).identityVersion).toBe(2);
    expect(auditService.verifyRecordIntegrity(auditDoc).status).toBe('VALID');
  });

  it('rolls back business document if in-transaction audit write fails', async () => {
    const orderId = new Types.ObjectId();
    await expect(
      runSafeTransaction(connection, async (session) => {
        await connection.collection('mainorders').insertOne(
          { _id: orderId, status: 'CONFIRMED' },
          { session },
        );
        // Invalid CROSS_TENANT context (< 2 sellers) triggers BadRequestException
        await auditService.logAction(
          {
            actorId: new Types.ObjectId().toString(),
            actorType: 'USER',
            action: AuditActionEnum.STATUS_CHANGE,
            targetEntity: 'MainOrder',
            targetId: orderId.toString(),
          },
          {
            session,
            tenantContext: {
              scope: 'CROSS_TENANT',
              sellingEntityIds: [new Types.ObjectId()],
              canonicalKey: 'CT:invalid',
            },
            subNamespace: 'ORDER_LIFECYCLE',
          },
        );
      }),
    ).rejects.toThrow();

    const orderDoc = await connection.collection('mainorders').findOne({ _id: orderId });
    expect(orderDoc).toBeNull();
  });
});
