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
import { ProductTypeEnum } from '../src/common/enums/product-type.enum';
import { Permission } from '../src/common/enums/permission.enum';

jest.setTimeout(60000);

describe('Batch 2B: Product Core Contract HTTP E2E Tests (Supertest + In-Memory ReplSet)', () => {
  let app: INestApplication;
  let connection: Connection;
  let replset: MongoMemoryReplSet;
  let jwtSecret: string;

  const VALID_CATEGORY_ID = '6ab2c7bef84808feea26dd6d';
  const SELLER_A_ENTITY_ID = '6abac731cfd5b2ef7df27056';
  const SELLER_A_USER_ID = '6abac730cfd5b2ef7df27055';
  const SELLER_B_ENTITY_ID = '6abac731cfd5b2ef7df27057';
  const SELLER_B_USER_ID = '6abac730cfd5b2ef7df27058';
  const SUPER_ADMIN_USER_ID = '6abaa7508528c65b5d341a95';
  const CUSTOMER_USER_ID = '6ac6833a1bbb4a530f5eb4f2';

  const PENDING_SELLER_ENTITY_ID = '6abac731cfd5b2ef7df27059';
  const PENDING_SELLER_USER_ID = '6abac730cfd5b2ef7df27060';
  const SUSPENDED_SELLER_ENTITY_ID = '6abac731cfd5b2ef7df27061';
  const SUSPENDED_SELLER_USER_ID = '6abac730cfd5b2ef7df27062';

  let BRAND_A_ID: string;

  let superAdminToken: string;
  let sellerAToken: string;
  let sellerBToken: string;
  let customerToken: string;
  let pendingSellerToken: string;
  let suspendedSellerToken: string;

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

    // Seed authoritative default fixtures in-memory
    await seedDefaultE2EFixtures(connection, {
      VALID_CATEGORY_ID,
      SELLER_A_ENTITY_ID,
      SELLER_A_USER_ID,
      SELLER_B_ENTITY_ID,
      SELLER_B_USER_ID,
      SUPER_ADMIN_USER_ID,
      CUSTOMER_USER_ID,
    });

    // Seed Pending & Suspended Sellers
    await connection.collection('users').insertMany([
      {
        _id: new Types.ObjectId(PENDING_SELLER_USER_ID),
        email: `pending_seller_${Date.now()}@test.com`,
        role: RolesEnum.SELLER,
        status: 'ACTIVE',
        tokenVersion: 1,
        sellingEntityId: new Types.ObjectId(PENDING_SELLER_ENTITY_ID),
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        _id: new Types.ObjectId(SUSPENDED_SELLER_USER_ID),
        email: `suspended_seller_${Date.now()}@test.com`,
        role: RolesEnum.SELLER,
        status: 'ACTIVE',
        tokenVersion: 1,
        sellingEntityId: new Types.ObjectId(SUSPENDED_SELLER_ENTITY_ID),
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);

    await connection.collection('sellingentities').insertMany([
      {
        _id: new Types.ObjectId(PENDING_SELLER_ENTITY_ID),
        name: 'Pending Seller Entity',
        legalName: 'Pending Entity LLC',
        status: 'PENDING_APPROVAL',
        primaryOwnerId: new Types.ObjectId(PENDING_SELLER_USER_ID),
        type: 'COMPANY',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        _id: new Types.ObjectId(SUSPENDED_SELLER_ENTITY_ID),
        name: 'Suspended Seller Entity',
        legalName: 'Suspended Entity LLC',
        status: 'SUSPENDED',
        primaryOwnerId: new Types.ObjectId(SUSPENDED_SELLER_USER_ID),
        type: 'COMPANY',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);

    // Seed Brand for Seller A
    const brandIdObj = new Types.ObjectId();
    BRAND_A_ID = brandIdObj.toHexString();
    await connection.collection('brands').insertOne({
      _id: brandIdObj,
      name: 'Seller A Brand',
      slug: `seller-a-brand-${Date.now()}`,
      sellingEntityId: new Types.ObjectId(SELLER_A_ENTITY_ID),
      isDeleted: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const configService = app.get<ConfigService>(ConfigService);
    jwtSecret =
      configService.get<string>('JWT_SECRET') ||
      configService.get<string>('jwt.accessSecret') ||
      process.env.ACCESS_TOKEN_SECRET ||
      'test-jwt-secret-for-e2e-isolation';

    superAdminToken = generateToken({
      userId: SUPER_ADMIN_USER_ID,
      role: RolesEnum.SUPER_ADMIN,
      permissions: [
        Permission.PRODUCT_READ,
        Permission.PRODUCT_APPROVE,
        Permission.PRODUCT_CREATE,
        Permission.PRODUCT_UPDATE,
        Permission.PRODUCT_DELETE,
        Permission.INVENTORY_UPDATE,
      ],
    });

    sellerAToken = generateToken({
      userId: SELLER_A_USER_ID,
      role: RolesEnum.SELLER,
      sellingEntityId: SELLER_A_ENTITY_ID,
      permissions: [
        Permission.PRODUCT_CREATE,
        Permission.PRODUCT_UPDATE,
        Permission.PRODUCT_DELETE,
        Permission.INVENTORY_UPDATE,
        Permission.PRODUCT_READ,
      ],
    });

    sellerBToken = generateToken({
      userId: SELLER_B_USER_ID,
      role: RolesEnum.SELLER,
      sellingEntityId: SELLER_B_ENTITY_ID,
      permissions: [
        Permission.PRODUCT_CREATE,
        Permission.PRODUCT_UPDATE,
        Permission.PRODUCT_DELETE,
        Permission.INVENTORY_UPDATE,
        Permission.PRODUCT_READ,
      ],
    });

    customerToken = generateToken({
      userId: CUSTOMER_USER_ID,
      role: RolesEnum.CUSTOMER,
      permissions: [Permission.ORDER_CREATE],
    });

    pendingSellerToken = generateToken({
      userId: PENDING_SELLER_USER_ID,
      role: RolesEnum.SELLER,
      sellingEntityId: PENDING_SELLER_ENTITY_ID,
      permissions: [Permission.PRODUCT_CREATE, Permission.PRODUCT_READ],
    });

    suspendedSellerToken = generateToken({
      userId: SUSPENDED_SELLER_USER_ID,
      role: RolesEnum.SELLER,
      sellingEntityId: SUSPENDED_SELLER_ENTITY_ID,
      permissions: [Permission.PRODUCT_CREATE, Permission.PRODUCT_READ],
    });
  });

  afterAll(async () => {
    if (app) {
      await app.close();
    }
    if (replset) {
      await stopIsolatedReplSet(replset);
    }
  });

  // ===========================================================================
  // SECTION 1: Product Creation (POST /products)
  // ===========================================================================
  describe('1. Product Creation (POST /products)', () => {
    it('TC-P01: should create SIMPLE product draft with PENDING_APPROVAL status (HTTP 201)', async () => {
      const payload = {
        title: 'Simple Phone Stand',
        categoryId: VALID_CATEGORY_ID,
        productType: ProductTypeEnum.SIMPLE,
        price: 150,
        initialStock: 20,
      };

      const res = await request(app.getHttpServer())
        .post('/products')
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send(payload)
        .expect(201);

      expect(res.body).toHaveProperty('data');
      const created = res.body.data;
      expect(created.title).toBe(payload.title);
      expect(created.approvalStatus).toBe(ProductApprovalStatusEnum.PENDING_APPROVAL);
      expect(created.sellingEntityId.toString()).toBe(SELLER_A_ENTITY_ID);
      expect(Array.isArray(created.variants)).toBe(true);
      expect(created.variants.length).toBe(1);

      // Verify inventory was created
      const inv = await connection.collection('inventories').findOne({
        productId: new Types.ObjectId(created._id),
      });
      expect(inv).toBeDefined();
      expect(inv?.availableStock).toBe(20);
      expect(inv?.reservedStock).toBe(0);
    });

    it('TC-P02: should create VARIABLE product with per-SKU variants and inventories (HTTP 201)', async () => {
      const sku1 = `VAR_SKU_S_${Date.now()}`;
      const sku2 = `VAR_SKU_M_${Date.now()}`;
      const payload = {
        title: 'Variable T-Shirt',
        categoryId: VALID_CATEGORY_ID,
        productType: ProductTypeEnum.VARIABLE,
        variants: [
          { sku: sku1, price: 100, initialStock: 10, attributes: { size: 's' } },
          { sku: sku2, price: 120, initialStock: 15, attributes: { size: 'm' } },
        ],
      };

      const res = await request(app.getHttpServer())
        .post('/products')
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send(payload)
        .expect(201);

      const created = res.body.data;
      expect(created.productType).toBe(ProductTypeEnum.VARIABLE);
      expect(created.variants.length).toBe(2);

      const inv1 = await connection.collection('inventories').findOne({ sku: sku1 });
      const inv2 = await connection.collection('inventories').findOne({ sku: sku2 });
      expect(inv1?.availableStock).toBe(10);
      expect(inv2?.availableStock).toBe(15);
    });

    it('TC-P10: should reject product creation with non-existent categoryId (HTTP 400 Bad Request)', async () => {
      const nonExistentCatId = new Types.ObjectId().toHexString();
      const payload = {
        title: 'Invalid Category Product',
        categoryId: nonExistentCatId,
        productType: ProductTypeEnum.SIMPLE,
        price: 50,
        initialStock: 5,
      };

      const res = await request(app.getHttpServer())
        .post('/products')
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send(payload)
        .expect(400);

      expect(res.body.message).toMatch(/category does not exist/i);
    });

    it('TC-P28: should reject VARIABLE product with empty variants array (HTTP 400 Bad Request)', async () => {
      const payload = {
        title: 'Empty Variants Variable Product',
        categoryId: VALID_CATEGORY_ID,
        productType: ProductTypeEnum.VARIABLE,
        variants: [],
      };

      const res = await request(app.getHttpServer())
        .post('/products')
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send(payload)
        .expect(400);

      expect(res.body.message).toMatch(/VARIABLE product must have at least one variant/i);
    });

    it('TC-P32: should reject variant creation without required initialStock (HTTP 400 Bad Request)', async () => {
      const payload = {
        title: 'Missing Stock Variant Product',
        categoryId: VALID_CATEGORY_ID,
        productType: ProductTypeEnum.VARIABLE,
        variants: [
          { sku: `NO_STOCK_${Date.now()}`, price: 100 }, // missing initialStock
        ],
      };

      await request(app.getHttpServer())
        .post('/products')
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send(payload)
        .expect(400);
    });

    it('TC-P36: should return 403 Forbidden when Customer role attempts to create product', async () => {
      const payload = {
        title: 'Customer Product Attempt',
        categoryId: VALID_CATEGORY_ID,
        productType: ProductTypeEnum.SIMPLE,
        price: 100,
        initialStock: 10,
      };

      await request(app.getHttpServer())
        .post('/products')
        .set('Authorization', `Bearer ${customerToken}`)
        .send(payload)
        .expect(403);
    });

    it('TC-P38: should return 403 Forbidden when Pending Seller attempts to create product', async () => {
      const payload = {
        title: 'Pending Seller Product Attempt',
        categoryId: VALID_CATEGORY_ID,
        productType: ProductTypeEnum.SIMPLE,
        price: 100,
        initialStock: 10,
      };

      await request(app.getHttpServer())
        .post('/products')
        .set('Authorization', `Bearer ${pendingSellerToken}`)
        .send(payload)
        .expect(403);
    });

    it('TC-P39: should return 401 Unauthorized when unauthenticated client calls POST /products', async () => {
      const payload = {
        title: 'Unauthenticated Product Attempt',
        categoryId: VALID_CATEGORY_ID,
      };

      await request(app.getHttpServer())
        .post('/products')
        .send(payload)
        .expect(401);
    });
  });

  // ===========================================================================
  // SECTION 2: Admin Listings & Scoping (GET /products, /admin/pending, /all)
  // ===========================================================================
  describe('2. Admin Product Listings & Scoping', () => {
    let pendingProdId: Types.ObjectId;
    let approvedProdId: Types.ObjectId;

    beforeAll(async () => {
      pendingProdId = new Types.ObjectId();
      approvedProdId = new Types.ObjectId();

      await connection.collection('products').insertMany([
        {
          _id: pendingProdId,
          title: 'Pending Admin Test Prod',
          slug: `pending-prod-${Date.now()}`,
          sellingEntityId: new Types.ObjectId(SELLER_A_ENTITY_ID),
          categoryId: new Types.ObjectId(VALID_CATEGORY_ID),
          approvalStatus: ProductApprovalStatusEnum.PENDING_APPROVAL,
          isDeleted: false,
          variants: [{ sku: `SKU_PND_${Date.now()}`, price: 100, isActive: true }],
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        {
          _id: approvedProdId,
          title: 'Approved Admin Test Prod',
          slug: `approved-prod-${Date.now()}`,
          sellingEntityId: new Types.ObjectId(SELLER_A_ENTITY_ID),
          categoryId: new Types.ObjectId(VALID_CATEGORY_ID),
          approvalStatus: ProductApprovalStatusEnum.APPROVED,
          isDeleted: false,
          variants: [{ sku: `SKU_APP_${Date.now()}`, price: 200, isActive: true }],
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ]);
    });

    it('TC-P45: Admin lists all products via GET /products (HTTP 200 OK)', async () => {
      const res = await request(app.getHttpServer())
        .get('/products')
        .set('Authorization', `Bearer ${superAdminToken}`)
        .expect(200);

      expect(res.body).toHaveProperty('success', true);
      expect(Array.isArray(res.body.data)).toBe(true);
      expect(res.body.data.length).toBeGreaterThanOrEqual(2);
    });

    it('TC-P46: Admin filters products by legacy status query ?status=ACTIVE (HTTP 200 OK)', async () => {
      const res = await request(app.getHttpServer())
        .get('/products?status=ACTIVE')
        .set('Authorization', `Bearer ${superAdminToken}`)
        .expect(200);

      expect(res.body.success).toBe(true);
      expect(Array.isArray(res.body.data)).toBe(true);
    });

    it('TC-P47: Admin filters products by approvalStatus query ?approvalStatus=APPROVED (HTTP 200 OK)', async () => {
      const res = await request(app.getHttpServer())
        .get('/products?approvalStatus=APPROVED')
        .set('Authorization', `Bearer ${superAdminToken}`)
        .expect(200);

      expect(res.body.success).toBe(true);
      expect(Array.isArray(res.body.data)).toBe(true);
    });

    it('TC-P49: Should reject invalid approvalStatus enum in query with 400 Bad Request', async () => {
      await request(app.getHttpServer())
        .get('/products?approvalStatus=UNKNOWN&status=ACTIVE')
        .set('Authorization', `Bearer ${superAdminToken}`)
        .expect(400);
    });

    it('TC-P50: Should reject invalid status in query with 400 Bad Request', async () => {
      await request(app.getHttpServer())
        .get('/products?approvalStatus=APPROVED&status=UNKNOWN')
        .set('Authorization', `Bearer ${superAdminToken}`)
        .expect(400);
    });

    it('TC-P51: Should normalize lowercase query parameters to uppercase (HTTP 200 OK)', async () => {
      const res = await request(app.getHttpServer())
        .get('/products?approvalStatus=approved&status=active')
        .set('Authorization', `Bearer ${superAdminToken}`)
        .expect(200);

      expect(res.body.success).toBe(true);
      expect(Array.isArray(res.body.data)).toBe(true);
    });

    it('TC-P52: Should reject empty query parameters (?approvalStatus=&status=) with 400 Bad Request', async () => {
      await request(app.getHttpServer())
        .get('/products?approvalStatus=&status=')
        .set('Authorization', `Bearer ${superAdminToken}`)
        .expect(400);
    });

    it('TC-P55: Seller calling GET /products receives 403 Forbidden', async () => {
      await request(app.getHttpServer())
        .get('/products')
        .set('Authorization', `Bearer ${sellerAToken}`)
        .expect(403);
    });

    it('TC-P56: Customer calling GET /products receives 403 Forbidden', async () => {
      await request(app.getHttpServer())
        .get('/products')
        .set('Authorization', `Bearer ${customerToken}`)
        .expect(403);
    });

    it('TC-P57: Admin gets pending products list via GET /products/admin/pending (HTTP 200 OK)', async () => {
      const res = await request(app.getHttpServer())
        .get('/products/admin/pending')
        .set('Authorization', `Bearer ${superAdminToken}`)
        .expect(200);

      expect(res.body.success).toBe(true);
      expect(Array.isArray(res.body.data)).toBe(true);
      const allPending = res.body.data.every(
        (p: any) => p.approvalStatus === ProductApprovalStatusEnum.PENDING_APPROVAL,
      );
      expect(allPending).toBe(true);
    });

    it('TC-P59: Seller calling GET /products/admin/pending receives 403 Forbidden', async () => {
      await request(app.getHttpServer())
        .get('/products/admin/pending')
        .set('Authorization', `Bearer ${sellerAToken}`)
        .expect(403);
    });

    it('TC-P60: Customer calling GET /products/admin/pending receives 403 Forbidden', async () => {
      await request(app.getHttpServer())
        .get('/products/admin/pending')
        .set('Authorization', `Bearer ${customerToken}`)
        .expect(403);
    });

    it('TC-P63: Admin gets all platform products via GET /products/all (HTTP 200 OK)', async () => {
      const res = await request(app.getHttpServer())
        .get('/products/all')
        .set('Authorization', `Bearer ${superAdminToken}`)
        .expect(200);

      expect(res.body.success).toBe(true);
      expect(Array.isArray(res.body.data)).toBe(true);
    });

    it('TC-P64: Seller calling GET /products/all receives 403 Forbidden', async () => {
      await request(app.getHttpServer())
        .get('/products/all')
        .set('Authorization', `Bearer ${sellerAToken}`)
        .expect(403);
    });

    it('TC-P65: Customer calling GET /products/all receives 403 Forbidden', async () => {
      await request(app.getHttpServer())
        .get('/products/all')
        .set('Authorization', `Bearer ${customerToken}`)
        .expect(403);
    });

    it('TC-P67: Unauthenticated GET /products/all receives 401 Unauthorized', async () => {
      await request(app.getHttpServer())
        .get('/products/all')
        .expect(401);
    });
  });

  // ===========================================================================
  // SECTION 3: Public Catalog & Storefront Endpoints
  // ===========================================================================
  describe('3. Public Catalog & Storefront Endpoints', () => {
    let publicApprovedProdId: Types.ObjectId;
    let publicPendingProdId: Types.ObjectId;

    beforeAll(async () => {
      publicApprovedProdId = new Types.ObjectId();
      publicPendingProdId = new Types.ObjectId();

      await connection.collection('products').insertMany([
        {
          _id: publicApprovedProdId,
          title: 'Public Available Wireless Earbuds',
          slug: `public-earbuds-${Date.now()}`,
          sellingEntityId: new Types.ObjectId(SELLER_A_ENTITY_ID),
          categoryId: new Types.ObjectId(VALID_CATEGORY_ID),
          brandId: new Types.ObjectId(BRAND_A_ID),
          approvalStatus: ProductApprovalStatusEnum.APPROVED,
          isDeleted: false,
          variants: [{ sku: `EARBUD_W_${Date.now()}`, price: 299, isActive: true }],
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        {
          _id: publicPendingProdId,
          title: 'Hidden Draft Product',
          slug: `hidden-draft-${Date.now()}`,
          sellingEntityId: new Types.ObjectId(SELLER_A_ENTITY_ID),
          categoryId: new Types.ObjectId(VALID_CATEGORY_ID),
          approvalStatus: ProductApprovalStatusEnum.PENDING_APPROVAL,
          rejectionReason: 'Confidential Internal Draft',
          isDeleted: false,
          variants: [{ sku: `HIDDEN_${Date.now()}`, price: 500, isActive: true }],
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ]);
    });

    it('TC-P134: Public customer lists approved products via GET /products/public (HTTP 200 OK)', async () => {
      const res = await request(app.getHttpServer())
        .get('/products/public')
        .expect(200);

      expect(res.body).toHaveProperty('success', true);
      expect(Array.isArray(res.body.data)).toBe(true);
    });

    it('TC-P135: Unapproved products are strictly excluded from public catalog', async () => {
      const res = await request(app.getHttpServer())
        .get('/products/public')
        .expect(200);

      const items = res.body.data;
      const containsPending = items.some(
        (p: any) => p._id.toString() === publicPendingProdId.toString(),
      );
      expect(containsPending).toBe(false);
    });

    it('TC-P140: Filter public products by categoryId (HTTP 200 OK)', async () => {
      const res = await request(app.getHttpServer())
        .get(`/products/public?categoryId=${VALID_CATEGORY_ID}`)
        .expect(200);

      expect(res.body.success).toBe(true);
      expect(Array.isArray(res.body.data)).toBe(true);
    });

    it('TC-P141: Non-existent categoryId returns empty array in public catalog (HTTP 200 OK)', async () => {
      const nonExistentCat = new Types.ObjectId().toHexString();
      const res = await request(app.getHttpServer())
        .get(`/products/public?categoryId=${nonExistentCat}`)
        .expect(200);

      expect(res.body.success).toBe(true);
      expect(res.body.data).toEqual([]);
    });

    it('TC-P142: Filter public products by brandId (HTTP 200 OK)', async () => {
      const res = await request(app.getHttpServer())
        .get(`/products/public?brandId=${BRAND_A_ID}`)
        .expect(200);

      expect(res.body.success).toBe(true);
      expect(Array.isArray(res.body.data)).toBe(true);
    });

    it('TC-P143: Search query filter in public catalog (HTTP 200 OK)', async () => {
      const res = await request(app.getHttpServer())
        .get('/products/public?search=Earbuds')
        .expect(200);

      expect(res.body.success).toBe(true);
      expect(Array.isArray(res.body.data)).toBe(true);
    });

    it('TC-P145: Public listing does not expose sensitive fields (e.g. rejectionReason)', async () => {
      const res = await request(app.getHttpServer())
        .get('/products/public')
        .expect(200);

      const items = res.body.data;
      for (const p of items) {
        expect(p.rejectionReason).toBeUndefined();
      }
    });

    it('TC-P150: GET /products/public is accessible without authorization token', async () => {
      await request(app.getHttpServer())
        .get('/products/public')
        .expect(200);
    });

    it('TC-P151: Seller lists products of their selling entity via GET /products/entity/:id (HTTP 200 OK)', async () => {
      const res = await request(app.getHttpServer())
        .get(`/products/entity/${SELLER_A_ENTITY_ID}`)
        .set('Authorization', `Bearer ${sellerAToken}`)
        .expect(200);

      expect(res.body).toHaveProperty('success', true);
      expect(Array.isArray(res.body.data)).toBe(true);
    });

    it('TC-P156: GET /products/entity/:id with invalid ObjectId format returns 400 Bad Request', async () => {
      await request(app.getHttpServer())
        .get('/products/entity/invalid-not-an-objectid')
        .set('Authorization', `Bearer ${sellerAToken}`)
        .expect(400);
    });

    it('TC-P157: GET /products/entity/:id with non-existent entity returns empty array for Admin (HTTP 200 OK)', async () => {
      const randomEntityId = new Types.ObjectId().toHexString();
      const res = await request(app.getHttpServer())
        .get(`/products/entity/${randomEntityId}`)
        .set('Authorization', `Bearer ${superAdminToken}`)
        .expect(200);

      expect(res.body.data).toEqual([]);
    });

    it('TC-P158: Non-owner Seller attempting to view another entity products receives 403 Forbidden', async () => {
      await request(app.getHttpServer())
        .get(`/products/entity/${SELLER_A_ENTITY_ID}`)
        .set('Authorization', `Bearer ${sellerBToken}`)
        .expect(403);
    });
  });

  // ===========================================================================
  // SECTION 4: Single Product Details (GET /products/:id)
  // ===========================================================================
  describe('4. Single Product Details (GET /products/:id)', () => {
    let approvedProdId: Types.ObjectId;
    let rejectedProdId: Types.ObjectId;
    let pendingProdId: Types.ObjectId;
    let multiVariantProdId: Types.ObjectId;
    let emptyVariantProdId: Types.ObjectId;
    let suspendedMerchantProdId: Types.ObjectId;

    beforeAll(async () => {
      approvedProdId = new Types.ObjectId();
      rejectedProdId = new Types.ObjectId();
      pendingProdId = new Types.ObjectId();
      multiVariantProdId = new Types.ObjectId();
      emptyVariantProdId = new Types.ObjectId();
      suspendedMerchantProdId = new Types.ObjectId();

      const sku1 = `MV_SKU1_${Date.now()}`;
      const sku2 = `MV_SKU2_${Date.now()}`;

      await connection.collection('products').insertMany([
        {
          _id: approvedProdId,
          title: 'Detailed Approved Product',
          slug: `approved-detail-${Date.now()}`,
          sellingEntityId: new Types.ObjectId(SELLER_A_ENTITY_ID),
          categoryId: new Types.ObjectId(VALID_CATEGORY_ID),
          approvalStatus: ProductApprovalStatusEnum.APPROVED,
          isDeleted: false,
          variants: [{ sku: `DET_APP_${Date.now()}`, price: 199, isActive: true }],
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        {
          _id: rejectedProdId,
          title: 'Detailed Rejected Product',
          slug: `rejected-detail-${Date.now()}`,
          sellingEntityId: new Types.ObjectId(SELLER_A_ENTITY_ID),
          categoryId: new Types.ObjectId(VALID_CATEGORY_ID),
          approvalStatus: ProductApprovalStatusEnum.REJECTED,
          rejectionReason: 'Improper certification documents',
          isDeleted: false,
          variants: [{ sku: `DET_REJ_${Date.now()}`, price: 199, isActive: true }],
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        {
          _id: pendingProdId,
          title: 'Detailed Pending Product',
          slug: `pending-detail-${Date.now()}`,
          sellingEntityId: new Types.ObjectId(SELLER_A_ENTITY_ID),
          categoryId: new Types.ObjectId(VALID_CATEGORY_ID),
          approvalStatus: ProductApprovalStatusEnum.PENDING_APPROVAL,
          isDeleted: false,
          variants: [{ sku: `DET_PND_${Date.now()}`, price: 199, isActive: true }],
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        {
          _id: multiVariantProdId,
          title: 'Multi Variant Aggregate Product',
          slug: `multi-var-agg-${Date.now()}`,
          sellingEntityId: new Types.ObjectId(SELLER_A_ENTITY_ID),
          categoryId: new Types.ObjectId(VALID_CATEGORY_ID),
          approvalStatus: ProductApprovalStatusEnum.APPROVED,
          isDeleted: false,
          variants: [
            { sku: sku1, price: 50, isActive: true },
            { sku: sku2, price: 60, isActive: true },
            { sku: `INACTIVE_SKU_${Date.now()}`, price: 70, isActive: false },
          ],
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        {
          _id: emptyVariantProdId,
          title: 'Empty Variant Product',
          slug: `empty-var-${Date.now()}`,
          sellingEntityId: new Types.ObjectId(SELLER_A_ENTITY_ID),
          categoryId: new Types.ObjectId(VALID_CATEGORY_ID),
          approvalStatus: ProductApprovalStatusEnum.APPROVED,
          isDeleted: false,
          variants: [],
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        {
          _id: suspendedMerchantProdId,
          title: 'Suspended Merchant Product',
          slug: `suspended-merchant-prod-${Date.now()}`,
          sellingEntityId: new Types.ObjectId(SUSPENDED_SELLER_ENTITY_ID),
          categoryId: new Types.ObjectId(VALID_CATEGORY_ID),
          approvalStatus: ProductApprovalStatusEnum.APPROVED,
          isDeleted: false,
          variants: [{ sku: `SUSP_SKU_${Date.now()}`, price: 100, isActive: true }],
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ]);

      // Seed inventory for multiVariantProdId
      await connection.collection('inventories').insertMany([
        {
          _id: new Types.ObjectId(),
          productId: multiVariantProdId,
          sku: sku1,
          availableStock: 30,
          reservedStock: 5,
        },
        {
          _id: new Types.ObjectId(),
          productId: multiVariantProdId,
          sku: sku2,
          availableStock: 20,
          reservedStock: 2,
        },
      ]);
    });

    it('TC-P206: Public customer retrieves approved product by ID (HTTP 200 OK)', async () => {
      const res = await request(app.getHttpServer())
        .get(`/products/${approvedProdId}`)
        .expect(200);

      expect(res.body).toHaveProperty('success', true);
      expect(res.body.data._id.toString()).toBe(approvedProdId.toString());
      expect(res.body.data.approvalStatus).toBe(ProductApprovalStatusEnum.APPROVED);
    });

    it('TC-P209: Public / non-owner gets 404 Not Found for unapproved (pending) product', async () => {
      await request(app.getHttpServer())
        .get(`/products/${pendingProdId}`)
        .expect(404);
    });

    it('TC-P210: Owner Seller views their own unapproved product (HTTP 200 OK)', async () => {
      const res = await request(app.getHttpServer())
        .get(`/products/${pendingProdId}`)
        .set('Authorization', `Bearer ${sellerAToken}`)
        .expect(200);

      expect(res.body.success).toBe(true);
      expect(res.body.data._id.toString()).toBe(pendingProdId.toString());
      expect(res.body.data.approvalStatus).toBe(ProductApprovalStatusEnum.PENDING_APPROVAL);
    });

    it('TC-P212: Platform Admin views any unapproved product (HTTP 200 OK)', async () => {
      const res = await request(app.getHttpServer())
        .get(`/products/${pendingProdId}`)
        .set('Authorization', `Bearer ${superAdminToken}`)
        .expect(200);

      expect(res.body.success).toBe(true);
      expect(res.body.data._id.toString()).toBe(pendingProdId.toString());
    });

    it('TC-P214: Suspended merchant product is hidden (404) from public customer', async () => {
      await request(app.getHttpServer())
        .get(`/products/${suspendedMerchantProdId}`)
        .expect(404);
    });

    it('TC-P215: Owner merchant views their own product even if suspended (HTTP 200 OK)', async () => {
      const res = await request(app.getHttpServer())
        .get(`/products/${suspendedMerchantProdId}`)
        .set('Authorization', `Bearer ${suspendedSellerToken}`)
        .expect(200);

      expect(res.body.success).toBe(true);
      expect(res.body.data._id.toString()).toBe(suspendedMerchantProdId.toString());
    });

    it('TC-P216: Non-owner seller requesting unapproved product receives 404 Not Found', async () => {
      await request(app.getHttpServer())
        .get(`/products/${pendingProdId}`)
        .set('Authorization', `Bearer ${sellerBToken}`)
        .expect(404);
    });

    it('TC-P217: Customer view strips sensitive rejectionReason (HTTP 200 OK)', async () => {
      // Approve product first so customer can view it
      const tempProdId = new Types.ObjectId();
      await connection.collection('products').insertOne({
        _id: tempProdId,
        title: 'Customer Sanitized View Prod',
        slug: `sanitized-view-${Date.now()}`,
        sellingEntityId: new Types.ObjectId(SELLER_A_ENTITY_ID),
        categoryId: new Types.ObjectId(VALID_CATEGORY_ID),
        approvalStatus: ProductApprovalStatusEnum.APPROVED,
        rejectionReason: 'Should not leak to customer',
        isDeleted: false,
        variants: [{ sku: `SAN_${Date.now()}`, price: 100, isActive: true }],
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const res = await request(app.getHttpServer())
        .get(`/products/${tempProdId}`)
        .set('Authorization', `Bearer ${customerToken}`)
        .expect(200);

      expect(res.body.data.rejectionReason).toBeUndefined();
    });

    it('TC-P218: Admin view reveals rejectionReason on rejected product (HTTP 200 OK)', async () => {
      const res = await request(app.getHttpServer())
        .get(`/products/${rejectedProdId}`)
        .set('Authorization', `Bearer ${superAdminToken}`)
        .expect(200);

      expect(res.body.data.rejectionReason).toBe('Improper certification documents');
    });

    it('TC-P220: Multi-variant product aggregates stock = sum of availableStock of active variants only', async () => {
      const res = await request(app.getHttpServer())
        .get(`/products/${multiVariantProdId}`)
        .expect(200);

      // sku1 availableStock = 30, sku2 availableStock = 20, inactive variant = excluded
      // total expected stock = 30 + 20 = 50
      expect(res.body.data.stock).toBe(50);
    });

    it('TC-P221: Product with empty variants returns stock = 0 cleanly (HTTP 200 OK)', async () => {
      const res = await request(app.getHttpServer())
        .get(`/products/${emptyVariantProdId}`)
        .expect(200);

      expect(res.body.data.stock).toBe(0);
    });
  });

  // ===========================================================================
  // SECTION 5: Inventory Stock Updates (PATCH /products/inventory/stock)
  // ===========================================================================
  describe('5. Inventory Stock Management (PATCH /products/inventory/stock)', () => {
    let inventoryProdId: Types.ObjectId;
    let invSku: string;

    beforeAll(async () => {
      inventoryProdId = new Types.ObjectId();
      invSku = `INV_STOCK_SKU_${Date.now()}`;

      await connection.collection('products').insertOne({
        _id: inventoryProdId,
        title: 'Inventory Test Product',
        slug: `inv-test-prod-${Date.now()}`,
        sellingEntityId: new Types.ObjectId(SELLER_A_ENTITY_ID),
        categoryId: new Types.ObjectId(VALID_CATEGORY_ID),
        approvalStatus: ProductApprovalStatusEnum.APPROVED,
        isDeleted: false,
        variants: [{ sku: invSku, price: 100, isActive: true }],
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      await connection.collection('inventories').insertOne({
        _id: new Types.ObjectId(),
        productId: inventoryProdId,
        sku: invSku,
        availableStock: 20,
        reservedStock: 0,
        __v: 0,
      });
    });

    it('TC-P112: Owner Seller updates inventory stock via ADD and SET operations (HTTP 200 OK)', async () => {
      // Operation ADD: 20 + 10 = 30
      const addRes = await request(app.getHttpServer())
        .patch('/products/inventory/stock')
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({ sku: invSku, quantity: 10, operation: 'ADD' })
        .expect(200);

      expect(addRes.body).toBeDefined();

      let inv = await connection.collection('inventories').findOne({ sku: invSku });
      expect(inv?.availableStock).toBe(30);

      // Operation SET: sets to 50
      const setRes = await request(app.getHttpServer())
        .patch('/products/inventory/stock')
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({ sku: invSku, quantity: 50, operation: 'SET' })
        .expect(200);

      expect(setRes.body).toBeDefined();

      inv = await connection.collection('inventories').findOne({ sku: invSku });
      expect(inv?.availableStock).toBe(50);
    });

    it('TC-P119: Customer or Unauthorized user receives 403 Forbidden / 401 Unauthorized', async () => {
      // Customer
      await request(app.getHttpServer())
        .patch('/products/inventory/stock')
        .set('Authorization', `Bearer ${customerToken}`)
        .send({ sku: invSku, quantity: 10, operation: 'ADD' })
        .expect(403);

      // Unauthenticated
      await request(app.getHttpServer())
        .patch('/products/inventory/stock')
        .send({ sku: invSku, quantity: 10, operation: 'ADD' })
        .expect(401);
    });
  });

  // ===========================================================================
  // SECTION 6: Product Update & Lifecycle (PATCH /products/:id)
  // ===========================================================================
  describe('6. Product Update & Lifecycle (PATCH /products/:id)', () => {
    let updateProdId: Types.ObjectId;
    let existingVariantId: Types.ObjectId;
    let existingSku: string;

    beforeEach(async () => {
      updateProdId = new Types.ObjectId();
      existingVariantId = new Types.ObjectId();
      existingSku = `UPD_SKU_${Date.now()}_${Math.floor(Math.random() * 1000)}`;

      await connection.collection('products').insertOne({
        _id: updateProdId,
        title: 'Original Title',
        desc: 'Original Description',
        slug: `orig-slug-${Date.now()}`,
        sellingEntityId: new Types.ObjectId(SELLER_A_ENTITY_ID),
        categoryId: new Types.ObjectId(VALID_CATEGORY_ID),
        approvalStatus: ProductApprovalStatusEnum.APPROVED,
        isDeleted: false,
        variants: [
          {
            _id: existingVariantId,
            sku: existingSku,
            price: 150,
            isActive: true,
            attributes: { color: 'blue' },
          },
        ],
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      await connection.collection('inventories').insertOne({
        _id: new Types.ObjectId(),
        productId: updateProdId,
        variantId: existingVariantId.toHexString(),
        sku: existingSku,
        availableStock: 25,
        reservedStock: 0,
        __v: 0,
      });
    });

    it('TC-P161: Owner Seller updates product title and description (HTTP 200 OK)', async () => {
      const res = await request(app.getHttpServer())
        .patch(`/products/${updateProdId}`)
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({ title: 'Updated Title By Seller', desc: 'Updated Desc' })
        .expect(200);

      expect(res.body.data.title).toBe('Updated Title By Seller');
      expect(res.body.data.desc).toBe('Updated Desc');
    });

    it('TC-P162: Platform Admin updates product without resetting approvalStatus (HTTP 200 OK)', async () => {
      const res = await request(app.getHttpServer())
        .patch(`/products/${updateProdId}`)
        .set('Authorization', `Bearer ${superAdminToken}`)
        .send({ title: 'Updated By Admin' })
        .expect(200);

      expect(res.body.data.title).toBe('Updated By Admin');
      // Admin update does NOT reset to PENDING_APPROVAL
      expect(res.body.data.approvalStatus).toBe(ProductApprovalStatusEnum.APPROVED);
    });

    it('TC-P175: Update non-existent product ID returns 404 Not Found', async () => {
      const nonExistent = new Types.ObjectId().toHexString();
      await request(app.getHttpServer())
        .patch(`/products/${nonExistent}`)
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({ title: 'New Title' })
        .expect(404);
    });

    it('TC-P176: Invalid ObjectId format on update returns 400 Bad Request', async () => {
      await request(app.getHttpServer())
        .patch('/products/invalid-id')
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({ title: 'New Title' })
        .expect(400);
    });

    it('TC-P177: Non-owner Seller updating product receives 403 Forbidden', async () => {
      await request(app.getHttpServer())
        .patch(`/products/${updateProdId}`)
        .set('Authorization', `Bearer ${sellerBToken}`)
        .send({ title: 'Malicious Update' })
        .expect(403);
    });

    it('TC-P178: Customer role updating product receives 403 Forbidden', async () => {
      await request(app.getHttpServer())
        .patch(`/products/${updateProdId}`)
        .set('Authorization', `Bearer ${customerToken}`)
        .send({ title: 'Customer Update' })
        .expect(403);
    });

    it('TC-P179: Unauthenticated update receives 401 Unauthorized', async () => {
      await request(app.getHttpServer())
        .patch(`/products/${updateProdId}`)
        .send({ title: 'Unauth Update' })
        .expect(401);
    });

    it('TC-P181: Partial update preserves unmentioned fields (HTTP 200 OK)', async () => {
      const res = await request(app.getHttpServer())
        .patch(`/products/${updateProdId}`)
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({ title: 'Partially Updated Title' })
        .expect(200);

      expect(res.body.data.title).toBe('Partially Updated Title');
      expect(res.body.data.desc).toBe('Original Description');
    });

    it('TC-P183: Negative price in variant update is rejected with 400 Bad Request', async () => {
      await request(app.getHttpServer())
        .patch(`/products/${updateProdId}`)
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({
          variants: [{ sku: existingSku, price: -50 }],
        })
        .expect(400);
    });

    it('TC-P187: Seller update resets approvalStatus from APPROVED to PENDING_APPROVAL (HTTP 200 OK)', async () => {
      const res = await request(app.getHttpServer())
        .patch(`/products/${updateProdId}`)
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({ title: 'Seller Revised Product' })
        .expect(200);

      expect(res.body.data.approvalStatus).toBe(ProductApprovalStatusEnum.PENDING_APPROVAL);
    });

    it('TC-P188: Variant attribute validation rejects non-string values (HTTP 400 Bad Request)', async () => {
      await request(app.getHttpServer())
        .patch(`/products/${updateProdId}`)
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({
          variants: [
            {
              sku: existingSku,
              price: 150,
              attributes: { size: 42 as any }, // Non-string attribute value
            },
          ],
        })
        .expect(400);
    });

    it('TC-P189: Reconciling variants preserves existing variant details (HTTP 200 OK)', async () => {
      const res = await request(app.getHttpServer())
        .patch(`/products/${updateProdId}`)
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({
          variants: [
            {
              _id: existingVariantId.toHexString(),
              sku: existingSku,
              price: 175,
              attributes: { color: 'dark-blue' },
            },
          ],
        })
        .expect(200);

      expect(res.body.data.variants[0].price).toBe(175);
      expect(res.body.data.variants[0].attributes.color).toBe('dark-blue');
    });

    it('TC-P190: Adding new variant to existing product during update (HTTP 200 OK)', async () => {
      const newSku = `NEW_VAR_${Date.now()}`;
      const res = await request(app.getHttpServer())
        .patch(`/products/${updateProdId}`)
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({
          productType: ProductTypeEnum.VARIABLE,
          variants: [
            {
              _id: existingVariantId.toHexString(),
              sku: existingSku,
              price: 150,
            },
            {
              sku: newSku,
              price: 200,
            },
          ],
        })
        .expect(200);

      expect(res.body.data.variants.length).toBe(2);
      const added = res.body.data.variants.find((v: any) => v.sku === newSku);
      expect(added).toBeDefined();
    });

    it('TC-P191: Duplicate SKU across variants in update request returns 409 Conflict', async () => {
      await request(app.getHttpServer())
        .patch(`/products/${updateProdId}`)
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({
          variants: [
            { sku: 'COLLIDING_SKU', price: 100 },
            { sku: 'COLLIDING_SKU', price: 120 },
          ],
        })
        .expect(409);
    });
  });

  // ===========================================================================
  // SECTION 7: Product Deletion (DELETE /products/:id)
  // ===========================================================================
  describe('7. Product Deletion (DELETE /products/:id)', () => {
    let deleteProdId: Types.ObjectId;
    let deleteSku: string;

    beforeEach(async () => {
      deleteProdId = new Types.ObjectId();
      deleteSku = `DEL_SKU_${Date.now()}`;

      await connection.collection('products').insertOne({
        _id: deleteProdId,
        title: 'Product To Be Deleted',
        slug: `del-prod-${Date.now()}`,
        sellingEntityId: new Types.ObjectId(SELLER_A_ENTITY_ID),
        categoryId: new Types.ObjectId(VALID_CATEGORY_ID),
        approvalStatus: ProductApprovalStatusEnum.APPROVED,
        isDeleted: false,
        variants: [{ sku: deleteSku, price: 100, isActive: true }],
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      await connection.collection('inventories').insertOne({
        _id: new Types.ObjectId(),
        productId: deleteProdId,
        sku: deleteSku,
        availableStock: 10,
        reservedStock: 0,
        __v: 0,
      });
    });

    it('TC-P193: Owner Seller successfully deletes product (HTTP 200 OK)', async () => {
      const res = await request(app.getHttpServer())
        .delete(`/products/${deleteProdId}`)
        .set('Authorization', `Bearer ${sellerAToken}`)
        .expect(200);

      expect(res.body).toHaveProperty('success', true);
      expect(res.body.message).toMatch(/product deleted successfully/i);

      // Verify product is removed from database
      const prod = await connection.collection('products').findOne({ _id: deleteProdId });
      expect(prod).toBeNull();

      // Verify associated inventory is cleaned up
      const inv = await connection.collection('inventories').findOne({ productId: deleteProdId });
      expect(inv).toBeNull();
    });

    it('TC-P201: Non-owner Seller attempting to delete product receives 403 Forbidden', async () => {
      await request(app.getHttpServer())
        .delete(`/products/${deleteProdId}`)
        .set('Authorization', `Bearer ${sellerBToken}`)
        .expect(403);
    });

    it('TC-P203: Unauthenticated delete receives 401 Unauthorized', async () => {
      await request(app.getHttpServer())
        .delete(`/products/${deleteProdId}`)
        .expect(401);
    });
  });
});
