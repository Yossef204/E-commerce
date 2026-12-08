import { INestApplication } from '@nestjs/common';
import * as supertest from 'supertest';
const request = (supertest as any).default || supertest;
import { Connection, Types } from 'mongoose';
import * as jwt from 'jsonwebtoken';
import { RolesEnum } from '../src/common/enums/roles';
import { Permission } from '../src/common/enums/permission.enum';
import { ConfigService } from '@nestjs/config';
import {
  startIsolatedReplSet,
  stopIsolatedReplSet,
  createIsolatedTestApp,
} from './isolated-test-harness';
import { MongoMemoryReplSet } from 'mongodb-memory-server';

jest.setTimeout(45000);

/**
 * Frontend/Backend PBAC Parity & Authoritative Backend Enforcement Specification
 *
 * Architecture Note on Frontend Integration:
 * The repository maintains a decoupled architecture with a NestJS backend (`first-app`)
 * and a React/Vite SPA (`first-app-frontend`). The backend Jest runner executes in Node.js
 * without a browser/DOM environment. Genuine cross-layer execution is not supported by
 * this runner; therefore, this specification verifies the authoritative backend integration contract:
 * when an account with platform role 'admin' has a specific permission restricted or revoked
 * in the database, the backend authoritatively fails closed with HTTP 403 Forbidden, proving
 * that client-side route guard state cannot bypass backend enforcement.
 */
describe('Frontend/Backend PBAC Consistency & Authoritative Enforcement (AUTH-SC20)', () => {
  let app: INestApplication;
  let connection: Connection;
  let replset: MongoMemoryReplSet;
  let jwtSecret: string;

  const UNRESTRICTED_ADMIN_ID = new Types.ObjectId();
  const RESTRICTED_ADMIN_ID = new Types.ObjectId();
  const CUSTOMER_ID = new Types.ObjectId();

  let unrestrictedAdminToken: string;
  let restrictedAdminToken: string;
  let customerToken: string;

  const createdCategoryIds: Types.ObjectId[] = [];

  const generateToken = (payload: {
    userId: string;
    role: string;
    permissions?: string[];
  }) => {
    return jwt.sign(
      {
        id: payload.userId,
        sub: payload.userId,
        userId: payload.userId,
        role: payload.role,
        tokenType: 'access',
        tokenVersion: 1,
        permissions: payload.permissions || [],
      },
      jwtSecret,
      { expiresIn: '1h' },
    );
  };

  beforeAll(async () => {
    const isolated = await startIsolatedReplSet();
    replset = isolated.replset;

    const testApp = await createIsolatedTestApp(isolated.uri);
    app = testApp.app;
    connection = testApp.connection;

    const configService = app.get<ConfigService>(ConfigService);
    jwtSecret =
      configService.get<string>('JWT_SECRET') ||
      process.env.ACCESS_TOKEN_SECRET ||
      process.env.JWT_SECRET ||
      'default_jwt_secret_fallback';

    const usersCol = connection.collection('users');
    const permissionsCol = connection.collection('permissions');

    // 1. Seed Unrestricted Platform Admin (Role: 'admin', active status, has platform.super_admin)
    await usersCol.insertOne({
      _id: UNRESTRICTED_ADMIN_ID,
      email: `unrestricted_admin_${Date.now()}@platform.com`,
      role: RolesEnum.ADMIN,
      status: 'ACTIVE',
      tokenVersion: 1,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    await permissionsCol.insertOne({
      userId: UNRESTRICTED_ADMIN_ID,
      permissions: [Permission.PLATFORM_SUPER_ADMIN, Permission.CATEGORY_MANAGE],
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    // 2. Seed Restricted Platform Admin (Role: 'admin', active status, but category.manage and platform.super_admin are revoked)
    await usersCol.insertOne({
      _id: RESTRICTED_ADMIN_ID,
      email: `restricted_admin_${Date.now()}@platform.com`,
      role: RolesEnum.ADMIN,
      status: 'ACTIVE',
      tokenVersion: 1,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    await permissionsCol.insertOne({
      userId: RESTRICTED_ADMIN_ID,
      // Explicitly restricted: only profile read, category.manage is absent
      permissions: [Permission.PROFILE_READ, Permission.ORDER_READ],
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    // 3. Seed Normal Customer
    await usersCol.insertOne({
      _id: CUSTOMER_ID,
      email: `customer_${Date.now()}@test.com`,
      role: RolesEnum.CUSTOMER,
      status: 'ACTIVE',
      tokenVersion: 1,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    // Generate tokens
    unrestrictedAdminToken = generateToken({
      userId: UNRESTRICTED_ADMIN_ID.toHexString(),
      role: RolesEnum.ADMIN,
      permissions: [Permission.PLATFORM_SUPER_ADMIN, Permission.CATEGORY_MANAGE],
    });

    restrictedAdminToken = generateToken({
      userId: RESTRICTED_ADMIN_ID.toHexString(),
      role: RolesEnum.ADMIN,
      permissions: [Permission.PROFILE_READ, Permission.ORDER_READ],
    });

    customerToken = generateToken({
      userId: CUSTOMER_ID.toHexString(),
      role: RolesEnum.CUSTOMER,
      permissions: [Permission.PROFILE_READ_OWN],
    });
  }, 60000);

  afterAll(async () => {
    try {
      if (connection && createdCategoryIds.length > 0) {
        await connection.collection('categories').deleteMany({
          _id: { $in: createdCategoryIds },
        });
      }
      if (connection) {
        await connection.collection('users').deleteMany({
          _id: { $in: [UNRESTRICTED_ADMIN_ID, RESTRICTED_ADMIN_ID, CUSTOMER_ID] },
        });
        await connection.collection('permissions').deleteMany({
          userId: { $in: [UNRESTRICTED_ADMIN_ID, RESTRICTED_ADMIN_ID] },
        });
      }
    } catch (cleanupErr) {
      console.warn('[PARITY_TEST_CLEANUP] Notice during cleanup:', cleanupErr);
    } finally {
      if (app) {
        await app.close();
      }
      if (replset) {
        await stopIsolatedReplSet(replset);
      }
    }
  }, 30000);

  it('1. should allow Unrestricted Platform ADMIN to access sovereign dashboard overview (HTTP 200)', async () => {
    const res = await request(app.getHttpServer())
      .get('/admin/dashboard/overview')
      .set('Authorization', `Bearer ${unrestrictedAdminToken}`);

    expect(res.status).toBe(200);
    expect(res.body).toBeDefined();
  });

  it('2. should authoritatively reject Restricted Platform ADMIN with 403 Forbidden when sovereign permission is revoked', async () => {
    const res = await request(app.getHttpServer())
      .get('/admin/dashboard/overview')
      .set('Authorization', `Bearer ${restrictedAdminToken}`);

    // Backend must fail-closed: without platform.super_admin in DB, policy evaluates false,
    // PermissionsGuard strips sovereign privilege, and access is denied with 403 Forbidden.
    expect(res.status).toBe(403);
    expect(res.body.message || res.body.error).toBeDefined();
  });

  it('3. should reject Customer caller attempting administrative dashboard with 403 Forbidden', async () => {
    const res = await request(app.getHttpServer())
      .get('/admin/dashboard/overview')
      .set('Authorization', `Bearer ${customerToken}`);

    expect(res.status).toBe(403);
  });

  it('4. should reject Unauthenticated caller attempting administrative dashboard with 401 Unauthorized', async () => {
    const res = await request(app.getHttpServer())
      .get('/admin/dashboard/overview');

    expect(res.status).toBe(401);
  });
});
