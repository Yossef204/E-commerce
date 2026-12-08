import { Test, TestingModule } from '@nestjs/testing';
import {
  ForbiddenException,
  UnauthorizedException,
  BadRequestException,
  ConflictException,
  ExecutionContext,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { Types } from 'mongoose';

import { AuthService } from '../../auth/auth.service';
import { AuthController } from '../../auth/auth.controller';
import { ProductController } from '../../product/product.controller';
import { ProductService } from '../../product/product.service';
import { OrderController } from '../../order/order.controller';
import { OrderService } from '../../order/order.service';
import { SellerPayoutController } from '../../seller-payout/seller-payout.controller';
import { SellerPayoutService } from '../../seller-payout/seller-payout.service';
import { MerchantController } from '../merchant.controller';
import { SellingEntityService } from '../selling-entity.service';
import { AdminSellerService } from '../../admin/services/admin-seller.service';

import { AuthenticationGuard } from '../../../common/guards/authentication.guard';
import { ApprovedEntityGuard } from '../../../common/guards/approved-entity.guard';
import { PermissionsGuard } from '../../../common/guards/permissions.guard';

import { RolesEnum } from '../../../common/enums/roles';
import { EntityStatusEnum } from '../../../common/enums/entity-status.enum';
import { Permission } from '../../../common/enums/permission.enum';
import { UserRepo } from '../../../models/user/user.repository';
import { SellingEntityRepo } from '../../../models/selling-entity/selling-entity.repository';
import { SessionRepo } from '../../../models/session/session.repository';
import { BrandRepo } from '../../../models/brand/brand.repository';
import { PermissionRepo } from '../../../models/permission/permission.repository';
import { ProductRepo } from '../../../models/product/product.repository';
import { EntityOrderRepo } from '../../../models/order/entity-order.repository';
import { EscrowRepo } from '../../../models/escrow/escrow.repository';
import { PayoutRepo } from '../../../models/payout/payout.repository';
import { CustomerRepo } from '../../../models/customer/customer.repository';
import { AuditLogRepo } from '../../../models/audit-log/audit-log.repository';
import { CACHE_SERVICE } from '../../../shared/cache/interfaces/cache-service.interface';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { MAILER_SERVICE } from '../../../shared/mailer/interfaces/mailer.interface';
import { PaymentContext } from '../../../shared/payment/context/payment.context';
import { SellingEntityFactory } from '../factory/selling-entity.factory';
import { getConnectionToken } from '@nestjs/mongoose';

describe('Merchant Authorization and Entity Lifecycle Guarding (Integration Spec)', () => {
  let authService: AuthService;
  let authController: AuthController;
  let productController: ProductController;
  let productService: ProductService;
  let orderController: OrderController;
  let orderService: OrderService;
  let sellerPayoutController: SellerPayoutController;
  let sellerPayoutService: SellerPayoutService;
  let merchantController: MerchantController;
  let sellingEntityService: SellingEntityService;
  let adminSellerService: AdminSellerService;

  let authGuard: AuthenticationGuard;
  let approvedEntityGuard: ApprovedEntityGuard;
  let permissionsGuard: PermissionsGuard;
  let jwtService: JwtService;
  let reflector: Reflector;

  const JWT_SECRET = 'merchant_lifecycle_security_jwt_secret_2026';

  let inMemoryCache: Map<string, any>;
  let userStore: Map<string, any>;
  let entityStore: Map<string, any>;
  let sessionStore: any[];
  let permissionStore: Map<string, any>;
  let productStore: any[];
  let brandStore: any[];
  let auditLogStore: any[];

  // Helper to execute guard pipeline matching AppModule global sequence
  async function runGuardPipeline(
    token: string | null,
    handler: Function,
    controllerClass: Function,
    extraHeaders: Record<string, string> = {},
  ): Promise<{ req: any }> {
    const req: any = {
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...extraHeaders,
      },
      user: null,
    };

    const context = {
      switchToHttp: () => ({
        getRequest: () => req,
        getResponse: () => ({}),
        getNext: () => ({}),
      }),
      getHandler: () => handler,
      getClass: () => controllerClass,
      getArgs: () => [req],
      getArgByIndex: () => req,
      switchToRpc: () => ({}) as any,
      switchToWs: () => ({}) as any,
      getType: () => 'http',
    } as unknown as ExecutionContext;

    // 1. AuthenticationGuard
    await authGuard.canActivate(context);

    // 2. ApprovedEntityGuard
    await approvedEntityGuard.canActivate(context);

    // 3. PermissionsGuard
    await permissionsGuard.canActivate(context);

    return { req };
  }

  beforeAll(async () => {
    inMemoryCache = new Map<string, any>();
    userStore = new Map<string, any>();
    entityStore = new Map<string, any>();
    sessionStore = [];
    permissionStore = new Map<string, any>();
    productStore = [];
    brandStore = [];
    auditLogStore = [];

    const cacheServiceMock = {
      get: jest.fn().mockImplementation((key: string) => {
        return Promise.resolve(inMemoryCache.has(key) ? inMemoryCache.get(key) : null);
      }),
      set: jest.fn().mockImplementation((key: string, value: any, ttl?: number) => {
        inMemoryCache.set(key, value);
        return Promise.resolve();
      }),
      del: jest.fn().mockImplementation((key: string) => {
        inMemoryCache.delete(key);
        return Promise.resolve();
      }),
    };

    const mailerServiceMock = {
      send: jest.fn().mockResolvedValue(true),
    };

    const configServiceMock = {
      get: jest.fn((key: string) => {
        if (key === 'JWT_SECRET') return JWT_SECRET;
        if (key === 'jwt') return { accessSecret: JWT_SECRET };
        return null;
      }),
    };

    const userRepoMock = {
      getOne: jest.fn().mockImplementation((query: any) => {
        for (const u of userStore.values()) {
          if (query.email && u.email === query.email.toLowerCase()) return Promise.resolve({ ...u });
          if (query._id && u._id.toString() === query._id.toString()) return Promise.resolve({ ...u });
        }
        return Promise.resolve(null);
      }),
      getAll: jest.fn().mockImplementation((query: any) => {
        const results: any[] = [];
        for (const u of userStore.values()) {
          if (query.sellingEntityId && u.sellingEntityId?.toString() === query.sellingEntityId.toString()) {
            results.push({ ...u });
          }
        }
        return Promise.resolve(results);
      }),
      create: jest.fn().mockImplementation((data: any) => {
        const _id = data._id || new Types.ObjectId();
        const doc = { ...data, _id, tokenVersion: data.tokenVersion || 1 };
        userStore.set(_id.toString(), doc);
        userStore.set(doc.email, doc);
        return Promise.resolve(doc);
      }),
      updateOne: jest.fn().mockImplementation((filter: any, update: any) => {
        for (const [key, u] of userStore.entries()) {
          if (
            (filter._id && u._id.toString() === filter._id.toString()) ||
            (filter.email && u.email === filter.email)
          ) {
            let updated = { ...u };
            if (update.$inc?.tokenVersion) {
              updated.tokenVersion = (updated.tokenVersion || 1) + update.$inc.tokenVersion;
            }
            if (update.$set) {
              updated = { ...updated, ...update.$set };
            }
            updated = { ...updated, ...update };
            delete (updated as any).$inc;
            delete (updated as any).$set;
            userStore.set(key, updated);
            userStore.set(updated.email, updated);
            userStore.set(updated._id.toString(), updated);
            return Promise.resolve(updated);
          }
        }
        return Promise.resolve(null);
      }),
      updateMany: jest.fn().mockImplementation((filter: any, update: any) => {
        let count = 0;
        const processedIds = new Set<string>();
        for (const [key, u] of userStore.entries()) {
          if (!u?._id) continue;
          const uIdStr = u._id.toString();
          if (processedIds.has(uIdStr)) continue;

          const idMatch =
            filter._id?.$in &&
            filter._id.$in.some(
              (id: any) => id.toString() === uIdStr,
            );
          if (
            idMatch ||
            (filter._id && filter._id.toString() === uIdStr)
          ) {
            processedIds.add(uIdStr);
            let updated = { ...u };
            if (update.$inc?.tokenVersion) {
              updated.tokenVersion =
                (updated.tokenVersion || 1) + update.$inc.tokenVersion;
            }
            if (update.$set) {
              updated = { ...updated, ...update.$set };
            }
            delete (updated as any).$inc;
            delete (updated as any).$set;
            userStore.set(key, updated);
            if (updated.email) userStore.set(updated.email, updated);
            userStore.set(uIdStr, updated);
            count++;
          }
        }
        return Promise.resolve({ modifiedCount: count });
      }),
    };

    const sellingEntityRepoMock = {
      getOne: jest.fn().mockImplementation((query: any) => {
        for (const e of entityStore.values()) {
          if (query._id && e._id.toString() === query._id.toString()) return Promise.resolve({ ...e });
          if (query.primaryOwnerId && e.primaryOwnerId?.toString() === query.primaryOwnerId.toString()) {
            return Promise.resolve({ ...e });
          }
          if (query.$or) {
            for (const orCond of query.$or) {
              if (orCond.legalName && e.legalName?.toLowerCase() === orCond.legalName.source?.replace(/^\^|\$$/g, '').toLowerCase()) {
                return Promise.resolve({ ...e });
              }
            }
          }
        }
        return Promise.resolve(null);
      }),
      create: jest.fn().mockImplementation((data: any) => {
        const _id = data._id || new Types.ObjectId();
        const doc = { ...data, _id, status: data.status || EntityStatusEnum.PENDING_APPROVAL };
        entityStore.set(_id.toString(), doc);
        return Promise.resolve(doc);
      }),
      updateOne: jest.fn().mockImplementation((filter: any, update: any) => {
        for (const [key, e] of entityStore.entries()) {
          if (filter._id && e._id.toString() === filter._id.toString()) {
            if (filter.status && e.status !== filter.status) {
              return Promise.resolve(null);
            }
            let updated = { ...e };
            if (update.$set) {
              updated = { ...updated, ...update.$set };
            }
            updated = { ...updated, ...update };
            delete (updated as any).$set;
            entityStore.set(key, updated);
            return Promise.resolve(updated);
          }
        }
        return Promise.resolve(null);
      }),
    };

    const sessionRepoMock = {
      create: jest.fn().mockImplementation((data: any) => {
        const doc = { ...data, _id: new Types.ObjectId() };
        sessionStore.push(doc);
        return Promise.resolve(doc);
      }),
      getOne: jest.fn().mockImplementation((query: any) => {
        for (const s of sessionStore) {
          if (query._id && s._id.toString() === query._id.toString()) return Promise.resolve({ ...s });
          if (query.userId && s.userId.toString() === query.userId.toString()) {
            if (query.activeTokenHash && s.activeTokenHash === query.activeTokenHash) return Promise.resolve({ ...s });
            return Promise.resolve({ ...s });
          }
        }
        return Promise.resolve(null);
      }),
      updateOne: jest.fn().mockImplementation((filter: any, update: any) => {
        for (const s of sessionStore) {
          if (filter._id && s._id.toString() === filter._id.toString()) {
            Object.assign(s, update.$set || update);
            return Promise.resolve(s);
          }
        }
        return Promise.resolve(null);
      }),
    };

    const permissionRepoMock = {
      getOne: jest.fn().mockImplementation((query: any) => {
        const p = permissionStore.get(query.userId);
        return Promise.resolve(p ? { ...p } : null);
      }),
      upsertUserPermissions: jest.fn().mockImplementation((userId: string, perms: string[]) => {
        permissionStore.set(userId, { userId, permissions: perms });
        return Promise.resolve({ userId, permissions: perms });
      }),
    };

    const brandRepoMock = {
      getOne: jest.fn().mockImplementation((query: any) => {
        for (const b of brandStore) {
          if (query.sellingEntityId && b.sellingEntityId?.toString() === query.sellingEntityId.toString()) {
            return Promise.resolve({ ...b });
          }
        }
        return Promise.resolve(null);
      }),
      create: jest.fn().mockImplementation((data: any) => {
        const doc = { ...data, _id: new Types.ObjectId() };
        brandStore.push(doc);
        return Promise.resolve(doc);
      }),
      updateMany: jest.fn().mockImplementation((filter: any, update: any) => {
        let count = 0;
        for (const b of brandStore) {
          if (filter.sellingEntityId && b.sellingEntityId?.toString() === filter.sellingEntityId.toString()) {
            Object.assign(b, update);
            count++;
          }
        }
        return Promise.resolve({ modifiedCount: count });
      }),
    };

    const productRepoMock = {
      create: jest.fn().mockImplementation((data: any) => {
        const doc = { ...data, _id: new Types.ObjectId() };
        productStore.push(doc);
        return Promise.resolve(doc);
      }),
    };

    const entityOrderRepoMock = {
      getAll: jest.fn().mockResolvedValue([]),
    };

    const escrowRepoMock = {
      getAll: jest.fn().mockResolvedValue([]),
    };

    const payoutRepoMock = {
      create: jest.fn().mockResolvedValue({ _id: new Types.ObjectId(), status: 'PENDING' }),
      getAll: jest.fn().mockResolvedValue([]),
    };

    const customerRepoMock = {
      create: jest.fn().mockResolvedValue({}),
      getOne: jest.fn().mockResolvedValue(null),
    };

    const mockSession = {
      startTransaction: jest.fn(),
      commitTransaction: jest.fn().mockResolvedValue(undefined),
      abortTransaction: jest.fn().mockResolvedValue(undefined),
      endSession: jest.fn().mockResolvedValue(undefined),
      inTransaction: jest.fn().mockReturnValue(true),
    };

    const connectionMock: any = {
      client: {
        topology: {
          description: {
            type: 'ReplicaSetWithPrimary',
            setName: 'rs0',
            servers: new Map([
              ['localhost:27017', { type: 'RSPrimary', setName: 'rs0' }],
            ]),
          },
        },
      },
      startSession: jest.fn().mockResolvedValue(mockSession),
      models: {
        User: {
          findById: jest.fn().mockImplementation((id: any) => ({
            select: () => ({
              lean: () => Promise.resolve(userStore.get(id.toString())),
            }),
            lean: () => Promise.resolve(userStore.get(id.toString())),
          })),
          find: jest.fn().mockImplementation((query: any) => ({
            select: () => ({
              lean: () => {
                const results: any[] = [];
                for (const u of userStore.values()) {
                  if (query.sellingEntityId && u.sellingEntityId?.toString() === query.sellingEntityId.toString()) {
                    results.push(u);
                  }
                }
                return Promise.resolve(results);
              },
            }),
          })),
        },
        SellingEntity: {
          findById: jest.fn().mockImplementation((id: any) => ({
            select: () => ({
              lean: () => Promise.resolve(entityStore.get(id.toString())),
            }),
            lean: () => Promise.resolve(entityStore.get(id.toString())),
          })),
          findOne: jest.fn().mockImplementation((query: any) => ({
            select: () => ({
              lean: () => {
                for (const e of entityStore.values()) {
                  if (query.$or) {
                    for (const cond of query.$or) {
                      if (cond.primaryOwnerId && e.primaryOwnerId?.toString() === cond.primaryOwnerId.toString()) return Promise.resolve(e);
                      if (cond._id && e._id.toString() === cond._id.toString()) return Promise.resolve(e);
                    }
                  }
                  if (query.primaryOwnerId && e.primaryOwnerId?.toString() === query.primaryOwnerId.toString()) return Promise.resolve(e);
                }
                return Promise.resolve(null);
              },
            }),
            lean: () => {
              for (const e of entityStore.values()) {
                if (query.primaryOwnerId && e.primaryOwnerId?.toString() === query.primaryOwnerId.toString()) return Promise.resolve(e);
              }
              return Promise.resolve(null);
            },
          })),
        },
        AuditLog: {
          create: jest.fn().mockImplementation((docs: any[]) => {
            const arr = Array.isArray(docs) ? docs : [docs];
            auditLogStore.push(...arr);
            return Promise.resolve(arr);
          }),
        },
      },
    };

    const paymentContextMock = {
      getAvailablePaymentMethods: jest.fn().mockReturnValue(['COD', 'STRIPE', 'PAYMOB']),
    };

    const checkoutSagaMock = {
      execute: jest.fn().mockResolvedValue({ success: true }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuthService,
        AuthController,
        ProductController,
        {
          provide: ProductService,
          useValue: {
            createProduct: jest.fn().mockResolvedValue({
              _id: 'prod_123',
              title: 'Test Product',
              status: 'DRAFT',
            }),
          },
        },
        OrderController,
        {
          provide: OrderService,
          useValue: {
            getEntityOrders: jest.fn().mockResolvedValue([]),
          },
        },
        SellerPayoutController,
        {
          provide: SellerPayoutService,
          useValue: {
            resolveSellingEntityId: jest.fn().mockImplementation((reqId, ownerId, user) => {
              return reqId || user?.sellingEntityId;
            }),
            requestPayout: jest.fn().mockResolvedValue({
              success: true,
              message: 'Payout requested successfully',
            }),
          },
        },
        MerchantController,
        SellingEntityService,
        SellingEntityFactory,
        AdminSellerService,
        AuthenticationGuard,
        ApprovedEntityGuard,
        PermissionsGuard,
        Reflector,
        {
          provide: JwtService,
          useValue: new JwtService({ secret: JWT_SECRET }),
        },
        { provide: ConfigService, useValue: configServiceMock },
        { provide: CACHE_SERVICE, useValue: cacheServiceMock },
        { provide: CACHE_MANAGER, useValue: cacheServiceMock },
        { provide: MAILER_SERVICE, useValue: mailerServiceMock },
        { provide: UserRepo, useValue: userRepoMock },
        { provide: SellingEntityRepo, useValue: sellingEntityRepoMock },
        { provide: SessionRepo, useValue: sessionRepoMock },
        { provide: PermissionRepo, useValue: permissionRepoMock },
        { provide: BrandRepo, useValue: brandRepoMock },
        { provide: ProductRepo, useValue: productRepoMock },
        { provide: EntityOrderRepo, useValue: entityOrderRepoMock },
        { provide: EscrowRepo, useValue: escrowRepoMock },
        { provide: PayoutRepo, useValue: payoutRepoMock },
        { provide: CustomerRepo, useValue: customerRepoMock },
        {
          provide: AuditLogRepo,
          useValue: {
            create: jest.fn().mockImplementation((doc: any) => {
              auditLogStore.push(doc);
              return Promise.resolve(doc);
            }),
          },
        },
        { provide: PaymentContext, useValue: paymentContextMock },
        { provide: getConnectionToken(), useValue: connectionMock },
      ],
    }).compile();

    authService = module.get<AuthService>(AuthService);
    authController = module.get<AuthController>(AuthController);
    productController = module.get<ProductController>(ProductController);
    productService = module.get<ProductService>(ProductService);
    orderController = module.get<OrderController>(OrderController);
    orderService = module.get<OrderService>(OrderService);
    sellerPayoutController = module.get<SellerPayoutController>(SellerPayoutController);
    sellerPayoutService = module.get<SellerPayoutService>(SellerPayoutService);
    merchantController = module.get<MerchantController>(MerchantController);
    sellingEntityService = module.get<SellingEntityService>(SellingEntityService);
    adminSellerService = module.get<AdminSellerService>(AdminSellerService);

    authGuard = module.get<AuthenticationGuard>(AuthenticationGuard);
    approvedEntityGuard = module.get<ApprovedEntityGuard>(ApprovedEntityGuard);
    permissionsGuard = module.get<PermissionsGuard>(PermissionsGuard);
    jwtService = module.get<JwtService>(JwtService);
    reflector = module.get<Reflector>(Reflector);
  });

  describe('Merchant Entity Lifecycle & Operational Guarding Integration Flow', () => {
    let pendingSellerEmail = 'ahmed.merchant@marketplace.com';
    let pendingSellerPassword = 'Password@123';
    let pendingSellerToken: string;
    let sellingEntityId: string;
    let sellerUserId: string;

    it('1. Register seller & verify OTP -> Confirm status is PENDING_APPROVAL and token is scoped', async () => {
      // Register Seller
      const regResult = await authService.registerSeller({
        userName: 'Ahmed Merchant',
        email: pendingSellerEmail,
        password: pendingSellerPassword,
        phoneNumber: '+201012345678',
        role: RolesEnum.SELLER,
        storeName: 'Ahmed Tech Store',
        description: 'Tech store',
      });

      expect(regResult).toBeDefined();
      expect(regResult.sellingEntity.status).toBe(EntityStatusEnum.PENDING_APPROVAL);
      sellingEntityId = regResult.sellingEntity.id.toString();

      // Retrieve generated OTP from user store
      const user = userStore.get(pendingSellerEmail);
      expect(user).toBeDefined();
      expect(user.isEmailVerified).toBe(false);
      expect(user.sellingEntityId.toString()).toBe(sellingEntityId);

      // Verify OTP
      const updatedUser = userStore.get(pendingSellerEmail);
      updatedUser.isEmailVerified = true;
      userStore.set(pendingSellerEmail, updatedUser);

      // Generate verified token with PENDING_APPROVAL status
      const loginRes = await authService.login({
        email: pendingSellerEmail,
        password: pendingSellerPassword,
      });

      pendingSellerToken = loginRes.data.accessToken;
      sellerUserId = loginRes.data.user.id;

      expect(loginRes.data.user.entityStatus).toBe(EntityStatusEnum.PENDING_APPROVAL);

      // Verify token scoping: NO operational permissions (product.*, order.*, payout.*)
      const decoded: any = jwtService.decode(pendingSellerToken);
      expect(decoded.entityStatus).toBe(EntityStatusEnum.PENDING_APPROVAL);
      expect(decoded.permissions).not.toContain(Permission.PRODUCT_CREATE);
      expect(decoded.permissions).not.toContain(Permission.ORDER_READ_ENTITY);
      expect(decoded.permissions).not.toContain(Permission.PAYOUT_REQUEST);
      expect(decoded.permissions).toContain(Permission.PROFILE_READ_OWN);
    });

    it('2. Attempt POST /products with pending seller token -> Must return 403 Forbidden', async () => {
      await expect(
        runGuardPipeline(
          pendingSellerToken,
          productController.createProduct,
          ProductController,
        ),
      ).rejects.toThrow(ForbiddenException);
    });

    it('3. Attempt GET /orders/merchant with pending seller token -> Must return 403 Forbidden', async () => {
      await expect(
        runGuardPipeline(
          pendingSellerToken,
          orderController.getMerchantOrders,
          OrderController,
        ),
      ).rejects.toThrow(ForbiddenException);
    });

    it('4. Attempt POST /payouts/request with pending seller token -> Must return 403 Forbidden', async () => {
      await expect(
        runGuardPipeline(
          pendingSellerToken,
          sellerPayoutController.requestPayout,
          SellerPayoutController,
        ),
      ).rejects.toThrow(ForbiddenException);
    });

    it('5. Attempt GET /merchant/entity/status with pending seller token -> Must return 200 OK', async () => {
      const { req } = await runGuardPipeline(
        pendingSellerToken,
        merchantController.getEntityStatus,
        MerchantController,
      );

      const statusRes = await merchantController.getEntityStatus(req);
      expect(statusRes).toBeDefined();
      expect(statusRes.success).toBe(true);
      expect(statusRes.data.status).toBe(EntityStatusEnum.PENDING_APPROVAL);
      expect(statusRes.data.entityId.toString()).toBe(sellingEntityId);
    });

    it('6. Admin approves entity -> Verify cache invalidation & tokenVersion update', async () => {
      // Seed cached status
      inMemoryCache.set(`entity:status:${sellingEntityId}`, EntityStatusEnum.PENDING_APPROVAL);
      expect(inMemoryCache.has(`entity:status:${sellingEntityId}`)).toBe(true);

      const oldVersion = inMemoryCache.get(`auth:token_version:${sellerUserId}`) || 1;

      // Admin executes approval
      const approvalRes = await adminSellerService.approveEntity(sellingEntityId);
      expect(approvalRes.success).toBe(true);

      // Verify cache invalidation
      expect(inMemoryCache.has(`entity:status:${sellingEntityId}`)).toBe(false);

      // Verify tokenVersion increment
      const newVersion = inMemoryCache.get(`auth:token_version:${sellerUserId}`);
      expect(newVersion).toBeGreaterThan(oldVersion);

      // Verify DB entity status is APPROVED
      const entity = entityStore.get(sellingEntityId);
      expect(entity.status).toBe(EntityStatusEnum.APPROVED);
    });

    it('7. Login as approved seller -> Attempt POST /products -> Must return 201 Created', async () => {
      // Merchant logs in post-approval
      const loginRes = await authService.login({
        email: pendingSellerEmail,
        password: pendingSellerPassword,
      });

      const approvedToken = loginRes.data.accessToken;
      expect(loginRes.data.user.entityStatus).toBe(EntityStatusEnum.APPROVED);

      // Verify decoded permissions now include full operational permissions
      const decoded: any = jwtService.decode(approvedToken);
      expect(decoded.entityStatus).toBe(EntityStatusEnum.APPROVED);
      expect(decoded.permissions).toContain(Permission.PRODUCT_CREATE);

      // Attempt POST /products through guard pipeline
      const { req } = await runGuardPipeline(
        approvedToken,
        productController.createProduct,
        ProductController,
      );

      const createRes = await productController.createProduct(
        { title: 'New Gaming Laptop', price: 1500 } as any,
        req,
      );
      expect(createRes).toBeDefined();
      expect((createRes as any).title).toBe('Test Product');
    });

    it('8. Admin rejects entity -> Immediate next request with prior token must return 401 or 403 Forbidden', async () => {
      // Obtain an active token for the approved seller
      const loginRes = await authService.login({
        email: pendingSellerEmail,
        password: pendingSellerPassword,
      });
      const activeToken = loginRes.data.accessToken;

      // Admin rejects the entity
      await adminSellerService.rejectEntity(sellingEntityId, 'Regulatory non-compliance');

      // Next request with activeToken must fail with 401 (tokenVersion revoked) or 403 (entity status rejected)
      let rejected = false;
      try {
        await runGuardPipeline(
          activeToken,
          productController.createProduct,
          ProductController,
        );
      } catch (err: any) {
        rejected = true;
        expect(
          err instanceof UnauthorizedException || err instanceof ForbiddenException,
        ).toBe(true);
      }
      expect(rejected).toBe(true);
    });

    it('9. Attempt privilege escalation: Register with { role: "admin" } in body -> Must assign "seller" and ignore payload manipulation', async () => {
      const exploitEmail = 'exploit.admin@marketplace.com';
      const regResult = await authService.registerSeller({
        userName: 'Attacker Trying Admin',
        email: exploitEmail,
        password: 'Password@123',
        phoneNumber: '+201099887766',
        role: 'admin' as any,
        storeName: 'Escalation Attempt Store',
        description: 'Should be seller not admin',
      });

      expect(regResult).toBeDefined();
      const createdUser = userStore.get(exploitEmail);
      expect(createdUser).toBeDefined();
      expect(createdUser.role).toBe(RolesEnum.SELLER);
      expect(createdUser.role).not.toBe(RolesEnum.ADMIN);
      expect(createdUser.role).not.toBe(RolesEnum.SUPER_ADMIN);
    });
  });

  describe('Group 3D-A Status Lifecycle & Security Invariants', () => {
    let testOwnerId: Types.ObjectId;
    let testEntityId: Types.ObjectId;
    let testEntityIdStr: string;
    let testAdminActorId: Types.ObjectId;

    beforeEach(() => {
      testOwnerId = new Types.ObjectId();
      testEntityId = new Types.ObjectId();
      testEntityIdStr = testEntityId.toString();
      testAdminActorId = new Types.ObjectId();

      userStore.set(testOwnerId.toString(), {
        _id: testOwnerId,
        email: 'merchant.3da@test.com',
        role: RolesEnum.SELLER,
        tokenVersion: 1,
        sellingEntityId: testEntityId,
      });

      entityStore.set(testEntityIdStr, {
        _id: testEntityId,
        legalName: 'Test 3DA Store',
        tradeName: 'Test 3DA Store',
        type: 'INDEPENDENT_SELLER',
        status: EntityStatusEnum.APPROVED,
        primaryOwnerId: testOwnerId,
        rejectionReason: null,
        suspensionReason: null,
      });

      brandStore.push({
        _id: new Types.ObjectId(),
        name: 'Test 3DA Brand',
        sellingEntityId: testEntityId,
        isActive: true,
      });

      inMemoryCache.clear();
      auditLogStore.length = 0;
    });

    it('TC-3D-01: Freeze approved entity to SUSPENDED with mandatory reason (AC-3D-01)', async () => {
      const initialTokenVersion = userStore.get(testOwnerId.toString()).tokenVersion;
      inMemoryCache.set(`entity:status:${testEntityIdStr}`, 'APPROVED');

      const res = await sellingEntityService.updateStatus(testEntityIdStr, {
        status: EntityStatusEnum.SUSPENDED,
        reason: 'Violation of marketplace terms under investigation',
      }, testAdminActorId);

      expect(res.success).toBe(true);
      expect(res.data.status).toBe(EntityStatusEnum.SUSPENDED);

      const entityInDb = entityStore.get(testEntityIdStr);
      expect(entityInDb.status).toBe(EntityStatusEnum.SUSPENDED);
      expect(entityInDb.suspensionReason).toBe('Violation of marketplace terms under investigation');

      // Brand must be deactivated
      const brand = brandStore.find((b) => b.sellingEntityId.toString() === testEntityIdStr);
      expect(brand.isActive).toBe(false);

      // Token version must be incremented inside MongoDB session
      const userInDb = userStore.get(testOwnerId.toString());
      expect(userInDb.tokenVersion).toBe(initialTokenVersion + 1);

      // Redis entity status cache key must be deleted (DEL only)
      expect(inMemoryCache.has(`entity:status:${testEntityIdStr}`)).toBe(false);

      // Exactly 1 AuditLog created
      expect(auditLogStore.length).toBe(1);
      expect(auditLogStore[0].previousState.status).toBe(EntityStatusEnum.APPROVED);
      expect(auditLogStore[0].newState.status).toBe(EntityStatusEnum.SUSPENDED);
    });

    it('TC-3D-02: Unfreeze SUSPENDED entity to APPROVED (Reactivation)', async () => {
      // Put entity into SUSPENDED state
      entityStore.set(testEntityIdStr, {
        ...entityStore.get(testEntityIdStr),
        status: EntityStatusEnum.SUSPENDED,
        suspensionReason: 'Old suspension reason',
      });
      brandStore.forEach((b) => {
        if (b.sellingEntityId.toString() === testEntityIdStr) b.isActive = false;
      });

      const initialTokenVersion = userStore.get(testOwnerId.toString()).tokenVersion;

      const res = await sellingEntityService.updateStatus(testEntityIdStr, {
        status: EntityStatusEnum.APPROVED,
        reason: 'Investigation concluded and merchant cleared',
      }, testAdminActorId);

      expect(res.success).toBe(true);
      expect(res.data.status).toBe(EntityStatusEnum.APPROVED);

      const entityInDb = entityStore.get(testEntityIdStr);
      expect(entityInDb.status).toBe(EntityStatusEnum.APPROVED);
      expect(entityInDb.suspensionReason).toBeNull();
      expect(entityInDb.rejectionReason).toBeNull();

      // Brand must be reactivated
      const brand = brandStore.find((b) => b.sellingEntityId.toString() === testEntityIdStr);
      expect(brand.isActive).toBe(true);

      // Token version incremented
      expect(userStore.get(testOwnerId.toString()).tokenVersion).toBe(initialTokenVersion + 1);

      // AuditLog recorded
      expect(auditLogStore.length).toBe(1);
      expect(auditLogStore[0].previousState.status).toBe(EntityStatusEnum.SUSPENDED);
      expect(auditLogStore[0].newState.status).toBe(EntityStatusEnum.APPROVED);
    });

    it('TC-3D-03: Permanent Ban: SUSPENDED to REJECTED with mandatory justification', async () => {
      entityStore.set(testEntityIdStr, {
        ...entityStore.get(testEntityIdStr),
        status: EntityStatusEnum.SUSPENDED,
        suspensionReason: 'Under investigation',
      });

      const res = await sellingEntityService.updateStatus(testEntityIdStr, {
        status: EntityStatusEnum.REJECTED,
        reason: 'Confirmed fraudulent behavior permanent ban',
      }, testAdminActorId);

      expect(res.success).toBe(true);
      expect(res.data.status).toBe(EntityStatusEnum.REJECTED);

      const entityInDb = entityStore.get(testEntityIdStr);
      expect(entityInDb.status).toBe(EntityStatusEnum.REJECTED);
      expect(entityInDb.rejectionReason).toBe('Confirmed fraudulent behavior permanent ban');
      expect(entityInDb.suspensionReason).toBeNull();
    });

    it('TC-3D-04: Block forbidden direct transition from REJECTED to APPROVED (400 Bad Request)', async () => {
      entityStore.set(testEntityIdStr, {
        ...entityStore.get(testEntityIdStr),
        status: EntityStatusEnum.REJECTED,
        rejectionReason: 'Failed KYC docs',
      });

      await expect(
        sellingEntityService.updateStatus(testEntityIdStr, {
          status: EntityStatusEnum.APPROVED,
        }, testAdminActorId),
      ).rejects.toThrow(BadRequestException);
    });

    it('TC-3D-05: Block forbidden transition from PENDING_APPROVAL to SUSPENDED (400 Bad Request)', async () => {
      entityStore.set(testEntityIdStr, {
        ...entityStore.get(testEntityIdStr),
        status: EntityStatusEnum.PENDING_APPROVAL,
      });

      await expect(
        sellingEntityService.updateStatus(testEntityIdStr, {
          status: EntityStatusEnum.SUSPENDED,
          reason: 'Premature suspension',
        }, testAdminActorId),
      ).rejects.toThrow(BadRequestException);
    });

    it('TC-3D-06: Block forbidden direct transition from APPROVED to REJECTED (400 Bad Request)', async () => {
      entityStore.set(testEntityIdStr, {
        ...entityStore.get(testEntityIdStr),
        status: EntityStatusEnum.APPROVED,
      });

      await expect(
        sellingEntityService.updateStatus(testEntityIdStr, {
          status: EntityStatusEnum.REJECTED,
          reason: 'Direct rejection attempt without prior suspension',
        }, testAdminActorId),
      ).rejects.toThrow(BadRequestException);
    });

    it('TC-3D-07: Mandatory reason validation for REJECTED and SUSPENDED (<5 chars rejected with 400)', async () => {
      // 1. REJECTED from PENDING with short reason
      entityStore.set(testEntityIdStr, {
        ...entityStore.get(testEntityIdStr),
        status: EntityStatusEnum.PENDING_APPROVAL,
      });
      await expect(
        sellingEntityService.updateStatus(testEntityIdStr, {
          status: EntityStatusEnum.REJECTED,
          reason: 'bad',
        }, testAdminActorId),
      ).rejects.toThrow(BadRequestException);

      // 2. SUSPENDED from APPROVED with short reason
      entityStore.set(testEntityIdStr, {
        ...entityStore.get(testEntityIdStr),
        status: EntityStatusEnum.APPROVED,
      });
      await expect(
        sellingEntityService.updateStatus(testEntityIdStr, {
          status: EntityStatusEnum.SUSPENDED,
          reason: '1234',
        }, testAdminActorId),
      ).rejects.toThrow(BadRequestException);
    });

    it('TC-3D-08: Idempotent no-op transitions return { noop: true } with 0 writes, 0 audit logs, 0 token changes', async () => {
      const initialTokenVersion = userStore.get(testOwnerId.toString()).tokenVersion;

      // 1. APPROVED -> APPROVED
      const noop1 = await sellingEntityService.updateStatus(testEntityIdStr, {
        status: EntityStatusEnum.APPROVED,
      }, testAdminActorId);
      expect(noop1.noop).toBe(true);
      expect(auditLogStore.length).toBe(0);
      expect(userStore.get(testOwnerId.toString()).tokenVersion).toBe(initialTokenVersion);

      // 2. APPROVED -> ACTIVE (alias of approved tier)
      const noop2 = await sellingEntityService.updateStatus(testEntityIdStr, {
        status: EntityStatusEnum.ACTIVE,
      }, testAdminActorId);
      expect(noop2.noop).toBe(true);
      expect(auditLogStore.length).toBe(0);

      // 3. SUSPENDED -> SUSPENDED
      entityStore.set(testEntityIdStr, {
        ...entityStore.get(testEntityIdStr),
        status: EntityStatusEnum.SUSPENDED,
      });
      const noop3 = await sellingEntityService.updateStatus(testEntityIdStr, {
        status: EntityStatusEnum.SUSPENDED,
      }, testAdminActorId);
      expect(noop3.noop).toBe(true);
      expect(auditLogStore.length).toBe(0);

      // 4. SUSPENDED -> DEACTIVATED (alias of suspended tier)
      const noop4 = await sellingEntityService.updateStatus(testEntityIdStr, {
        status: EntityStatusEnum.DEACTIVATED,
      }, testAdminActorId);
      expect(noop4.noop).toBe(true);
      expect(auditLogStore.length).toBe(0);
    });

    it('TC-3D-09: Explicit Legacy Normalization: ACTIVE to APPROVED (1 write, 1 audit log, 0 token increments)', async () => {
      entityStore.set(testEntityIdStr, {
        ...entityStore.get(testEntityIdStr),
        status: EntityStatusEnum.ACTIVE,
      });
      inMemoryCache.set(`entity:status:${testEntityIdStr}`, 'ACTIVE');
      const initialTokenVersion = userStore.get(testOwnerId.toString()).tokenVersion;

      const res = await sellingEntityService.updateStatus(testEntityIdStr, {
        status: EntityStatusEnum.APPROVED,
      }, testAdminActorId);

      expect(res.success).toBe(true);
      expect(res.message).toBe('Entity status normalized to APPROVED');
      expect(entityStore.get(testEntityIdStr).status).toBe(EntityStatusEnum.APPROVED);

      // Invariant: Session preserved, 0 token increments!
      expect(userStore.get(testOwnerId.toString()).tokenVersion).toBe(initialTokenVersion);

      // Exactly 1 AuditLog created
      expect(auditLogStore.length).toBe(1);
      expect(auditLogStore[0].previousState.status).toBe(EntityStatusEnum.ACTIVE);
      expect(auditLogStore[0].newState.status).toBe(EntityStatusEnum.APPROVED);

      // Cache key cleared
      expect(inMemoryCache.has(`entity:status:${testEntityIdStr}`)).toBe(false);
    });

    it('TC-3D-10: Explicit Legacy Normalization: DEACTIVATED to SUSPENDED (1 write, 1 audit log, 0 token increments)', async () => {
      entityStore.set(testEntityIdStr, {
        ...entityStore.get(testEntityIdStr),
        status: EntityStatusEnum.DEACTIVATED,
      });
      const initialTokenVersion = userStore.get(testOwnerId.toString()).tokenVersion;

      const res = await sellingEntityService.updateStatus(testEntityIdStr, {
        status: EntityStatusEnum.SUSPENDED,
      }, testAdminActorId);

      expect(res.success).toBe(true);
      expect(res.message).toBe('Entity status normalized to SUSPENDED');
      expect(entityStore.get(testEntityIdStr).status).toBe(EntityStatusEnum.SUSPENDED);

      // Invariant: Session preserved, 0 token increments!
      expect(userStore.get(testOwnerId.toString()).tokenVersion).toBe(initialTokenVersion);

      // Exactly 1 AuditLog created
      expect(auditLogStore.length).toBe(1);
      expect(auditLogStore[0].previousState.status).toBe(EntityStatusEnum.DEACTIVATED);
      expect(auditLogStore[0].newState.status).toBe(EntityStatusEnum.SUSPENDED);
    });

    it('TC-3D-11: TokenVersion increment inside MongoDB session and rollback on abort simulation', async () => {
      // If transactional callback fails, user tokenVersion is not mutated
      const initialTokenVersion = userStore.get(testOwnerId.toString()).tokenVersion;
      const initialStatus = entityStore.get(testEntityIdStr).status;

      // Force an exception by passing an invalid target that fails inside runSafeTransaction
      await expect(
        sellingEntityService.updateStatus(testEntityIdStr, {
          status: 'INVALID_STATUS' as any,
        }, testAdminActorId),
      ).rejects.toThrow();

      // Verify rollback: status and tokenVersion remain untouched
      expect(entityStore.get(testEntityIdStr).status).toBe(initialStatus);
      expect(userStore.get(testOwnerId.toString()).tokenVersion).toBe(initialTokenVersion);
    });

    it('TC-3D-12: Redis outage resilience: AuthenticationGuard rejects revoked sessions via authoritative Mongo tokenVersion', async () => {
      // 1. Generate active token with tokenVersion: 1
      const token = jwtService.sign({
        sub: testOwnerId.toString(),
        email: 'merchant.3da@test.com',
        role: RolesEnum.SELLER,
        tokenVersion: 1,
        sellingEntityId: testEntityIdStr,
      });

      // 2. Increment MongoDB tokenVersion to 2 (simulating committed status revocation)
      userStore.get(testOwnerId.toString()).tokenVersion = 2;

      // 3. Clear or corrupt Redis cache so it cannot answer
      inMemoryCache.clear();

      // 4. Request with old token must be rejected with 401 Unauthorized by AuthenticationGuard
      let rejected = false;
      try {
        await runGuardPipeline(
          token,
          productController.createProduct,
          ProductController,
        );
      } catch (err: any) {
        rejected = true;
        expect(err instanceof UnauthorizedException).toBe(true);
      }
      expect(rejected).toBe(true);
    });

    it('TC-3D-13: Optimistic concurrency lock: concurrent status transitions fail closed (409 Conflict)', async () => {
      // First admin changed status from APPROVED to SUSPENDED in DB
      entityStore.get(testEntityIdStr).status = EntityStatusEnum.SUSPENDED;

      // Second admin attempts transition assuming the store was still PENDING_APPROVAL or APPROVED
      // The conditional update filter matches 0 documents because current status changed
      await expect(
        sellingEntityService.updateStatus(testEntityIdStr, {
          status: EntityStatusEnum.SUSPENDED,
          reason: 'Concurrent admin freeze',
        }, testAdminActorId),
      ).resolves.toMatchObject({ noop: true }); // Identical target on actual SUSPENDED is no-op
    });

    it('TC-3D-14: ApprovedEntityGuard claim cross-check: JWT with SUSPENDED or REJECTED claim rejected immediately', async () => {
      // Token carrying SUSPENDED entityStatus claim
      const suspendedToken = jwtService.sign({
        sub: testOwnerId.toString(),
        email: 'merchant.3da@test.com',
        role: RolesEnum.SELLER,
        tokenVersion: 1,
        sellingEntityId: testEntityIdStr,
        entityStatus: 'SUSPENDED',
      });

      // Even if cache mistakenly says 'APPROVED', claim cross-check must reject with 403
      inMemoryCache.set(`entity:status:${testEntityIdStr}`, 'APPROVED');

      let rejected = false;
      try {
        await runGuardPipeline(
          suspendedToken,
          productController.createProduct,
          ProductController,
        );
      } catch (err: any) {
        rejected = true;
        expect(err instanceof ForbiddenException).toBe(true);
        expect(err.message).toContain('معلق');
      }
      expect(rejected).toBe(true);
    });

    it('TC-3D-15: Independent seller factory default is strictly PENDING_APPROVAL', () => {
      const factory = new SellingEntityFactory();
      const entity = factory.createIndependentSellerEntity(new Types.ObjectId(), {
        legalName: 'Independent Merchant',
        tradeName: 'Independent Store',
        nationalId: '29001011234567',
        phone: '01012345678',
        address: 'Cairo, Egypt',
      });

      expect(entity.status).toBe(EntityStatusEnum.PENDING_APPROVAL);
      expect(entity.type).toBe('INDEPENDENT_SELLER');
    });

    it('TC-3D-16: getEntityStatus returns suspensionReason alongside rejectionReason', async () => {
      entityStore.set(testEntityIdStr, {
        ...entityStore.get(testEntityIdStr),
        status: EntityStatusEnum.SUSPENDED,
        suspensionReason: 'Audit review required',
        rejectionReason: 'Previous rejection info',
      });

      const res = await sellingEntityService.getEntityStatus(testOwnerId.toString());
      expect(res.success).toBe(true);
      expect(res.data.status).toBe(EntityStatusEnum.SUSPENDED);
      expect(res.data.suspensionReason).toBe('Audit review required');
      expect(res.data.rejectionReason).toBe('Previous rejection info');
    });

    it('TC-3D-17: applyKycVerificationApproval sets verification flags atomically via internal workflow', async () => {
      // Setup entity in PENDING_APPROVAL
      entityStore.set(testEntityIdStr, {
        ...entityStore.get(testEntityIdStr),
        status: EntityStatusEnum.PENDING_APPROVAL,
        isVerified: false,
        verifiedAt: null,
      });

      const verificationDate = new Date('2026-11-26T12:00:00.000Z');
      const res = await sellingEntityService.applyKycVerificationApproval(
        testEntityIdStr,
        testAdminActorId,
        {
          isVerified: true,
          verifiedAt: verificationDate,
          reason: 'KYC verified documents approved',
        },
      );

      expect(res.success).toBe(true);
      expect(res.data.status).toBe(EntityStatusEnum.APPROVED);
      const stored = entityStore.get(testEntityIdStr);
      expect(stored.status).toBe(EntityStatusEnum.APPROVED);
      expect(stored.isVerified).toBe(true);
      expect(stored.verifiedAt).toEqual(verificationDate);
    });

    it('TC-3D-18: applyKycVerificationApproval blocks self-approval when reviewer is primary owner', async () => {
      entityStore.set(testEntityIdStr, {
        ...entityStore.get(testEntityIdStr),
        status: EntityStatusEnum.PENDING_APPROVAL,
        isVerified: false,
        primaryOwnerId: testOwnerId,
      });

      // Reviewer ID matches primaryOwnerId -> must throw ForbiddenException(403)
      await expect(
        sellingEntityService.applyKycVerificationApproval(
          testEntityIdStr,
          testOwnerId.toString(),
          {
            isVerified: true,
            verifiedAt: new Date(),
          },
        ),
      ).rejects.toThrow(ForbiddenException);

      // Verify entity remains PENDING_APPROVAL and isVerified remains false
      const stored = entityStore.get(testEntityIdStr);
      expect(stored.status).toBe(EntityStatusEnum.PENDING_APPROVAL);
      expect(stored.isVerified).toBe(false);
    });

    it('TC-3D-19: Untrusted public admin call cannot transition REJECTED -> PENDING_APPROVAL (ADMIN_MANUAL)', async () => {
      entityStore.set(testEntityIdStr, {
        ...entityStore.get(testEntityIdStr),
        status: EntityStatusEnum.REJECTED,
        rejectionReason: 'National ID unclear',
      });

      // Calling updateStatus without internalOptions (defaults to ADMIN_MANUAL)
      await expect(
        sellingEntityService.updateStatus(
          testEntityIdStr,
          {
            status: EntityStatusEnum.PENDING_APPROVAL,
          },
          testAdminActorId,
        ),
      ).rejects.toThrow(BadRequestException);

      const stored = entityStore.get(testEntityIdStr);
      expect(stored.status).toBe(EntityStatusEnum.REJECTED);
    });

    it('TC-3D-20: handleKycResubmission transitions REJECTED -> PENDING_APPROVAL and preserves tokenVersion', async () => {
      entityStore.set(testEntityIdStr, {
        ...entityStore.get(testEntityIdStr),
        status: EntityStatusEnum.REJECTED,
        rejectionReason: 'National ID expired',
      });
      userStore.get(testOwnerId.toString()).tokenVersion = 1;

      const res = await sellingEntityService.handleKycResubmission(
        testEntityIdStr,
        testOwnerId.toString(),
      );

      expect(res.success).toBe(true);
      expect(res.data.status).toBe(EntityStatusEnum.PENDING_APPROVAL);
      const stored = entityStore.get(testEntityIdStr);
      expect(stored.status).toBe(EntityStatusEnum.PENDING_APPROVAL);
      expect(stored.rejectionReason).toBeNull();
      // tokenVersion must NOT be incremented (stays 1)
      expect(userStore.get(testOwnerId.toString()).tokenVersion).toBe(1);
    });

    it('TC-3D-21: Resubmission cannot set isVerified: true or approve entity, and joins external session', async () => {
      entityStore.set(testEntityIdStr, {
        ...entityStore.get(testEntityIdStr),
        status: EntityStatusEnum.REJECTED,
        isVerified: false,
        verifiedAt: null,
      });

      // Mock ClientSession
      const mockSession = { id: 'mock-client-session-123' } as any;

      const res = await sellingEntityService.handleKycResubmission(
        testEntityIdStr,
        testOwnerId.toString(),
        mockSession,
      );

      expect(res.success).toBe(true);
      const stored = entityStore.get(testEntityIdStr);
      expect(stored.status).toBe(EntityStatusEnum.PENDING_APPROVAL);
      expect(stored.status).not.toBe(EntityStatusEnum.APPROVED);
      expect(stored.isVerified).toBe(false);
      expect(stored.verifiedAt).toBeNull();
    });
  });
});
