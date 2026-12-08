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
 * Sovereign Route Access Contract Specification (AUTH-SC12 / AUTH-SC13)
 *
 * Verifies that sovereign administrative endpoints:
 * 1. Grant access exclusively to verified platform ADMIN (representing Super Admin identity).
 * 2. Strictly reject COMPANY_ADMIN with HTTP 403 Forbidden.
 * 3. Strictly reject SELLER with HTTP 403 Forbidden.
 * 4. Strictly reject CUSTOMER with HTTP 403 Forbidden.
 * 5. Strictly reject unauthenticated callers with HTTP 401 Unauthorized.
 */
describe('Sovereign Access Contract E2E Suite (AUTH-SC12 / AUTH-SC13)', () => {
  let app: INestApplication;
  let connection: Connection;
  let replset: MongoMemoryReplSet;
  let jwtSecret: string;

  const PLATFORM_ADMIN_ID = new Types.ObjectId();
  const COMPANY_ADMIN_ID = new Types.ObjectId();
  const SELLER_ID = new Types.ObjectId();
  const CUSTOMER_ID = new Types.ObjectId();
  const SELLING_ENTITY_ID = new Types.ObjectId();

  let platformAdminToken: string;
  let companyAdminToken: string;
  let sellerToken: string;
  let customerToken: string;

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
    const entitiesCol = connection.collection('sellingentities');
    const permissionsCol = connection.collection('permissions');

    // 1. Seed Company Selling Entity
    await entitiesCol.insertOne({
      _id: SELLING_ENTITY_ID,
      name: 'Test Commercial Entity',
      status: 'APPROVED',
      primaryOwnerId: COMPANY_ADMIN_ID,
      type: 'COMPANY',
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    // 2. Seed Platform ADMIN (Super Admin identity)
    await usersCol.insertOne({
      _id: PLATFORM_ADMIN_ID,
      email: `platform_admin_${Date.now()}@platform.com`,
      role: RolesEnum.ADMIN,
      status: 'ACTIVE',
      tokenVersion: 1,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    await permissionsCol.insertOne({
      userId: PLATFORM_ADMIN_ID,
      permissions: [
        Permission.PLATFORM_SUPER_ADMIN,
        Permission.VERIFICATION_DOCUMENT_REVIEW,
        Permission.CATEGORY_MANAGE,
      ],
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    // 3. Seed COMPANY_ADMIN
    await usersCol.insertOne({
      _id: COMPANY_ADMIN_ID,
      email: `company_admin_${Date.now()}@corp.com`,
      role: RolesEnum.COMPANY_ADMIN,
      status: 'ACTIVE',
      sellingEntityId: SELLING_ENTITY_ID,
      tokenVersion: 1,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    // 4. Seed SELLER
    await usersCol.insertOne({
      _id: SELLER_ID,
      email: `seller_${Date.now()}@vendor.com`,
      role: RolesEnum.SELLER,
      status: 'ACTIVE',
      sellingEntityId: SELLING_ENTITY_ID,
      tokenVersion: 1,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    // 5. Seed CUSTOMER
    await usersCol.insertOne({
      _id: CUSTOMER_ID,
      email: `customer_${Date.now()}@shopper.com`,
      role: RolesEnum.CUSTOMER,
      status: 'ACTIVE',
      tokenVersion: 1,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    // Issue tokens
    platformAdminToken = generateToken({
      userId: PLATFORM_ADMIN_ID.toHexString(),
      role: RolesEnum.ADMIN,
      permissions: [
        Permission.PLATFORM_SUPER_ADMIN,
        Permission.VERIFICATION_DOCUMENT_REVIEW,
      ],
    });

    companyAdminToken = generateToken({
      userId: COMPANY_ADMIN_ID.toHexString(),
      role: RolesEnum.COMPANY_ADMIN,
      sellingEntityId: SELLING_ENTITY_ID.toHexString(),
      permissions: [Permission.COMPANY_READ, Permission.VERIFICATION_DOCUMENT_READ],
    });

    sellerToken = generateToken({
      userId: SELLER_ID.toHexString(),
      role: RolesEnum.SELLER,
      sellingEntityId: SELLING_ENTITY_ID.toHexString(),
      permissions: [Permission.PRODUCT_CREATE, Permission.VERIFICATION_DOCUMENT_READ],
    });

    customerToken = generateToken({
      userId: CUSTOMER_ID.toHexString(),
      role: RolesEnum.CUSTOMER,
      permissions: [Permission.PROFILE_READ_OWN],
    });
  }, 60000);

  afterAll(async () => {
    try {
      if (connection) {
        await connection.collection('users').deleteMany({
          _id: { $in: [PLATFORM_ADMIN_ID, COMPANY_ADMIN_ID, SELLER_ID, CUSTOMER_ID] },
        });
        await connection.collection('permissions').deleteMany({
          userId: PLATFORM_ADMIN_ID,
        });
        await connection.collection('sellingentities').deleteMany({
          _id: SELLING_ENTITY_ID,
        });
      }
    } catch (cleanupErr) {
      console.warn('[SOVEREIGN_CONTRACT_CLEANUP] Notice during cleanup:', cleanupErr);
    } finally {
      if (app) {
        await app.close();
      }
      if (replset) {
        await stopIsolatedReplSet(replset);
      }
    }
  }, 30000);

  it('1. should allow Platform ADMIN with verified policy to access sovereign queue (HTTP 200 OK)', async () => {
    const res = await request(app.getHttpServer())
      .get('/verification-documents/pending-queue')
      .set('Authorization', `Bearer ${platformAdminToken}`);

    expect(res.status).toBe(200);
    expect(res.body).toBeDefined();
    // Paginated queue response structure
    expect(res.body.items !== undefined || Array.isArray(res.body)).toBe(true);
  });

  it('2. should reject COMPANY_ADMIN attempting sovereign queue with 403 Forbidden', async () => {
    const res = await request(app.getHttpServer())
      .get('/verification-documents/pending-queue')
      .set('Authorization', `Bearer ${companyAdminToken}`);

    expect(res.status).toBe(403);
    expect(res.body.message || res.body.error).toBeDefined();
  });

  it('3. should reject SELLER attempting sovereign queue with 403 Forbidden', async () => {
    const res = await request(app.getHttpServer())
      .get('/verification-documents/pending-queue')
      .set('Authorization', `Bearer ${sellerToken}`);

    expect(res.status).toBe(403);
    expect(res.body.message || res.body.error).toBeDefined();
  });

  it('4. should reject CUSTOMER attempting sovereign queue with 403 Forbidden', async () => {
    const res = await request(app.getHttpServer())
      .get('/verification-documents/pending-queue')
      .set('Authorization', `Bearer ${customerToken}`);

    expect(res.status).toBe(403);
    expect(res.body.message || res.body.error).toBeDefined();
  });

  it('5. should reject Unauthenticated request attempting sovereign queue with 401 Unauthorized', async () => {
    const res = await request(app.getHttpServer())
      .get('/verification-documents/pending-queue');

    expect(res.status).toBe(401);
  });
});
