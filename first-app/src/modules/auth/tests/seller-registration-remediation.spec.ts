import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';
import { AuthService } from '../auth.service';
import { SellingEntityService } from '../../selling-entity/selling-entity.service';
import { SellingEntityFactory } from '../../selling-entity/factory/selling-entity.factory';
import { UserRepo } from '../../../models/user/user.repository';
import { CustomerRepo } from '../../../models/customer/customer.repository';
import { SellingEntityRepo } from '../../../models/selling-entity/selling-entity.repository';
import { SessionRepo } from '../../../models/session/session.repository';
import { PermissionRepo } from '../../../models/permission/permission.repository';
import { BrandRepo } from '../../../models/brand/brand.repository';
import { ProductRepo } from '../../../models/product/product.repository';
import { EntityOrderRepo } from '../../../models/order/entity-order.repository';
import { EscrowRepo } from '../../../models/escrow/escrow.repository';
import { PayoutRepo } from '../../../models/payout/payout.repository';
import { VerificationDocumentRepo } from '../../../models/verification-document/verification-document.repository';
import { FileUploadsService } from '../../../shared/file-uploads/file-uploads.service';
import { CACHE_SERVICE } from '../../../shared/cache/interfaces/cache-service.interface';
import { MAILER_SERVICE } from '../../../shared/mailer/interfaces/mailer.interface';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { RolesEnum } from '../../../common/enums/roles';
import { EntityStatusEnum } from '../../../common/enums/entity-status.enum';
import { EntityTypeEnum } from '../../../common/enums/entity-type.enum';
import { escapeRegExp } from '../../../common/utils/regex.util';
import { validateAndExtractS3Key } from '../../../common/utils/s3-key.util';
import { getConnectionToken } from '@nestjs/mongoose';

