import { INestApplication } from '@nestjs/common';
import * as supertest from 'supertest';
const request = (supertest as any).default || supertest;
import { Connection, Types } from 'mongoose';
import * as jwt from 'jsonwebtoken';
import { RolesEnum } from '../src/common/enums/roles';
import { Permission } from '../src/common/enums/permission.enum';
import {
  VerificationOwnerTypeEnum,
  VerificationDocumentTypeEnum,
  VerificationDocumentStatusEnum,
} from '../src/models/verification-document/verification-document.schema';
import { ConfigService } from '@nestjs/config';
import {
  startIsolatedReplSet,
  stopIsolatedReplSet,
  createIsolatedTestApp,
} from './isolated-test-harness';
import { MongoMemoryReplSet } from 'mongodb-memory-server';

jest.setTimeout(45000);

/**
 * Verification Document Direct URL IDOR & Access Control E2E Contract (AUTH-SC16 / TEST-GAP-04)
 *
 * Verifies that GET /verification-documents/:id/view:
 * 1. Allows individual Seller A to view their own uploaded document (HTTP 200).
 * 2. Blocks Seller A from viewing Seller B's document with HTTP 403 Forbidden.
 * 3. Blocks Company Admin A from viewing Company B's commercial documents with HTTP 403 Forbidden.
 * 4. Blocks unauthenticated requests with HTTP 401 Unauthorized.
 * 5. Permits Platform ADMIN to inspect any document for compliance audit (HTTP 200).
 */
