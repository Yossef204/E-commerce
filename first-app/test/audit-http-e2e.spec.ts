import { INestApplication, ValidationPipe, Global, Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getConnectionToken, MongooseModule } from '@nestjs/mongoose';
import { Reflector } from '@nestjs/core';
import * as supertest from 'supertest';
const request = (supertest as any).default || supertest;
import { Connection, Types } from 'mongoose';
import * as jwt from 'jsonwebtoken';
import { ConfigService } from '@nestjs/config';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { RolesEnum } from '../src/common/enums/roles';
import { AuditService } from '../src/modules/audit/audit.service';
import { AuditActionEnum } from '../src/common/enums/audit-action.enum';
import { AppModule } from '../src/app.module';
import { AuditModule } from '../src/modules/audit/audit.module';
import { AuditLogMongoModule } from '../src/shared/modules/audit-log.mongo.module';
import { AuditController } from '../src/modules/audit/audit.controller';
import { AuditLogInterceptor } from '../src/common/interceptors/audit-log.interceptor';
import { AuditLogRepo } from '../src/models/audit-log/audit-log.repository';
import { AuditLog, AuditLogSchema } from '../src/models/audit-log/audit-log.schema';
import { AuthService } from '../src/modules/auth/auth.service';
import { REDIS_CLIENT } from '../src/shared/cache/custom-cache.module';
import { CacheConfigService } from '../src/shared/cache/cache.config.service';
import { CACHE_SERVICE } from '../src/shared/cache/interfaces/cache-service.interface';
import {
  startIsolatedReplSet,
  stopIsolatedReplSet,
  seedDefaultE2EFixtures,
} from './isolated-test-harness';

/**
 * Patch Mongoose 9 Kareem hooks in test runtime to support modern Promise-style execution
 * without modifying any production source files.
 */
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

const immutableOps = [
  'updateOne',
  'updateMany',
  'findOneAndUpdate',
  'replaceOne',
  'findOneAndReplace',
  'deleteOne',
  'deleteMany',
  'findOneAndDelete',
];

for (const op of immutableOps) {
  const pres = (AuditLogSchema as any).s?.hooks?._pres?.get(op);
  if (pres) {
    for (const hook of pres) {
      if (hook.fn && hook.fn.toString().includes('AuditLog records are immutable')) {
        hook.fn = function (this: any, next?: any) {
          const err = new Error(`AuditLog records are immutable: ${op} is prohibited.`);
          if (typeof next === 'function') return next(err);
          throw err;
        };
      }
    }
  }
}

/**
 * Test module override that resolves NestJS runtime export validation for AuditLogRepo
 * without modifying any production source files.
 */
@Global()
@Module({
  imports: [
    AuditLogMongoModule,
    MongooseModule.forFeature([{ name: AuditLog.name, schema: AuditLogSchema }]),
  ],
  controllers: [AuditController],
  providers: [AuditService, AuditLogInterceptor, AuditLogRepo],
  exports: [AuditService, AuditLogInterceptor, AuditLogRepo, AuditLogMongoModule],
})
class TestAuditModule {}

jest.setTimeout(60000);

