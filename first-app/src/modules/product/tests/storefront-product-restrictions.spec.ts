import { Test, TestingModule } from '@nestjs/testing';
import { NotFoundException, BadRequestException } from '@nestjs/common';
import { Types } from 'mongoose';
import { ProductService } from '../product.service';
import { ProductRepo } from '../../../models/product/product.repository';
import { InventoryRepo } from '../../../models/inventory/inventory.repository';
import { SellingEntityRepo } from '../../../models/selling-entity/selling-entity.repository';
import { UserRepo } from '../../../models/user/user.repository';
import { BrandRepo } from '../../../models/brand/brand.repository';
import { ProductFactory } from '../factory/product.factory';
import { MerchantEligibilityService } from '../../selling-entity/merchant-eligibility.service';
import { ProductApprovalStatusEnum } from '../../../common/enums/product-approval-status.enum';
import { EntityStatusEnum } from '../../../common/enums/entity-status.enum';
import { StorefrontService } from '../../storefront/storefront.service';
import { CategoryRepo } from '../../../models/category/category.repository';
import { BrandService } from '../../brand/brand.service';
import { RolesEnum } from '../../../common/enums/roles';

describe('Group 3D-B1 — Storefront & Merchant Operational Restrictions', () => {
  const eligibleEntityId = new Types.ObjectId('650000000000000000000001');
  const suspendedEntityId = new Types.ObjectId('650000000000000000000002');
  const rejectedEntityId = new Types.ObjectId('650000000000000000000003');

  const approvedProductId = new Types.ObjectId('650000000000000000000011');
  const suspendedProductId = new Types.ObjectId('650000000000000000000012');

  const mockApprovedProductDoc = {
    _id: approvedProductId,
    name: 'Product from Approved Merchant',
    approvalStatus: ProductApprovalStatusEnum.APPROVED,
    sellingEntityId: {
      _id: eligibleEntityId,
      status: EntityStatusEnum.APPROVED,
    },
    variants: [{ sku: 'SKU-APP-1', isActive: true, price: 100 }],
    image: 'https://example.com/p1.png',
  };

  const mockSuspendedProductDoc = {
    _id: suspendedProductId,
    name: 'Product from Suspended Merchant',
    approvalStatus: ProductApprovalStatusEnum.APPROVED,
    sellingEntityId: {
      _id: suspendedEntityId,
      status: EntityStatusEnum.SUSPENDED,
    },
    variants: [{ sku: 'SKU-SUS-1', isActive: true, price: 200 }],
    image: 'https://example.com/p2.png',
  };

  describe('ProductService — Public Catalog Restrictions', () => {
    let productService: ProductService;
    let mockProductRepo: any;
    let mockInventoryRepo: any;
    let mockSellingEntityRepo: any;
    let mockUserRepo: any;
    let mockBrandRepo: any;
    let mockProductFactory: any;
    let mockMerchantEligibilityService: any;

    beforeEach(async () => {
      mockProductRepo = {
        model: {
          findById: jest.fn(),
          find: jest.fn(),
        },
        getAll: jest.fn(),
      };
      mockInventoryRepo = {
        findByProductIds: jest.fn().mockResolvedValue([]),
      };
      mockSellingEntityRepo = {
        getOne: jest.fn(),
      };
      mockUserRepo = {
        getOne: jest.fn(),
      };
      mockBrandRepo = {
        getOne: jest.fn(),
      };
      mockProductFactory = {};
      mockMerchantEligibilityService = {
        isEligible: jest.fn((status) => {
          return (
            status === EntityStatusEnum.APPROVED ||
            status === EntityStatusEnum.ACTIVE
          );
        }),
        validateEntity: jest.fn(async (id) => {
          const idStr = id?.toString();
          if (idStr === eligibleEntityId.toString()) {
            return { isEligible: true, status: EntityStatusEnum.APPROVED };
          }
          return { isEligible: false, status: EntityStatusEnum.SUSPENDED };
        }),
        getEligibleEntityIds: jest.fn(async () => [eligibleEntityId]),
      };

      const module: TestingModule = await Test.createTestingModule({
        providers: [
          ProductService,
          { provide: ProductRepo, useValue: mockProductRepo },
          { provide: InventoryRepo, useValue: mockInventoryRepo },
          { provide: SellingEntityRepo, useValue: mockSellingEntityRepo },
          { provide: UserRepo, useValue: mockUserRepo },
          { provide: BrandRepo, useValue: mockBrandRepo },
          { provide: ProductFactory, useValue: mockProductFactory },
          {
            provide: MerchantEligibilityService,
            useValue: mockMerchantEligibilityService,
          },
        ],
      }).compile();

      productService = module.get<ProductService>(ProductService);
    });

    it('TC-3DB-CAT-01: findPublicProducts should query only products from eligible merchants', async () => {
      mockProductRepo.getAll.mockResolvedValue([mockApprovedProductDoc]);

      const result = await productService.findPublicProducts({ page: 1, limit: 10 });

      expect(mockMerchantEligibilityService.getEligibleEntityIds).toHaveBeenCalled();
      expect(mockProductRepo.getAll).toHaveBeenCalledWith(
        expect.objectContaining({
          approvalStatus: ProductApprovalStatusEnum.APPROVED,
          sellingEntityId: { $in: [eligibleEntityId] },
        }),
        undefined,
        expect.any(Object),
      );
      expect(result.data).toHaveLength(1);
      expect(result.data[0]._id).toEqual(approvedProductId);
    });

    it('TC-3DB-CAT-01b: findPublicProducts with specific suspended store filter should return empty list', async () => {
      mockProductRepo.getAll.mockResolvedValue([]);

      const result = await productService.findPublicProducts({
        sellingEntityId: suspendedEntityId.toString(),
      });

      expect(mockProductRepo.getAll).toHaveBeenCalledWith(
        expect.objectContaining({
          approvalStatus: ProductApprovalStatusEnum.APPROVED,
          sellingEntityId: { $in: [] },
        }),
        undefined,
        expect.any(Object),
      );
      expect(result.data).toHaveLength(0);
    });

    it('TC-3DB-DET-01: findById for suspended merchant product should throw 404 for public customer', async () => {
      mockProductRepo.model.findById.mockReturnValue({
        populate: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue(mockSuspendedProductDoc),
      });

      // Anonymous / customer caller
      await expect(
        productService.findById(suspendedProductId.toString()),
      ).rejects.toThrow(
        new NotFoundException('المنتج المطلوب غير موجود'),
      );
    });

    it('TC-3DB-DET-01b: findById for non-owner vendor should throw 404 for suspended merchant product', async () => {
      mockProductRepo.model.findById.mockReturnValue({
        populate: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue(mockSuspendedProductDoc),
      });

      const otherVendorUser = {
        role: RolesEnum.SELLER,
        sellingEntityId: new Types.ObjectId('650000000000000000000099'),
      };

      await expect(
        productService.findById(suspendedProductId.toString(), otherVendorUser),
      ).rejects.toThrow(NotFoundException);
    });

    it('TC-3DB-DET-02: findById should return full details to platform admin even if merchant is suspended', async () => {
      mockProductRepo.model.findById.mockReturnValue({
        populate: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue(mockSuspendedProductDoc),
      });

      const adminUser = { role: RolesEnum.SUPER_ADMIN };
      const res = await productService.findById(
        suspendedProductId.toString(),
        adminUser,
      );

      expect(res.success).toBe(true);
      expect(res.data._id).toEqual(suspendedProductId);
    });

    it('TC-3DB-DET-02b: findById should return details to owner merchant even if suspended', async () => {
      mockProductRepo.model.findById.mockReturnValue({
        populate: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue(mockSuspendedProductDoc),
      });

      const ownerUser = {
        role: RolesEnum.SELLER,
        sellingEntityId: suspendedEntityId,
      };
      const res = await productService.findById(
        suspendedProductId.toString(),
        ownerUser,
      );

      expect(res.success).toBe(true);
      expect(res.data._id).toEqual(suspendedProductId);
    });
  });

  describe('StorefrontService — GraphQL Storefront Restrictions', () => {
    let storefrontService: StorefrontService;
    let mockProductRepo: any;
    let mockCategoryRepo: any;
    let mockMerchantEligibilityService: any;

    beforeEach(async () => {
      mockProductRepo = {
        model: {
          countDocuments: jest.fn(),
          find: jest.fn(),
          findOne: jest.fn(),
        },
      };
      mockCategoryRepo = {};
      mockMerchantEligibilityService = {
        isEligible: jest.fn((s) => s === EntityStatusEnum.APPROVED),
        validateEntity: jest.fn(async (id) => {
          const idStr = id?.toString();
          return {
            isEligible: idStr === eligibleEntityId.toString(),
          };
        }),
        getEligibleEntityIds: jest.fn(async () => [eligibleEntityId]),
      };

      const module: TestingModule = await Test.createTestingModule({
        providers: [
          StorefrontService,
          { provide: ProductRepo, useValue: mockProductRepo },
          { provide: CategoryRepo, useValue: mockCategoryRepo },
          {
            provide: MerchantEligibilityService,
            useValue: mockMerchantEligibilityService,
          },
        ],
      }).compile();

      storefrontService = module.get<StorefrontService>(StorefrontService);
    });

    it('TC-3DB-CAT-02: getStorefrontProducts applies sellingEntityId: { $in: eligibleEntityIds }', async () => {
      mockProductRepo.model.countDocuments.mockReturnValue({
        exec: jest.fn().mockResolvedValue(1),
      });
      mockProductRepo.model.find.mockReturnValue({
        sort: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue([mockApprovedProductDoc]),
      });

      const res = await storefrontService.getStorefrontProducts();

      expect(mockProductRepo.model.countDocuments).toHaveBeenCalledWith(
        expect.objectContaining({
          approvalStatus: ProductApprovalStatusEnum.APPROVED,
          sellingEntityId: { $in: [eligibleEntityId] },
        }),
      );
      expect(res.total).toBe(1);
      expect(res.items).toHaveLength(1);
    });

    it('getProductDetails returns product for eligible merchant', async () => {
      mockProductRepo.model.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue(mockApprovedProductDoc),
      });

      const res = await storefrontService.getProductDetails(
        approvedProductId.toString(),
      );
      expect(res.id).toEqual(approvedProductId.toString());
    });

    it('getProductDetails throws 404 for product belonging to suspended merchant', async () => {
      mockProductRepo.model.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue(mockSuspendedProductDoc),
      });

      await expect(
        storefrontService.getProductDetails(suspendedProductId.toString()),
      ).rejects.toThrow(
        new NotFoundException('المنتج المطلوب غير موجود أو لم يتم اعتماده بعد'),
      );
    });
  });

  describe('BrandService — Storefront Brand Visibility Restrictions', () => {
    let brandService: BrandService;
    let mockBrandRepo: any;
    let mockCategoryRepo: any;

    const activeBrandId = new Types.ObjectId('650000000000000000000031');
    const inactiveBrandId = new Types.ObjectId('650000000000000000000032');

    const mockActiveBrand = {
      _id: activeBrandId,
      name: 'Active Brand',
      slug: 'active-brand',
      isActive: true,
      isDeleted: false,
      sellingEntityId: eligibleEntityId,
    };

    const mockInactiveBrand = {
      _id: inactiveBrandId,
      name: 'Suspended Seller Brand',
      slug: 'suspended-seller-brand',
      isActive: false,
      isDeleted: false,
      sellingEntityId: suspendedEntityId,
    };

    beforeEach(async () => {
      mockBrandRepo = {
        model: {
          find: jest.fn(),
          countDocuments: jest.fn(),
        },
        getOne: jest.fn(),
      };
      mockCategoryRepo = {};

      const module: TestingModule = await Test.createTestingModule({
        providers: [
          BrandService,
          { provide: BrandRepo, useValue: mockBrandRepo },
          { provide: CategoryRepo, useValue: mockCategoryRepo },
        ],
      }).compile();

      brandService = module.get<BrandService>(BrandService);
    });

    it('TC-3DB-BRD-01: findAll for public caller filters out inactive brands', async () => {
      const mockQueryChain = {
        skip: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        sort: jest.fn().mockReturnThis(),
        lean: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue([mockActiveBrand]),
      };
      mockBrandRepo.model.find.mockReturnValue(mockQueryChain);
      mockBrandRepo.model.countDocuments.mockReturnValue({
        exec: jest.fn().mockResolvedValue(1),
      });

      const res = await brandService.findAll({ page: 1, limit: 10 });

      expect(mockBrandRepo.model.find).toHaveBeenCalledWith(
        expect.objectContaining({
          isDeleted: { $ne: true },
          isActive: true,
        }),
      );
      expect(res.data).toHaveLength(1);
      expect(res.data[0]._id).toEqual(activeBrandId);
    });

    it('TC-3DB-BRD-01b: findAll for admin includes inactive brands', async () => {
      const mockQueryChain = {
        skip: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        sort: jest.fn().mockReturnThis(),
        lean: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue([mockActiveBrand, mockInactiveBrand]),
      };
      mockBrandRepo.model.find.mockReturnValue(mockQueryChain);
      mockBrandRepo.model.countDocuments.mockReturnValue({
        exec: jest.fn().mockResolvedValue(2),
      });

      const adminUser = { role: RolesEnum.ADMIN };
      const res = await brandService.findAll({ page: 1, limit: 10 }, adminUser);

      expect(mockBrandRepo.model.find).toHaveBeenCalledWith({
        isDeleted: { $ne: true },
      });
      expect(res.data).toHaveLength(2);
    });

    it('findOne for inactive brand throws 404 for public caller', async () => {
      mockBrandRepo.getOne.mockResolvedValue(mockInactiveBrand);

      await expect(
        brandService.findOne(inactiveBrandId.toString()),
      ).rejects.toThrow(
        new NotFoundException('العلامة التجارية المطلوبة غير موجودة'),
      );
    });

    it('findOne for inactive brand returns brand for platform admin', async () => {
      mockBrandRepo.getOne.mockResolvedValue(mockInactiveBrand);

      const adminUser = { role: RolesEnum.SUPER_ADMIN };
      const brand = await brandService.findOne(
        inactiveBrandId.toString(),
        adminUser,
      );

      expect(brand).toEqual(mockInactiveBrand);
    });

    it('findOne for inactive brand returns brand for brand owner merchant', async () => {
      mockBrandRepo.getOne.mockResolvedValue(mockInactiveBrand);

      const ownerUser = {
        role: RolesEnum.SELLER,
        sellingEntityId: suspendedEntityId,
      };
      const brand = await brandService.findOne(
        inactiveBrandId.toString(),
        ownerUser,
      );

      expect(brand).toEqual(mockInactiveBrand);
    });
  });
});