describe('Verification Document IDOR & Multi-Tenant Access Contract (AUTH-SC16)', () => {
  let app: INestApplication;
  let connection: Connection;
  let replset: MongoMemoryReplSet;
  let jwtSecret: string;

  const SELLER_A_USER_ID = new Types.ObjectId();
  const SELLER_B_USER_ID = new Types.ObjectId();
  const SELLER_A_ENTITY_ID = new Types.ObjectId();
  const SELLER_B_ENTITY_ID = new Types.ObjectId();
  const COMPANY_ADMIN_A_ID = new Types.ObjectId();
  const COMPANY_A_ENTITY_ID = new Types.ObjectId();
  const COMPANY_B_ENTITY_ID = new Types.ObjectId();
  const PLATFORM_ADMIN_ID = new Types.ObjectId();

  const DOC_SELLER_A_ID = new Types.ObjectId();
  const DOC_SELLER_B_ID = new Types.ObjectId();
  const DOC_COMPANY_B_ID = new Types.ObjectId();

  let sellerAToken: string;
  let sellerBToken: string;
  let companyAdminAToken: string;
  let platformAdminToken: string;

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
    const docsCol = connection.collection('verificationdocuments');
    const permissionsCol = connection.collection('permissions');

    // 1. Seed Entities
    await entitiesCol.insertMany([
      {
        _id: SELLER_A_ENTITY_ID,
        name: 'Seller A Store',
        status: 'APPROVED',
        primaryOwnerId: SELLER_A_USER_ID,
        type: 'INDIVIDUAL',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        _id: SELLER_B_ENTITY_ID,
        name: 'Seller B Store',
        status: 'APPROVED',
        primaryOwnerId: SELLER_B_USER_ID,
        type: 'INDIVIDUAL',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        _id: COMPANY_A_ENTITY_ID,
        name: 'Company A Corp',
        status: 'APPROVED',
        primaryOwnerId: COMPANY_ADMIN_A_ID,
        type: 'COMPANY',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        _id: COMPANY_B_ENTITY_ID,
        name: 'Company B Corp',
        status: 'APPROVED',
        primaryOwnerId: new Types.ObjectId(),
        type: 'COMPANY',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);

    // 2. Seed Users
    await usersCol.insertMany([
      {
        _id: SELLER_A_USER_ID,
        email: `seller_a_${Date.now()}@vendor.com`,
        role: RolesEnum.SELLER,
        status: 'ACTIVE',
        sellingEntityId: SELLER_A_ENTITY_ID,
        tokenVersion: 1,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        _id: SELLER_B_USER_ID,
        email: `seller_b_${Date.now()}@vendor.com`,
        role: RolesEnum.SELLER,
        status: 'ACTIVE',
        sellingEntityId: SELLER_B_ENTITY_ID,
        tokenVersion: 1,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        _id: COMPANY_ADMIN_A_ID,
        email: `comp_admin_a_${Date.now()}@corp.com`,
        role: RolesEnum.COMPANY_ADMIN,
        status: 'ACTIVE',
        sellingEntityId: COMPANY_A_ENTITY_ID,
        tokenVersion: 1,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        _id: PLATFORM_ADMIN_ID,
        email: `platform_admin_${Date.now()}@platform.com`,
        role: RolesEnum.ADMIN,
        status: 'ACTIVE',
        tokenVersion: 1,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);

    // Seed Admin permissions
    await permissionsCol.insertOne({
      userId: PLATFORM_ADMIN_ID,
      permissions: [
        Permission.PLATFORM_SUPER_ADMIN,
        Permission.VERIFICATION_DOCUMENT_READ,
        Permission.VERIFICATION_DOCUMENT_REVIEW,
      ],
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    // 3. Seed Verification Documents
    await docsCol.insertMany([
      {
        _id: DOC_SELLER_A_ID,
        ownerType: VerificationOwnerTypeEnum.USER,
        ownerId: SELLER_A_USER_ID,
        documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
        storageKey: `verification-docs/USER/${SELLER_A_USER_ID}/NATIONAL_ID_FRONT/test_a.png`,
        mimeType: 'image/png',
        fileSize: 102400,
        originalFileName: 'seller_a_id.png',
        status: VerificationDocumentStatusEnum.APPROVED,
        version: 1,
        isLatest: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        _id: DOC_SELLER_B_ID,
        ownerType: VerificationOwnerTypeEnum.USER,
        ownerId: SELLER_B_USER_ID,
        documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
        storageKey: `verification-docs/USER/${SELLER_B_USER_ID}/NATIONAL_ID_FRONT/test_b.png`,
        mimeType: 'image/png',
        fileSize: 102400,
        originalFileName: 'seller_b_id.png',
        status: VerificationDocumentStatusEnum.PENDING_REVIEW,
        version: 1,
        isLatest: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        _id: DOC_COMPANY_B_ID,
        ownerType: VerificationOwnerTypeEnum.COMPANY,
        ownerId: COMPANY_B_ENTITY_ID,
        documentType: VerificationDocumentTypeEnum.COMMERCIAL_REGISTER,
        storageKey: `verification-docs/COMPANY/${COMPANY_B_ENTITY_ID}/COMMERCIAL_REGISTER/cr_b.pdf`,
        mimeType: 'application/pdf',
        fileSize: 204800,
        originalFileName: 'company_b_cr.pdf',
        status: VerificationDocumentStatusEnum.APPROVED,
        version: 1,
        isLatest: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);

    // Tokens
    sellerAToken = generateToken({
      userId: SELLER_A_USER_ID.toHexString(),
      role: RolesEnum.SELLER,
      sellingEntityId: SELLER_A_ENTITY_ID.toHexString(),
      permissions: [Permission.VERIFICATION_DOCUMENT_READ],
    });

    sellerBToken = generateToken({
      userId: SELLER_B_USER_ID.toHexString(),
      role: RolesEnum.SELLER,
      sellingEntityId: SELLER_B_ENTITY_ID.toHexString(),
      permissions: [Permission.VERIFICATION_DOCUMENT_READ],
    });

    companyAdminAToken = generateToken({
      userId: COMPANY_ADMIN_A_ID.toHexString(),
      role: RolesEnum.COMPANY_ADMIN,
      sellingEntityId: COMPANY_A_ENTITY_ID.toHexString(),
      permissions: [Permission.VERIFICATION_DOCUMENT_READ],
    });

    platformAdminToken = generateToken({
      userId: PLATFORM_ADMIN_ID.toHexString(),
      role: RolesEnum.ADMIN,
      permissions: [
        Permission.PLATFORM_SUPER_ADMIN,
        Permission.VERIFICATION_DOCUMENT_READ,
      ],
    });
  }, 60000);

  afterAll(async () => {
    try {
      if (connection) {
        await connection.collection('verificationdocuments').deleteMany({
          _id: { $in: [DOC_SELLER_A_ID, DOC_SELLER_B_ID, DOC_COMPANY_B_ID] },
        });
        await connection.collection('users').deleteMany({
          _id: {
            $in: [
              SELLER_A_USER_ID,
              SELLER_B_USER_ID,
              COMPANY_ADMIN_A_ID,
              PLATFORM_ADMIN_ID,
            ],
          },
        });
        await connection.collection('sellingentities').deleteMany({
          _id: {
            $in: [
              SELLER_A_ENTITY_ID,
              SELLER_B_ENTITY_ID,
              COMPANY_A_ENTITY_ID,
              COMPANY_B_ENTITY_ID,
            ],
          },
        });
        await connection.collection('permissions').deleteMany({
          userId: PLATFORM_ADMIN_ID,
        });
      }
    } catch (cleanupErr) {
      console.warn('[VERIFICATION_DOC_CLEANUP] Notice during cleanup:', cleanupErr);
    } finally {
      if (app) {
        await app.close();
      }
      if (replset) {
        await stopIsolatedReplSet(replset);
      }
    }
  }, 30000);

  it('1. should allow Seller A to access their own verification document view URL (HTTP 200)', async () => {
    const res = await request(app.getHttpServer())
      .get(`/verification-documents/${DOC_SELLER_A_ID.toHexString()}/view`)
      .set('Authorization', `Bearer ${sellerAToken}`);

    expect(res.status).toBe(200);
    expect(res.body).toBeDefined();
    expect(res.body.viewUrl).toBeDefined();
    expect(typeof res.body.viewUrl).toBe('string');
    expect(res.body.expiresIn).toBe(900);
  });

  it('2. should reject Seller A attempting to access Seller B document with 403 Forbidden (IDOR Defense)', async () => {
    const res = await request(app.getHttpServer())
      .get(`/verification-documents/${DOC_SELLER_B_ID.toHexString()}/view`)
      .set('Authorization', `Bearer ${sellerAToken}`);

    expect(res.status).toBe(403);
    expect(res.body.message).toContain('Access denied: You do not own this verification document');
  });

  it('3. should reject Company Admin A attempting to access Company B document with 403 Forbidden', async () => {
    const res = await request(app.getHttpServer())
      .get(`/verification-documents/${DOC_COMPANY_B_ID.toHexString()}/view`)
      .set('Authorization', `Bearer ${companyAdminAToken}`);

    expect(res.status).toBe(403);
    expect(res.body.message).toContain('Access denied: You are not authorized to view documents for this company');
  });

  it('4. should reject Unauthenticated access to document view with 401 Unauthorized', async () => {
    const res = await request(app.getHttpServer())
      .get(`/verification-documents/${DOC_SELLER_A_ID.toHexString()}/view`);

    expect(res.status).toBe(401);
  });

  it('5. should allow Platform ADMIN to access document view for compliance inspection (HTTP 200)', async () => {
    const res = await request(app.getHttpServer())
      .get(`/verification-documents/${DOC_SELLER_A_ID.toHexString()}/view`)
      .set('Authorization', `Bearer ${platformAdminToken}`);

    expect(res.status).toBe(200);
    expect(res.body).toBeDefined();
    expect(res.body.viewUrl).toBeDefined();
  });
});