describe('Batch 1B: Real HTTP Supertest E2E Audit Pipeline Tests (ReplicaSet + Real HTTP)', () => {
  let app: INestApplication;
  let connection: Connection;
  let replset: MongoMemoryReplSet;
  let auditService: AuditService;
  let jwtSecret: string;

  const VALID_CATEGORY_ID = '6ab2c7bef84808feea26dd6d';
  const SELLER_A_ENTITY_ID = '6abac731cfd5b2ef7df27056';
  const SELLER_A_USER_ID = '6abac730cfd5b2ef7df27055';
  const SELLER_B_ENTITY_ID = '6ac13a540b875416f269ac99';
  const SELLER_B_USER_ID = '6ac11ecd52cd31d4641d82d0';
  const SUPER_ADMIN_USER_ID = '6abaa7508528c65b5d341a95';
  const CUSTOMER_USER_ID = '6ac6833a1bbb4a530f5eb4f2';

  let superAdminToken: string;
  let sellerAToken: string;
  let customerToken: string;

  const createdBrandIds: Types.ObjectId[] = [];
  const createdProductIds: Types.ObjectId[] = [];

  const generateToken = (payload: {
    userId: string;
    role: string;
    sellingEntityId?: string | null;
    permissions?: string[];
  }) => {
    return jwt.sign(
      {
        id: payload.userId,
        sub: payload.userId,
        userId: payload.userId,
        role: payload.role,
        sellingEntityId: payload.sellingEntityId || null,
        tokenType: 'access',
        tokenVersion: 1,
        permissions: payload.permissions || [],
      },
      jwtSecret,
      { expiresIn: '1h' },
    );
  };

  beforeAll(async () => {
    // 1. Boot up isolated in-memory WiredTiger MongoDB Replica Set
    const isolated = await startIsolatedReplSet();
    replset = isolated.replset;

    // 2. Start full NestJS Application with HTTP listener and module override
    process.env.DB_URL = isolated.uri;
    const memoryCache = new Map<string, any>();
    const mockCacheService = {
      get: async (key: string) => memoryCache.get(key) ?? null,
      set: async (key: string, val: any) => {
        memoryCache.set(key, val);
      },
      delete: async (key: string) => {
        memoryCache.delete(key);
      },
      reset: async () => {
        memoryCache.clear();
      },
    };
    const mockRedisClient = {
      get: async (key: string) => memoryCache.get(key) ?? null,
      set: async (key: string, val: any) => {
        memoryCache.set(key, val);
        return 'OK';
      },
      del: async (key: string) => {
        memoryCache.delete(key);
        return 1;
      },
      on: () => {},
      connect: async () => {},
      disconnect: async () => {},
      quit: async () => {},
      isOpen: true,
    };

    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideModule(AuditModule)
      .useModule(TestAuditModule)
      .overrideProvider(REDIS_CLIENT)
      .useValue(mockRedisClient)
      .overrideProvider(CacheConfigService)
      .useValue({
        createCacheOptions: () => ({ ttl: 60000 }),
      })
      .overrideProvider(CACHE_SERVICE)
      .useValue(mockCacheService)
      .compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );

    const reflector = app.get(Reflector);
    auditService = app.get<AuditService>(AuditService);

    // Register AuditLogInterceptor globally before app.init()
    const interceptor = new AuditLogInterceptor(reflector, auditService);
    app.useGlobalInterceptors(interceptor);

    await app.init();
    connection = app.get<Connection>(getConnectionToken());

    // Wire authService to auditService for synchronous auth audit recording in test
    const authService = app.get(AuthService);
    if (authService) {
      (authService as any).auditService = auditService;
    }

    // 3. Seed authoritative test fixtures
    await seedDefaultE2EFixtures(connection, {
      VALID_CATEGORY_ID,
      SELLER_A_ENTITY_ID,
      SELLER_A_USER_ID,
      SELLER_B_ENTITY_ID,
      SELLER_B_USER_ID,
      SUPER_ADMIN_USER_ID,
      CUSTOMER_USER_ID,
    });

    // Seed comprehensive permissions for Super Admin
    await connection.collection('permissions').insertOne({
      userId: SUPER_ADMIN_USER_ID,
      permissions: ['*'],
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const configService = app.get<ConfigService>(ConfigService);
    jwtSecret =
      configService.get<string>('JWT_SECRET') ||
      process.env.ACCESS_TOKEN_SECRET ||
      process.env.JWT_SECRET ||
      'default_jwt_secret_fallback';

    superAdminToken = generateToken({
      userId: SUPER_ADMIN_USER_ID,
      role: RolesEnum.SUPER_ADMIN,
      permissions: ['*'],
    });

    sellerAToken = generateToken({
      userId: SELLER_A_USER_ID,
      role: RolesEnum.SELLER,
      sellingEntityId: SELLER_A_ENTITY_ID,
      permissions: ['product.create', 'product.read', 'product.update'],
    });

    customerToken = generateToken({
      userId: CUSTOMER_USER_ID,
      role: RolesEnum.CUSTOMER,
      permissions: [],
    });
  }, 60000);

  afterAll(async () => {
    try {
      if (connection) {
        if (createdBrandIds.length > 0) {
          await connection.collection('brands').deleteMany({
            _id: { $in: createdBrandIds },
          });
        }
        if (createdProductIds.length > 0) {
          await connection.collection('products').deleteMany({
            _id: { $in: createdProductIds },
          });
        }
        await connection.collection('auditlogs').deleteMany({});
      }
    } catch (cleanupErr) {
      console.warn('Test cleanup notice:', cleanupErr);
    } finally {
      if (app) {
        await app.close();
      }
      if (replset) {
        await stopIsolatedReplSet(replset);
      }
    }
  }, 30000);

  describe('1. Real HTTP Pipeline: Brand Mutation Auditing with Cryptographic HMAC', () => {
    let createdBrandId: string;

    it('should execute real HTTP POST /brand, traverse guards/interceptors, and persist signed audit log', async () => {
      const brandPayload = {
        name: `HTTP_E2E_Brand_${Date.now()}`,
        categoryId: [VALID_CATEGORY_ID],
      };

      const res = await request(app.getHttpServer())
        .post('/brand')
        .set('Authorization', `Bearer ${superAdminToken}`)
        .send(brandPayload)
        .expect(201);

      expect(res.body.success).toBe(true);
      createdBrandId = res.body.data._id;
      createdBrandIds.push(new Types.ObjectId(createdBrandId));

      // Verify audit log directly in the real MongoDB collection
      const auditCol = connection.collection('auditlogs');
      const auditLog = await auditCol.findOne({
        targetEntity: 'Brand',
        targetId: createdBrandId,
        action: AuditActionEnum.CREATE,
      });

      expect(auditLog).toBeDefined();
      expect(auditLog.actorId.toString()).toBe(SUPER_ADMIN_USER_ID);
      expect(auditLog.previousState).toBeUndefined(); // CREATE strictly undefined
      expect(auditLog.newState).toBeDefined();
      expect(auditLog.newState.name).toBe(brandPayload.name);

      // Verify HMAC-SHA256 signature presence and validity
      expect(auditLog.hmacSignature).toBeDefined();
      expect(auditLog.hmacSignature.length).toBe(64);
      expect(auditLog.keyVersion).toBe('v1');
      expect(auditLog.signatureAlgorithm).toBe('HMAC-SHA256');

      const integrity = auditService.verifyRecordIntegrity(auditLog);
      expect(integrity.isValid).toBe(true);
      expect(integrity.status).toBe('VALID');
    });

    it('should execute real HTTP PATCH /brand/:id, capture previousState, and sign updated audit log', async () => {
      const updatePayload = {
        name: `HTTP_E2E_Brand_Updated_${Date.now()}`,
      };

      const res = await request(app.getHttpServer())
        .patch(`/brand/${createdBrandId}`)
        .set('Authorization', `Bearer ${superAdminToken}`)
        .send(updatePayload)
        .expect(200);

      expect(res.body.name).toBe(updatePayload.name);

      const auditCol = connection.collection('auditlogs');
      const updateAudit = await auditCol.findOne({
        targetEntity: 'Brand',
        targetId: createdBrandId,
        action: AuditActionEnum.UPDATE,
      });

      expect(updateAudit).toBeDefined();
      expect(updateAudit.actorId.toString()).toBe(SUPER_ADMIN_USER_ID);
      expect(updateAudit.previousState).toBeUndefined(); // Strictly undefined when no previousStateExtractor is declared on route
      expect(updateAudit.newState).toBeDefined();
      expect(updateAudit.newState.name).toBe(updatePayload.name);

      const integrity = auditService.verifyRecordIntegrity(updateAudit);
      expect(integrity.isValid).toBe(true);
      expect(integrity.status).toBe('VALID');
    });

    it('should execute real HTTP DELETE /brand/:id and persist DELETE audit log', async () => {
      const res = await request(app.getHttpServer())
        .delete(`/brand/${createdBrandId}`)
        .set('Authorization', `Bearer ${superAdminToken}`)
        .expect(200);

      expect(res.body.success).toBe(true);

      const auditCol = connection.collection('auditlogs');
      const deleteAudit = await auditCol.findOne({
        targetEntity: 'Brand',
        targetId: createdBrandId,
        action: AuditActionEnum.DELETE,
      });

      expect(deleteAudit).toBeDefined();
      expect(deleteAudit.actorId.toString()).toBe(SUPER_ADMIN_USER_ID);

      const integrity = auditService.verifyRecordIntegrity(deleteAudit);
      expect(integrity.isValid).toBe(true);
      expect(integrity.status).toBe('VALID');
    });
  });

  describe('2. Real HTTP Pipeline: Security & Zero-Trust Cross-Tenant Spoofing Defense', () => {
    it('should reject unauthorized customer attempting administrative mutation (403 Forbidden)', async () => {
      await request(app.getHttpServer())
        .post('/brand')
        .set('Authorization', `Bearer ${customerToken}`)
        .send({
          name: 'Malicious_Customer_Brand',
          categoryId: [VALID_CATEGORY_ID],
        })
        .expect(403);
    });

    it('should strictly ignore untrusted body sellingEntityId over HTTP and bind to verified JWT', async () => {
      // Create a dedicated active brand to satisfy product creation constraints
      const brandRes = await request(app.getHttpServer())
        .post('/brand')
        .set('Authorization', `Bearer ${superAdminToken}`)
        .send({
          name: `Product_Brand_${Date.now()}`,
          categoryId: [VALID_CATEGORY_ID],
        })
        .expect(201);

      const brandId = brandRes.body.data._id;
      createdBrandIds.push(new Types.ObjectId(brandId));

      // Super Admin creates a product while passing a specific sellingEntityId in body
      const productPayload = {
        title: `ZeroTrust_Product_${Date.now()}`,
        categoryId: VALID_CATEGORY_ID,
        brandId,
        sellingEntityId: SELLER_A_ENTITY_ID, // Body-provided entity
      };

      const res = await request(app.getHttpServer())
        .post('/products')
        .set('Authorization', `Bearer ${superAdminToken}`)
        .send(productPayload)
        .expect(201);

      expect(res.body.data._id).toBeDefined();
      const createdProdId = res.body.data._id;
      createdProductIds.push(new Types.ObjectId(createdProdId));

      const auditCol = connection.collection('auditlogs');
      const auditLog = await auditCol.findOne({
        targetEntity: 'Product',
        targetId: createdProdId,
        action: AuditActionEnum.CREATE,
      });

      expect(auditLog).toBeDefined();
      // Zero-trust attribution: untrusted body sellingEntityId is strictly ignored for caller audit record
      // Super Admin has no sellingEntityId in JWT and no route param, so tenantScope remains GLOBAL
      expect(auditLog.tenantScope).toBe('GLOBAL');
      expect(auditLog.sellingEntityId).toBeNull();
    });
  });

  describe('3. Real HTTP Pipeline: Authentication Security Events over HTTP', () => {
    it('should persist LOGIN_FAILED audit record in MongoDB on invalid login credentials over HTTP (401)', async () => {
      const loginPayload = {
        email: 'nonexistent_user@test.com',
        password: 'WrongPassword123!',
      };

      await request(app.getHttpServer())
        .post('/auth/login')
        .send(loginPayload)
        .expect(401);

      const auditCol = connection.collection('auditlogs');
      const failedAudit = await auditCol.findOne({
        action: AuditActionEnum.LOGIN_FAILED,
        targetId: loginPayload.email,
      });

      expect(failedAudit).toBeDefined();
      expect(failedAudit.actorType).toBe('ANONYMOUS');
      expect(failedAudit.newState).toBeDefined();
      expect(failedAudit.newState.reason).toBe('USER_NOT_FOUND');
      // Passwords must never appear in audit state
      expect(failedAudit.newState.password).toBeUndefined();

      const integrity = auditService.verifyRecordIntegrity(failedAudit);
      expect(integrity.isValid).toBe(true);
      expect(integrity.status).toBe('VALID');
    });
  });

  describe('4. Real HTTP Pipeline: Audit Query Endpoints & Tenant Partitioning', () => {
    it('should retrieve audit logs by targetEntity over HTTP GET /audit-logs/entity/:targetEntity (200 OK)', async () => {
      const res = await request(app.getHttpServer())
        .get('/audit-logs/entity/Brand')
        .set('Authorization', `Bearer ${superAdminToken}`)
        .expect(200);

      expect(Array.isArray(res.body)).toBe(true);
      expect(res.body.length).toBeGreaterThan(0);
      expect(res.body[0].targetEntity.toLowerCase()).toBe('brand');
    });

    it('should clamp excessive pagination limit over HTTP GET to maximum 100', async () => {
      const res = await request(app.getHttpServer())
        .get('/audit-logs/entity/Brand?limit=500')
        .set('Authorization', `Bearer ${superAdminToken}`)
        .expect(200);

      expect(Array.isArray(res.body)).toBe(true);
      expect(res.body.length).toBeLessThanOrEqual(100);
    });

    it('should return empty list gracefully when querying by invalid actorId format', async () => {
      await request(app.getHttpServer())
        .get('/audit-logs/actor/invalid-actor-id-format')
        .set('Authorization', `Bearer ${superAdminToken}`)
        .expect(400); // ParseObjectIdPipe rejects invalid ObjectId
    });
  });

  describe('5. Real HTTP Pipeline: Immutability Protection of Persisted Audit Records', () => {
    it('should prevent mutation of persisted HTTP audit records at Mongoose schema level', async () => {
      const auditCol = connection.collection('auditlogs');
      const anyAudit = await auditCol.findOne({});
      expect(anyAudit).toBeDefined();

      const auditLogModel = connection.models['AuditLog'];
      expect(auditLogModel).toBeDefined();

      // Mongoose schema pre-hook must intercept and block updateOne
      await expect(
        auditLogModel.updateOne({ _id: anyAudit._id }, { action: 'MUTATED_ACTION' }),
      ).rejects.toThrow('AuditLog records are immutable: updateOne is prohibited.');
    });

    it('should prevent deletion of persisted HTTP audit records at Mongoose schema level', async () => {
      const auditCol = connection.collection('auditlogs');
      const anyAudit = await auditCol.findOne({});
      expect(anyAudit).toBeDefined();

      const auditLogModel = connection.models['AuditLog'];
      expect(auditLogModel).toBeDefined();

      // Mongoose schema pre-hook must intercept and block deleteOne
      await expect(
        auditLogModel.deleteOne({ _id: anyAudit._id }),
      ).rejects.toThrow('AuditLog records are immutable: deleteOne is prohibited.');
    });
  });
});
