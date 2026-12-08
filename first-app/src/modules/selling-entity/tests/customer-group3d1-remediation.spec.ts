import { Test, TestingModule } from '@nestjs/testing';
import {
  ForbiddenException,
  UnauthorizedException,
  BadRequestException,
  ExecutionContext,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { Types } from 'mongoose';

import { SellingEntityController } from '../selling-entity.controller';
import { SellingEntityService } from '../selling-entity.service';
import { VerificationDocumentService } from '../../verification-document/verification-document.service';
import { VerificationDocumentRepo } from '../../../models/verification-document/verification-document.repository';
import {
  VerificationOwnerTypeEnum,
  VerificationDocumentTypeEnum,
  VerificationDocumentStatusEnum,
} from '../../../models/verification-document/verification-document.schema';
import { UserRepo } from '../../../models/user/user.repository';
import { SellingEntityRepo } from '../../../models/selling-entity/selling-entity.repository';
import { SessionRepo } from '../../../models/session/session.repository';
import { BrandRepo } from '../../../models/brand/brand.repository';
import { PermissionRepo } from '../../../models/permission/permission.repository';
import { ProductRepo } from '../../../models/product/product.repository';
import { EntityOrderRepo } from '../../../models/order/entity-order.repository';
import { EscrowRepo } from '../../../models/escrow/escrow.repository';
import { PayoutRepo } from '../../../models/payout/payout.repository';
import { SellingEntityFactory } from '../factory/selling-entity.factory';
import { AuditLogRepo } from '../../../models/audit-log/audit-log.repository';
import { MerchantEligibilityService } from '../merchant-eligibility.service';
import { CouponRepo } from '../../../models/coupon/coupon.repository';
import { AuditService } from '../../audit/audit.service';
import { FileUploadsService } from '../../../shared/file-uploads/file-uploads.service';
import { CACHE_SERVICE } from '../../../shared/cache/interfaces/cache-service.interface';
import { getConnectionToken } from '@nestjs/mongoose';

import { AuthenticationGuard } from '../../../common/guards/authentication.guard';
import { ApprovedEntityGuard } from '../../../common/guards/approved-entity.guard';
import { PermissionsGuard } from '../../../common/guards/permissions.guard';

import { RolesEnum } from '../../../common/enums/roles';
import { EntityStatusEnum } from '../../../common/enums/entity-status.enum';
import { EntityTypeEnum } from '../../../common/enums/entity-type.enum';
import { Permission } from '../../../common/enums/permission.enum';
import { AuditActionEnum } from '../../../common/enums/audit-action.enum';

describe('Customer Group 3D-1 Super Admin Approvals Remediation (Integration & Security Spec)', () => {
  let sellingEntityController: SellingEntityController;
  let sellingEntityService: SellingEntityService;
  let verificationDocService: VerificationDocumentService;

  let authGuard: AuthenticationGuard;
  let approvedEntityGuard: ApprovedEntityGuard;
  let permissionsGuard: PermissionsGuard;
  let jwtService: JwtService;

  const JWT_SECRET = 'group3d1_super_admin_approvals_secret_2026';

  let userStore: Map<string, any>;
  let entityStore: Map<string, any>;
  let sessionStore: any[];
  let permissionStore: Map<string, any>;
  let brandStore: any[];
  let auditLogStore: any[];
  let documentStore: any[];
  let verificationDocumentRepoMock: any;

  let superAdminUser: any;
  let adminUser: any;
  let sellerUser: any;
  let companyAdminUser: any;
  let customerUser: any;

  let testEntity: any;
  let companyEntity: any;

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
      connection: { remoteAddress: '127.0.0.1' },
      ip: '127.0.0.1',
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

  beforeEach(async () => {
    userStore = new Map();
    entityStore = new Map();
    sessionStore = [];
    permissionStore = new Map();
    brandStore = [];
    auditLogStore = [];
    documentStore = [];

    // Seed test users
    superAdminUser = {
      _id: new Types.ObjectId(),
      email: 'superadmin@marketplace.com',
      role: RolesEnum.SUPER_ADMIN,
      status: 'ACTIVE',
      tokenVersion: 1,
    };
    userStore.set(superAdminUser._id.toString(), superAdminUser);
    userStore.set(superAdminUser.email, superAdminUser);

    adminUser = {
      _id: new Types.ObjectId(),
      email: 'standard.admin@marketplace.com',
      role: RolesEnum.ADMIN,
      status: 'ACTIVE',
      tokenVersion: 1,
    };
    userStore.set(adminUser._id.toString(), adminUser);
    userStore.set(adminUser.email, adminUser);

    sellerUser = {
      _id: new Types.ObjectId(),
      email: 'seller@test.com',
      role: RolesEnum.SELLER,
      status: 'ACTIVE',
      tokenVersion: 1,
      sellingEntityId: null,
    };

    testEntity = {
      _id: new Types.ObjectId(),
      legalName: 'Test Seller Store',
      tradeName: 'Test Seller Store',
      type: EntityTypeEnum.INDEPENDENT_SELLER,
      status: EntityStatusEnum.PENDING_APPROVAL,
      primaryOwnerId: sellerUser._id,
      rejectionReason: null,
      suspensionReason: null,
    };
    sellerUser.sellingEntityId = testEntity._id;
    userStore.set(sellerUser._id.toString(), sellerUser);
    userStore.set(sellerUser.email, sellerUser);
    entityStore.set(testEntity._id.toString(), testEntity);

    companyAdminUser = {
      _id: new Types.ObjectId(),
      email: 'company.admin@corp.com',
      role: RolesEnum.COMPANY_ADMIN,
      status: 'ACTIVE',
      tokenVersion: 1,
      sellingEntityId: null,
    };

    companyEntity = {
      _id: new Types.ObjectId(),
      legalName: 'Acme Mega Corp LLC',
      tradeName: 'Acme Corp',
      type: EntityTypeEnum.COMPANY,
      status: EntityStatusEnum.PENDING_APPROVAL,
      primaryOwnerId: companyAdminUser._id,
      rejectionReason: null,
      suspensionReason: null,
    };
    companyAdminUser.sellingEntityId = companyEntity._id;
    userStore.set(companyAdminUser._id.toString(), companyAdminUser);
    userStore.set(companyAdminUser.email, companyAdminUser);
    entityStore.set(companyEntity._id.toString(), companyEntity);

    customerUser = {
      _id: new Types.ObjectId(),
      email: 'customer@buyer.com',
      role: RolesEnum.CUSTOMER,
      status: 'ACTIVE',
      tokenVersion: 1,
    };
    userStore.set(customerUser._id.toString(), customerUser);
    userStore.set(customerUser.email, customerUser);

    // Mocks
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
      updateOne: jest.fn().mockImplementation((filter: any, update: any) => {
        for (const [key, u] of userStore.entries()) {
          if (filter._id && u._id.toString() === filter._id.toString()) {
            let updated = { ...u };
            if (update.$inc?.tokenVersion) {
              updated.tokenVersion = (updated.tokenVersion || 1) + update.$inc.tokenVersion;
            }
            if (update.$set) {
              updated = { ...updated, ...update.$set };
            }
            userStore.set(key, updated);
            userStore.set(updated._id.toString(), updated);
            return Promise.resolve(updated);
          }
        }
        return Promise.resolve(null);
      }),
      updateMany: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
    };

    const sellingEntityRepoMock = {
      getOne: jest.fn().mockImplementation((query: any) => {
        for (const e of entityStore.values()) {
          if (query._id && e._id.toString() === query._id.toString()) return Promise.resolve({ ...e });
          if (query.primaryOwnerId && e.primaryOwnerId?.toString() === query.primaryOwnerId.toString()) {
            return Promise.resolve({ ...e });
          }
        }
        return Promise.resolve(null);
      }),
      updateOne: jest.fn().mockImplementation((filter: any, update: any) => {
        for (const [key, e] of entityStore.entries()) {
          if (filter._id && e._id.toString() === filter._id.toString()) {
            if (filter.status && e.status !== filter.status) {
              return Promise.resolve(null);
            }
            if (update.$set) {
              Object.assign(e, update.$set);
            }
            Object.assign(e, update);
            delete e.$set;
            return Promise.resolve(e);
          }
        }
        return Promise.resolve(null);
      }),
    };

    verificationDocumentRepoMock = {
      create: jest.fn().mockImplementation((data: any) => {
        const doc = {
          _id: new Types.ObjectId(),
          ...data,
          status: data.status || VerificationDocumentStatusEnum.PENDING_REVIEW,
          isLatest: data.isLatest !== undefined ? data.isLatest : true,
          version: data.version || 1,
          createdAt: new Date(),
        };
        documentStore.push(doc);
        return Promise.resolve(doc);
      }),
      getOne: jest.fn().mockImplementation((query: any) => {
        for (const doc of documentStore) {
          if (query._id && doc._id.toString() === query._id.toString()) return Promise.resolve({ ...doc });
          if (
            query.ownerType === doc.ownerType &&
            query.ownerId?.toString() === doc.ownerId.toString() &&
            query.documentType === doc.documentType &&
            (query.isLatest === undefined || query.isLatest === doc.isLatest)
          ) {
            return Promise.resolve({ ...doc });
          }
        }
        return Promise.resolve(null);
      }),
      getAll: jest.fn().mockImplementation((query: any) => {
        const results = documentStore.filter((doc) => {
          if (query.ownerType && doc.ownerType !== query.ownerType) return false;
          if (query.ownerId && doc.ownerId.toString() !== query.ownerId.toString()) return false;
          if (query.documentType && doc.documentType !== query.documentType) return false;
          if (query.status && doc.status !== query.status) return false;
          if (query.isLatest !== undefined && doc.isLatest !== query.isLatest) return false;
          return true;
        });
        return Promise.resolve(results.map((d) => ({ ...d })));
      }),
      demotePreviousVersions: jest.fn().mockImplementation((ownerType, ownerId, documentType) => {
        let count = 0;
        for (const doc of documentStore) {
          if (
            doc.ownerType === ownerType &&
            doc.ownerId.toString() === ownerId.toString() &&
            doc.documentType === documentType
          ) {
            doc.isLatest = false;
            count++;
          }
        }
        return Promise.resolve(count);
      }),
      getLatestVersionNumber: jest.fn().mockImplementation((ownerType, ownerId, documentType) => {
        let maxV = 0;
        for (const doc of documentStore) {
          if (
            doc.ownerType === ownerType &&
            doc.ownerId.toString() === ownerId.toString() &&
            doc.documentType === documentType
          ) {
            if (doc.version > maxV) maxV = doc.version;
          }
        }
        return Promise.resolve(maxV);
      }),
    };

    const sessionRepoMock = {
      getOne: jest.fn().mockImplementation((query: any) => {
        for (const s of sessionStore) {
          if (query._id && s._id.toString() === query._id.toString()) return Promise.resolve({ ...s });
        }
        return Promise.resolve(null);
      }),
      updateOne: jest.fn().mockResolvedValue({}),
    };

    const brandRepoMock = {
      getOne: jest.fn().mockResolvedValue(null),
      updateMany: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
    };

    const permissionRepoMock = {
      getOne: jest.fn().mockImplementation((query: any) => {
        const p = permissionStore.get(query.userId?.toString());
        return Promise.resolve(p ? { ...p } : null);
      }),
    };

    const auditServiceMock = {
      logAction: jest.fn().mockImplementation((payload: any) => {
        auditLogStore.push(payload);
        return Promise.resolve(true);
      }),
    };

    const fileUploadsServiceMock = {
      generateVerificationDocKey: jest.fn().mockImplementation(
        (ownerType, ownerId, docType, ext) => `verification-docs/${ownerType}/${ownerId}/${docType}/file_${Date.now()}.${ext}`,
      ),
      generatePresignedPutUrl: jest.fn().mockResolvedValue('https://s3.amazonaws.com/test-bucket/put-url'),
      headObject: jest.fn().mockImplementation((key: string) => {
        if (key.includes('not-found')) return Promise.resolve(null);
        return Promise.resolve({
          contentLength: 1024 * 50,
          contentType: 'image/jpeg',
        });
      }),
    };

    const cacheServiceMock = {
      get: jest.fn().mockResolvedValue(null),
      set: jest.fn().mockResolvedValue(true),
      del: jest.fn().mockResolvedValue(true),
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
      readyState: 1,
      startSession: jest.fn().mockResolvedValue(mockSession),
      models: {
        User: {
          findById: jest.fn().mockImplementation((id: any) => ({
            select: () => ({
              lean: () => Promise.resolve(userStore.get(id.toString())),
            }),
            lean: () => Promise.resolve(userStore.get(id.toString())),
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
                    for (const c of query.$or) {
                      if (c.primaryOwnerId && e.primaryOwnerId?.toString() === c.primaryOwnerId.toString()) return Promise.resolve(e);
                      if (c._id && e._id.toString() === c._id.toString()) return Promise.resolve(e);
                    }
                  }
                  if (query.primaryOwnerId && e.primaryOwnerId?.toString() === query.primaryOwnerId.toString()) return Promise.resolve(e);
                }
                return Promise.resolve(null);
              },
            }),
            lean: () => {
              for (const e of entityStore.values()) {
                if (query.$or) {
                  for (const c of query.$or) {
                    if (c.primaryOwnerId && e.primaryOwnerId?.toString() === c.primaryOwnerId.toString()) return Promise.resolve(e);
                    if (c._id && e._id.toString() === c._id.toString()) return Promise.resolve(e);
                  }
                }
                if (query.primaryOwnerId && e.primaryOwnerId?.toString() === query.primaryOwnerId.toString()) return Promise.resolve(e);
              }
              return Promise.resolve(null);
            },
          })),
        },
        Permission: {
          findOne: jest.fn().mockImplementation((query: any) => ({
            lean: () => Promise.resolve(permissionStore.get(query.userId?.toString())),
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

    const configServiceMock = {
      get: jest.fn((key: string) => {
        if (key === 'JWT_SECRET') return JWT_SECRET;
        if (key === 'jwt') return { accessSecret: JWT_SECRET };
        return null;
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [SellingEntityController],
      providers: [
        SellingEntityService,
        SellingEntityFactory,
        VerificationDocumentService,
        AuthenticationGuard,
        ApprovedEntityGuard,
        PermissionsGuard,
        JwtService,
        Reflector,
        { provide: ConfigService, useValue: configServiceMock },
        { provide: UserRepo, useValue: userRepoMock },
        { provide: SellingEntityRepo, useValue: sellingEntityRepoMock },
        { provide: VerificationDocumentRepo, useValue: verificationDocumentRepoMock },
        { provide: SessionRepo, useValue: sessionRepoMock },
        { provide: BrandRepo, useValue: brandRepoMock },
        { provide: PermissionRepo, useValue: permissionRepoMock },
        { provide: ProductRepo, useValue: { create: jest.fn(), getOne: jest.fn().mockResolvedValue(null), getAll: jest.fn().mockResolvedValue([]), updateMany: jest.fn().mockResolvedValue({ modifiedCount: 0 }) } },
        { provide: EntityOrderRepo, useValue: { getAll: jest.fn().mockResolvedValue([]) } },
        { provide: EscrowRepo, useValue: { getAll: jest.fn().mockResolvedValue([]) } },
        { provide: PayoutRepo, useValue: { getAll: jest.fn().mockResolvedValue([]) } },
        {
          provide: AuditLogRepo,
          useValue: {
            create: jest.fn().mockImplementation((doc: any) => {
              auditLogStore.push(doc);
              return Promise.resolve(doc);
            }),
          },
        },
        {
          provide: MerchantEligibilityService,
          useValue: {
            invalidateEligibleEntitiesCache: jest.fn().mockResolvedValue(true),
          },
        },
        { provide: CouponRepo, useValue: { updateMany: jest.fn().mockResolvedValue({ modifiedCount: 0 }) } },
        { provide: AuditService, useValue: auditServiceMock },
        { provide: FileUploadsService, useValue: fileUploadsServiceMock },
        { provide: CACHE_SERVICE, useValue: cacheServiceMock },
        { provide: getConnectionToken(), useValue: connectionMock },
      ],
    }).compile();

    sellingEntityController = module.get<SellingEntityController>(SellingEntityController);
    sellingEntityService = module.get<SellingEntityService>(SellingEntityService);
    verificationDocService = module.get<VerificationDocumentService>(VerificationDocumentService);

    authGuard = module.get<AuthenticationGuard>(AuthenticationGuard);
    approvedEntityGuard = module.get<ApprovedEntityGuard>(ApprovedEntityGuard);
    permissionsGuard = module.get<PermissionsGuard>(PermissionsGuard);
    jwtService = module.get<JwtService>(JwtService);
  });

  // =========================================================================
  // 1. DEFECT-3D1-01: Super Admin Authorization
  // =========================================================================
  describe('DEFECT-3D1-01: Super Admin Authorization (PATCH /selling-entities/:id/status)', () => {
    it('1. SUPER_ADMIN can approve a pending entity on PATCH /selling-entities/:id/status', async () => {
      const token = jwtService.sign(
        {
          sub: superAdminUser._id.toString(),
          email: superAdminUser.email,
          role: RolesEnum.SUPER_ADMIN,
          tokenVersion: 1,
        },
        { secret: JWT_SECRET },
      );

      const { req } = await runGuardPipeline(
        token,
        sellingEntityController.updateStatus,
        SellingEntityController,
      );

      const res = await sellingEntityController.updateStatus(
        testEntity._id.toString(),
        { status: EntityStatusEnum.APPROVED, reason: 'Approved by Super Admin' },
        req,
      );

      expect(res.success).toBe(true);
      expect(res.data.status).toBe(EntityStatusEnum.APPROVED);
    });

    it('2. Standard ADMIN cannot approve, reject, suspend, or reactivate an entity (403 Forbidden)', async () => {
      const token = jwtService.sign(
        {
          sub: adminUser._id.toString(),
          email: adminUser.email,
          role: RolesEnum.ADMIN,
          tokenVersion: 1,
        },
        { secret: JWT_SECRET },
      );

      await expect(
        runGuardPipeline(
          token,
          sellingEntityController.updateStatus,
          SellingEntityController,
        ),
      ).rejects.toThrow(ForbiddenException);
    });

    it('3. CUSTOMER, SELLER, and COMPANY_ADMIN cannot execute updateStatus (403 Forbidden)', async () => {
      for (const user of [customerUser, sellerUser, companyAdminUser]) {
        const token = jwtService.sign(
          {
            sub: user._id.toString(),
            email: user.email,
            role: user.role,
            tokenVersion: 1,
          },
          { secret: JWT_SECRET },
        );

        await expect(
          runGuardPipeline(
            token,
            sellingEntityController.updateStatus,
            SellingEntityController,
          ),
        ).rejects.toThrow(ForbiddenException);
      }
    });

    it('4. Forged JWT role/permission claims cannot bypass Super Admin verification (403 Forbidden)', async () => {
      // Attacker claims in JWT that they are super_admin and have platform.super_admin permission,
      // but their DB record is regular user or admin without DB super admin status
      const forgedToken = jwtService.sign(
        {
          sub: adminUser._id.toString(),
          email: adminUser.email,
          role: 'super_admin', // FORGED CLAIM
          permissions: ['platform.super_admin', 'SELLING_ENTITY_APPROVE'], // FORGED CLAIM
          tokenVersion: 1,
        },
        { secret: JWT_SECRET },
      );

      await expect(
        runGuardPipeline(
          forgedToken,
          sellingEntityController.updateStatus,
          SellingEntityController,
        ),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  // =========================================================================
  // 2. DEFECT-3D1-02: Self-Approval / Self-Management Prevention
  // =========================================================================
  describe('DEFECT-3D1-02: Self-Approval / Self-Management (SellingEntityService.updateStatus)', () => {
    it('1. Owner cannot approve own entity (403 ForbiddenException)', async () => {
      await expect(
        sellingEntityService.updateStatus(
          testEntity._id.toString(),
          { status: EntityStatusEnum.APPROVED, reason: 'Self approving' },
          sellerUser._id, // Actor is the owner
        ),
      ).rejects.toThrow(ForbiddenException);
    });

    it('2. Owner cannot reject own entity (403 ForbiddenException)', async () => {
      await expect(
        sellingEntityService.updateStatus(
          testEntity._id.toString(),
          { status: EntityStatusEnum.REJECTED, reason: 'Self rejecting store' },
          sellerUser._id, // Actor is the owner
        ),
      ).rejects.toThrow(ForbiddenException);
    });

    it('3. Owner cannot suspend own entity (403 ForbiddenException)', async () => {
      testEntity.status = EntityStatusEnum.APPROVED;
      await expect(
        sellingEntityService.updateStatus(
          testEntity._id.toString(),
          { status: EntityStatusEnum.SUSPENDED, reason: 'Self suspending store' },
          sellerUser._id, // Actor is the owner
        ),
      ).rejects.toThrow(ForbiddenException);
    });

    it('4. Owner cannot reactivate own entity (403 ForbiddenException)', async () => {
      testEntity.status = EntityStatusEnum.SUSPENDED;
      await expect(
        sellingEntityService.updateStatus(
          testEntity._id.toString(),
          { status: EntityStatusEnum.APPROVED, reason: 'Self reactivating store' },
          sellerUser._id, // Actor is the owner
        ),
      ).rejects.toThrow(ForbiddenException);
    });

    it('5. Another authorized Super Admin actor can perform status operations', async () => {
      const res = await sellingEntityService.updateStatus(
        testEntity._id.toString(),
        { status: EntityStatusEnum.APPROVED, reason: 'Approved by independent Super Admin' },
        superAdminUser._id, // Actor is independent Super Admin
      );
      expect(res.success).toBe(true);
      expect(res.data.status).toBe(EntityStatusEnum.APPROVED);
    });
  });

  // =========================================================================
  // 3. DEFECT-3D1-03: REJECTED Entity KYC Recovery
  // =========================================================================
  describe('DEFECT-3D1-03: REJECTED Entity KYC Recovery (VerificationDocumentService)', () => {
    beforeEach(() => {
      testEntity.status = EntityStatusEnum.REJECTED;
      testEntity.rejectionReason = 'Initial KYC documents unreadable';
      companyEntity.status = EntityStatusEnum.REJECTED;
      companyEntity.rejectionReason = 'Commercial register expired';
    });

    it('1. REJECTED seller can request replacement upload URLs', async () => {
      const res = await verificationDocService.requestUploadUrl(
        { id: sellerUser._id.toString(), role: RolesEnum.SELLER, sellingEntityId: testEntity._id.toString() },
        {
          documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
          fileName: 'new_id_front.jpg',
          mimeType: 'image/jpeg',
          fileSize: 1024 * 100,
        },
      );
      expect(res.uploadUrl).toBeDefined();
      expect(res.storageKey).toContain('verification-docs/USER/');
    });

    it('2. REJECTED company can request replacement upload URLs', async () => {
      const res = await verificationDocService.requestUploadUrl(
        { id: companyAdminUser._id.toString(), role: RolesEnum.COMPANY_ADMIN, sellingEntityId: companyEntity._id.toString() },
        {
          documentType: VerificationDocumentTypeEnum.COMMERCIAL_REGISTER,
          fileName: 'updated_cr.pdf',
          mimeType: 'application/pdf',
          fileSize: 1024 * 200,
        },
      );
      expect(res.uploadUrl).toBeDefined();
      expect(res.storageKey).toContain('verification-docs/COMPANY/');
    });

    it('3. Unauthorized users cannot upload for another entity', async () => {
      await expect(
        verificationDocService.requestUploadUrl(
          { id: customerUser._id.toString(), role: RolesEnum.CUSTOMER },
          {
            documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
            fileName: 'attacker.jpg',
            mimeType: 'image/jpeg',
            fileSize: 1024 * 50,
          },
        ),
      ).rejects.toThrow(ForbiddenException);
    });

    it('4. Invalid S3 objects still fail confirmation', async () => {
      await expect(
        verificationDocService.confirmUpload(
          { id: sellerUser._id.toString(), role: RolesEnum.SELLER, sellingEntityId: testEntity._id.toString() },
          {
            documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
            storageKey: `verification-docs/USER/${sellerUser._id}/NATIONAL_ID_FRONT/not-found.jpg`,
            originalFileName: 'not-found.jpg',
            mimeType: 'image/jpeg',
          },
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('5. Uploading only one required document does not restore PENDING_APPROVAL', async () => {
      // Seller only uploads Front ID
      const userContext = {
        id: sellerUser._id.toString(),
        role: RolesEnum.SELLER,
        sellingEntityId: testEntity._id.toString(),
      };
      const validKey = `verification-docs/USER/${sellerUser._id}/NATIONAL_ID_FRONT/front.jpg`;

      await verificationDocService.confirmUpload(userContext, {
        documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
        storageKey: validKey,
        originalFileName: 'front.jpg',
        mimeType: 'image/jpeg',
      });

      // Status must remain REJECTED because Back ID is not yet uploaded
      expect(testEntity.status).toBe(EntityStatusEnum.REJECTED);
    });

    it('6. Completing all required seller documents transitions to PENDING_APPROVAL', async () => {
      const userContext = {
        id: sellerUser._id.toString(),
        role: RolesEnum.SELLER,
        sellingEntityId: testEntity._id.toString(),
      };

      // 1. Upload Front ID
      await verificationDocService.confirmUpload(userContext, {
        documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
        storageKey: `verification-docs/USER/${sellerUser._id}/NATIONAL_ID_FRONT/front.jpg`,
        originalFileName: 'front.jpg',
        mimeType: 'image/jpeg',
      });
      expect(testEntity.status).toBe(EntityStatusEnum.REJECTED);

      // 2. Upload Back ID
      await verificationDocService.confirmUpload(userContext, {
        documentType: VerificationDocumentTypeEnum.NATIONAL_ID_BACK,
        storageKey: `verification-docs/USER/${sellerUser._id}/NATIONAL_ID_BACK/back.jpg`,
        originalFileName: 'back.jpg',
        mimeType: 'image/jpeg',
      });

      // Both required docs now PENDING_REVIEW -> entity transitions to PENDING_APPROVAL!
      expect(testEntity.status).toBe(EntityStatusEnum.PENDING_APPROVAL);
      expect(testEntity.rejectionReason).toBeNull();
    });

    it('7. Completing all required company documents transitions to PENDING_APPROVAL', async () => {
      const companyUserContext = {
        id: companyAdminUser._id.toString(),
        role: RolesEnum.COMPANY_ADMIN,
        sellingEntityId: companyEntity._id.toString(),
      };

      // 1. Upload Commercial Register (COMPANY owned)
      await verificationDocService.confirmUpload(companyUserContext, {
        documentType: VerificationDocumentTypeEnum.COMMERCIAL_REGISTER,
        storageKey: `verification-docs/COMPANY/${companyEntity._id}/COMMERCIAL_REGISTER/cr.pdf`,
        originalFileName: 'cr.pdf',
        mimeType: 'application/pdf',
      });
      expect(companyEntity.status).toBe(EntityStatusEnum.REJECTED);

      // 2. Upload Front ID (USER owned)
      await verificationDocService.confirmUpload(companyUserContext, {
        documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
        storageKey: `verification-docs/USER/${companyAdminUser._id}/NATIONAL_ID_FRONT/front.jpg`,
        originalFileName: 'front.jpg',
        mimeType: 'image/jpeg',
      });
      expect(companyEntity.status).toBe(EntityStatusEnum.REJECTED);

      // 3. Upload Back ID (USER owned)
      await verificationDocService.confirmUpload(companyUserContext, {
        documentType: VerificationDocumentTypeEnum.NATIONAL_ID_BACK,
        storageKey: `verification-docs/USER/${companyAdminUser._id}/NATIONAL_ID_BACK/back.jpg`,
        originalFileName: 'back.jpg',
        mimeType: 'image/jpeg',
      });

      // All 3 required documents confirmed in PENDING_REVIEW -> entity transitions to PENDING_APPROVAL
      expect(companyEntity.status).toBe(EntityStatusEnum.PENDING_APPROVAL);
      expect(companyEntity.rejectionReason).toBeNull();
    });

    it('8. Old document history remains intact and new documents remain PENDING_REVIEW', async () => {
      const userContext = {
        id: sellerUser._id.toString(),
        role: RolesEnum.SELLER,
        sellingEntityId: testEntity._id.toString(),
      };

      // Seed old rejected document version 1
      await verificationDocumentRepoMock.create({
        ownerType: VerificationOwnerTypeEnum.USER,
        ownerId: sellerUser._id,
        documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
        storageKey: 'old-key.jpg',
        version: 1,
        status: VerificationDocumentStatusEnum.REJECTED,
        isLatest: true,
      });

      // Confirm new version
      const confirmed = await verificationDocService.confirmUpload(userContext, {
        documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
        storageKey: `verification-docs/USER/${sellerUser._id}/NATIONAL_ID_FRONT/v2.jpg`,
        originalFileName: 'v2.jpg',
        mimeType: 'image/jpeg',
      });

      expect(confirmed.version).toBe(2);
      expect(confirmed.status).toBe(VerificationDocumentStatusEnum.PENDING_REVIEW);
      expect(confirmed.isLatest).toBe(true);

      // Old document still in store with isLatest: false
      const oldDoc = documentStore.find((d) => d.version === 1);
      expect(oldDoc).toBeDefined();
      expect(oldDoc.isLatest).toBe(false);
    });

    it('9. Resubmission does not activate the store, brands, or grant merchant privileges', async () => {
      const userContext = {
        id: sellerUser._id.toString(),
        role: RolesEnum.SELLER,
        sellingEntityId: testEntity._id.toString(),
      };

      await verificationDocService.confirmUpload(userContext, {
        documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
        storageKey: `verification-docs/USER/${sellerUser._id}/NATIONAL_ID_FRONT/f.jpg`,
        originalFileName: 'f.jpg',
        mimeType: 'image/jpeg',
      });
      await verificationDocService.confirmUpload(userContext, {
        documentType: VerificationDocumentTypeEnum.NATIONAL_ID_BACK,
        storageKey: `verification-docs/USER/${sellerUser._id}/NATIONAL_ID_BACK/b.jpg`,
        originalFileName: 'b.jpg',
        mimeType: 'image/jpeg',
      });

      // Transitions to PENDING_APPROVAL, NOT APPROVED
      expect(testEntity.status).toBe(EntityStatusEnum.PENDING_APPROVAL);
      expect(testEntity.isVerified).toBeFalsy();
    });
  });

  // =========================================================================
  // 4. DEFECT-3D1-04: Audit Actor Integrity
  // =========================================================================
  describe('DEFECT-3D1-04: Audit Actor Integrity (SellingEntityService.updateStatus)', () => {
    it('1. Missing actor ID fails closed (400 BadRequestException)', async () => {
      await expect(
        sellingEntityService.updateStatus(
          testEntity._id.toString(),
          { status: EntityStatusEnum.APPROVED, reason: 'Valid reason' },
          undefined as any,
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('2. Malformed actor ID fails closed (400 BadRequestException)', async () => {
      await expect(
        sellingEntityService.updateStatus(
          testEntity._id.toString(),
          { status: EntityStatusEnum.APPROVED, reason: 'Valid reason' },
          'not-a-valid-mongo-object-id',
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('3. Valid actor ID is recorded exactly and merchant owner is never substituted', async () => {
      const independentAdminId = new Types.ObjectId();
      await sellingEntityService.updateStatus(
        testEntity._id.toString(),
        { status: EntityStatusEnum.APPROVED, reason: 'Approved by platform admin' },
        independentAdminId,
      );

      expect(auditLogStore.length).toBe(1);
      const audit = auditLogStore[0];
      expect(audit.actorId.toString()).toBe(independentAdminId.toString());
      expect(audit.actorId.toString()).not.toBe(testEntity.primaryOwnerId.toString());
    });
  });

  // =========================================================================
  // 6. DEFECT-3D1-06: Dashboard Metrics Tenant Isolation
  // =========================================================================
  describe('DEFECT-3D1-06: Dashboard Metrics Tenant Isolation (SellingEntityController.getDashboardMetrics)', () => {
    it('1. Seller accesses own metrics successfully', async () => {
      const mockReq = {
        user: {
          sub: sellerUser._id.toString(),
          role: RolesEnum.SELLER,
          sellingEntityId: testEntity._id.toString(),
        },
      };

      const res = await sellingEntityController.getDashboardMetrics(
        testEntity._id.toString(),
        mockReq,
      );
      expect(res.success).toBe(true);
      expect((res.data as any).entity._id.toString()).toBe(testEntity._id.toString());
    });

    it('2. Seller cannot access another entity (403 ForbiddenException)', async () => {
      const otherEntityId = new Types.ObjectId().toString();
      const mockReq = {
        user: {
          sub: sellerUser._id.toString(),
          role: RolesEnum.SELLER,
          sellingEntityId: testEntity._id.toString(),
        },
      };

      await expect(
        sellingEntityController.getDashboardMetrics(otherEntityId, mockReq),
      ).rejects.toThrow(ForbiddenException);
    });

    it('3. User without sellingEntityId receives 403 ForbiddenException', async () => {
      const mockReq = {
        user: {
          sub: customerUser._id.toString(),
          role: RolesEnum.CUSTOMER,
        },
      };

      await expect(
        sellingEntityController.getDashboardMetrics(testEntity._id.toString(), mockReq),
      ).rejects.toThrow(ForbiddenException);
    });

    it('4. User with null sellingEntityId receives 403 ForbiddenException', async () => {
      const mockReq = {
        user: {
          sub: customerUser._id.toString(),
          role: RolesEnum.CUSTOMER,
          sellingEntityId: null,
        },
      };

      await expect(
        sellingEntityController.getDashboardMetrics(testEntity._id.toString(), mockReq),
      ).rejects.toThrow(ForbiddenException);
    });

    it('5. Invalid entity ID cannot bypass isolation (403 ForbiddenException)', async () => {
      const mockReq = {
        user: {
          sub: customerUser._id.toString(),
          role: RolesEnum.CUSTOMER,
          sellingEntityId: 'invalid-id',
        },
      };

      await expect(
        sellingEntityController.getDashboardMetrics(testEntity._id.toString(), mockReq),
      ).rejects.toThrow(ForbiddenException);
    });

    it('6. Verified Super Admin retains cross-entity access', async () => {
      const mockReq = {
        user: {
          sub: superAdminUser._id.toString(),
          role: RolesEnum.SUPER_ADMIN,
          isSuperAdmin: true,
          permissions: [Permission.PLATFORM_SUPER_ADMIN],
        },
      };

      const res = await sellingEntityController.getDashboardMetrics(
        testEntity._id.toString(),
        mockReq,
      );
      expect(res.success).toBe(true);
      expect((res.data as any).entity._id.toString()).toBe(testEntity._id.toString());
    });
  });
});
