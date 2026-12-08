import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { ValidationPipe, ArgumentMetadata, ConflictException } from '@nestjs/common';
import { RegisterSellerAuthDto } from '../dto/register-seller-auth.dto';
import { RolesEnum } from '../../../common/enums/roles';
import { EntityTypeEnum } from '../../../common/enums/entity-type.enum';
import { EntityStatusEnum } from '../../../common/enums/entity-status.enum';
import { AuthService } from '../auth.service';
import { Test, TestingModule } from '@nestjs/testing';
import { UserRepo } from '../../../models/user/user.repository';
import { SellingEntityRepo } from '../../../models/selling-entity/selling-entity.repository';
import { CustomerRepo } from '../../../models/customer/customer.repository';
import { SessionRepo } from '../../../models/session/session.repository';
import { PermissionRepo } from '../../../models/permission/permission.repository';
import { VerificationDocumentRepo } from '../../../models/verification-document/verification-document.repository';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { CACHE_SERVICE } from '../../../shared/cache/interfaces/cache-service.interface';
import { MAILER_SERVICE } from '../../../shared/mailer/interfaces/mailer.interface';
import { Types } from 'mongoose';

describe('Seller Registration DTO & Validation Pipeline (Strict RolesEnum Driven)', () => {
  const pipe = new ValidationPipe({ whitelist: true, transform: true });
  const metadata: ArgumentMetadata = {
    type: 'body',
    metatype: RegisterSellerAuthDto,
  };

  const validBaseMerchant = {
    userName: 'Kareem Merchant',
    email: 'kareem@merchant.com',
    password: 'SecurePassword123!',
    phoneNumber: '+201012345678',
    storeName: 'Kareem Electronics',
    description: 'Selling consumer electronics',
  };

  describe('1. Class-Validator Conditional Validation (ValidateIf strictly on role)', () => {
    it('1.1. Should pass validation for SELLER without tax number or documentUrl', async () => {
      const dto = plainToInstance(RegisterSellerAuthDto, {
        ...validBaseMerchant,
        role: RolesEnum.SELLER,
      });

      const errors = await validate(dto);
      expect(errors.length).toBe(0);
    });

    it('1.2. Should pass validation for SELLER even if tax number or documentUrl are optionally provided', async () => {
      const dto = plainToInstance(RegisterSellerAuthDto, {
        ...validBaseMerchant,
        role: RolesEnum.SELLER,
        taxOrCommercialNumber: 'OPTIONAL-12345',
        documentUrl: 'https://example.com/id.pdf',
      });

      const errors = await validate(dto);
      expect(errors.length).toBe(0);
    });

    it('1.3. Should fail validation for COMPANY_ADMIN if taxOrCommercialNumber is missing', async () => {
      const dto = plainToInstance(RegisterSellerAuthDto, {
        ...validBaseMerchant,
        role: RolesEnum.COMPANY_ADMIN,
        documentUrl: 'https://example.com/commercial_register.pdf',
      });

      const errors = await validate(dto);
      expect(errors.length).toBeGreaterThan(0);
      const taxError = errors.find((e) => e.property === 'taxOrCommercialNumber');
      expect(taxError).toBeDefined();
      expect(taxError?.constraints?.isNotEmpty).toBe('الرقم الضريبي أو السجل التجاري مطلوب للشركات');
    });

    it('1.4. Should pass validation for COMPANY_ADMIN when documentUrl is omitted (decoupled KYC)', async () => {
      const dto = plainToInstance(RegisterSellerAuthDto, {
        ...validBaseMerchant,
        role: RolesEnum.COMPANY_ADMIN,
        taxOrCommercialNumber: 'CR-99887766',
      });

      const errors = await validate(dto);
      expect(errors.length).toBe(0);
    });

    it('1.5. Should pass validation for COMPANY_ADMIN when all corporate compliance fields are provided', async () => {
      const dto = plainToInstance(RegisterSellerAuthDto, {
        ...validBaseMerchant,
        role: RolesEnum.COMPANY_ADMIN,
        taxOrCommercialNumber: 'TAX-REG-10203040',
        documentUrl: 'https://cdn.marketplace.com/legal/tax_card.pdf',
      });

      const errors = await validate(dto);
      expect(errors.length).toBe(0);
    });

    it('1.6. Should reject unauthorized roles (e.g. customer, admin)', async () => {
      const dto = plainToInstance(RegisterSellerAuthDto, {
        ...validBaseMerchant,
        role: 'customer' as any,
      });

      const errors = await validate(dto);
      expect(errors.length).toBeGreaterThan(0);
      const roleError = errors.find((e) => e.property === 'role');
      expect(roleError).toBeDefined();
      expect(roleError?.constraints?.isIn).toContain('الدور المطلوب يجب أن يكون seller أو company_admin فقط');
    });
  });

  describe('2. ValidationPipe Pipeline Execution', () => {
    const strictPipe = new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    });

    it('2.1. Transforms and passes valid SELLER payload with lowercase string', async () => {
      const payload = {
        ...validBaseMerchant,
        role: 'seller',
      };

      const result = await pipe.transform(payload, metadata);
      expect(result).toBeInstanceOf(RegisterSellerAuthDto);
      expect(result.role).toBe(RolesEnum.SELLER);
      expect(result.taxOrCommercialNumber).toBeUndefined();
    });

    it('2.2. Throws BadRequestException for COMPANY_ADMIN payload missing taxOrCommercialNumber', async () => {
      const payload = {
        ...validBaseMerchant,
        role: 'company_admin',
        documentUrl: 'https://example.com/doc.pdf',
      };

      await expect(pipe.transform(payload, metadata)).rejects.toThrow();
    });

    it('2.3. Successfully transforms COMPANY_ADMIN payload when documentUrl is omitted (decoupled KYC)', async () => {
      const payload = {
        ...validBaseMerchant,
        role: 'company_admin',
        taxOrCommercialNumber: '123-456',
      };

      const result = await pipe.transform(payload, metadata);
      expect(result).toBeInstanceOf(RegisterSellerAuthDto);
      expect(result.role).toBe(RolesEnum.COMPANY_ADMIN);
      expect(result.taxOrCommercialNumber).toBe('123-456');
      expect(result.documentUrl).toBeUndefined();
    });

    it('2.4. Successfully passes frontend payload containing businessType and forbidNonWhitelisted: true', async () => {
      const frontendPayload = {
        userName: 'Ahmed Ali',
        email: 'ahmed@store.com',
        password: 'Password@123',
        phoneNumber: '+201012345678',
        gender: 'male',
        role: 'SELLER',
        storeName: 'Al-Amal Electronics',
        description: 'Retailer of smartphones and gadgets',
        businessType: 'INDEPENDENT_SELLER',
        taxOrCommercialNumber: '',
        documentUrl: '',
      };

      const result = await strictPipe.transform(frontendPayload, metadata);
      expect(result).toBeInstanceOf(RegisterSellerAuthDto);
      expect(result.role).toBe(RolesEnum.SELLER);
      expect(result.businessType).toBe('INDEPENDENT_SELLER');
      expect(result.storeName).toBe('Al-Amal Electronics');
    });

    it('2.5. Accepts payload when role is omitted and businessType is provided', async () => {
      const companyPayload = {
        userName: 'Corporate Admin',
        email: 'corp@admin.com',
        password: 'Password@123',
        phoneNumber: '+201012345678',
        storeName: 'Big Enterprise LLC',
        businessType: 'COMPANY',
        taxOrCommercialNumber: 'CR-998877',
        documentUrl: 'https://example.com/cr.pdf',
      };

      const result = await strictPipe.transform(companyPayload, metadata);
      expect(result).toBeInstanceOf(RegisterSellerAuthDto);
      expect(result.businessType).toBe('COMPANY');
      expect(result.taxOrCommercialNumber).toBe('CR-998877');
    });
  });

  describe('3. AuthService.registerSeller Tier Resolution based on Role', () => {
    let authService: AuthService;
    let sellingEntityRepoMock: any;
    let userRepoMock: any;
    let verificationDocRepoMock: any;

    beforeEach(async () => {
      sellingEntityRepoMock = {
        getOne: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockImplementation((data) =>
          Promise.resolve({ _id: new Types.ObjectId(), ...data }),
        ),
        updateOne: jest.fn().mockResolvedValue({}),
      };

      userRepoMock = {
        getOne: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockImplementation((data) =>
          Promise.resolve({
            _id: new Types.ObjectId(),
            ...data,
            toObject() {
              const { toObject, ...rest } = this;
              return rest;
            },
          }),
        ),
      };

      verificationDocRepoMock = {
        create: jest.fn().mockImplementation((data) =>
          Promise.resolve({ _id: new Types.ObjectId(), ...data }),
        ),
      };

      const module: TestingModule = await Test.createTestingModule({
        providers: [
          AuthService,
          { provide: UserRepo, useValue: userRepoMock },
          { provide: SellingEntityRepo, useValue: sellingEntityRepoMock },
          { provide: VerificationDocumentRepo, useValue: verificationDocRepoMock },
          { provide: CustomerRepo, useValue: { getOne: jest.fn() } },
          { provide: SessionRepo, useValue: { updateMany: jest.fn() } },
          { provide: PermissionRepo, useValue: { upsertUserPermissions: jest.fn() } },
          { provide: JwtService, useValue: { signAsync: jest.fn() } },
          { provide: ConfigService, useValue: { get: jest.fn() } },
          { provide: CACHE_SERVICE, useValue: { get: jest.fn(), set: jest.fn(), del: jest.fn() } },
          { provide: MAILER_SERVICE, useValue: { send: jest.fn().mockResolvedValue(undefined) } },
        ],
      }).compile();

      authService = module.get<AuthService>(AuthService);
    });

    it('3.1. Resolves SELLER role to INDEPENDENT_SELLER type and null tax details', async () => {
      const dto: RegisterSellerAuthDto = {
        ...validBaseMerchant,
        role: RolesEnum.SELLER,
      };

      const response = await authService.registerSeller(dto);

      expect(response.message).toContain('تم تسجيل المتجر بنجاح');
      expect(sellingEntityRepoMock.create).toHaveBeenCalledWith(
        expect.objectContaining({
          type: EntityTypeEnum.INDEPENDENT_SELLER,
          status: EntityStatusEnum.PENDING_APPROVAL,
          documentUrl: null,
          businessDetails: expect.objectContaining({
            taxNumber: null,
            commercialRegister: null,
          }),
        }),
      );
      expect(verificationDocRepoMock.create).not.toHaveBeenCalled();
    });

    it('3.2. Resolves COMPANY_ADMIN role to COMPANY type and stored commercial details', async () => {
      const dto: RegisterSellerAuthDto = {
        ...validBaseMerchant,
        role: RolesEnum.COMPANY_ADMIN,
        taxOrCommercialNumber: 'TAX-998877',
        documentUrl: 'https://cdn.example.com/company_cr.pdf',
      };

      const response = await authService.registerSeller(dto);

      expect(response.message).toContain('تم تسجيل المتجر بنجاح');
      expect(sellingEntityRepoMock.create).toHaveBeenCalledWith(
        expect.objectContaining({
          type: EntityTypeEnum.COMPANY,
          status: EntityStatusEnum.PENDING_APPROVAL,
          documentUrl: 'https://cdn.example.com/company_cr.pdf',
          businessDetails: expect.objectContaining({
            taxNumber: 'TAX-998877',
            commercialRegister: 'TAX-998877',
          }),
        }),
      );
      expect(verificationDocRepoMock.create).not.toHaveBeenCalled();
    });

    it('3.3. Resolves businessType COMPANY to COMPANY entity type even when role is not explicitly specified', async () => {
      const dto: RegisterSellerAuthDto = {
        ...validBaseMerchant,
        businessType: 'COMPANY',
        taxOrCommercialNumber: 'TAX-112233',
        documentUrl: 'https://cdn.example.com/company_cr.pdf',
      } as any;

      const response = await authService.registerSeller(dto);

      expect(response.message).toContain('تم تسجيل المتجر بنجاح');
      expect(sellingEntityRepoMock.create).toHaveBeenCalledWith(
        expect.objectContaining({
          type: EntityTypeEnum.COMPANY,
          status: EntityStatusEnum.PENDING_APPROVAL,
          documentUrl: 'https://cdn.example.com/company_cr.pdf',
          businessDetails: expect.objectContaining({
            taxNumber: 'TAX-112233',
            commercialRegister: 'TAX-112233',
          }),
        }),
      );
      expect(verificationDocRepoMock.create).not.toHaveBeenCalled();
    });

    it('3.4. Company registration without document fields succeeds with status PENDING_APPROVAL and creates zero VerificationDocument records', async () => {
      const dto: RegisterSellerAuthDto = {
        ...validBaseMerchant,
        role: RolesEnum.COMPANY_ADMIN,
        taxOrCommercialNumber: 'TAX-DECOUPLED-999',
        // No documentUrl, fileKey, or documentKey
      };

      const response = await authService.registerSeller(dto);

      expect(response.message).toContain('تم تسجيل المتجر بنجاح');
      expect(response.sellingEntity.status).toBe(EntityStatusEnum.PENDING_APPROVAL);
      expect(sellingEntityRepoMock.create).toHaveBeenCalledWith(
        expect.objectContaining({
          type: EntityTypeEnum.COMPANY,
          status: EntityStatusEnum.PENDING_APPROVAL,
          documentUrl: null,
          businessDetails: expect.objectContaining({
            taxNumber: 'TAX-DECOUPLED-999',
          }),
        }),
      );
      // Explicitly proves DEFECT-KYC-02 resolution: zero VerificationDocuments created
      expect(verificationDocRepoMock.create).not.toHaveBeenCalled();
    });

    it('3.5. Supplying legacy document fields cannot bypass the validated KYC upload pipeline', async () => {
      const dto: RegisterSellerAuthDto = {
        ...validBaseMerchant,
        role: RolesEnum.COMPANY_ADMIN,
        taxOrCommercialNumber: 'TAX-LEGACY-888',
        documentUrl: 'verification-docs/COMPANY/123/cr.pdf',
      };

      const response = await authService.registerSeller(dto);

      expect(response.message).toContain('تم تسجيل المتجر بنجاح');
      // Even when legacy documentUrl is supplied, registration never creates VerificationDocument
      expect(verificationDocRepoMock.create).not.toHaveBeenCalled();
    });

    it('3.6. Independent seller registration without document fields succeeds and does not create VerificationDocument', async () => {
      const dto: RegisterSellerAuthDto = {
        ...validBaseMerchant,
        role: RolesEnum.SELLER,
        storeName: 'Independent Store Clean',
      };

      const response = await authService.registerSeller(dto);

      expect(response.message).toContain('تم تسجيل المتجر بنجاح');
      expect(response.sellingEntity.status).toBe(EntityStatusEnum.PENDING_APPROVAL);
      expect(verificationDocRepoMock.create).not.toHaveBeenCalled();
    });

    it('3.7. Existing registration validation still rejects duplicate email with ConflictException', async () => {
      userRepoMock.getOne.mockResolvedValueOnce({
        _id: new Types.ObjectId(),
        email: validBaseMerchant.email.toLowerCase(),
      });

      const dto: RegisterSellerAuthDto = {
        ...validBaseMerchant,
        role: RolesEnum.SELLER,
      };

      await expect(authService.registerSeller(dto)).rejects.toThrow(ConflictException);
      expect(sellingEntityRepoMock.create).not.toHaveBeenCalled();
    });

    it('3.8. Existing registration validation still rejects duplicate storeName with ConflictException', async () => {
      sellingEntityRepoMock.getOne.mockResolvedValueOnce({
        _id: new Types.ObjectId(),
        legalName: validBaseMerchant.storeName,
      });

      const dto: RegisterSellerAuthDto = {
        ...validBaseMerchant,
        role: RolesEnum.SELLER,
      };

      await expect(authService.registerSeller(dto)).rejects.toThrow(ConflictException);
      expect(sellingEntityRepoMock.create).not.toHaveBeenCalled();
    });
  });
});
