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

jest.setTimeout(90000);

describe('Batch 2C: Product Extended Contract HTTP E2E Tests (Supertest + In-Memory ReplSet)', () => {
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

    await seedDefaultE2EFixtures(connection, {
      VALID_CATEGORY_ID,
      SELLER_A_ENTITY_ID,
      SELLER_A_USER_ID,
      SELLER_B_ENTITY_ID,
      SELLER_B_USER_ID,
      SUPER_ADMIN_USER_ID,
      CUSTOMER_USER_ID,
    });

    await connection.collection('users').insertMany([
      {
        _id: new Types.ObjectId(PENDING_SELLER_USER_ID),
        email: `pending_${Date.now()}@test.com`,
        role: RolesEnum.SELLER,
        status: 'ACTIVE',
        tokenVersion: 1,
        sellingEntityId: new Types.ObjectId(PENDING_SELLER_ENTITY_ID),
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        _id: new Types.ObjectId(SUSPENDED_SELLER_USER_ID),
        email: `suspended_${Date.now()}@test.com`,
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
        name: 'Pending Merchant LLC',
        status: 'PENDING_APPROVAL',
        primaryContactUserId: new Types.ObjectId(PENDING_SELLER_USER_ID),
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        _id: new Types.ObjectId(SUSPENDED_SELLER_ENTITY_ID),
        name: 'Suspended Merchant LLC',
        status: 'SUSPENDED',
        primaryContactUserId: new Types.ObjectId(SUSPENDED_SELLER_USER_ID),
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);

    const brandInsert = await connection.collection('brands').insertOne({
      name: `Test Brand Batch2C ${Date.now()}`,
      sellingEntityId: new Types.ObjectId(SELLER_A_ENTITY_ID),
      status: 'APPROVED',
      isDeleted: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    BRAND_A_ID = brandInsert.insertedId.toString();

    const configService = app.get<ConfigService>(ConfigService);
    const jwtConfig = configService.get<any>('jwt');
    jwtSecret =
      configService.get<string>('JWT_SECRET') ||
      jwtConfig?.accessSecret ||
      configService.get<string>('jwt.accessSecret') ||
      process.env.ACCESS_TOKEN_SECRET ||
      'test-jwt-secret-for-e2e-isolation';

    superAdminToken = generateToken({
      userId: SUPER_ADMIN_USER_ID,
      role: RolesEnum.SUPER_ADMIN,
      permissions: Object.values(Permission),
    });

    sellerAToken = generateToken({
      userId: SELLER_A_USER_ID,
      role: RolesEnum.SELLER,
      sellingEntityId: SELLER_A_ENTITY_ID,
      permissions: [
        Permission.PRODUCT_CREATE,
        Permission.PRODUCT_READ,
        Permission.PRODUCT_UPDATE,
        Permission.PRODUCT_DELETE,
        Permission.INVENTORY_UPDATE,
      ],
    });

    sellerBToken = generateToken({
      userId: SELLER_B_USER_ID,
      role: RolesEnum.SELLER,
      sellingEntityId: SELLER_B_ENTITY_ID,
      permissions: [
        Permission.PRODUCT_CREATE,
        Permission.PRODUCT_READ,
        Permission.PRODUCT_UPDATE,
        Permission.PRODUCT_DELETE,
        Permission.INVENTORY_UPDATE,
      ],
    });

    customerToken = generateToken({
      userId: CUSTOMER_USER_ID,
      role: RolesEnum.CUSTOMER,
      permissions: [],
    });

    suspendedSellerToken = generateToken({
      userId: SUSPENDED_SELLER_USER_ID,
      role: RolesEnum.SELLER,
      sellingEntityId: SUSPENDED_SELLER_ENTITY_ID,
      permissions: [Permission.PRODUCT_READ],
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

  // Helper to seed a product
  const seedApprovedProduct = async (overrides: Partial<any> = {}) => {
    const sku = overrides.sku || `SKU-APPR-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
    const productDoc = {
      title: overrides.title || `Approved Product ${Date.now()}`,
      slug: `approved-prod-${Date.now()}-${Math.random().toString(36).substring(7)}`,
      desc: 'Test description',
      sellingEntityId: overrides.sellingEntityId
        ? new Types.ObjectId(overrides.sellingEntityId)
        : new Types.ObjectId(SELLER_A_ENTITY_ID),
      categoryId: overrides.categoryId
        ? new Types.ObjectId(overrides.categoryId)
        : new Types.ObjectId(VALID_CATEGORY_ID),
      brandId: overrides.brandId
        ? new Types.ObjectId(overrides.brandId)
        : new Types.ObjectId(BRAND_A_ID),
      productType: overrides.productType || ProductTypeEnum.SIMPLE,
      approvalStatus: overrides.approvalStatus || ProductApprovalStatusEnum.APPROVED,
      image: overrides.image || 'https://example.com/item.png',
      subImages: overrides.subImages || ['https://example.com/item1.png'],
      variants: overrides.variants || [
        {
          _id: new Types.ObjectId(),
          sku,
          price: overrides.price !== undefined ? overrides.price : 150,
          attributes: { default: 'standard' },
          isActive: overrides.variantIsActive !== undefined ? overrides.variantIsActive : true,
        },
      ],
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const insertRes = await connection.collection('products').insertOne(productDoc);
    const productId = insertRes.insertedId;

    if (!overrides.skipInventory) {
      const invStock = overrides.stock !== undefined ? overrides.stock : 50;
      await connection.collection('inventories').insertOne({
        productId,
        sku,
        variantId: productDoc.variants[0]._id,
        availableStock: invStock,
        reservedStock: 0,
        __v: 0,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    }

    return { productId: productId.toString(), sku, doc: productDoc };
  };

  // =========================================================================
  // SECTION 2: POST /products (Traceability Matrix: P03 - P44)
  // =========================================================================
  describe('Section 2: POST /products', () => {
    it('[TC-P03] Empty body {} returns 400', async () => {
      const res = await request(app.getHttpServer())
        .post('/products')
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({});
      expect(res.status).toBe(400);
    });

    it('[TC-P04] Missing title returns 400', async () => {
      const res = await request(app.getHttpServer())
        .post('/products')
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({
          categoryId: VALID_CATEGORY_ID,
          price: 50,
        });
      expect(res.status).toBe(400);
    });

    it('[TC-P05] Empty string title: "" returns 400', async () => {
      const res = await request(app.getHttpServer())
        .post('/products')
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({
          title: '',
          categoryId: VALID_CATEGORY_ID,
          price: 50,
        });
      expect(res.status).toBe(400);
    });

    it('[TC-P06] Whitespace-only title returns 400', async () => {
      const res = await request(app.getHttpServer())
        .post('/products')
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({
          title: '    ',
          categoryId: VALID_CATEGORY_ID,
          price: 50,
        });
      expect(res.status).toBe(400);
    });

    it('[TC-P07] Numeric title returns 400', async () => {
      const res = await request(app.getHttpServer())
        .post('/products')
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({
          title: 12345,
          categoryId: VALID_CATEGORY_ID,
          price: 50,
        });
      expect(res.status).toBe(400);
    });

    it('[TC-P08] Numeric desc returns 400', async () => {
      const res = await request(app.getHttpServer())
        .post('/products')
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({
          title: `Product Title ${Date.now()}`,
          desc: 12345,
          categoryId: VALID_CATEGORY_ID,
          price: 50,
        });
      expect(res.status).toBe(400);
    });

    it('[TC-P09] Malformed categoryId returns 400', async () => {
      const res = await request(app.getHttpServer())
        .post('/products')
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({
          title: `Product Malformed Cat ${Date.now()}`,
          categoryId: 'invalid-hex-id',
          price: 50,
        });
      expect(res.status).toBe(400);
    });

    it('[TC-P12] Non-existent brandId returns 404', async () => {
      const fakeBrandId = new Types.ObjectId().toString();
      const res = await request(app.getHttpServer())
        .post('/products')
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({
          title: `Product Fake Brand ${Date.now()}`,
          categoryId: VALID_CATEGORY_ID,
          brandId: fakeBrandId,
          price: 50,
        });
      expect(res.status).toBe(404);
    });

    it('[TC-P13] Invalid productType returns 400', async () => {
      const res = await request(app.getHttpServer())
        .post('/products')
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({
          title: `Invalid Type Product ${Date.now()}`,
          categoryId: VALID_CATEGORY_ID,
          productType: 'UNKNOWN_TYPE',
          price: 50,
        });
      expect(res.status).toBe(400);
    });

    it('[TC-P14] Lowercase productType returns 400', async () => {
      const res = await request(app.getHttpServer())
        .post('/products')
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({
          title: `Lowercase Type Product ${Date.now()}`,
          categoryId: VALID_CATEGORY_ID,
          productType: 'simple',
          price: 50,
        });
      expect(res.status).toBe(400);
    });

    it('[TC-P15] Negative price returns 400', async () => {
      const res = await request(app.getHttpServer())
        .post('/products')
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({
          title: `Negative Price ${Date.now()}`,
          categoryId: VALID_CATEGORY_ID,
          price: -100,
        });
      expect(res.status).toBe(400);
    });

    it('[TC-P16] Boundary price 0 creates product with price 0 (201)', async () => {
      const res = await request(app.getHttpServer())
        .post('/products')
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({
          title: `Free Sample ${Date.now()}`,
          categoryId: VALID_CATEGORY_ID,
          price: 0,
        });
      expect(res.status).toBe(201);
      const prod = res.body.data || res.body;
      expect(prod.variants[0].price).toBe(0);
    });

    it('[TC-P17] String price returns 400', async () => {
      const res = await request(app.getHttpServer())
        .post('/products')
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({
          title: `String Numeric Price ${Date.now()}`,
          categoryId: VALID_CATEGORY_ID,
          price: '1500',
        });
      expect(res.status).toBe(400);
    });

    it('[TC-P18] Decimal price 1500.5 accepted (201)', async () => {
      const res = await request(app.getHttpServer())
        .post('/products')
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({
          title: `Decimal Price Product ${Date.now()}`,
          categoryId: VALID_CATEGORY_ID,
          price: 1500.5,
        });
      expect(res.status).toBe(201);
      const prod = res.body.data || res.body;
      expect(prod.variants[0].price).toBe(1500.5);
    });

    it('[TC-P19] Negative initialStock returns 400', async () => {
      const res = await request(app.getHttpServer())
        .post('/products')
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({
          title: `Negative Stock ${Date.now()}`,
          categoryId: VALID_CATEGORY_ID,
          price: 10,
          initialStock: -5,
        });
      expect(res.status).toBe(400);
    });

    it('[TC-P20] Decimal initialStock returns 400', async () => {
      const res = await request(app.getHttpServer())
        .post('/products')
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({
          title: `Decimal Stock ${Date.now()}`,
          categoryId: VALID_CATEGORY_ID,
          price: 10,
          initialStock: 2.5,
        });
      expect(res.status).toBe(400);
    });

    it('[TC-P21] String initialStock returns 400', async () => {
      const res = await request(app.getHttpServer())
        .post('/products')
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({
          title: `String Stock ${Date.now()}`,
          categoryId: VALID_CATEGORY_ID,
          price: 10,
          initialStock: '20',
        });
      expect(res.status).toBe(400);
    });

    it('[TC-P22] Overflow initialStock > MAX_SAFE_INTEGER returns 400', async () => {
      const res = await request(app.getHttpServer())
        .post('/products')
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({
          title: `Overflow Stock ${Date.now()}`,
          categoryId: VALID_CATEGORY_ID,
          price: 10,
          initialStock: 9007199254740992,
        });
      expect(res.status).toBe(400);
    });

    it('[TC-P23] Numeric image returns 400', async () => {
      const res = await request(app.getHttpServer())
        .post('/products')
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({
          title: `Bad Image ${Date.now()}`,
          categoryId: VALID_CATEGORY_ID,
          price: 10,
          image: 12345,
        });
      expect(res.status).toBe(400);
    });

    it('[TC-P24] String images not array returns 400', async () => {
      const res = await request(app.getHttpServer())
        .post('/products')
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({
          title: `String Images Product ${Date.now()}`,
          categoryId: VALID_CATEGORY_ID,
          price: 25,
          subImages: 'img.jpg',
        });
      expect(res.status).toBe(400);
    });

    it('[TC-P25] Array with numbers in images returns 400', async () => {
      const res = await request(app.getHttpServer())
        .post('/products')
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({
          title: `Numeric Images Array ${Date.now()}`,
          categoryId: VALID_CATEGORY_ID,
          price: 25,
          subImages: [123],
        });
      expect(res.status).toBe(400);
    });

    it('[TC-P26] Invalid image URL returns 400', async () => {
      const res = await request(app.getHttpServer())
        .post('/products')
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({
          title: `Invalid Image URL ${Date.now()}`,
          categoryId: VALID_CATEGORY_ID,
          price: 25,
          image: 'not-a-valid-url-or-image',
        });
      expect(res.status).toBe(400);
    });

    it('[TC-P27] Object variants not array returns 400', async () => {
      const res = await request(app.getHttpServer())
        .post('/products')
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({
          title: `NonArray Variants ${Date.now()}`,
          categoryId: VALID_CATEGORY_ID,
          variants: {},
        });
      expect(res.status).toBe(400);
    });

    it('[TC-P29] Null elements in variants array returns 400', async () => {
      const res = await request(app.getHttpServer())
        .post('/products')
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({
          title: `Null Variant ${Date.now()}`,
          categoryId: VALID_CATEGORY_ID,
          variants: [null],
        });
      expect(res.status).toBe(400);
    });

    it('[TC-P30] Variant without sku returns 400', async () => {
      const res = await request(app.getHttpServer())
        .post('/products')
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({
          title: `Variant No SKU ${Date.now()}`,
          categoryId: VALID_CATEGORY_ID,
          productType: ProductTypeEnum.VARIABLE,
          variants: [{ price: 50 }],
        });
      expect(res.status).toBe(400);
    });

    it('[TC-P31] Variant without price returns 400', async () => {
      const res = await request(app.getHttpServer())
        .post('/products')
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({
          title: `Variant No Price ${Date.now()}`,
          categoryId: VALID_CATEGORY_ID,
          productType: ProductTypeEnum.VARIABLE,
          variants: [{ sku: `SKU-NOPRICE-${Date.now()}` }],
        });
      expect(res.status).toBe(400);
    });

    it('[TC-P33] Variant negative price returns 400', async () => {
      const res = await request(app.getHttpServer())
        .post('/products')
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({
          title: `Variant Neg Price ${Date.now()}`,
          categoryId: VALID_CATEGORY_ID,
          productType: ProductTypeEnum.VARIABLE,
          variants: [{ sku: `SKU-NEG-${Date.now()}`, price: -1 }],
        });
      expect(res.status).toBe(400);
    });

    it('[TC-P34] Variant negative initialStock returns 400', async () => {
      const res = await request(app.getHttpServer())
        .post('/products')
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({
          title: `Variant Neg Stock ${Date.now()}`,
          categoryId: VALID_CATEGORY_ID,
          productType: ProductTypeEnum.VARIABLE,
          variants: [{ sku: `SKU-NEGSTK-${Date.now()}`, price: 10, initialStock: -1 }],
        });
      expect(res.status).toBe(400);
    });

    it('[TC-P35] Variant decimal initialStock returns 400', async () => {
      const res = await request(app.getHttpServer())
        .post('/products')
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({
          title: `Variable Bad Stock ${Date.now()}`,
          categoryId: VALID_CATEGORY_ID,
          productType: ProductTypeEnum.VARIABLE,
          variants: [
            {
              sku: `SKU-INT-${Date.now()}`,
              price: 10,
              initialStock: 1.5,
            },
          ],
        });
      expect(res.status).toBe(400);
    });

    it('[TC-P37] Variant string isActive returns 400', async () => {
      const res = await request(app.getHttpServer())
        .post('/products')
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({
          title: `Variant String Active ${Date.now()}`,
          categoryId: VALID_CATEGORY_ID,
          productType: ProductTypeEnum.VARIABLE,
          variants: [{ sku: `SKU-ACTSTR-${Date.now()}`, price: 10, isActive: 'true' }],
        });
      expect(res.status).toBe(400);
    });

    it('[TC-P40] Non-existent sellingEntityId returns 404', async () => {
      const fakeEntityId = new Types.ObjectId().toString();
      const res = await request(app.getHttpServer())
        .post('/products')
        .set('Authorization', `Bearer ${superAdminToken}`)
        .send({
          title: `Admin Product ${Date.now()}`,
          categoryId: VALID_CATEGORY_ID,
          sellingEntityId: fakeEntityId,
          price: 50,
        });
      expect(res.status).toBe(404);
    });

    it('[TC-P41] Multiple variants with same SKU in request returns 409', async () => {
      const duplicateSku = `SKU-DUP-${Date.now()}`;
      const res = await request(app.getHttpServer())
        .post('/products')
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({
          title: `Variable Dup SKU ${Date.now()}`,
          categoryId: VALID_CATEGORY_ID,
          productType: ProductTypeEnum.VARIABLE,
          variants: [
            { sku: duplicateSku, price: 10, initialStock: 5 },
            { sku: duplicateSku, price: 15, initialStock: 8 },
          ],
        });
      expect(res.status).toBe(409);
    });

    it('[TC-P42] Empty string variant SKU returns 400', async () => {
      const res = await request(app.getHttpServer())
        .post('/products')
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({
          title: `Variable Empty SKU ${Date.now()}`,
          categoryId: VALID_CATEGORY_ID,
          productType: ProductTypeEnum.VARIABLE,
          variants: [
            { sku: '   ', price: 10, initialStock: 5 },
          ],
        });
      expect(res.status).toBe(400);
    });

    it('[TC-P43] Extra unwhitelisted field returns 400', async () => {
      const res = await request(app.getHttpServer())
        .post('/products')
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({
          title: `Whitelisted Check ${Date.now()}`,
          categoryId: VALID_CATEGORY_ID,
          price: 10,
          unauthorizedField: 'malicious',
        });
      expect(res.status).toBe(400);
    });

    it('[TC-P44] Strip/reject extra fields (e.g. approvalStatus injected in create returns 400)', async () => {
      const res = await request(app.getHttpServer())
        .post('/products')
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({
          title: `Injection Check ${Date.now()}`,
          categoryId: VALID_CATEGORY_ID,
          price: 10,
          approvalStatus: 'APPROVED',
        });
      expect(res.status).toBe(400);
    });
  });

  // =========================================================================
  // SECTION 3: GET /products (Admin) (P48, P53, P54)
  // =========================================================================
  describe('Section 3: GET /products (Admin)', () => {
    it('[TC-P48] Combined query ?approvalStatus=APPROVED&status=ACTIVE returns 200', async () => {
      const res = await request(app.getHttpServer())
        .get('/products?approvalStatus=APPROVED&status=ACTIVE')
        .set('Authorization', `Bearer ${superAdminToken}`);
      expect(res.status).toBe(200);
      const list = res.body.data || res.body;
      expect(Array.isArray(list)).toBe(true);
    });

    it('[TC-P53] Duplicate query param ?approvalStatus=APPROVED&approvalStatus=DRAFT returns 400', async () => {
      const res = await request(app.getHttpServer())
        .get('/products?approvalStatus=APPROVED&approvalStatus=DRAFT')
        .set('Authorization', `Bearer ${superAdminToken}`);
      expect(res.status).toBe(400);
    });

    it('[TC-P54] Unauthenticated call without token returns 401', async () => {
      const res = await request(app.getHttpServer())
        .get('/products');
      expect(res.status).toBe(401);
    });
  });

  // =========================================================================
  // SECTION 4: GET /products/admin/pending (P58, P61, P62)
  // =========================================================================
  describe('Section 4: GET /products/admin/pending', () => {
    it('[TC-P58] Returns 200 with data array for pending products query', async () => {
      const res = await request(app.getHttpServer())
        .get('/products/admin/pending')
        .set('Authorization', `Bearer ${superAdminToken}`);
      expect(res.status).toBe(200);
      const list = res.body.data || res.body;
      expect(Array.isArray(list)).toBe(true);
    });

    it('[TC-P61] Unauthenticated returns 401', async () => {
      const res = await request(app.getHttpServer())
        .get('/products/admin/pending');
      expect(res.status).toBe(401);
    });

    it('[TC-P62] Approved and Rejected products strictly excluded from pending', async () => {
      const { productId: pApproved } = await seedApprovedProduct({ approvalStatus: ProductApprovalStatusEnum.APPROVED });
      const { productId: pRejected } = await seedApprovedProduct({ approvalStatus: ProductApprovalStatusEnum.REJECTED });

      const res = await request(app.getHttpServer())
        .get('/products/admin/pending')
        .set('Authorization', `Bearer ${superAdminToken}`);
      expect(res.status).toBe(200);
      const list = res.body.data || res.body;
      const ids = list.map((p: any) => p._id);
      expect(ids).not.toContain(pApproved);
      expect(ids).not.toContain(pRejected);
    });
  });

  // =========================================================================
  // SECTION 5: GET /products/all (P67, P68)
  // =========================================================================
  describe('Section 5: GET /products/all', () => {
    it('[TC-P67] Customer calling returns 403 Forbidden', async () => {
      const res = await request(app.getHttpServer())
        .get('/products/all')
        .set('Authorization', `Bearer ${customerToken}`);
      expect(res.status).toBe(403);
    });

    it('[TC-P68] Unauthenticated returns 401', async () => {
      const res = await request(app.getHttpServer())
        .get('/products/all');
      expect(res.status).toBe(401);
    });
  });

  // =========================================================================
  // SECTION 6: PATCH /products/:id/approval (P72 - P83)
  // =========================================================================
  describe('Section 6: PATCH /products/:id/approval', () => {
    it('[TC-P72] Transition to DRAFT returns 200', async () => {
      const { productId } = await seedApprovedProduct();
      const res = await request(app.getHttpServer())
        .patch(`/products/${productId}/approval`)
        .set('Authorization', `Bearer ${superAdminToken}`)
        .send({ approvalStatus: ProductApprovalStatusEnum.DRAFT });
      expect(res.status).toBe(200);
      const prod = res.body.data || res.body;
      expect(prod.approvalStatus).toBe(ProductApprovalStatusEnum.DRAFT);
    });

    it('[TC-P73] Empty body {} returns 400', async () => {
      const { productId } = await seedApprovedProduct();
      const res = await request(app.getHttpServer())
        .patch(`/products/${productId}/approval`)
        .set('Authorization', `Bearer ${superAdminToken}`)
        .send({});
      expect(res.status).toBe(400);
    });

    it('[TC-P74] Missing approvalStatus in DTO returns 400', async () => {
      const { productId } = await seedApprovedProduct();
      const res = await request(app.getHttpServer())
        .patch(`/products/${productId}/approval`)
        .set('Authorization', `Bearer ${superAdminToken}`)
        .send({ rejectionReason: 'Reason' });
      expect(res.status).toBe(400);
    });

    it('[TC-P75] Invalid approvalStatus returns 400', async () => {
      const { productId } = await seedApprovedProduct();
      const res = await request(app.getHttpServer())
        .patch(`/products/${productId}/approval`)
        .set('Authorization', `Bearer ${superAdminToken}`)
        .send({ approvalStatus: 'INVALID_STATUS' });
      expect(res.status).toBe(400);
    });

    it('[TC-P76] Null approvalStatus: null returns 400', async () => {
      const { productId } = await seedApprovedProduct();
      const res = await request(app.getHttpServer())
        .patch(`/products/${productId}/approval`)
        .set('Authorization', `Bearer ${superAdminToken}`)
        .send({ approvalStatus: null });
      expect(res.status).toBe(400);
    });

    it('[TC-P77] Numeric rejectionReason: 123 returns 400', async () => {
      const { productId } = await seedApprovedProduct();
      const res = await request(app.getHttpServer())
        .patch(`/products/${productId}/approval`)
        .set('Authorization', `Bearer ${superAdminToken}`)
        .send({
          approvalStatus: ProductApprovalStatusEnum.REJECTED,
          rejectionReason: 123,
        });
      expect(res.status).toBe(400);
    });

    it('[TC-P79] rejectionReason sent with APPROVED is stripped to null', async () => {
      const { productId } = await seedApprovedProduct();
      const res = await request(app.getHttpServer())
        .patch(`/products/${productId}/approval`)
        .set('Authorization', `Bearer ${superAdminToken}`)
        .send({
          approvalStatus: ProductApprovalStatusEnum.APPROVED,
          rejectionReason: 'Ignored note',
        });
      expect(res.status).toBe(200);
      const saved = await connection.collection('products').findOne({ _id: new Types.ObjectId(productId) });
      expect(saved.rejectionReason).toBeNull();
    });

    it('[TC-P82] Approve already Approved product is idempotent (200)', async () => {
      const { productId } = await seedApprovedProduct();
      const res1 = await request(app.getHttpServer())
        .patch(`/products/${productId}/approval`)
        .set('Authorization', `Bearer ${superAdminToken}`)
        .send({ approvalStatus: ProductApprovalStatusEnum.APPROVED });
      expect(res1.status).toBe(200);

      const res2 = await request(app.getHttpServer())
        .patch(`/products/${productId}/approval`)
        .set('Authorization', `Bearer ${superAdminToken}`)
        .send({ approvalStatus: ProductApprovalStatusEnum.APPROVED });
      expect(res2.status).toBe(200);
    });

    it('[TC-P83] Approving deleted product returns 404', async () => {
      const { productId } = await seedApprovedProduct();
      await connection.collection('products').deleteOne({ _id: new Types.ObjectId(productId) });

      const res = await request(app.getHttpServer())
        .patch(`/products/${productId}/approval`)
        .set('Authorization', `Bearer ${superAdminToken}`)
        .send({ approvalStatus: ProductApprovalStatusEnum.APPROVED });
      expect(res.status).toBe(404);
    });
  });

  // =========================================================================
  // SECTION 8: PATCH /products/:id/approve (P98 - P101)
  // =========================================================================
  describe('Section 8: PATCH /products/:id/approve', () => {
    it('[TC-P98] Malformed product ID returns 400', async () => {
      const res = await request(app.getHttpServer())
        .patch('/products/invalid-hex/approve')
        .set('Authorization', `Bearer ${superAdminToken}`)
        .send({});
      expect(res.status).toBe(400);
    });

    it('[TC-P99] Non-existent product ID returns 404', async () => {
      const fakeId = new Types.ObjectId().toString();
      const res = await request(app.getHttpServer())
        .patch(`/products/${fakeId}/approve`)
        .set('Authorization', `Bearer ${superAdminToken}`)
        .send({});
      expect(res.status).toBe(404);
    });

    it('[TC-P100] Deleted product returns 404', async () => {
      const { productId } = await seedApprovedProduct();
      await connection.collection('products').deleteOne({ _id: new Types.ObjectId(productId) });

      const res = await request(app.getHttpServer())
        .patch(`/products/${productId}/approve`)
        .set('Authorization', `Bearer ${superAdminToken}`)
        .send({});
      expect(res.status).toBe(404);
    });

    it('[TC-P101] Seller calling /approve returns 403 Forbidden', async () => {
      const { productId } = await seedApprovedProduct();
      const res = await request(app.getHttpServer())
        .patch(`/products/${productId}/approve`)
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({});
      expect(res.status).toBe(403);
    });
  });

  // =========================================================================
  // SECTION 9: PATCH /products/:id/reject (P107 - P110)
  // =========================================================================
  describe('Section 9: PATCH /products/:id/reject', () => {
    it('[TC-P107] Malformed product ID returns 400', async () => {
      const res = await request(app.getHttpServer())
        .patch('/products/invalid-hex/reject')
        .set('Authorization', `Bearer ${superAdminToken}`)
        .send({ rejectionReason: 'Poor image quality' });
      expect(res.status).toBe(400);
    });

    it('[TC-P108] Non-existent product ID returns 404', async () => {
      const fakeId = new Types.ObjectId().toString();
      const res = await request(app.getHttpServer())
        .patch(`/products/${fakeId}/reject`)
        .set('Authorization', `Bearer ${superAdminToken}`)
        .send({ rejectionReason: 'Incomplete specs' });
      expect(res.status).toBe(404);
    });

    it('[TC-P110] Customer calling /reject returns 403 Forbidden', async () => {
      const { productId } = await seedApprovedProduct();
      const res = await request(app.getHttpServer())
        .patch(`/products/${productId}/reject`)
        .set('Authorization', `Bearer ${customerToken}`)
        .send({ rejectionReason: 'Invalid' });
      expect(res.status).toBe(403);
    });
  });

  // =========================================================================
  // SECTION 10: PATCH /products/inventory/stock (P114 - P132)
  // =========================================================================
  describe('Section 10: PATCH /products/inventory/stock', () => {
    it('[TC-P114] Empty body returns 400', async () => {
      const res = await request(app.getHttpServer())
        .patch('/products/inventory/stock')
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({});
      expect(res.status).toBe(400);
    });

    it('[TC-P115] Missing sku returns 400', async () => {
      const res = await request(app.getHttpServer())
        .patch('/products/inventory/stock')
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({ quantity: 10, operation: 'ADD' });
      expect(res.status).toBe(400);
    });

    it('[TC-P116] Empty sku string returns 400', async () => {
      const res = await request(app.getHttpServer())
        .patch('/products/inventory/stock')
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({ sku: '', quantity: 10, operation: 'ADD' });
      expect(res.status).toBe(400);
    });

    it('[TC-P117] Non-existent sku returns 404', async () => {
      const res = await request(app.getHttpServer())
        .patch('/products/inventory/stock')
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({ sku: 'NON_EXISTENT_SKU_123', quantity: 10, operation: 'ADD' });
      expect(res.status).toBe(404);
    });

    it('[TC-P118] Boundary quantity: 0 with SET succeeds (200)', async () => {
      const { sku } = await seedApprovedProduct();
      const res = await request(app.getHttpServer())
        .patch('/products/inventory/stock')
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({ sku, quantity: 0, operation: 'SET' });
      expect(res.status).toBe(200);
      const inv = await connection.collection('inventories').findOne({ sku });
      expect(inv.availableStock).toBe(0);
    });

    it('[TC-P120] Decimal quantity returns 400', async () => {
      const { sku } = await seedApprovedProduct();
      const res = await request(app.getHttpServer())
        .patch('/products/inventory/stock')
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({ sku, quantity: 2.5, operation: 'ADD' });
      expect(res.status).toBe(400);
    });

    it('[TC-P121] String quantity returns 400', async () => {
      const { sku } = await seedApprovedProduct();
      const res = await request(app.getHttpServer())
        .patch('/products/inventory/stock')
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({ sku, quantity: '10', operation: 'ADD' });
      expect(res.status).toBe(400);
    });

    it('[TC-P122] Overflow quantity > MAX_SAFE_INTEGER returns 400', async () => {
      const { sku } = await seedApprovedProduct();
      const res = await request(app.getHttpServer())
        .patch('/products/inventory/stock')
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({ sku, quantity: 9007199254740992, operation: 'ADD' });
      expect(res.status).toBe(400);
    });

    it('[TC-P123] Invalid operation "MULTIPLY" returns 400', async () => {
      const { sku } = await seedApprovedProduct();
      const res = await request(app.getHttpServer())
        .patch('/products/inventory/stock')
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({ sku, quantity: 5, operation: 'MULTIPLY' });
      expect(res.status).toBe(400);
    });

    it('[TC-P124] Lowercase operation "add" returns 400', async () => {
      const { sku } = await seedApprovedProduct();
      const res = await request(app.getHttpServer())
        .patch('/products/inventory/stock')
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({ sku, quantity: 5, operation: 'add' });
      expect(res.status).toBe(400);
    });

    it('[TC-P125] Numeric sku returns 400', async () => {
      const res = await request(app.getHttpServer())
        .patch('/products/inventory/stock')
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({ sku: 12345, quantity: 5, operation: 'ADD' });
      expect(res.status).toBe(400);
    });

    it('[TC-P126] Extra non-whitelisted fields returns 400', async () => {
      const { sku } = await seedApprovedProduct();
      const res = await request(app.getHttpServer())
        .patch('/products/inventory/stock')
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({ sku, quantity: 5, operation: 'ADD', maliciousField: true });
      expect(res.status).toBe(400);
    });

    it('[TC-P128] ADD operation causing overflow > MAX_SAFE_INTEGER returns 400', async () => {
      const { sku } = await seedApprovedProduct({ stock: 9007199254740990 });
      const res = await request(app.getHttpServer())
        .patch('/products/inventory/stock')
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({ sku, quantity: 10, operation: 'ADD' });
      expect(res.status).toBe(400);
      expect(res.body.message).toContain('maximum safe inventory stock');
    });

    it('[TC-P129] Vendor updating foreign entity SKU returns 403 Forbidden', async () => {
      const { sku } = await seedApprovedProduct({ sellingEntityId: SELLER_A_ENTITY_ID });
      const res = await request(app.getHttpServer())
        .patch('/products/inventory/stock')
        .set('Authorization', `Bearer ${sellerBToken}`)
        .send({ sku, quantity: 10, operation: 'ADD' });
      expect(res.status).toBe(403);
    });

    it('[TC-P131] Admin updating stock succeeds with 200', async () => {
      const { sku } = await seedApprovedProduct({ sellingEntityId: SELLER_A_ENTITY_ID, stock: 10 });
      const res = await request(app.getHttpServer())
        .patch('/products/inventory/stock')
        .set('Authorization', `Bearer ${superAdminToken}`)
        .send({ sku, quantity: 20, operation: 'SET' });
      expect(res.status).toBe(200);

      const inv = await connection.collection('inventories').findOne({ sku });
      expect(inv.availableStock).toBe(20);
    });

    it('[TC-P132] Update stock for inactive variant returns 400', async () => {
      const { sku } = await seedApprovedProduct({ variantIsActive: false });
      const res = await request(app.getHttpServer())
        .patch('/products/inventory/stock')
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({ sku, quantity: 5, operation: 'ADD' });
      expect(res.status).toBe(400);
      expect(res.body.message).toContain('variant is inactive');
    });
  });

  // =========================================================================
  // SECTION 12: GET /products/public (P136 - P149)
  // =========================================================================
  describe('Section 12: GET /products/public', () => {
    it('[TC-P136] Empty ?categoryId= returns 400', async () => {
      const res = await request(app.getHttpServer())
        .get('/products/public?categoryId=');
      expect(res.status).toBe(400);
      expect(res.body.message).toContain('Category ID cannot be empty');
    });

    it('[TC-P137] Malformed ?categoryId=abc returns 400', async () => {
      const res = await request(app.getHttpServer())
        .get('/products/public?categoryId=abc');
      expect(res.status).toBe(400);
      expect(res.body.message).toContain('Invalid category ID format');
    });

    it('[TC-P146] Inactive variants excluded from public catalog', async () => {
      const varActiveId = new Types.ObjectId();
      const varInactiveId = new Types.ObjectId();
      const { productId } = await seedApprovedProduct({
        productType: ProductTypeEnum.VARIABLE,
        variants: [
          {
            _id: varActiveId,
            sku: `SKU-ACT-${Date.now()}`,
            price: 50,
            attributes: { size: 'M' },
            isActive: true,
          },
          {
            _id: varInactiveId,
            sku: `SKU-INACT-${Date.now()}`,
            price: 50,
            attributes: { size: 'L' },
            isActive: false,
          },
        ],
      });

      const res = await request(app.getHttpServer()).get('/products/public');
      expect(res.status).toBe(200);
      const list = res.body.data || res.body;
      const matched = list.find((p: any) => p._id === productId);
      expect(matched).toBeDefined();
      expect(matched.variants).toHaveLength(1);
      expect(matched.variants[0].sku).toContain('SKU-ACT');
    });

    it('[TC-P147] Out-of-stock product returns in public view', async () => {
      const { productId } = await seedApprovedProduct({ stock: 0 });
      const res = await request(app.getHttpServer()).get('/products/public');
      expect(res.status).toBe(200);
      const list = res.body.data || res.body;
      const matched = list.find((p: any) => p._id === productId);
      expect(matched).toBeDefined();
      expect(matched.variants).toBeDefined();
    });

    it('[TC-P149] Admin calling public catalog receives public sanitized view', async () => {
      const res = await request(app.getHttpServer())
        .get('/products/public')
        .set('Authorization', `Bearer ${superAdminToken}`);
      expect(res.status).toBe(200);
      const list = res.body.data || res.body;
      expect(Array.isArray(list)).toBe(true);
      if (list.length > 0) {
        expect(list[0]).toHaveProperty('title');
        expect(list[0]).not.toHaveProperty('rejectionReason');
      }
    });
  });

  // =========================================================================
  // SECTION 13: GET /products/entity/:id (P152 - P160)
  // =========================================================================
  describe('Section 13: GET /products/entity/:id', () => {
    it('[TC-P152] Non-existent Entity returns 200 + empty array', async () => {
      const fakeEntityId = new Types.ObjectId().toString();
      const res = await request(app.getHttpServer())
        .get(`/products/entity/${fakeEntityId}`)
        .set('Authorization', `Bearer ${superAdminToken}`);
      expect(res.status).toBe(200);
      const list = res.body.data || res.body;
      expect(list).toEqual([]);
    });

    it('[TC-P153] Malformed Entity ID returns 400', async () => {
      const res = await request(app.getHttpServer())
        .get('/products/entity/invalid-hex-entity')
        .set('Authorization', `Bearer ${superAdminToken}`);
      expect(res.status).toBe(400);
    });

    it('[TC-P155] Owner can view products across all approval states (200)', async () => {
      const { productId: pApproved } = await seedApprovedProduct({
        sellingEntityId: SELLER_A_ENTITY_ID,
        approvalStatus: ProductApprovalStatusEnum.APPROVED,
      });
      const { productId: pPending } = await seedApprovedProduct({
        sellingEntityId: SELLER_A_ENTITY_ID,
        approvalStatus: ProductApprovalStatusEnum.PENDING_APPROVAL,
      });
      const { productId: pRejected } = await seedApprovedProduct({
        sellingEntityId: SELLER_A_ENTITY_ID,
        approvalStatus: ProductApprovalStatusEnum.REJECTED,
      });

      const res = await request(app.getHttpServer())
        .get(`/products/entity/${SELLER_A_ENTITY_ID}`)
        .set('Authorization', `Bearer ${sellerAToken}`);
      expect(res.status).toBe(200);
      const list = res.body.data || res.body;
      const ids = list.map((p: any) => p._id);
      expect(ids).toContain(pApproved);
      expect(ids).toContain(pPending);
      expect(ids).toContain(pRejected);
    });

    it('[TC-P159] Deactivated / Suspended Entity access returns 403 Forbidden', async () => {
      const res = await request(app.getHttpServer())
        .get(`/products/entity/${SUSPENDED_SELLER_ENTITY_ID}`)
        .set('Authorization', `Bearer ${suspendedSellerToken}`);
      expect(res.status).toBe(403);
    });

    it('[TC-P160] Unauthenticated call returns 401', async () => {
      const res = await request(app.getHttpServer())
        .get(`/products/entity/${SELLER_A_ENTITY_ID}`);
      expect(res.status).toBe(401);
    });
  });

  // =========================================================================
  // SECTION 14: PATCH /products/:id (P163 - P186)
  // =========================================================================
  describe('Section 14: PATCH /products/:id', () => {
    it('[TC-P163] Update image and subImages returns 200 with persisted values', async () => {
      const { productId } = await seedApprovedProduct();
      const res = await request(app.getHttpServer())
        .patch(`/products/${productId}`)
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({
          image: 'https://example.com/updated-cover.jpg',
          subImages: ['https://example.com/gallery1.png', 'https://example.com/gallery2.png'],
        });
      expect(res.status).toBe(200);
      const prod = res.body.data || res.body;
      expect(prod.image).toBe('https://example.com/updated-cover.jpg');
      expect(prod.subImages).toEqual([
        'https://example.com/gallery1.png',
        'https://example.com/gallery2.png',
      ]);
    });

    it('[TC-P164] Update top-level price { price: 2000 } on single variant updates variant price', async () => {
      const { productId } = await seedApprovedProduct({ price: 100 });
      const res = await request(app.getHttpServer())
        .patch(`/products/${productId}`)
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({ price: 2000 });
      expect(res.status).toBe(200);
      const prod = res.body.data || res.body;
      expect(prod.variants[0].price).toBe(2000);
    });

    it('[TC-P166] Empty body {} is safe no-op returning 200', async () => {
      const { productId } = await seedApprovedProduct();
      const res = await request(app.getHttpServer())
        .patch(`/products/${productId}`)
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({});
      expect(res.status).toBe(200);
      const prod = res.body.data || res.body;
      expect(prod._id.toString()).toBe(productId);
    });

    it('[TC-P167] Empty string title returns 400', async () => {
      const { productId } = await seedApprovedProduct();
      const res = await request(app.getHttpServer())
        .patch(`/products/${productId}`)
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({ title: '' });
      expect(res.status).toBe(400);
    });

    it('[TC-P169] Decimal variant price returns 200', async () => {
      const { productId, sku } = await seedApprovedProduct();
      const res = await request(app.getHttpServer())
        .patch(`/products/${productId}`)
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({
          variants: [{ sku, price: 199.99 }],
        });
      expect(res.status).toBe(200);
      const prod = res.body.data || res.body;
      expect(prod.variants[0].price).toBe(199.99);
    });

    it('[TC-P170] Malformed categoryId returns 400', async () => {
      const { productId } = await seedApprovedProduct();
      const res = await request(app.getHttpServer())
        .patch(`/products/${productId}`)
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({ categoryId: 'not-a-valid-objectid' });
      expect(res.status).toBe(400);
    });

    it('[TC-P172] Invalid image URL returns 400', async () => {
      const { productId } = await seedApprovedProduct();
      const res = await request(app.getHttpServer())
        .patch(`/products/${productId}`)
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({ image: 'bad-image-string' });
      expect(res.status).toBe(400);
    });

    it('[TC-P173] Non-array images returns 400', async () => {
      const { productId } = await seedApprovedProduct();
      const res = await request(app.getHttpServer())
        .patch(`/products/${productId}`)
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({ subImages: 'string-instead-of-array' });
      expect(res.status).toBe(400);
    });

    it('[TC-P174] Invalid productType returns 400', async () => {
      const { productId } = await seedApprovedProduct();
      const res = await request(app.getHttpServer())
        .patch(`/products/${productId}`)
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({ productType: 'NON_EXISTENT_TYPE' });
      expect(res.status).toBe(400);
    });

    it('[TC-P182] Prevent ownership forgery (sellingEntityId cannot be altered)', async () => {
      const { productId } = await seedApprovedProduct({ sellingEntityId: SELLER_A_ENTITY_ID });
      const res = await request(app.getHttpServer())
        .patch(`/products/${productId}`)
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({ title: 'New Valid Title', sellingEntityId: SELLER_B_ENTITY_ID });
      expect(res.status).toBe(200);

      const saved = await connection.collection('products').findOne({ _id: new Types.ObjectId(productId) });
      expect(saved.sellingEntityId.toString()).toBe(SELLER_A_ENTITY_ID);
    });

    it('[TC-P184] Update Rejected product resubmits to PENDING_APPROVAL and clears rejectionReason', async () => {
      const { productId } = await seedApprovedProduct({
        approvalStatus: ProductApprovalStatusEnum.REJECTED,
      });
      await connection.collection('products').updateOne(
        { _id: new Types.ObjectId(productId) },
        { $set: { rejectionReason: 'Old rejection reason' } },
      );

      const res = await request(app.getHttpServer())
        .patch(`/products/${productId}`)
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({ title: 'Fixed Rejected Title' });
      expect(res.status).toBe(200);
      const prod = res.body.data || res.body;
      expect(prod.approvalStatus).toBe(ProductApprovalStatusEnum.PENDING_APPROVAL);

      const saved = await connection.collection('products').findOne({ _id: new Types.ObjectId(productId) });
      expect(saved.rejectionReason).toBeNull();
    });

    it('[TC-P185] Update Pending product stays PENDING_APPROVAL', async () => {
      const { productId } = await seedApprovedProduct({
        approvalStatus: ProductApprovalStatusEnum.PENDING_APPROVAL,
      });
      const res = await request(app.getHttpServer())
        .patch(`/products/${productId}`)
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({ title: 'Updated Pending Title' });
      expect(res.status).toBe(200);
      const prod = res.body.data || res.body;
      expect(prod.approvalStatus).toBe(ProductApprovalStatusEnum.PENDING_APPROVAL);
    });

    it('[TC-P186] Payload containing approvalStatus returns 400', async () => {
      const { productId } = await seedApprovedProduct();
      const res = await request(app.getHttpServer())
        .patch(`/products/${productId}`)
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({ approvalStatus: ProductApprovalStatusEnum.APPROVED });
      expect(res.status).toBe(400);
    });
  });

  // =========================================================================
  // SECTION 15: DELETE /products/:id (TC-P200)
  // =========================================================================
  describe('Section 15: DELETE /products/:id', () => {
    it('[TC-P200] Deleted product disappears from Public Catalog', async () => {
      const { productId } = await seedApprovedProduct();

      // Check it is visible in public catalog first
      const pubResBefore = await request(app.getHttpServer()).get('/products/public');
      expect(pubResBefore.status).toBe(200);
      const beforeList = pubResBefore.body.data || pubResBefore.body;
      expect(beforeList.some((p: any) => p._id === productId)).toBe(true);

      // Delete product
      const delRes = await request(app.getHttpServer())
        .delete(`/products/${productId}`)
        .set('Authorization', `Bearer ${sellerAToken}`);
      expect(delRes.status).toBe(200);

      // Verify it is no longer visible in public catalog
      const pubResAfter = await request(app.getHttpServer()).get('/products/public');
      expect(pubResAfter.status).toBe(200);
      const afterList = pubResAfter.body.data || pubResAfter.body;
      expect(afterList.some((p: any) => p._id === productId)).toBe(false);
    });
  });

  // =========================================================================
  // SECTION 16: GET /products/:id (Product Details) (P207 - P219)
  // =========================================================================
  describe('Section 16: GET /products/:id', () => {
    it('[TC-P207] Malformed ID returns 400', async () => {
      const res = await request(app.getHttpServer())
        .get('/products/invalid-objectid')
        .set('Authorization', `Bearer ${customerToken}`);
      expect(res.status).toBe(400);
    });

    it('[TC-P208] Non-existent ID returns 404', async () => {
      const fakeId = new Types.ObjectId().toString();
      const res = await request(app.getHttpServer())
        .get(`/products/${fakeId}`)
        .set('Authorization', `Bearer ${customerToken}`);
      expect(res.status).toBe(404);
    });

    it('[TC-P211] Draft / Pending product hidden from customer (404)', async () => {
      const { productId } = await seedApprovedProduct({
        approvalStatus: ProductApprovalStatusEnum.PENDING_APPROVAL,
      });
      const res = await request(app.getHttpServer())
        .get(`/products/${productId}`)
        .set('Authorization', `Bearer ${customerToken}`);
      expect(res.status).toBe(404);
    });

    it('[TC-P219] Deleted product returns 404', async () => {
      const { productId } = await seedApprovedProduct();
      await request(app.getHttpServer())
        .delete(`/products/${productId}`)
        .set('Authorization', `Bearer ${sellerAToken}`);

      const res = await request(app.getHttpServer())
        .get(`/products/${productId}`)
        .set('Authorization', `Bearer ${customerToken}`);
      expect(res.status).toBe(404);
    });
  });
});
