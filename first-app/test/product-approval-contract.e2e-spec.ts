import { INestApplication } from '@nestjs/common';
import * as supertest from 'supertest';
const request = (supertest as any).default || supertest;
import { Connection, Types } from 'mongoose';
import * as jwt from 'jsonwebtoken';
import { RolesEnum } from '../src/common/enums/roles';
import { ConfigService } from '@nestjs/config';
import {
  startIsolatedReplSet,
  stopIsolatedReplSet,
  createIsolatedTestApp,
  seedDefaultE2EFixtures,
} from './isolated-test-harness';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { ProductApprovalStatusEnum } from '../src/common/enums/product-approval-status.enum';

jest.setTimeout(45000);

describe('Batch 2A-A: Product Approval API Contract E2E Tests (Supertest + In-Memory ReplSet)', () => {
  let app: INestApplication;
  let connection: Connection;
  let replset: MongoMemoryReplSet;
  let jwtSecret: string;

  const createdProductIds: Types.ObjectId[] = [];

  const VALID_CATEGORY_ID = '6ab2c7bef84808feea26dd6d';
  const SELLER_A_ENTITY_ID = '6abac731cfd5b2ef7df27056';
  const SELLER_A_USER_ID = '6abac730cfd5b2ef7df27055';
  const SUPER_ADMIN_USER_ID = '6abaa7508528c65b5d341a95';
  const CUSTOMER_USER_ID = '6ac6833a1bbb4a530f5eb4f2';

  let superAdminToken: string;
  let sellerAToken: string;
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

  /**
   * Helper to seed a product directly into the in-memory database with a given approval status
   */
  async function seedTestProduct(approvalStatus = ProductApprovalStatusEnum.PENDING_APPROVAL): Promise<Types.ObjectId> {
    const prodId = new Types.ObjectId();
    await connection.collection('products').insertOne({
      _id: prodId,
      title: `Approval Test Product ${Date.now()}`,
      slug: `approval-test-prod-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      sellingEntityId: new Types.ObjectId(SELLER_A_ENTITY_ID),
      categoryId: new Types.ObjectId(VALID_CATEGORY_ID),
      isActive: approvalStatus === ProductApprovalStatusEnum.APPROVED,
      approvalStatus,
      isDeleted: false,
      rejectionReason: null,
      variants: [{ sku: `SKU_APP_${Date.now()}`, price: 100, isActive: true }],
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    createdProductIds.push(prodId);
    return prodId;
  }

  beforeAll(async () => {
    const isolated = await startIsolatedReplSet();
    replset = isolated.replset;

    const testApp = await createIsolatedTestApp(isolated.uri);
    app = testApp.app;
    connection = testApp.connection;

    // Seed authoritative default fixtures in-memory
    await seedDefaultE2EFixtures(connection, {
      VALID_CATEGORY_ID,
      SELLER_A_ENTITY_ID,
      SELLER_A_USER_ID,
      SUPER_ADMIN_USER_ID,
      CUSTOMER_USER_ID,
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
    });

    sellerAToken = generateToken({
      userId: SELLER_A_USER_ID,
      role: RolesEnum.SELLER,
      sellingEntityId: SELLER_A_ENTITY_ID,
      permissions: ['products.create', 'products.read_own'],
    });

    customerToken = generateToken({
      userId: CUSTOMER_USER_ID,
      role: RolesEnum.CUSTOMER,
      permissions: [],
    });
  }, 60000);

  afterAll(async () => {
    try {
      if (connection && createdProductIds.length > 0) {
        await connection.collection('products').deleteMany({
          _id: { $in: createdProductIds },
        });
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

  // =========================================================================
  // 1. CANONICAL ROUTE: PATCH /products/:id/approval
  // =========================================================================
  describe('1. Canonical Route: PATCH /products/:id/approval', () => {
    it('TC-P87-CANON: should successfully approve product via canonical route (HTTP 200 OK)', async () => {
      const prodId = await seedTestProduct(ProductApprovalStatusEnum.PENDING_APPROVAL);

      const res = await request(app.getHttpServer())
        .patch(`/products/${prodId}/approval`)
        .set('Authorization', `Bearer ${superAdminToken}`)
        .send({
          approvalStatus: ProductApprovalStatusEnum.APPROVED,
        })
        .expect(200);

      expect(res.body.success).toBe(true);
      expect(res.body.data.approvalStatus).toBe(ProductApprovalStatusEnum.APPROVED);

      const inDb = await connection.collection('products').findOne({ _id: prodId });
      expect(inDb?.approvalStatus).toBe(ProductApprovalStatusEnum.APPROVED);
    });

    it('TC-P88: should reject product and store rejection reason (HTTP 200 OK)', async () => {
      const prodId = await seedTestProduct(ProductApprovalStatusEnum.PENDING_APPROVAL);

      const res = await request(app.getHttpServer())
        .patch(`/products/${prodId}/approval`)
        .set('Authorization', `Bearer ${superAdminToken}`)
        .send({
          approvalStatus: ProductApprovalStatusEnum.REJECTED,
          rejectionReason: 'Poor image quality',
        })
        .expect(200);

      expect(res.body.success).toBe(true);
      expect(res.body.data.approvalStatus).toBe(ProductApprovalStatusEnum.REJECTED);
      expect(res.body.data.rejectionReason).toBe('Poor image quality');

      const inDb = await connection.collection('products').findOne({ _id: prodId });
      expect(inDb?.approvalStatus).toBe(ProductApprovalStatusEnum.REJECTED);
      expect(inDb?.rejectionReason).toBe('Poor image quality');
    });

    it('TC-P89: should reject REJECTED transition when rejectionReason is missing or empty (HTTP 400 Bad Request)', async () => {
      const prodId = await seedTestProduct(ProductApprovalStatusEnum.PENDING_APPROVAL);

      const res = await request(app.getHttpServer())
        .patch(`/products/${prodId}/approval`)
        .set('Authorization', `Bearer ${superAdminToken}`)
        .send({
          approvalStatus: ProductApprovalStatusEnum.REJECTED,
          rejectionReason: '',
        })
        .expect(400);

      expect(res.body.message).toContain('Rejection reason is mandatory when rejecting a product');
    });

    it('TC-P90: should return 400 Bad Request on invalid approvalStatus enum value', async () => {
      const prodId = await seedTestProduct(ProductApprovalStatusEnum.PENDING_APPROVAL);

      const res = await request(app.getHttpServer())
        .patch(`/products/${prodId}/approval`)
        .set('Authorization', `Bearer ${superAdminToken}`)
        .send({
          approvalStatus: 'INVALID_STATUS',
        })
        .expect(400);

      expect(JSON.stringify(res.body.message)).toContain('approvalStatus must be one of the following values');
    });

    it('TC-P91: should return 400 Bad Request when body is empty', async () => {
      const prodId = await seedTestProduct(ProductApprovalStatusEnum.PENDING_APPROVAL);

      const res = await request(app.getHttpServer())
        .patch(`/products/${prodId}/approval`)
        .set('Authorization', `Bearer ${superAdminToken}`)
        .send({})
        .expect(400);

      expect(JSON.stringify(res.body.message)).toContain('approvalStatus');
    });

    it('TC-P92: should return 404 Not Found when product ID does not exist', async () => {
      const nonExistentId = new Types.ObjectId().toHexString();

      const res = await request(app.getHttpServer())
        .patch(`/products/${nonExistentId}/approval`)
        .set('Authorization', `Bearer ${superAdminToken}`)
        .send({
          approvalStatus: ProductApprovalStatusEnum.APPROVED,
        })
        .expect(404);

      expect(res.body.message).toBe('Product not found');
    });

    it('TC-P93: should return 403 Forbidden when non-admin Seller attempts to approve product', async () => {
      const prodId = await seedTestProduct(ProductApprovalStatusEnum.PENDING_APPROVAL);

      await request(app.getHttpServer())
        .patch(`/products/${prodId}/approval`)
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({
          approvalStatus: ProductApprovalStatusEnum.APPROVED,
        })
        .expect(403);
    });

    it('should return 403 Forbidden when Customer attempts to access approval endpoint', async () => {
      const prodId = await seedTestProduct(ProductApprovalStatusEnum.PENDING_APPROVAL);

      await request(app.getHttpServer())
        .patch(`/products/${prodId}/approval`)
        .set('Authorization', `Bearer ${customerToken}`)
        .send({
          approvalStatus: ProductApprovalStatusEnum.APPROVED,
        })
        .expect(403);
    });

    it('should return 401 Unauthorized when request lacks authentication token', async () => {
      const prodId = await seedTestProduct(ProductApprovalStatusEnum.PENDING_APPROVAL);

      await request(app.getHttpServer())
        .patch(`/products/${prodId}/approval`)
        .send({
          approvalStatus: ProductApprovalStatusEnum.APPROVED,
        })
        .expect(401);
    });
  });

  // =========================================================================
  // 2. BACKWARDS-COMPATIBLE ALIAS: PATCH /products/:id/status
  // =========================================================================
  describe('2. Backward-Compatible Route Alias: PATCH /products/:id/status', () => {
    it('TC-P87: should accept approvalStatus on legacy /products/:id/status alias (HTTP 200 OK)', async () => {
      const prodId = await seedTestProduct(ProductApprovalStatusEnum.PENDING_APPROVAL);

      const res = await request(app.getHttpServer())
        .patch(`/products/${prodId}/status`)
        .set('Authorization', `Bearer ${superAdminToken}`)
        .send({
          approvalStatus: ProductApprovalStatusEnum.APPROVED,
          rejectionReason: 'Approved via alias',
        })
        .expect(200);

      expect(res.body.success).toBe(true);
      expect(res.body.data.approvalStatus).toBe(ProductApprovalStatusEnum.APPROVED);

      const inDb = await connection.collection('products').findOne({ _id: prodId });
      expect(inDb?.approvalStatus).toBe(ProductApprovalStatusEnum.APPROVED);
    });

    it('TC-P94: should strictly reject legacy payload { "status": "INACTIVE" } with HTTP 400 Bad Request', async () => {
      const prodId = await seedTestProduct(ProductApprovalStatusEnum.PENDING_APPROVAL);

      const res = await request(app.getHttpServer())
        .patch(`/products/${prodId}/status`)
        .set('Authorization', `Bearer ${superAdminToken}`)
        .send({
          status: 'INACTIVE',
        })
        .expect(400);

      expect(JSON.stringify(res.body.message)).toContain('property status should not exist');
    });

    it('should strictly reject legacy payload { "status": "ACTIVE" } with HTTP 400 Bad Request', async () => {
      const prodId = await seedTestProduct(ProductApprovalStatusEnum.PENDING_APPROVAL);

      const res = await request(app.getHttpServer())
        .patch(`/products/${prodId}/status`)
        .set('Authorization', `Bearer ${superAdminToken}`)
        .send({
          status: 'ACTIVE',
        })
        .expect(400);

      expect(JSON.stringify(res.body.message)).toContain('property status should not exist');
    });
  });

  // =========================================================================
  // 3. CONVENIENCE ENDPOINTS: /approve & /reject
  // =========================================================================
  describe('3. Convenience Endpoints: /approve and /reject', () => {
    it('TC-P95: should approve product via direct PATCH /products/:id/approve (HTTP 200 OK)', async () => {
      const prodId = await seedTestProduct(ProductApprovalStatusEnum.PENDING_APPROVAL);

      const res = await request(app.getHttpServer())
        .patch(`/products/${prodId}/approve`)
        .set('Authorization', `Bearer ${superAdminToken}`)
        .expect(200);

      expect(res.body.success).toBe(true);
      expect(res.body.data.approvalStatus).toBe(ProductApprovalStatusEnum.APPROVED);
    });

    it('TC-P96: should return 403 Forbidden when Customer calls PATCH /products/:id/approve', async () => {
      const prodId = await seedTestProduct(ProductApprovalStatusEnum.PENDING_APPROVAL);

      await request(app.getHttpServer())
        .patch(`/products/${prodId}/approve`)
        .set('Authorization', `Bearer ${customerToken}`)
        .expect(403);
    });

    it('TC-P97: should return 401 Unauthorized when unauthenticated client calls PATCH /products/:id/approve', async () => {
      const prodId = await seedTestProduct(ProductApprovalStatusEnum.PENDING_APPROVAL);

      await request(app.getHttpServer())
        .patch(`/products/${prodId}/approve`)
        .expect(401);
    });

    it('TC-P104: should reject product via direct PATCH /products/:id/reject (HTTP 200 OK)', async () => {
      const prodId = await seedTestProduct(ProductApprovalStatusEnum.PENDING_APPROVAL);

      const res = await request(app.getHttpServer())
        .patch(`/products/${prodId}/reject`)
        .set('Authorization', `Bearer ${superAdminToken}`)
        .send({
          rejectionReason: 'Prohibited item',
        })
        .expect(200);

      expect(res.body.success).toBe(true);
      expect(res.body.data.approvalStatus).toBe(ProductApprovalStatusEnum.REJECTED);
      expect(res.body.data.rejectionReason).toBe('Prohibited item');
    });

    it('TC-P105: should return 403 Forbidden when Seller calls PATCH /products/:id/reject', async () => {
      const prodId = await seedTestProduct(ProductApprovalStatusEnum.PENDING_APPROVAL);

      await request(app.getHttpServer())
        .patch(`/products/${prodId}/reject`)
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({
          rejectionReason: 'Seller unauthorized reject',
        })
        .expect(403);
    });

    it('TC-P106: should return 401 Unauthorized when unauthenticated client calls PATCH /products/:id/reject', async () => {
      const prodId = await seedTestProduct(ProductApprovalStatusEnum.PENDING_APPROVAL);

      await request(app.getHttpServer())
        .patch(`/products/${prodId}/reject`)
        .send({
          rejectionReason: 'No auth',
        })
        .expect(401);
    });
  });
});