describe('Seller & Company Registration Remediation Spec', () => {
  describe('1. Regex Escaping Utility (escapeRegExp)', () => {
    it('1.1. Safely escapes dangerous regex meta-characters without crashing RegExp constructor', () => {
      const maliciousStoreName = 'Tech Store (Pro) + Co. [2026] ^$*?.\\|{}()';
      const escaped = escapeRegExp(maliciousStoreName);

      expect(() => new RegExp(`^${escaped}$`, 'i')).not.toThrow();
      const regex = new RegExp(`^${escaped}$`, 'i');
      expect(regex.test(maliciousStoreName)).toBe(true);
      expect(regex.test('Tech Store (Pro) + Co. [2026]')).toBe(false);
    });

    it('1.2. Correctly matches Arabic store names with punctuation', () => {
      const arabicName = 'متجر الفجر (للتجارة والتوزيع) + شركاه [مصر]';
      const escaped = escapeRegExp(arabicName);
      const regex = new RegExp(`^${escaped}$`, 'i');
      expect(regex.test(arabicName)).toBe(true);
    });
  });

  describe('2. S3 Key Extraction & Validation (validateAndExtractS3Key)', () => {
    it('2.1. Strictly rejects untrusted external URLs and phishing domains', () => {
      expect(() => validateAndExtractS3Key('http://malicious.com/fake.pdf')).toThrow(BadRequestException);
      expect(() => validateAndExtractS3Key('https://phishing-cdn.org/cr.pdf')).toThrow(BadRequestException);
      expect(() => validateAndExtractS3Key('ftp://evil.com/doc.pdf')).toThrow(BadRequestException);
      expect(() => validateAndExtractS3Key('javascript:alert(1)')).toThrow(BadRequestException);
      expect(validateAndExtractS3Key(undefined)).toBeNull();
      expect(validateAndExtractS3Key('')).toBeNull();
    });

    it('2.2. Rejects dangerous extensions and traversal attacks', () => {
      expect(() => validateAndExtractS3Key('verification-docs/../secret.env')).toThrow(BadRequestException);
      expect(() => validateAndExtractS3Key('verification-docs/malicious.exe')).toThrow(BadRequestException);
      expect(() => validateAndExtractS3Key('verification-docs/xss.svg')).toThrow(BadRequestException);
      expect(() => validateAndExtractS3Key('verification-docs/exploit.html')).toThrow(BadRequestException);
    });

    it('2.3. Accepts valid S3 storage keys and supported image/PDF extensions', () => {
      expect(
        validateAndExtractS3Key('verification-docs/COMPANY/6aff7c94053edc0dd1b99ded/cr.pdf'),
      ).toBe('verification-docs/COMPANY/6aff7c94053edc0dd1b99ded/cr.pdf');

      expect(
        validateAndExtractS3Key('verification-docs/USER/6aff7c94053edc0dd1b99ded/national_id.jpg'),
      ).toBe('verification-docs/USER/6aff7c94053edc0dd1b99ded/national_id.jpg');

      expect(
        validateAndExtractS3Key('verification-docs/COMPANY/123/tax_card.png'),
      ).toBe('verification-docs/COMPANY/123/tax_card.png');

      expect(
        validateAndExtractS3Key('verification-docs/COMPANY/123/license.webp'),
      ).toBe('verification-docs/COMPANY/123/license.webp');
    });

    it('2.4. Extracts path key from valid S3 full URLs', () => {
      const s3Url = 'https://my-marketplace-bucket.s3.amazonaws.com/verification-docs/COMPANY/123/cr.pdf';
      expect(validateAndExtractS3Key(s3Url)).toBe('verification-docs/COMPANY/123/cr.pdf');
    });
  });

  describe('3. Registration Services Remediation & Integration Flows', () => {
    let authService: AuthService;
    let sellingEntityService: SellingEntityService;

    let userStore: Map<string, any>;
    let entityStore: Map<string, any>;
    let brandStore: any[];
    let verificationDocStore: any[];
    let permissionStore: Map<string, any>;

    const mockCacheService = {
      get: jest.fn().mockResolvedValue(null),
      set: jest.fn().mockResolvedValue(true),
      del: jest.fn().mockResolvedValue(true),
    };

    const mockMailerService = {
      send: jest.fn().mockResolvedValue(true),
    };

    const mockFileUploadsService = {
      generatePresignedPutUrl: jest.fn(),
      generatePresignedGetUrl: jest.fn(),
    };

    const mockUserRepo = {
      getOne: jest.fn().mockImplementation((query: any) => {
        for (const u of userStore.values()) {
          if (query.email && u.email === query.email.toLowerCase()) return Promise.resolve({ ...u });
          if (query._id && u._id.toString() === query._id.toString()) return Promise.resolve({ ...u });
        }
        return Promise.resolve(null);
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
          if (filter._id && u._id.toString() === filter._id.toString()) {
            const updated = { ...u, ...(update.$set || update) };
            delete (updated as any).$set;
            userStore.set(key, updated);
            userStore.set(updated.email, updated);
            userStore.set(updated._id.toString(), updated);
            return Promise.resolve(updated);
          }
        }
        return Promise.resolve(null);
      }),
    };

    const mockSellingEntityRepo = {
      getOne: jest.fn().mockImplementation((query: any) => {
        for (const e of entityStore.values()) {
          if (query._id && e._id.toString() === query._id.toString()) return Promise.resolve({ ...e });
          if (query.primaryOwnerId && e.primaryOwnerId?.toString() === query.primaryOwnerId.toString()) {
            return Promise.resolve({ ...e });
          }
          if (query.$or) {
            for (const orCond of query.$or) {
              const reg1 = orCond.legalName?.$regex || orCond.legalName;
              if (reg1 instanceof RegExp && e.legalName && reg1.test(e.legalName)) {
                return Promise.resolve({ ...e });
              }
              const reg2 = orCond.tradeName?.$regex || orCond.tradeName;
              if (reg2 instanceof RegExp && e.tradeName && reg2.test(e.tradeName)) {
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
            const updated = { ...e, ...(update.$set || update) };
            delete (updated as any).$set;
            entityStore.set(key, updated);
            return Promise.resolve(updated);
          }
        }
        return Promise.resolve(null);
      }),
    };

    const mockBrandRepo = {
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
      updateOne: jest.fn().mockImplementation((filter: any, update: any) => {
        for (const b of brandStore) {
          if (filter._id && b._id.toString() === filter._id.toString()) {
            Object.assign(b, update.$set || update);
            return Promise.resolve(b);
          }
        }
        return Promise.resolve(null);
      }),
    };

    const mockVerificationDocumentRepo = {
      create: jest.fn().mockImplementation((data: any) => {
        const doc = { ...data, _id: new Types.ObjectId() };
        verificationDocStore.push(doc);
        return Promise.resolve(doc);
      }),
    };

    const mockPermissionRepo = {
      upsertUserPermissions: jest.fn().mockImplementation((userId: string, perms: string[]) => {
        permissionStore.set(userId, { userId, permissions: perms });
        return Promise.resolve({ userId, permissions: perms });
      }),
    };

    const mockConnection = {
      client: {
        topology: {
          description: {
            type: 'Single',
            servers: new Map([['localhost:27017', { type: 'Standalone' }]]),
          },
        },
      },
    };

    beforeEach(async () => {
      userStore = new Map();
      entityStore = new Map();
      brandStore = [];
      verificationDocStore = [];
      permissionStore = new Map();

      const module: TestingModule = await Test.createTestingModule({
        providers: [
          AuthService,
          SellingEntityService,
          SellingEntityFactory,
          { provide: UserRepo, useValue: mockUserRepo },
          { provide: CustomerRepo, useValue: { getOne: jest.fn().mockResolvedValue(null), create: jest.fn().mockResolvedValue({}) } },
          { provide: SellingEntityRepo, useValue: mockSellingEntityRepo },
          { provide: BrandRepo, useValue: mockBrandRepo },
          { provide: ProductRepo, useValue: { create: jest.fn(), getOne: jest.fn(), getAll: jest.fn().mockResolvedValue([]) } },
          { provide: EntityOrderRepo, useValue: { getAll: jest.fn().mockResolvedValue([]) } },
          { provide: EscrowRepo, useValue: { getAll: jest.fn().mockResolvedValue([]) } },
          { provide: PayoutRepo, useValue: { create: jest.fn(), getAll: jest.fn().mockResolvedValue([]) } },
          { provide: VerificationDocumentRepo, useValue: mockVerificationDocumentRepo },
          { provide: PermissionRepo, useValue: mockPermissionRepo },
          { provide: SessionRepo, useValue: { create: jest.fn(), getOne: jest.fn() } },
          { provide: FileUploadsService, useValue: mockFileUploadsService },
          { provide: CACHE_SERVICE, useValue: mockCacheService },
          { provide: MAILER_SERVICE, useValue: mockMailerService },
          {
            provide: ConfigService,
            useValue: {
              get: jest.fn().mockReturnValue('test-jwt-secret'),
            },
          },
          {
            provide: JwtService,
            useValue: new JwtService({ secret: 'test-jwt-secret' }),
          },
          {
            provide: getConnectionToken(),
            useValue: mockConnection,
          },
        ],
      }).compile();

      authService = module.get<AuthService>(AuthService);
      sellingEntityService = module.get<SellingEntityService>(SellingEntityService);
    });

    it('3.1. Independent Seller registration sets sellingEntityId on User and sets status PENDING_APPROVAL', async () => {
      const ownerId = new Types.ObjectId();
      const ownerUser = {
        _id: ownerId,
        userName: 'Kareem Ahmed',
        email: 'kareem.independent@marketplace.com',
        phoneNumber: '+201012345678',
        role: RolesEnum.CUSTOMER,
        status: 'ACTIVE',
      };
      userStore.set(ownerId.toString(), ownerUser);
      userStore.set(ownerUser.email, ownerUser);

      const result = await sellingEntityService.registerIndependentSeller(ownerId.toString(), {
        tradeName: 'Kareem Tech Spot',
        phone: '+201012345678',
        nationalId: '29010101234567',
        taxNumber: 'TAX-12345',
        address: '10 Cairo St, Egypt',
        fileKey: 'verification-docs/USER/123/national_id.jpg',
      });

      expect(result).toBeDefined();
      expect(result.data.status).toBe(EntityStatusEnum.PENDING_APPROVAL);
      expect(result.data.type).toBe(EntityTypeEnum.INDEPENDENT_SELLER);

      // Verify that User was updated with sellingEntityId
      const updatedUser = userStore.get(ownerId.toString());
      expect(updatedUser.sellingEntityId).toBeDefined();
      expect(updatedUser.sellingEntityId.toString()).toBe(result.data._id.toString());
      expect(updatedUser.role).toBe(RolesEnum.SELLER);

      // Verify VerificationDocument is NOT created during registration (decoupled KYC)
      expect(verificationDocStore.length).toBe(0);
    });

    it('3.2. Dual-flow resolution: Enriches existing PENDING_APPROVAL entity instead of throwing ConflictException', async () => {
      // 1. User registers via /auth/register-seller creating a PENDING_APPROVAL entity
      const regAuthResult = await authService.registerSeller({
        userName: 'Mustafa Corp Owner',
        email: 'mustafa@corp.com',
        password: 'Password@123',
        phoneNumber: '+201012345678',
        role: RolesEnum.SELLER,
        storeName: 'Mustafa Store Initial',
      });

      expect(regAuthResult.sellingEntity.status).toBe(EntityStatusEnum.PENDING_APPROVAL);
      const initialEntityId = regAuthResult.sellingEntity.id;
      const initialUserId = regAuthResult.user._id;

      // 2. User completes corporate registration via /selling-entities/company
      const companyResult = await sellingEntityService.registerCompany(initialUserId.toString(), {
        legalName: 'Mustafa Technology SAE',
        tradeName: 'Mustafa Global Brands',
        brandName: 'MustafaTech',
        taxNumber: 'EG-TAX-98765',
        commercialRegister: 'CR-112233',
        phone: '+201012345678',
        fileKey: 'verification-docs/COMPANY/123/cr.pdf',
      });

      expect(companyResult).toBeDefined();
      // Should enrich the SAME entity ID without throwing ConflictException
      expect(companyResult.data._id.toString()).toBe(initialEntityId.toString());
      expect(companyResult.data.legalName).toBe('Mustafa Technology SAE');
      expect(companyResult.data.type).toBe(EntityTypeEnum.COMPANY);
      expect(companyResult.data.status).toBe(EntityStatusEnum.PENDING_APPROVAL);

      // Verify Brand was created with collision-free slug
      expect(brandStore.length).toBe(1);
      expect(brandStore[0].slug).toContain('mustafatech-');
      expect(brandStore[0].slug).toBe(`mustafatech-${initialEntityId.toString().slice(-6)}`.toLowerCase());

      // Verify zero VerificationDocument records were created during registration
      expect(verificationDocStore.length).toBe(0);
    });

    it('3.3. Arabic company name generates collision-free brand slug with fallback and entity ID suffix', async () => {
      const ownerId = new Types.ObjectId();
      const ownerUser = {
        _id: ownerId,
        userName: 'Ahmed Arabic',
        email: 'ahmed.arabic@marketplace.com',
        phoneNumber: '+201012345678',
        role: RolesEnum.CUSTOMER,
      };
      userStore.set(ownerId.toString(), ownerUser);

      const result = await sellingEntityService.registerCompany(ownerId.toString(), {
        companyLegalName: 'شركة النور والبركة للتجارة والاستيراد',
        tradeName: 'النور',
        brandName: 'النور',
        commercialRegisterNumber: 'CR-ARABIC-1',
        taxCardNumber: 'TAX-ARABIC-1',
        phone: '+201012345678',
        documentKey: 'verification-docs/COMPANY/456/cr.pdf',
      });

      expect(result).toBeDefined();
      expect(brandStore.length).toBe(1);
      // Because 'النور' has no Latin characters, it must safely fall back to 'brand-<suffix>'
      const expectedSuffix = result.data._id.toString().slice(-6).toLowerCase();
      expect(brandStore[0].slug).toBe(`brand-${expectedSuffix}`);
      expect(brandStore[0].name).toBe('النور');
    });

    it('3.4. Rejects duplicate store name using Safe Regex matching', async () => {
      // First company
      const owner1Id = new Types.ObjectId();
      userStore.set(owner1Id.toString(), {
        _id: owner1Id,
        email: 'owner1@store.com',
        role: RolesEnum.CUSTOMER,
      });

      await sellingEntityService.registerCompany(owner1Id.toString(), {
        legalName: 'Apex [Special] Tech Co.',
        taxNumber: 'TAX-111',
        commercialRegister: 'CR-111',
        phone: '+201012345678',
      });

      // Second company attempting to register the exact same name with special characters
      const owner2Id = new Types.ObjectId();
      userStore.set(owner2Id.toString(), {
        _id: owner2Id,
        email: 'owner2@store.com',
        role: RolesEnum.CUSTOMER,
      });

      await expect(
        sellingEntityService.registerCompany(owner2Id.toString(), {
          legalName: 'Apex [Special] Tech Co.',
          taxNumber: 'TAX-222',
          commercialRegister: 'CR-222',
          phone: '+201012345678',
        }),
      ).rejects.toThrow(ConflictException);
    });

    it('3.5. Company registration without document fields succeeds and creates zero VerificationDocument records', async () => {
      const ownerId = new Types.ObjectId();
      const ownerUser = {
        _id: ownerId,
        userName: 'Decoupled Corp Owner',
        email: 'decoupled@corp.com',
        phoneNumber: '+201012345678',
        role: RolesEnum.CUSTOMER,
      };
      userStore.set(ownerId.toString(), ownerUser);

      const result = await sellingEntityService.registerCompany(ownerId.toString(), {
        legalName: 'Decoupled Global Trade LLC',
        tradeName: 'Decoupled Electronics',
        taxNumber: 'TAX-DECOUPLED-1',
        commercialRegister: 'CR-DECOUPLED-1',
        phone: '+201012345678',
      });

      expect(result).toBeDefined();
      expect(result.data.status).toBe(EntityStatusEnum.PENDING_APPROVAL);
      expect(result.data.type).toBe(EntityTypeEnum.COMPANY);
      expect(result.data.legalName).toBe('Decoupled Global Trade LLC');
      expect(verificationDocStore.length).toBe(0);
    });

    it('3.6. Supplying legacy document fields cannot bypass the validated KYC upload pipeline', async () => {
      const ownerId = new Types.ObjectId();
      const ownerUser = {
        _id: ownerId,
        userName: 'Legacy Param Seller',
        email: 'legacy@seller.com',
        phoneNumber: '+201012345678',
        role: RolesEnum.CUSTOMER,
      };
      userStore.set(ownerId.toString(), ownerUser);

      // Caller attempts to supply legacy fileKey during registration
      const result = await sellingEntityService.registerIndependentSeller(ownerId.toString(), {
        tradeName: 'Legacy Bypass Store',
        phone: '+201012345678',
        fileKey: 'verification-docs/USER/bypass/national_id.jpg',
      });

      expect(result).toBeDefined();
      expect(result.data.status).toBe(EntityStatusEnum.PENDING_APPROVAL);
      // Even with fileKey supplied, zero VerificationDocuments are created
      expect(verificationDocStore.length).toBe(0);
    });
  });
});
