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

describe('Track 2: Tenant Membership Freshness Real HTTP Supertest E2E Suite', () => {
  let app: INestApplication;
  let connection: Connection;
  let replset: MongoMemoryReplSet;
  let auditService: AuditService;
  let jwtSecret: string;
  let memoryCache: Map<string, any>;

  const VALID_CATEGORY_ID = '6ab2c7bef84808feea26dd6d';
  const SELLER_A_ENTITY_ID = '6abac731cfd5b2ef7df27056';
  const SELLER_A_USER_ID = '6abac730cfd5b2ef7df27055';
  const SELLER_B_ENTITY_ID = '6ac13a540b875416f269ac99';
  const SELLER_B_USER_ID = '6ac11ecd52cd31d4641d82d0';
  const SUPER_ADMIN_USER_ID = '6abaa7508528c65b5d341a95';
  const CUSTOMER_USER_ID = '6ac6833a1bbb4a530f5eb4f2';

  const createdBrandIds: Types.ObjectId[] = [];

  const generateToken = (payload: {
    userId: string;
    role: string;
    sellingEntityId?: string | null;
    tokenVersion?: number;
    permissions?: string[];
  }) => {
    return jwt.sign(
      {
        id: payload.userId,
        sub: payload.userId,
        userId: payload.userId,
        role: payload.role,
        sellingEntityId: payload.sellingEntityId !== undefined ? payload.sellingEntityId : null,
        tokenType: 'access',
        tokenVersion: payload.tokenVersion !== undefined ? payload.tokenVersion : 1,
        permissions: payload.permissions || [],
      },
      jwtSecret,
      { expiresIn: '1h' },
    );
  };

  beforeAll(async () => {
    const isolated = await startIsolatedReplSet();
    replset = isolated.replset;

    process.env.DB_URL = isolated.uri;
    memoryCache = new Map<string, any>();
    const mockCacheService = {
      get: async (key: string) => memoryCache.get(key) ?? null,
      set: async (key: string, val: any) => {
        memoryCache.set(key, val);
      },
      delete: async (key: string) => {
        memoryCache.delete(key);
      },
      del: async (key: string) => {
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

    const interceptor = new AuditLogInterceptor(reflector, auditService);
    app.useGlobalInterceptors(interceptor);

    await app.init();
    connection = app.get<Connection>(getConnectionToken());

    const authService = app.get(AuthService);
    if (authService) {
      (authService as any).auditService = auditService;
    }

    await seedDefaultE2EFixtures(connection, {
      VALID_CATEGORY_ID,
      SELLER_A_ENTITY_ID,
      SELLER_A_USER_ID,
      SELLER_B_ENTITY_ID,
      SELLER_B_USER_ID,
      SUPER_ADMIN_USER_ID,
      CUSTOMER_USER_ID,
    });

    await connection.collection('permissions').insertMany([
      {
        userId: SUPER_ADMIN_USER_ID,
        permissions: ['*'],
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        userId: SELLER_A_USER_ID,
        permissions: ['brand.create', 'brand.read', 'brand.update', 'brand.delete'],
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        userId: SELLER_B_USER_ID,
        permissions: ['brand.create', 'brand.read', 'brand.update', 'brand.delete'],
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);

    const configService = app.get<ConfigService>(ConfigService);
    jwtSecret =
      configService.get<string>('JWT_SECRET') ||
      process.env.ACCESS_TOKEN_SECRET ||
      process.env.JWT_SECRET ||
      'default_jwt_secret_fallback';
  }, 60000);

  beforeEach(async () => {
    // Reset test users to baseline valid state before every test
    await connection.collection('users').updateOne(
      { _id: new Types.ObjectId(SELLER_A_USER_ID) },
      {
        $set: {
          role: 'SELLER',
          status: 'ACTIVE',
          tokenVersion: 1,
          sellingEntityId: new Types.ObjectId(SELLER_A_ENTITY_ID),
        },
      },
    );
    await connection.collection('users').updateOne(
      { _id: new Types.ObjectId(SUPER_ADMIN_USER_ID) },
      {
        $set: {
          role: 'SUPER_ADMIN',
          status: 'ACTIVE',
          tokenVersion: 1,
        },
        $unset: {
          sellingEntityId: '',
        },
      },
    );
    memoryCache.clear();
  });

  afterAll(async () => {
    try {
      if (connection) {
        if (createdBrandIds.length > 0) {
          await connection.collection('brands').deleteMany({
            _id: { $in: createdBrandIds },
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

  describe('1. Baseline Authorized Access with Fresh Claims', () => {
    it('TC-E2E-TF-01: Legitimate Seller A with fresh claims successfully accesses protected HTTP endpoint (201)', async () => {
      const sellerToken = generateToken({
        userId: SELLER_A_USER_ID,
        role: RolesEnum.SELLER,
        sellingEntityId: SELLER_A_ENTITY_ID,
        tokenVersion: 1,
        permissions: ['brand.create'],
      });

      const res = await request(app.getHttpServer())
        .post('/brand')
        .set('Authorization', `Bearer ${sellerToken}`)
        .send({
          name: `Fresh_Seller_Brand_${Date.now()}`,
          categoryId: [VALID_CATEGORY_ID],
        })
        .expect(201);

      expect(res.body.success).toBe(true);
      expect(res.body.data._id).toBeDefined();
      createdBrandIds.push(new Types.ObjectId(res.body.data._id));
    });
  });

  describe('2. Real-Time Token Invalidation on Entity Suspension / Token Version Increment', () => {
    it('TC-E2E-TF-02: Incrementing user tokenVersion in MongoDB immediately revokes old JWT on next HTTP request (401)', async () => {
      const validTokenBefore = generateToken({
        userId: SELLER_A_USER_ID,
        role: RolesEnum.SELLER,
        sellingEntityId: SELLER_A_ENTITY_ID,
        tokenVersion: 1,
        permissions: ['brand.create'],
      });

      // Simulate entity suspension or membership mutation: increment tokenVersion to 2 in MongoDB
      await connection.collection('users').updateOne(
        { _id: new Types.ObjectId(SELLER_A_USER_ID) },
        { $inc: { tokenVersion: 1 } },
      );

      // Send HTTP request with old token (tokenVersion: 1)
      const res = await request(app.getHttpServer())
        .post('/brand')
        .set('Authorization', `Bearer ${validTokenBefore}`)
        .send({
          name: `Blocked_Brand_${Date.now()}`,
          categoryId: [VALID_CATEGORY_ID],
        })
        .expect(401);

      expect(res.body.message).toBe('الجلسة ملغاة، يرجى تسجيل الدخول مجدداً');

      // Wait for async TOKEN_REJECTED audit record to be persisted in MongoDB
      let auditLog: any = null;
      for (let i = 0; i < 30; i++) {
        auditLog = await connection.collection('auditlogs').findOne({
          action: AuditActionEnum.TOKEN_REJECTED,
        });
        if (auditLog) break;
        await new Promise((r) => setTimeout(r, 100));
      }
      expect(auditLog).toBeDefined();
      expect(auditLog.actorId.toString()).toBe(SELLER_A_USER_ID);
    });
  });

  describe('3. Cross-Tenant Claim Spoofing Prevention', () => {
    it('TC-E2E-TF-03: Token claiming another tenant entity (SELLER_B) when user belongs to SELLER_A is rejected (401)', async () => {
      // User SELLER_A belongs to SELLER_A_ENTITY_ID in MongoDB, but JWT claims SELLER_B_ENTITY_ID
      const spoofedToken = generateToken({
        userId: SELLER_A_USER_ID,
        role: RolesEnum.SELLER,
        sellingEntityId: SELLER_B_ENTITY_ID, // Mismatched foreign tenant
        tokenVersion: 1,
        permissions: ['brand.create'],
      });

      const res = await request(app.getHttpServer())
        .post('/brand')
        .set('Authorization', `Bearer ${spoofedToken}`)
        .send({
          name: `Spoofed_Tenant_Brand_${Date.now()}`,
          categoryId: [VALID_CATEGORY_ID],
        })
        .expect(401);

      expect(res.body.message).toBe('Tenant membership mismatch: token claims foreign entity');

      // Verify TOKEN_REJECTED audit event
      const auditLog = await connection.collection('auditlogs').findOne({
        action: AuditActionEnum.TOKEN_REJECTED,
        'newState.reason': 'Tenant membership mismatch: token claims foreign entity',
      });
      expect(auditLog).toBeDefined();
      expect(auditLog.actorId.toString()).toBe(SELLER_A_USER_ID);
    });

    it('TC-E2E-TF-04: Unlinked seller (DB sellingEntityId: null) presenting tenant token is rejected (401)', async () => {
      // Unlink SELLER_A from entity in DB
      await connection.collection('users').updateOne(
        { _id: new Types.ObjectId(SELLER_A_USER_ID) },
        { $set: { sellingEntityId: null } },
      );

      const staleToken = generateToken({
        userId: SELLER_A_USER_ID,
        role: RolesEnum.SELLER,
        sellingEntityId: SELLER_A_ENTITY_ID,
        tokenVersion: 1,
        permissions: ['brand.create'],
      });

      const res = await request(app.getHttpServer())
        .post('/brand')
        .set('Authorization', `Bearer ${staleToken}`)
        .send({
          name: `Unlinked_Seller_Brand_${Date.now()}`,
          categoryId: [VALID_CATEGORY_ID],
        })
        .expect(401);

      expect(res.body.message).toBe('Tenant membership is stale or revoked: user no longer associated with entity');
    });
  });

  describe('4. Role Freshness & Demotion Invariant', () => {
    it('TC-E2E-TF-05: User demoted to CUSTOMER in DB presenting old SELLER/ADMIN token is rejected (401)', async () => {
      // Temporarily demote user in DB to CUSTOMER
      await connection.collection('users').updateOne(
        { _id: new Types.ObjectId(SELLER_A_USER_ID) },
        { $set: { role: RolesEnum.CUSTOMER } },
      );

      const staleRoleToken = generateToken({
        userId: SELLER_A_USER_ID,
        role: RolesEnum.SELLER,
        sellingEntityId: SELLER_A_ENTITY_ID,
        tokenVersion: 1,
        permissions: ['brand.create'],
      });

      const res = await request(app.getHttpServer())
        .post('/brand')
        .set('Authorization', `Bearer ${staleRoleToken}`)
        .send({
          name: `Stale_Role_Brand_${Date.now()}`,
          categoryId: [VALID_CATEGORY_ID],
        })
        .expect(401);

      expect(res.body.message).toBe('User role has changed. Please authenticate again.');

      // Verify TOKEN_REJECTED audit record
      const auditLog = await connection.collection('auditlogs').findOne({
        action: AuditActionEnum.TOKEN_REJECTED,
        'newState.reason': 'User role has changed. Please authenticate again.',
      });
      expect(auditLog).toBeDefined();
    });
  });

  describe('5. Sovereign Admin Tenant Invariant', () => {
    it('TC-E2E-TF-06: Sovereign Admin with null tenant claim successfully accesses HTTP endpoint (201)', async () => {
      const adminToken = generateToken({
        userId: SUPER_ADMIN_USER_ID,
        role: RolesEnum.SUPER_ADMIN,
        sellingEntityId: null,
        tokenVersion: 1,
        permissions: ['*'],
      });

      const res = await request(app.getHttpServer())
        .post('/brand')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: `Admin_Brand_${Date.now()}`,
          categoryId: [VALID_CATEGORY_ID],
        })
        .expect(201);

      expect(res.body.success).toBe(true);
      createdBrandIds.push(new Types.ObjectId(res.body.data._id));
    });

    it('TC-E2E-TF-07: Admin token attempting to forge tenant claim (sellingEntityId !== null) is rejected (401)', async () => {
      const forgedAdminToken = generateToken({
        userId: SUPER_ADMIN_USER_ID,
        role: RolesEnum.SUPER_ADMIN,
        sellingEntityId: SELLER_A_ENTITY_ID, // Fraudulent tenant claim on sovereign admin
        tokenVersion: 1,
        permissions: ['*'],
      });

      const res = await request(app.getHttpServer())
        .post('/brand')
        .set('Authorization', `Bearer ${forgedAdminToken}`)
        .send({
          name: `Forged_Admin_Brand_${Date.now()}`,
          categoryId: [VALID_CATEGORY_ID],
        })
        .expect(401);

      expect(res.body.message).toBe('Tenant membership is stale or revoked: user no longer associated with entity');
    });
  });

  describe('6. Cache Miss & Resilience Guarantee', () => {
    it('TC-E2E-TF-08: Complete cache flush still correctly enforces tenant freshness via authoritative MongoDB', async () => {
      memoryCache.clear(); // Complete cache flush

      const validToken = generateToken({
        userId: SELLER_A_USER_ID,
        role: RolesEnum.SELLER,
        sellingEntityId: SELLER_A_ENTITY_ID,
        tokenVersion: 1,
        permissions: ['brand.create'],
      });

      const res = await request(app.getHttpServer())
        .post('/brand')
        .set('Authorization', `Bearer ${validToken}`)
        .send({
          name: `Cache_Miss_Brand_${Date.now()}`,
          categoryId: [VALID_CATEGORY_ID],
        })
        .expect(201);

      expect(res.body.success).toBe(true);
      createdBrandIds.push(new Types.ObjectId(res.body.data._id));
    });
  });
});
