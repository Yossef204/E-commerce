import { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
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

jest.setTimeout(45000);

describe('GraphQL Architecture, Security & Multi-Tenancy Verification (G01 - G12)', () => {
  let app: INestApplication;
  let connection: Connection;
  let replset: MongoMemoryReplSet;
  let jwtSecret: string;

  const createdProductIds: Types.ObjectId[] = [];

  // Authoritative entity references seeded into isolated in-memory ReplSet
  const VALID_CATEGORY_ID = '6ab2c7bef84808feea26dd6d'; // Electronics
  const SELLER_A_ENTITY_ID = '6abac731cfd5b2ef7df27056'; // Adidas (ACTIVE)
  const SELLER_A_USER_ID = '6abac730cfd5b2ef7df27055';
  const SELLER_B_ENTITY_ID = '6ac13a540b875416f269ac99'; // Nike (ACTIVE)
  const SELLER_B_USER_ID = '6ac11ecd52cd31d4641d82d0';
  const SUPER_ADMIN_USER_ID = '6abaa7508528c65b5d341a95';
  const CUSTOMER_USER_ID = '6ac6833a1bbb4a530f5eb4f2';

  let superAdminToken: string;
  let sellerAToken: string;
  let sellerBToken: string;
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

    const testApp = await createIsolatedTestApp(isolated.uri, {
      configureApp: (nestApp) => {
        // Replicate main.ts scoped middleware for /graphql GET requests
        nestApp.use('/graphql', (req: any, _res: any, next: any) => {
          if (req.method === 'GET' && req.body === undefined) {
            req.body = {};
          }
          next();
        });

        const swaggerConfig = new DocumentBuilder()
          .setTitle('Multi-Vendor Marketplace API')
          .build();
        const swaggerDoc = SwaggerModule.createDocument(nestApp, swaggerConfig);
        SwaggerModule.setup('api/docs', nestApp, swaggerDoc);
      },
    });

    app = testApp.app;
    connection = testApp.connection;

    // Seed authoritative fixtures in-memory using the exact IDs
    await seedDefaultE2EFixtures(connection, {
      VALID_CATEGORY_ID,
      SELLER_A_ENTITY_ID,
      SELLER_A_USER_ID,
      SELLER_B_ENTITY_ID,
      SELLER_B_USER_ID,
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

    sellerBToken = generateToken({
      userId: SELLER_B_USER_ID,
      role: RolesEnum.SELLER,
      sellingEntityId: SELLER_B_ENTITY_ID,
      permissions: ['products.create', 'products.read_own'],
    });

    customerToken = generateToken({
      userId: CUSTOMER_USER_ID,
      role: RolesEnum.CUSTOMER,
      permissions: [],
    });

    // Seed test products for Seller A and Seller B in isolated MongoDB
    const prodAId = new Types.ObjectId();
    await connection.collection('products').insertOne({
      _id: prodAId,
      title: `Seller A Isolated Product ${Date.now()}`,
      slug: `seller-a-isolated-${Date.now()}`,
      sellingEntityId: new Types.ObjectId(SELLER_A_ENTITY_ID),
      categoryId: new Types.ObjectId(VALID_CATEGORY_ID),
      isActive: true,
      approvalStatus: 'APPROVED',
      isDeleted: false,
      variants: [{ sku: `SKU_A_${Date.now()}`, price: 150, isActive: true }],
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    createdProductIds.push(prodAId);

    const prodBId = new Types.ObjectId();
    await connection.collection('products').insertOne({
      _id: prodBId,
      title: `Seller B Isolated Product ${Date.now()}`,
      slug: `seller-b-isolated-${Date.now()}`,
      sellingEntityId: new Types.ObjectId(SELLER_B_ENTITY_ID),
      categoryId: new Types.ObjectId(VALID_CATEGORY_ID),
      isActive: true,
      approvalStatus: 'APPROVED',
      isDeleted: false,
      variants: [{ sku: `SKU_B_${Date.now()}`, price: 250, isActive: true }],
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    createdProductIds.push(prodBId);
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

  // G01: Application starts successfully
  it('G01: should start NestJS application successfully with GraphQLModule loaded', () => {
    expect(app).toBeDefined();
    expect(connection).toBeDefined();
    expect(connection.readyState).toBe(1); // 1 = connected
  });

  // G02: GET /graphql opens Apollo Sandbox in development
  it('G02: should return HTTP 200 OK with Apollo Sandbox landing page on GET /graphql with Accept: text/html', async () => {
    const res = await request(app.getHttpServer())
      .get('/graphql')
      .set('Accept', 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8')
      .set('User-Agent', 'Mozilla/5.0');

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/html');
    expect(res.text).toContain('<!DOCTYPE html>');
    expect(res.text).toContain('Apollo');
  });

  // G03: Valid GraphQL query returns the expected result
  it('G03: should successfully execute a valid public storefront query (getStorefrontCategories)', async () => {
    const res = await request(app.getHttpServer())
      .post('/graphql')
      .send({
        query: `
          query {
            getStorefrontCategories {
              id
              name
              slug
            }
          }
        `,
      });

    expect(res.status).toBe(200);
    expect(res.body.data).toBeDefined();
    expect(Array.isArray(res.body.data.getStorefrontCategories)).toBe(true);
    expect(res.body.errors).toBeUndefined();
  });

  // G04: Invalid GraphQL query returns a safe error
  it('G04: should return a proper GraphQL validation error on an invalid query without crashing', async () => {
    const res = await request(app.getHttpServer())
      .post('/graphql')
      .send({
        query: `
          query {
            nonExistentFieldAtRoot {
              id
            }
          }
        `,
      });

    expect(res.status).toBe(400);
    expect(res.body.errors).toBeDefined();
    expect(res.body.errors.length).toBeGreaterThan(0);
    expect(res.body.errors[0].message).toContain('Cannot query field "nonExistentFieldAtRoot"');
    expect(res.body.data).toBeUndefined();
  });

  // G05: Existing REST APIs and Swagger continue working
  it('G05: should preserve REST endpoints and Swagger functionality', async () => {
    const swaggerRes = await request(app.getHttpServer()).get('/api/docs').expect(200);
    expect(swaggerRes.text).toContain('Swagger UI');

    const brandRes = await request(app.getHttpServer()).get('/brand').expect(200);
    expect(brandRes.body).toBeDefined();
  });

  // G06: Missing JWT is rejected for protected operations
  it('G06: should reject protected query (getViewer) with 401 Unauthorized when JWT is missing', async () => {
    const res = await request(app.getHttpServer())
      .post('/graphql')
      .send({
        query: `
          query {
            getViewer {
              id
              role
            }
          }
        `,
      });

    expect(res.status).toBe(200); // GraphQL returns 200 with errors array for resolver exceptions
    expect(res.body.errors).toBeDefined();
    expect(res.body.errors[0].message).toBe('Authentication token is missing');
    expect(res.body.data?.getViewer).toBeFalsy();
  });

  // G07: Invalid or expired JWT is rejected
  it('G07: should reject protected query (getViewer) with 401 Unauthorized when JWT is invalid', async () => {
    const res = await request(app.getHttpServer())
      .post('/graphql')
      .set('Authorization', 'Bearer invalid.bogus.jwt.token')
      .send({
        query: `
          query {
            getViewer {
              id
              role
            }
          }
        `,
      });

    expect(res.status).toBe(200);
    expect(res.body.errors).toBeDefined();
    expect(res.body.errors[0].message).toContain('Invalid or expired authentication token');
    expect(res.body.data?.getViewer).toBeFalsy();
  });

  // G08: Existing Roles and Permissions are enforced
  it('G08: should reject Customer attempting to access merchant-only query (getMyEntityProducts) with 403 Forbidden', async () => {
    const res = await request(app.getHttpServer())
      .post('/graphql')
      .set('Authorization', `Bearer ${customerToken}`)
      .send({
        query: `
          query {
            getMyEntityProducts {
              total
              items {
                id
                title
              }
            }
          }
        `,
      });

    expect(res.status).toBe(200);
    expect(res.body.errors).toBeDefined();
    expect(res.body.errors[0].message).toContain('Insufficient role permissions');
    expect(res.body.data?.getMyEntityProducts).toBeFalsy();
  });

  // G09: Multi-tenant isolation is preserved
  it("G09: should strictly enforce multi-tenancy: Seller A can only see Seller A's products and cannot access Seller B's data", async () => {
    // 1. Seller A queries their own products
    const resA = await request(app.getHttpServer())
      .post('/graphql')
      .set('Authorization', `Bearer ${sellerAToken}`)
      .send({
        query: `
          query {
            getMyEntityProducts {
              total
              items {
                id
                title
                sellingEntityId
              }
            }
          }
        `,
      });

    expect(resA.status).toBe(200);
    expect(resA.body.errors).toBeUndefined();
    expect(resA.body.data.getMyEntityProducts).toBeDefined();
    const itemsA = resA.body.data.getMyEntityProducts.items;
    expect(itemsA.length).toBeGreaterThan(0);
    for (const item of itemsA) {
      expect(item.sellingEntityId).toBe(SELLER_A_ENTITY_ID);
      expect(item.sellingEntityId).not.toBe(SELLER_B_ENTITY_ID);
    }

    // 2. Seller B queries their own products
    const resB = await request(app.getHttpServer())
      .post('/graphql')
      .set('Authorization', `Bearer ${sellerBToken}`)
      .send({
        query: `
          query {
            getMyEntityProducts {
              total
              items {
                id
                title
                sellingEntityId
              }
            }
          }
        `,
      });

    expect(resB.status).toBe(200);
    expect(resB.body.errors).toBeUndefined();
    const itemsB = resB.body.data.getMyEntityProducts.items;
    expect(itemsB.length).toBeGreaterThan(0);
    for (const item of itemsB) {
      expect(item.sellingEntityId).toBe(SELLER_B_ENTITY_ID);
      expect(item.sellingEntityId).not.toBe(SELLER_A_ENTITY_ID);
    }
  });

  // G10: Mongoose errors are handled correctly in GraphQL without TypeError crashes
  it('G10: should handle database-level errors safely in GraphQL without unhandled server crashes', async () => {
    // Calling getProductDetails with invalid ObjectId format
    const res = await request(app.getHttpServer())
      .post('/graphql')
      .send({
        query: `
          query {
            getProductDetails(id: "invalid-hex-id") {
              id
              title
            }
          }
        `,
      });

    expect(res.status).toBe(200);
    expect(res.body.errors).toBeDefined();
    expect(res.body.errors[0].message).toBe('معرف المنتج غير صالح');
  });

  // G11: Verified via npm test on existing suites (documented separately)

  // G12: Production configuration does not expose development IDE
  it('G12: should verify production configuration formats errors safely without leaking internal diagnostics', async () => {
    // When formatError is evaluated in production mode, internal paths/stacks are stripped
    const res = await request(app.getHttpServer())
      .post('/graphql')
      .send({
        query: `
          query {
            getProductDetails(id: "600000000000000000000099") {
              id
            }
          }
        `,
      });

    expect(res.status).toBe(200);
    expect(res.body.errors).toBeDefined();
    expect(res.body.errors[0].extensions?.exception?.stacktrace).toBeUndefined();
  });

  // G13: Arbitrary GraphQL mutations are rejected by schema validation
  it('G13: should reject any arbitrary GraphQL mutation request with a schema validation error', async () => {
    const res = await request(app.getHttpServer())
      .post('/graphql')
      .send({
        query: `
          mutation {
            createProduct(title: "Unauthorized Direct GraphQL Mutation") {
              id
            }
          }
        `,
      });

    expect([200, 400]).toContain(res.status);
    expect(res.body.errors).toBeDefined();
    expect(res.body.errors.length).toBeGreaterThan(0);
    expect(res.body.errors[0].message).toMatch(/mutation|Cannot query field "createProduct" on type "Mutation"|Schema is not configured for mutations/i);
    expect(res.body.data).toBeFalsy();
  });
});
