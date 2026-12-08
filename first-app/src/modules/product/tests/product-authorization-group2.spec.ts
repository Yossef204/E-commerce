import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Types } from 'mongoose';
import { ProductController } from '../product.controller';
import { ProductService } from '../product.service';
import { RolesGuard } from '../../../common/guards/roles.guard';
import { RolesEnum } from '../../../common/enums/roles';
import { ProductApprovalStatusEnum } from '../../../common/enums/product-approval-status.enum';
import { ProductTypeEnum } from '../../../common/enums/product-type.enum';
import { ROLES_KEY } from '../../../common/decorators/role.decorators';
import { AUTHENTICATED_REQUEST_SYMBOL } from '../../../common/guards/authentication.guard';

describe('Group 2: Authorization, Roles & Protected Routes', () => {
  let controller: ProductController;
  let service: ProductService;
  let mockProductRepo: any;
  let mockInventoryRepo: any;
  let mockJwtService: any;
  let mockConfigService: any;
  let mockCacheService: any;
  let mockConnection: any;
  let mockUserModel: any;
  let rolesGuard: RolesGuard;
  let reflector: Reflector;

  const mockAdminId = new Types.ObjectId().toString();
  const mockSellerAEntityId = new Types.ObjectId().toString();
  const mockSellerBEntityId = new Types.ObjectId().toString();
  const mockProductId = new Types.ObjectId().toString();

  const adminUser = {
    id: mockAdminId,
    sub: mockAdminId,
    role: RolesEnum.ADMIN,
    tokenVersion: 1,
  };

  const superAdminUser = {
    id: mockAdminId,
    sub: mockAdminId,
    role: RolesEnum.SUPER_ADMIN,
    tokenVersion: 1,
  };

  const sellerAUser = {
    id: new Types.ObjectId().toString(),
    sub: new Types.ObjectId().toString(),
    role: RolesEnum.SELLER,
    sellingEntityId: mockSellerAEntityId,
    tokenVersion: 1,
  };

  const sellerBUser = {
    id: new Types.ObjectId().toString(),
    sub: new Types.ObjectId().toString(),
    role: RolesEnum.SELLER,
    sellingEntityId: mockSellerBEntityId,
    tokenVersion: 1,
  };

  const customerUser = {
    id: new Types.ObjectId().toString(),
    sub: new Types.ObjectId().toString(),
    role: RolesEnum.CUSTOMER,
    tokenVersion: 1,
  };

  beforeEach(() => {
    reflector = new Reflector();
    rolesGuard = new RolesGuard(reflector);

    mockProductRepo = {
      model: {
        findById: jest.fn().mockReturnThis(),
        populate: jest.fn().mockReturnThis(),
        exec: jest.fn(),
      },
      getAll: jest.fn().mockResolvedValue([]),
    };

    mockInventoryRepo = {
      findByProductIds: jest.fn().mockResolvedValue([]),
    };

    service = new ProductService(
      mockProductRepo,
      mockInventoryRepo,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );

    mockJwtService = {
      verifyAsync: jest.fn(),
    };

    mockConfigService = {
      get: jest.fn().mockReturnValue('test_jwt_secret_key_123'),
    };

    mockCacheService = {
      get: jest.fn().mockResolvedValue(null),
      set: jest.fn().mockResolvedValue(undefined),
    };

    mockUserModel = {
      findById: jest.fn().mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue({ tokenVersion: 1, status: 'ACTIVE' }),
        }),
      }),
    };

    mockConnection = {
      readyState: 1,
      models: {
        User: mockUserModel,
      },
    };

    controller = new ProductController(
      service,
      mockJwtService,
      mockConfigService,
      mockCacheService,
      mockConnection,
    );
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  // =========================================================================
  // 1. Administrative Route Guarding (GET /products, GET /products/all, GET /products/admin/pending)
  // =========================================================================
  describe('1. Administrative Route Guarding', () => {
    it('findAll should have Roles metadata configured for ADMIN and SUPER_ADMIN', () => {
      const requiredRoles = reflector.get<(RolesEnum | string)[]>(
        ROLES_KEY,
        controller.findAll,
      );
      expect(requiredRoles).toBeDefined();
      expect(requiredRoles).toContain(RolesEnum.ADMIN);
      expect(requiredRoles).toContain(RolesEnum.SUPER_ADMIN);
    });

    it('getAllProducts should have Roles metadata configured for ADMIN and SUPER_ADMIN', () => {
      const requiredRoles = reflector.get<(RolesEnum | string)[]>(
        ROLES_KEY,
        controller.getAllProducts,
      );
      expect(requiredRoles).toBeDefined();
      expect(requiredRoles).toContain(RolesEnum.ADMIN);
      expect(requiredRoles).toContain(RolesEnum.SUPER_ADMIN);
    });

    it('findPending should have Roles metadata configured for ADMIN and SUPER_ADMIN', () => {
      const requiredRoles = reflector.get<(RolesEnum | string)[]>(
        ROLES_KEY,
        controller.findPending,
      );
      expect(requiredRoles).toBeDefined();
      expect(requiredRoles).toContain(RolesEnum.ADMIN);
      expect(requiredRoles).toContain(RolesEnum.SUPER_ADMIN);
    });

    it('RolesGuard allows ADMIN and SUPER_ADMIN on findAll', async () => {
      const createMockContext = (user: any) =>
        ({
          getHandler: () => controller.findAll,
          getClass: () => ProductController,
          switchToHttp: () => ({
            getRequest: () => ({ user }),
          }),
        }) as any;

      await expect(rolesGuard.canActivate(createMockContext(adminUser))).resolves.toBe(true);
      await expect(rolesGuard.canActivate(createMockContext(superAdminUser))).resolves.toBe(true);
    });

    it('RolesGuard strictly rejects SELLER and CUSTOMER with ForbiddenException on findAll', async () => {
      const createMockContext = (user: any) =>
        ({
          getHandler: () => controller.findAll,
          getClass: () => ProductController,
          switchToHttp: () => ({
            getRequest: () => ({ user }),
          }),
        }) as any;

      await expect(rolesGuard.canActivate(createMockContext(sellerAUser))).rejects.toThrow(
        ForbiddenException,
      );
      await expect(rolesGuard.canActivate(createMockContext(customerUser))).rejects.toThrow(
        ForbiddenException,
      );
    });
  });

  // =========================================================================
  // 2. Entity Ownership & Role Validation (GET /products/entity/:sellingEntityId)
  // =========================================================================
  describe('2. Entity Ownership & Role Validation (GET /products/entity/:sellingEntityId)', () => {
    it('allows Platform Admin (ADMIN / SUPER_ADMIN) to view any entity products', async () => {
      jest.spyOn(service, 'findEntityProducts').mockResolvedValue({ success: true, data: [] } as any);

      const adminReq = { user: adminUser };
      await expect(
        controller.findEntityProducts(mockSellerAEntityId, adminReq),
      ).resolves.toBeDefined();

      const superAdminReq = { user: superAdminUser };
      await expect(
        controller.findEntityProducts(mockSellerAEntityId, superAdminReq),
      ).resolves.toBeDefined();
    });

    it('allows Seller to view their OWN entity products', async () => {
      jest.spyOn(service, 'findEntityProducts').mockResolvedValue({ success: true, data: [] } as any);

      const sellerAReq = { user: sellerAUser };
      const result = await controller.findEntityProducts(mockSellerAEntityId, sellerAReq);
      expect(result).toBeDefined();
    });

    it('strictly forbids Seller from viewing another entity products (IDOR defense)', async () => {
      const sellerAReq = { user: sellerAUser };
      await expect(
        controller.findEntityProducts(mockSellerBEntityId, sellerAReq),
      ).rejects.toThrow(ForbiddenException);
    });

    it('strictly forbids Seller with missing or null sellingEntityId', async () => {
      const unlinkedSellerReq = {
        user: { id: 'user_123', role: RolesEnum.SELLER, sellingEntityId: null },
      };
      await expect(
        controller.findEntityProducts(mockSellerAEntityId, unlinkedSellerReq),
      ).rejects.toThrow(ForbiddenException);
    });

    it('strictly forbids Customer from accessing entity products endpoint', async () => {
      const customerReq = { user: customerUser };
      await expect(
        controller.findEntityProducts(mockSellerAEntityId, customerReq),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  // =========================================================================
  // 3. Optional JWT Authentication & Visibility for Product Details (GET /products/:id)
  // =========================================================================
  describe('3. Optional JWT Authentication & Product Details Visibility', () => {
    const createProductDoc = (status: ProductApprovalStatusEnum, ownerEntityId: string) => ({
      _id: new Types.ObjectId(mockProductId),
      title: 'Sample Product',
      approvalStatus: status,
      sellingEntityId: {
        _id: new Types.ObjectId(ownerEntityId),
        tradeName: 'Owner Store',
        legalName: 'Owner LLC',
      },
      categoryId: { _id: new Types.ObjectId(), name: 'Electronics' },
      brandId: { _id: new Types.ObjectId(), name: 'TechBrand' },
      variants: [{ sku: 'SKU-001', price: 100, isActive: true }],
      rejectionReason: 'Poor image quality',
      toObject() {
        return this;
      },
    });

    it('APPROVED product: returns 200 OK for anonymous visitor without token', async () => {
      const approvedDoc = createProductDoc(ProductApprovalStatusEnum.APPROVED, mockSellerAEntityId);
      mockProductRepo.model.exec.mockResolvedValue(approvedDoc);

      const result = await controller.findById(mockProductId, undefined);
      expect(result.success).toBe(true);
      expect(result.data.title).toBe('Sample Product');
      // Public viewer must never receive rejectionReason
      expect(result.data.rejectionReason).toBeUndefined();
    });

    it('APPROVED product: returns 200 OK for customer with valid token', async () => {
      const approvedDoc = createProductDoc(ProductApprovalStatusEnum.APPROVED, mockSellerAEntityId);
      mockProductRepo.model.exec.mockResolvedValue(approvedDoc);
      mockJwtService.verifyAsync.mockResolvedValue(customerUser);

      const req = { headers: { authorization: 'Bearer valid_customer_jwt' } };
      const result = await controller.findById(mockProductId, req);
      expect(result.success).toBe(true);
      expect(result.data.rejectionReason).toBeUndefined();
    });

    it('APPROVED product: returns 200 OK even if an expired/invalid token is passed (falls back to public)', async () => {
      const approvedDoc = createProductDoc(ProductApprovalStatusEnum.APPROVED, mockSellerAEntityId);
      mockProductRepo.model.exec.mockResolvedValue(approvedDoc);
      mockJwtService.verifyAsync.mockRejectedValue(new Error('jwt expired'));

      const req = { headers: { authorization: 'Bearer expired_or_tampered_jwt' } };
      const result = await controller.findById(mockProductId, req);
      expect(result.success).toBe(true);
      expect(result.data.rejectionReason).toBeUndefined();
    });

    it('PENDING_APPROVAL product: returns 404 for anonymous visitor without token', async () => {
      const pendingDoc = createProductDoc(ProductApprovalStatusEnum.PENDING_APPROVAL, mockSellerAEntityId);
      mockProductRepo.model.exec.mockResolvedValue(pendingDoc);

      await expect(controller.findById(mockProductId, undefined)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('PENDING_APPROVAL product: returns 404 for visitor with invalid/expired token (no privilege grant)', async () => {
      const pendingDoc = createProductDoc(ProductApprovalStatusEnum.PENDING_APPROVAL, mockSellerAEntityId);
      mockProductRepo.model.exec.mockResolvedValue(pendingDoc);
      mockJwtService.verifyAsync.mockRejectedValue(new Error('invalid token signature'));

      const req = { headers: { authorization: 'Bearer forged_or_invalid_jwt' } };
      await expect(controller.findById(mockProductId, req)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('PENDING_APPROVAL product: returns 404 for customer visitor', async () => {
      const pendingDoc = createProductDoc(ProductApprovalStatusEnum.PENDING_APPROVAL, mockSellerAEntityId);
      mockProductRepo.model.exec.mockResolvedValue(pendingDoc);
      mockJwtService.verifyAsync.mockResolvedValue(customerUser);

      const req = { headers: { authorization: 'Bearer customer_jwt' } };
      await expect(controller.findById(mockProductId, req)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('PENDING_APPROVAL product: returns 404 for unrelated seller (Seller B)', async () => {
      const pendingDoc = createProductDoc(ProductApprovalStatusEnum.PENDING_APPROVAL, mockSellerAEntityId);
      mockProductRepo.model.exec.mockResolvedValue(pendingDoc);
      mockJwtService.verifyAsync.mockResolvedValue(sellerBUser);

      const req = { headers: { authorization: 'Bearer seller_b_jwt' } };
      await expect(controller.findById(mockProductId, req)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('PENDING_APPROVAL product: allows Active Owner Seller (Seller A) with current tokenVersion to view product', async () => {
      const pendingDoc = createProductDoc(ProductApprovalStatusEnum.PENDING_APPROVAL, mockSellerAEntityId);
      mockProductRepo.model.exec.mockResolvedValue(pendingDoc);
      mockJwtService.verifyAsync.mockResolvedValue(sellerAUser);
      mockUserModel.findById.mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue({ tokenVersion: 1, status: 'ACTIVE' }),
        }),
      });

      const req = { headers: { authorization: 'Bearer seller_a_jwt' } };
      const result = await controller.findById(mockProductId, req);
      expect(result.success).toBe(true);
      expect(result.data.title).toBe('Sample Product');
    });

    it('PENDING_APPROVAL product: allows Active Platform Admin with current tokenVersion to view product', async () => {
      const pendingDoc = createProductDoc(ProductApprovalStatusEnum.PENDING_APPROVAL, mockSellerAEntityId);
      mockProductRepo.model.exec.mockResolvedValue(pendingDoc);
      mockJwtService.verifyAsync.mockResolvedValue(adminUser);
      mockUserModel.findById.mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue({ tokenVersion: 1, status: 'ACTIVE' }),
        }),
      });

      const req = { headers: { authorization: 'Bearer admin_jwt' } };
      const result = await controller.findById(mockProductId, req);
      expect(result.success).toBe(true);
      expect(result.data.title).toBe('Sample Product');
    });

    it('SEC-01: Owner token with STALE tokenVersion receives 404 for non-approved products', async () => {
      const pendingDoc = createProductDoc(ProductApprovalStatusEnum.PENDING_APPROVAL, mockSellerAEntityId);
      mockProductRepo.model.exec.mockResolvedValue(pendingDoc);
      // Token has tokenVersion: 1
      mockJwtService.verifyAsync.mockResolvedValue({ ...sellerAUser, tokenVersion: 1 });
      // Database has tokenVersion: 2 (session revoked via logout / password reset)
      mockUserModel.findById.mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue({ tokenVersion: 2, status: 'ACTIVE' }),
        }),
      });

      const req = { headers: { authorization: 'Bearer stale_owner_jwt' } };
      await expect(controller.findById(mockProductId, req)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('SEC-01: Admin token with STALE tokenVersion receives 404 for non-approved products', async () => {
      const pendingDoc = createProductDoc(ProductApprovalStatusEnum.PENDING_APPROVAL, mockSellerAEntityId);
      mockProductRepo.model.exec.mockResolvedValue(pendingDoc);
      // Admin Token has tokenVersion: 1
      mockJwtService.verifyAsync.mockResolvedValue({ ...adminUser, tokenVersion: 1 });
      // Database has tokenVersion: 3 (admin revoked)
      mockUserModel.findById.mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue({ tokenVersion: 3, status: 'ACTIVE' }),
        }),
      });

      const req = { headers: { authorization: 'Bearer stale_admin_jwt' } };
      await expect(controller.findById(mockProductId, req)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('SEC-01: SUSPENDED or BLOCKED owner receives 404 for non-approved products', async () => {
      const pendingDoc = createProductDoc(ProductApprovalStatusEnum.PENDING_APPROVAL, mockSellerAEntityId);
      mockProductRepo.model.exec.mockResolvedValue(pendingDoc);
      mockJwtService.verifyAsync.mockResolvedValue(sellerAUser);
      mockUserModel.findById.mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue({ tokenVersion: 1, status: 'SUSPENDED' }),
        }),
      });

      const req = { headers: { authorization: 'Bearer suspended_seller_jwt' } };
      await expect(controller.findById(mockProductId, req)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('SEC-01: SUSPENDED or BLOCKED admin receives 404 for non-approved products', async () => {
      const pendingDoc = createProductDoc(ProductApprovalStatusEnum.PENDING_APPROVAL, mockSellerAEntityId);
      mockProductRepo.model.exec.mockResolvedValue(pendingDoc);
      mockJwtService.verifyAsync.mockResolvedValue(adminUser);
      mockUserModel.findById.mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue({ tokenVersion: 1, status: 'BLOCKED' }),
        }),
      });

      const req = { headers: { authorization: 'Bearer blocked_admin_jwt' } };
      await expect(controller.findById(mockProductId, req)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('SEC-01: untrusted pre-populated req.user without AUTHENTICATED_REQUEST_SYMBOL is NOT trusted', async () => {
      const pendingDoc = createProductDoc(ProductApprovalStatusEnum.PENDING_APPROVAL, mockSellerAEntityId);
      mockProductRepo.model.exec.mockResolvedValue(pendingDoc);

      // Attempt to spoof req.user without passing authentication guard verification symbol
      const req = { user: adminUser };
      await expect(controller.findById(mockProductId, req)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('SEC-01: pre-authenticated req.user WITH AUTHENTICATED_REQUEST_SYMBOL is trusted', async () => {
      const pendingDoc = createProductDoc(ProductApprovalStatusEnum.PENDING_APPROVAL, mockSellerAEntityId);
      mockProductRepo.model.exec.mockResolvedValue(pendingDoc);

      // req.user was verified by AuthenticationGuard in this exact request lifecycle
      const req = {
        user: adminUser,
        [AUTHENTICATED_REQUEST_SYMBOL]: true,
      };
      const result = await controller.findById(mockProductId, req);
      expect(result.success).toBe(true);
      expect(result.data.title).toBe('Sample Product');
    });

    it('REJECTED product: returns 404 for public and unrelated users', async () => {
      const rejectedDoc = createProductDoc(ProductApprovalStatusEnum.REJECTED, mockSellerAEntityId);
      mockProductRepo.model.exec.mockResolvedValue(rejectedDoc);

      // Anonymous
      await expect(controller.findById(mockProductId, undefined)).rejects.toThrow(NotFoundException);

      // Customer
      mockJwtService.verifyAsync.mockResolvedValue(customerUser);
      await expect(
        controller.findById(mockProductId, { headers: { authorization: 'Bearer c_jwt' } }),
      ).rejects.toThrow(NotFoundException);

      // Unrelated Seller
      mockJwtService.verifyAsync.mockResolvedValue(sellerBUser);
      await expect(
        controller.findById(mockProductId, { headers: { authorization: 'Bearer sb_jwt' } }),
      ).rejects.toThrow(NotFoundException);
    });

    it('REJECTED product: reveals rejectionReason ONLY to product owner and platform admin', async () => {
      const rejectedDoc = createProductDoc(ProductApprovalStatusEnum.REJECTED, mockSellerAEntityId);
      mockProductRepo.model.exec.mockResolvedValue(rejectedDoc);

      // Owner Seller
      mockJwtService.verifyAsync.mockResolvedValue(sellerAUser);
      const ownerResult = await controller.findById(mockProductId, {
        headers: { authorization: 'Bearer sa_jwt' },
      });
      expect(ownerResult.success).toBe(true);
      expect(ownerResult.data.rejectionReason).toBe('Poor image quality');

      // Platform Admin
      mockJwtService.verifyAsync.mockResolvedValue(adminUser);
      const adminResult = await controller.findById(mockProductId, {
        headers: { authorization: 'Bearer admin_jwt' },
      });
      expect(adminResult.success).toBe(true);
      expect(adminResult.data.rejectionReason).toBe('Poor image quality');
    });

    it('SEC-01: missing account status returns null context (404 on pending product)', async () => {
      const pendingDoc = createProductDoc(ProductApprovalStatusEnum.PENDING_APPROVAL, mockSellerAEntityId);
      mockProductRepo.model.exec.mockResolvedValue(pendingDoc);
      mockUserModel.findById.mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue({ tokenVersion: 1 }),
        }),
      });
      mockJwtService.verifyAsync.mockResolvedValue(adminUser);

      const req = { headers: { authorization: 'Bearer admin_jwt' } };
      await expect(controller.findById(mockProductId, req)).rejects.toThrow(NotFoundException);
    });

    it('SEC-01: null account status returns null context (404 on pending product)', async () => {
      const pendingDoc = createProductDoc(ProductApprovalStatusEnum.PENDING_APPROVAL, mockSellerAEntityId);
      mockProductRepo.model.exec.mockResolvedValue(pendingDoc);
      mockUserModel.findById.mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue({ tokenVersion: 1, status: null }),
        }),
      });
      mockJwtService.verifyAsync.mockResolvedValue(adminUser);

      const req = { headers: { authorization: 'Bearer admin_jwt' } };
      await expect(controller.findById(mockProductId, req)).rejects.toThrow(NotFoundException);
    });

    it('SEC-01: empty account status string returns null context (404 on pending product)', async () => {
      const pendingDoc = createProductDoc(ProductApprovalStatusEnum.PENDING_APPROVAL, mockSellerAEntityId);
      mockProductRepo.model.exec.mockResolvedValue(pendingDoc);
      mockUserModel.findById.mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue({ tokenVersion: 1, status: '' }),
        }),
      });
      mockJwtService.verifyAsync.mockResolvedValue(adminUser);

      const req = { headers: { authorization: 'Bearer admin_jwt' } };
      await expect(controller.findById(mockProductId, req)).rejects.toThrow(NotFoundException);
    });

    it('normalizes JWT payload with only id field (no sub) to grant privileged context', async () => {
      const pendingDoc = createProductDoc(ProductApprovalStatusEnum.PENDING_APPROVAL, mockSellerAEntityId);
      mockProductRepo.model.exec.mockResolvedValue(pendingDoc);
      mockUserModel.findById.mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue({ tokenVersion: 1, status: 'ACTIVE' }),
        }),
      });
      const idOnlyUser = { id: mockAdminId, role: RolesEnum.ADMIN, tokenVersion: 1 };
      mockJwtService.verifyAsync.mockResolvedValue(idOnlyUser);

      const req = { headers: { authorization: 'Bearer admin_id_only_jwt' } };
      const result = await controller.findById(mockProductId, req);
      expect(result.success).toBe(true);
      expect(result.data.title).toBe('Sample Product');
    });

    it('normalizes JWT payload with only sub field (no id) to grant privileged context', async () => {
      const pendingDoc = createProductDoc(ProductApprovalStatusEnum.PENDING_APPROVAL, mockSellerAEntityId);
      mockProductRepo.model.exec.mockResolvedValue(pendingDoc);
      mockUserModel.findById.mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue({ tokenVersion: 1, status: 'ACTIVE' }),
        }),
      });
      const subOnlyUser = { sub: mockAdminId, role: RolesEnum.ADMIN, tokenVersion: 1 };
      mockJwtService.verifyAsync.mockResolvedValue(subOnlyUser);

      const req = { headers: { authorization: 'Bearer admin_sub_only_jwt' } };
      const result = await controller.findById(mockProductId, req);
      expect(result.success).toBe(true);
      expect(result.data.title).toBe('Sample Product');
    });
  });

  // =========================================================================
  // 4. Serialization & Sensitive Metadata Leakage Protection
  // =========================================================================
  describe('4. Sensitive SellingEntity and Brand Metadata Sanitization', () => {
    it('strictly strips private SellingEntity financial & legal fields from responses', async () => {
      const populatedProduct = {
        _id: new Types.ObjectId(mockProductId),
        title: 'Security Sanitization Test',
        productType: ProductTypeEnum.SIMPLE,
        approvalStatus: ProductApprovalStatusEnum.APPROVED,
        sellingEntityId: {
          _id: new Types.ObjectId(mockSellerAEntityId),
          tradeName: 'Public Store Name',
          legalName: 'Official Legal Corp LLC',
          commissionPercentage: 15,
          commissionFixedFee: 5,
          documentUrl: 'https://s3.amazonaws.com/confidential-contracts/commercial_registry.pdf',
          businessDetails: {
            taxNumber: 'TAX-99887766',
            commercialRegister: 'CR-112233',
            phone: '01012345678',
            address: 'Confidential Street, Building 5',
          },
          rejectionReason: 'Internal seller audit notes',
          primaryOwnerId: new Types.ObjectId(),
        },
        brandId: {
          _id: new Types.ObjectId(),
          name: 'Public Brand Name',
          slug: 'public-brand-name',
          image: 'brand_logo.png',
          folderId: 'internal_aws_folder_999',
          isDeleted: false,
          deletedAt: null,
          sellingEntityId: new Types.ObjectId(),
        },
        variants: [{ sku: 'SKU-001', price: 100, isActive: true }],
        toObject() {
          return this;
        },
      };

      const sanitized = service.formatProductDoc(populatedProduct);

      // 1. SellingEntity private financial & legal fields must be stripped
      expect(sanitized.sellingEntityId).toEqual({
        _id: new Types.ObjectId(mockSellerAEntityId),
        tradeName: 'Public Store Name',
        legalName: 'Official Legal Corp LLC',
      });
      expect(sanitized.sellingEntityId.commissionPercentage).toBeUndefined();
      expect(sanitized.sellingEntityId.commissionFixedFee).toBeUndefined();
      expect(sanitized.sellingEntityId.documentUrl).toBeUndefined();
      expect(sanitized.sellingEntityId.businessDetails).toBeUndefined();
      expect(sanitized.sellingEntityId.primaryOwnerId).toBeUndefined();

      // 2. Brand internal metadata must be stripped
      expect(sanitized.brandId).toEqual({
        _id: populatedProduct.brandId._id,
        name: 'Public Brand Name',
        slug: 'public-brand-name',
        image: 'brand_logo.png',
      });
      expect(sanitized.brandId.folderId).toBeUndefined();
      expect(sanitized.brandId.isDeleted).toBeUndefined();
      expect(sanitized.brandId.deletedAt).toBeUndefined();
      expect(sanitized.brandId.sellingEntityId).toBeUndefined();

      // 3. Convenience getters are maintained
      expect(sanitized.sellingEntityName).toBe('Public Store Name');
      expect(sanitized.brandName).toBe('Public Brand Name');
    });

    it('SEC-04: strictly omits historical rejectionReason from findPublicProducts responses', async () => {
      const approvedProductWithHistoricReject = {
        _id: new Types.ObjectId(),
        title: 'Approved with Historical Rejection',
        approvalStatus: ProductApprovalStatusEnum.APPROVED,
        rejectionReason: 'Historical reject: please upload higher resolution image',
        variants: [{ sku: 'SKU-001', price: 100, isActive: true }],
        toObject() {
          return { ...this };
        },
      };

      mockProductRepo.getAll.mockResolvedValue([approvedProductWithHistoricReject]);

      const result = await service.findPublicProducts({});
      expect(result.success).toBe(true);
      expect(result.data).toHaveLength(1);
      expect(result.data[0].title).toBe('Approved with Historical Rejection');
      // Must not expose rejectionReason in public catalog
      expect(result.data[0].rejectionReason).toBeUndefined();
      // Ensure shared product document was not mutated
      expect(approvedProductWithHistoricReject.rejectionReason).toBe(
        'Historical reject: please upload higher resolution image',
      );
    });
  });
});

