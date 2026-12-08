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
import { ProductTypeEnum } from '../src/common/enums/product-type.enum';
import { Permission } from '../src/common/enums/permission.enum';
import { EntityOrderStatusEnum } from '../src/common/enums/entity-order-status.enum';
import { ReturnStatusEnum } from '../src/common/enums/return-status.enum';

jest.setTimeout(60000);

describe('Batch 2D: Product Lifecycle Safety & TC-P192 HTTP E2E Tests (Supertest + In-Memory ReplSet)', () => {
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

  let BRAND_A_ID: string;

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

    const brandIdObj = new Types.ObjectId();
    BRAND_A_ID = brandIdObj.toString();
    await connection.collection('brands').insertOne({
      _id: brandIdObj,
      name: 'Seller A Brand 2D',
      slug: `seller-a-brand-2d-${Date.now()}`,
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
        Permission.PRODUCT_READ,
      ],
    });

    customerToken = generateToken({
      userId: CUSTOMER_USER_ID,
      role: RolesEnum.CUSTOMER,
      permissions: [],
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

  // Helper to create test products
  const createTestProduct = async (skuPrefix: string, initialStock = 10) => {
    const uniqueSku = `${skuPrefix}-${Date.now()}-${Math.floor(Math.random() * 100000)}`;
    const res = await request(app.getHttpServer())
      .post('/products')
      .set('Authorization', `Bearer ${sellerAToken}`)
      .send({
        title: `Product ${skuPrefix}`,
        desc: `Description for ${skuPrefix}`,
        productType: ProductTypeEnum.VARIABLE,
        categoryId: VALID_CATEGORY_ID,
        brandId: BRAND_A_ID,
        variants: [
          {
            sku: uniqueSku,
            price: 150,
            attributes: { color: 'Blue', size: 'M' },
            initialStock,
          },
        ],
      });
    expect(res.status).toBe(201);
    const prod = res.body.data;
    const variant = prod.variants[0];
    return { prod, variant, sku: uniqueSku };
  };

  describe('TC-P192: Order & Return Historical Snapshot Integrity', () => {
    it('TC-P192: existing order retains original titleSnapshot, sku, unitPrice, quantity, totalPrice and subtotal after product updates', async () => {
      // 1. Create product with initial variant
      const { prod, variant, sku } = await createTestProduct('TC-P192-SNAP', 20);
      const prodId = prod._id;
      const variantId = variant._id;

      // 2. Seed MainOrder and EntityOrder referencing the product variant
      const mainOrderId = new Types.ObjectId();
      const entityOrderId = new Types.ObjectId();

      await connection.collection('mainorders').insertOne({
        _id: mainOrderId,
        customerId: new Types.ObjectId(CUSTOMER_USER_ID),
        totalAmount: 300,
        status: 'CONFIRMED',
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      await connection.collection('entityorders').insertOne({
        _id: entityOrderId,
        mainOrderId,
        sellingEntityId: new Types.ObjectId(SELLER_A_ENTITY_ID),
        items: [
          {
            variantId: variantId.toString(),
            sku,
            titleSnapshot: prod.title,
            quantity: 2,
            unitPrice: 150,
            totalPrice: 300,
          },
        ],
        subtotal: 300,
        discountAmount: 0,
        status: EntityOrderStatusEnum.CONFIRMED,
        statusHistory: [
          { status: EntityOrderStatusEnum.CONFIRMED, updatedAt: new Date() },
        ],
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      // 3. Update the product title and variant price via HTTP PATCH
      const patchRes = await request(app.getHttpServer())
        .patch(`/products/${prodId}`)
        .set('Authorization', `Bearer ${sellerAToken}`)
        .send({
          title: 'Completely Mutated Product Name 2026',
          desc: 'Updated description after purchase',
          variants: [
            {
              _id: variantId.toString(),
              sku,
              price: 399,
              attributes: { color: 'Gold', size: 'XL' },
            },
          ],
        });

      expect(patchRes.status).toBe(200);
      expect(patchRes.body.data.title).toBe('Completely Mutated Product Name 2026');
      expect(patchRes.body.data.variants[0].price).toBe(399);

      // 4. Verify existing order retains original historical snapshots in MongoDB
      const savedOrder = await connection
        .collection('entityorders')
        .findOne({ _id: entityOrderId });

      expect(savedOrder).toBeDefined();
      expect(savedOrder!.items[0].titleSnapshot).toBe(prod.title);
      expect(savedOrder!.items[0].titleSnapshot).not.toBe('Completely Mutated Product Name 2026');
      expect(savedOrder!.items[0].sku).toBe(sku);
      expect(savedOrder!.items[0].unitPrice).toBe(150);
      expect(savedOrder!.items[0].unitPrice).not.toBe(399);
      expect(savedOrder!.items[0].quantity).toBe(2);
      expect(savedOrder!.items[0].totalPrice).toBe(300);
      expect(savedOrder!.subtotal).toBe(300);

      // 5. Verify Return Processing retains historical reference and calculations
      const returnRequestId = new Types.ObjectId();
      await connection.collection('returnrequests').insertOne({
        _id: returnRequestId,
        orderId: mainOrderId,
        entityOrderId,
        customerId: new Types.ObjectId(CUSTOMER_USER_ID),
        sellingEntityId: new Types.ObjectId(SELLER_A_ENTITY_ID),
        status: ReturnStatusEnum.REQUESTED,
        items: [
          {
            productId: new Types.ObjectId(prodId),
            sku,
            quantity: 1,
            price: 150, // Historical purchase unitPrice
            reason: 'Item defective',
          },
        ],
        refundAmount: 150,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const savedReturn = await connection
        .collection('returnrequests')
        .findOne({ _id: returnRequestId });

      expect(savedReturn).toBeDefined();
      expect(savedReturn!.items[0].sku).toBe(sku);
      expect(savedReturn!.items[0].price).toBe(150);
      expect(savedReturn!.refundAmount).toBe(150);
      expect(savedReturn!.items[0].productId.toString()).toBe(prodId.toString());
    });
  });

  describe('Product Deletion Safety: Active Order Prevention (409 Conflict)', () => {
    it.each([
      EntityOrderStatusEnum.PENDING_COD_VERIFICATION,
      EntityOrderStatusEnum.PENDING,
      EntityOrderStatusEnum.CONFIRMED,
      EntityOrderStatusEnum.PROCESSING,
      EntityOrderStatusEnum.SHIPPED,
    ])(
      'rejects deletion with 409 Conflict when unfulfilled active order is in state %s',
      async (activeStatus) => {
        const { prod, sku } = await createTestProduct(`TC-DEL-ACT-${activeStatus.slice(0, 4)}`, 10);
        const prodId = prod._id;

        // Seed an active order referencing this SKU
        const orderId = new Types.ObjectId();
        await connection.collection('entityorders').insertOne({
          _id: orderId,
          mainOrderId: new Types.ObjectId(),
          sellingEntityId: new Types.ObjectId(SELLER_A_ENTITY_ID),
          items: [
            {
              variantId: prod.variants[0]._id.toString(),
              sku,
              titleSnapshot: prod.title,
              quantity: 1,
              unitPrice: 150,
              totalPrice: 150,
            },
          ],
          subtotal: 150,
          status: activeStatus,
          createdAt: new Date(),
          updatedAt: new Date(),
        });

        // Attempt deletion via HTTP DELETE
        const delRes = await request(app.getHttpServer())
          .delete(`/products/${prodId}`)
          .set('Authorization', `Bearer ${sellerAToken}`);

        expect(delRes.status).toBe(409);
        expect(delRes.body.message).toMatch(/active.*unfulfilled orders/i);

        // Verify product still exists in MongoDB
        const checkProd = await connection
          .collection('products')
          .findOne({ _id: new Types.ObjectId(prodId) });
        expect(checkProd).not.toBeNull();
      },
    );
  });

  describe('Product Deletion Safety: In-Progress Return Requests Prevention (409 Conflict)', () => {
    it.each([
      ReturnStatusEnum.REQUESTED,
      ReturnStatusEnum.APPROVED,
      ReturnStatusEnum.APPROVED_PENDING_SHIPMENT,
      ReturnStatusEnum.ITEM_RECEIVED,
      ReturnStatusEnum.INSPECTED,
    ])(
      'rejects deletion with 409 Conflict when in-progress return request is in state %s',
      async (returnStatus) => {
        const { prod, sku } = await createTestProduct(`TC-DEL-RET-${returnStatus.slice(0, 4)}`, 10);
        const prodId = prod._id;

        // Seed an in-progress return request referencing this SKU and productId
        const returnId = new Types.ObjectId();
        await connection.collection('returnrequests').insertOne({
          _id: returnId,
          orderId: new Types.ObjectId(),
          entityOrderId: new Types.ObjectId(),
          customerId: new Types.ObjectId(CUSTOMER_USER_ID),
          sellingEntityId: new Types.ObjectId(SELLER_A_ENTITY_ID),
          status: returnStatus,
          items: [
            {
              productId: new Types.ObjectId(prodId),
              sku,
              quantity: 1,
              price: 150,
              reason: 'Return testing',
            },
          ],
          refundAmount: 150,
          createdAt: new Date(),
          updatedAt: new Date(),
        });

        // Attempt deletion via HTTP DELETE
        const delRes = await request(app.getHttpServer())
          .delete(`/products/${prodId}`)
          .set('Authorization', `Bearer ${sellerAToken}`);

        expect(delRes.status).toBe(409);
        expect(delRes.body.message).toMatch(/in-progress return requests/i);

        // Verify product still exists in MongoDB
        const checkProd = await connection
          .collection('products')
          .findOne({ _id: new Types.ObjectId(prodId) });
        expect(checkProd).not.toBeNull();
      },
    );
  });

  describe('Product Deletion Safety: Active Checkout Reservations Prevention (409 Conflict)', () => {
    it('rejects deletion with 409 Conflict when inventory has active checkout reservations (reservedStock > 0)', async () => {
      const { prod, sku } = await createTestProduct('TC-DEL-RES', 10);
      const prodId = prod._id;

      // Simulate concurrent checkout reserving 2 units directly on inventory
      await connection.collection('inventories').updateOne(
        { sku },
        { $set: { reservedStock: 2, availableStock: 8 } },
      );

      // Attempt deletion via HTTP DELETE
      const delRes = await request(app.getHttpServer())
        .delete(`/products/${prodId}`)
        .set('Authorization', `Bearer ${sellerAToken}`);

      expect(delRes.status).toBe(409);
      expect(delRes.body.message).toMatch(/active order reservations/i);

      // Verify product still exists in MongoDB
      const checkProd = await connection
        .collection('products')
        .findOne({ _id: new Types.ObjectId(prodId) });
      expect(checkProd).not.toBeNull();
    });
  });

  describe('Product Deletion Safety: Historical Orders - Inventory Soft-Retirement (200 OK)', () => {
    it('successfully deletes product but soft-retires inventory when historical orders exist', async () => {
      const { prod, sku } = await createTestProduct('TC-DEL-HIST-ORD', 10);
      const prodId = prod._id;

      // Seed a historical fulfilled/delivered order
      const orderId = new Types.ObjectId();
      await connection.collection('entityorders').insertOne({
        _id: orderId,
        mainOrderId: new Types.ObjectId(),
        sellingEntityId: new Types.ObjectId(SELLER_A_ENTITY_ID),
        items: [
          {
            variantId: prod.variants[0]._id.toString(),
            sku,
            titleSnapshot: prod.title,
            quantity: 1,
            unitPrice: 150,
            totalPrice: 150,
          },
        ],
        subtotal: 150,
        status: EntityOrderStatusEnum.DELIVERED,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      // Call HTTP DELETE /products/:id
      const delRes = await request(app.getHttpServer())
        .delete(`/products/${prodId}`)
        .set('Authorization', `Bearer ${sellerAToken}`);

      expect(delRes.status).toBe(200);
      expect(delRes.body.success).toBe(true);

      // Verify Product document is removed from MongoDB
      const checkProd = await connection
        .collection('products')
        .findOne({ _id: new Types.ObjectId(prodId) });
      expect(checkProd).toBeNull();

      // Verify Inventory record is NOT deleted, but soft-retired (variantId: null, availableStock: 0)
      const invRecord = await connection
        .collection('inventories')
        .findOne({ sku });

      expect(invRecord).not.toBeNull();
      expect(invRecord!.variantId).toBeNull();
      expect(invRecord!.availableStock).toBe(0);
      expect(invRecord!.reservedStock).toBe(0);
      expect(invRecord!.productId.toString()).toBe(prodId.toString());
    });

    it('successfully deletes product but soft-retires inventory when historical closed returns exist', async () => {
      const { prod, sku } = await createTestProduct('TC-DEL-HIST-RET', 10);
      const prodId = prod._id;

      // Seed a historical completed return (REFUNDED)
      const returnId = new Types.ObjectId();
      await connection.collection('returnrequests').insertOne({
        _id: returnId,
        orderId: new Types.ObjectId(),
        entityOrderId: new Types.ObjectId(),
        customerId: new Types.ObjectId(CUSTOMER_USER_ID),
        sellingEntityId: new Types.ObjectId(SELLER_A_ENTITY_ID),
        status: ReturnStatusEnum.REFUNDED,
        items: [
          {
            productId: new Types.ObjectId(prodId),
            sku,
            quantity: 1,
            price: 150,
            reason: 'Past return completed',
          },
        ],
        refundAmount: 150,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      // Call HTTP DELETE /products/:id
      const delRes = await request(app.getHttpServer())
        .delete(`/products/${prodId}`)
        .set('Authorization', `Bearer ${sellerAToken}`);

      expect(delRes.status).toBe(200);

      // Verify Product is deleted
      const checkProd = await connection
        .collection('products')
        .findOne({ _id: new Types.ObjectId(prodId) });
      expect(checkProd).toBeNull();

      // Verify Inventory record is preserved and soft-retired
      const invRecord = await connection
        .collection('inventories')
        .findOne({ sku });

      expect(invRecord).not.toBeNull();
      expect(invRecord!.variantId).toBeNull();
      expect(invRecord!.availableStock).toBe(0);
    });
  });

  describe('Product Deletion Safety: Clean Draft Product - Complete Deletion (200 OK)', () => {
    it('permanently deletes both Product and Inventory records when no orders or returns ever existed', async () => {
      const { prod, sku } = await createTestProduct('TC-DEL-CLEAN', 10);
      const prodId = prod._id;

      // Call HTTP DELETE /products/:id
      const delRes = await request(app.getHttpServer())
        .delete(`/products/${prodId}`)
        .set('Authorization', `Bearer ${sellerAToken}`);

      expect(delRes.status).toBe(200);

      // Verify Product is deleted from MongoDB
      const checkProd = await connection
        .collection('products')
        .findOne({ _id: new Types.ObjectId(prodId) });
      expect(checkProd).toBeNull();

      // Verify Inventory record is also deleted (no historical orders to preserve)
      const invRecord = await connection
        .collection('inventories')
        .findOne({ sku });
      expect(invRecord).toBeNull();
    });
  });

  describe('Product Deletion Safety: Authorization & Validation', () => {
    it('rejects deletion when caller is another seller (403 Forbidden)', async () => {
      const { prod } = await createTestProduct('TC-DEL-FORBIDDEN', 10);
      const prodId = prod._id;

      const delRes = await request(app.getHttpServer())
        .delete(`/products/${prodId}`)
        .set('Authorization', `Bearer ${sellerBToken}`);

      expect(delRes.status).toBe(403);
    });

    it('rejects deletion when product ID format is invalid (400 Bad Request)', async () => {
      const delRes = await request(app.getHttpServer())
        .delete('/products/invalid-object-id')
        .set('Authorization', `Bearer ${sellerAToken}`);

      expect(delRes.status).toBe(400);
    });

    it('returns 404 Not Found when product does not exist', async () => {
      const nonExistentId = new Types.ObjectId().toString();
      const delRes = await request(app.getHttpServer())
        .delete(`/products/${nonExistentId}`)
        .set('Authorization', `Bearer ${sellerAToken}`);

      expect(delRes.status).toBe(404);
    });

    it('allows Super Admin to delete product even if not the owner seller', async () => {
      const { prod, sku } = await createTestProduct('TC-DEL-ADMIN', 10);
      const prodId = prod._id;

      const delRes = await request(app.getHttpServer())
        .delete(`/products/${prodId}`)
        .set('Authorization', `Bearer ${superAdminToken}`);

      expect(delRes.status).toBe(200);

      const checkProd = await connection
        .collection('products')
        .findOne({ _id: new Types.ObjectId(prodId) });
      expect(checkProd).toBeNull();
    });
  });

  describe('Product Deletion Safety: Concurrent Checkout Race Protection', () => {
    it('serializes safely between checkout reservation and product deletion without data corruption', async () => {
      const { prod, sku } = await createTestProduct('TC-DEL-RACE', 10);
      const prodId = prod._id;

      // Concurrent Operation 1: Simulated checkout reservation directly on inventory
      const checkoutReservation = async () => {
        const updateResult = await connection.collection('inventories').updateOne(
          { sku, availableStock: { $gte: 2 } },
          { $inc: { availableStock: -2, reservedStock: 2 } },
        );
        return updateResult.matchedCount > 0 && updateResult.modifiedCount > 0;
      };

      // Concurrent Operation 2: HTTP product deletion
      const productDeletion = async () => {
        return request(app.getHttpServer())
          .delete(`/products/${prodId}`)
          .set('Authorization', `Bearer ${sellerAToken}`);
      };

      const [resCheckout, resDeletion] = await Promise.all([
        checkoutReservation(),
        productDeletion(),
      ]);

      const finalInv = await connection.collection('inventories').findOne({ sku });
      const finalProd = await connection
        .collection('products')
        .findOne({ _id: new Types.ObjectId(prodId) });

      // CRITICAL NEGATIVE INVARIANT:
      // An inventory record can NEVER have variantId === null WHILE reservedStock > 0
      if (finalInv) {
        const corruptedState = finalInv.variantId === null && finalInv.reservedStock > 0;
        expect(corruptedState).toBe(false);
      }

      if (resDeletion.status === 200) {
        // Deletion won: product was deleted, inventory was deleted or soft-retired with reservedStock = 0
        expect(finalProd).toBeNull();
      } else {
        // Deletion was rejected: checkout held reservation, returned 409
        expect(resDeletion.status).toBe(409);
        expect(finalProd).not.toBeNull();
      }
    });
  });
});
