import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { Types } from 'mongoose';
import { ProductService } from '../product.service';
import { ProductFactory } from '../factory/product.factory';
import { ProductTypeEnum } from '../../../common/enums/product-type.enum';
import { ProductApprovalStatusEnum } from '../../../common/enums/product-approval-status.enum';
import { EntityStatusEnum } from '../../../common/enums/entity-status.enum';
import { RolesEnum } from '../../../common/enums/roles';
import { InventoryRepo } from '../../../models/inventory/inventory.repository';
import { ReturnService } from '../../return/return.service';
import {
  ReturnStatusEnum,
  InspectionResultEnum,
  RefundMethodEnum,
} from '../../../common/enums/return-status.enum';
import {
  backfillInventoryVariantIds,
  verifyInventoryVariantIds,
} from '../../../scripts/backfill-inventory-variant-ids';
import { CreateVariantDto } from '../dto/create-variant.dto';
import { UpdateVariantDto } from '../dto/update-variant.dto';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';

describe('Group 3C: Inventory Lifecycle & Variant Identity', () => {
  let service: ProductService;
  let mockProductRepo: any;
  let mockInventoryRepo: any;
  let mockSellingEntityRepo: any;
  let mockUserRepo: any;
  let mockBrandRepo: any;
  let mockCategoryRepo: any;

  const mockSellerUserId = new Types.ObjectId().toString();
  const mockSellingEntityId = new Types.ObjectId().toString();
  const mockCategoryId = new Types.ObjectId().toString();
  const mockBrandId = new Types.ObjectId().toString();
  const mockProductId = new Types.ObjectId().toString();

  const mockSellerUser = {
    id: mockSellerUserId,
    sub: mockSellerUserId,
    role: RolesEnum.SELLER,
    sellingEntityId: mockSellingEntityId,
    permissions: [],
  };

  const mockSellingEntity = {
    _id: new Types.ObjectId(mockSellingEntityId),
    legalName: 'Group 3C Seller LLC',
    tradeName: 'Group 3C Store',
    status: EntityStatusEnum.APPROVED,
    primaryOwnerId: new Types.ObjectId(mockSellerUserId),
  };

  const mockCategory = {
    _id: new Types.ObjectId(mockCategoryId),
    name: 'Electronics',
    slug: 'electronics',
    isActive: true,
  };

  const mockBrand = {
    _id: new Types.ObjectId(mockBrandId),
    name: 'TestBrand',
    slug: 'testbrand',
    sellingEntityId: new Types.ObjectId(mockSellingEntityId),
    isActive: true,
  };

  beforeEach(() => {
    mockProductRepo = {
      create: jest.fn().mockImplementation((doc) =>
        Promise.resolve({
          _id: new Types.ObjectId(mockProductId),
          ...doc,
        }),
      ),
      getOne: jest.fn().mockResolvedValue(null),
      updateOne: jest.fn().mockImplementation((filter, update) =>
        Promise.resolve({
          _id: filter._id,
          ...update.$set,
        }),
      ),
    };

    mockInventoryRepo = {
      getOne: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockImplementation((doc) => Promise.resolve(doc)),
      updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
      reserveStockAtomic: jest.fn().mockResolvedValue(true),
      releaseStockAtomic: jest.fn().mockResolvedValue(true),
      model: {
        updateOne: jest.fn().mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
      },
    };

    mockSellingEntityRepo = {
      getOne: jest.fn().mockResolvedValue(mockSellingEntity),
    };

    mockUserRepo = {
      getOne: jest.fn().mockResolvedValue(null),
      updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
    };

    mockBrandRepo = {
      getOne: jest.fn().mockResolvedValue(mockBrand),
    };

    mockCategoryRepo = {
      getOne: jest.fn().mockResolvedValue(mockCategory),
    };

    const factory = new ProductFactory();

    service = new ProductService(
      mockProductRepo,
      mockInventoryRepo,
      mockSellingEntityRepo,
      mockUserRepo,
      mockBrandRepo,
      factory,
      mockCategoryRepo,
    );
  });

  // =========================================================================
  // 1. PT-04: Existing Variant SKU Immutability
  // =========================================================================
  describe('PT-04: Existing Variant SKU Immutability', () => {
    const variantId1 = new Types.ObjectId();
    const variantId2 = new Types.ObjectId();

    const existingProduct = {
      _id: new Types.ObjectId(mockProductId),
      title: 'Variant Product',
      sellingEntityId: new Types.ObjectId(mockSellingEntityId),
      approvalStatus: ProductApprovalStatusEnum.APPROVED,
      productType: ProductTypeEnum.VARIABLE,
      variants: [
        {
          _id: variantId1,
          sku: 'SKU-RED-M',
          price: 100,
          attributes: { color: 'red' },
          isActive: true,
        },
        {
          _id: variantId2,
          sku: 'SKU-BLUE-L',
          price: 150,
          attributes: { color: 'blue' },
          isActive: true,
        },
      ],
    };

    it('rejects SKU rename of an existing variant with ConflictException (409) even if stock is 0', async () => {
      mockProductRepo.getOne.mockResolvedValue(existingProduct);
      mockInventoryRepo.getOne.mockResolvedValue({
        sku: 'SKU-RED-M',
        productId: existingProduct._id,
        availableStock: 0,
        reservedStock: 0,
      });

      const updateDto = {
        variants: [
          {
            _id: variantId1.toString(),
            sku: 'SKU-RED-M-NEW', // Changed SKU on existing variant
            price: 100,
            attributes: { color: 'red' },
            initialStock: 10,
          },
          {
            _id: variantId2.toString(),
            sku: 'SKU-BLUE-L',
            price: 150,
            attributes: { color: 'blue' },
            initialStock: 15,
          },
        ],
      };

      await expect(
        service.updateProduct(mockProductId, updateDto as any, mockSellerUser),
      ).rejects.toThrow(ConflictException);

      // Verify no inventory record was modified or deleted
      expect(mockInventoryRepo.updateOne).not.toHaveBeenCalled();
    });

    it('preserves existing SKU when submitted SKU has only whitespace differences', async () => {
      mockProductRepo.getOne.mockResolvedValue(existingProduct);

      const updateDto = {
        variants: [
          {
            _id: variantId1.toString(),
            sku: '  SKU-RED-M  ', // Same SKU with whitespace
            price: 110,
            attributes: { color: 'red' },
            initialStock: 10,
          },
          {
            _id: variantId2.toString(),
            sku: 'SKU-BLUE-L',
            price: 150,
            attributes: { color: 'blue' },
            initialStock: 15,
          },
        ],
      };

      const result = await service.updateProduct(
        mockProductId,
        updateDto as any,
        mockSellerUser,
      );

      expect(result).toBeDefined();
      expect(mockProductRepo.updateOne).toHaveBeenCalledWith(
        { _id: existingProduct._id },
        expect.objectContaining({
          $set: expect.objectContaining({
            variants: expect.arrayContaining([
              expect.objectContaining({
                _id: variantId1,
                sku: 'SKU-RED-M',
                price: 110,
              }),
            ]),
          }),
        }),
      );
    });

    it('allows adding a genuinely new variant with a new unique SKU alongside existing variants', async () => {
      mockProductRepo.getOne.mockResolvedValue(existingProduct);

      const updateDto = {
        variants: [
          {
            _id: variantId1.toString(),
            sku: 'SKU-RED-M',
            price: 100,
            attributes: { color: 'red' },
            initialStock: 10,
          },
          {
            _id: variantId2.toString(),
            sku: 'SKU-BLUE-L',
            price: 150,
            attributes: { color: 'blue' },
            initialStock: 15,
          },
          {
            sku: 'SKU-GREEN-XL', // New variant
            price: 200,
            attributes: { color: 'green' },
            initialStock: 25,
          },
        ],
      };

      const result = await service.updateProduct(
        mockProductId,
        updateDto as any,
        mockSellerUser,
      );

      expect(result).toBeDefined();
      // Should create new inventory for the new variant
      expect(mockInventoryRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          sku: 'SKU-GREEN-XL',
          availableStock: 25,
          reservedStock: 0,
          variantId: expect.any(String),
        }),
      );
    });
  });

  // =========================================================================
  // 2. PT-06: initialStock Creation-Only Contract
  // =========================================================================
  describe('PT-06: initialStock Creation-Only Contract', () => {
    it('seeds availableStock with initialStock upon product creation', async () => {
      const createDto = {
        title: 'New Shoe',
        desc: 'Running shoes',
        categoryId: mockCategoryId,
        sellingEntityId: mockSellingEntityId,
        productType: ProductTypeEnum.VARIABLE,
        variants: [
          {
            sku: 'SHOE-BLACK-42',
            price: 300,
            attributes: { color: 'black' },
            initialStock: 45,
          },
          {
            sku: 'SHOE-WHITE-42',
            price: 320,
            attributes: { color: 'white' },
            initialStock: 30,
          },
        ],
      };

      await service.createProduct(mockSellerUser, createDto as any);

      expect(mockInventoryRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          sku: 'SHOE-BLACK-42',
          availableStock: 45,
          reservedStock: 0,
          variantId: expect.any(String),
        }),
      );

      expect(mockInventoryRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          sku: 'SHOE-WHITE-42',
          availableStock: 30,
          reservedStock: 0,
          variantId: expect.any(String),
        }),
      );
    });

    it('ignores initialStock during update of existing variants and does NOT modify inventory stock', async () => {
      const variantId = new Types.ObjectId();
      const existingProduct = {
        _id: new Types.ObjectId(mockProductId),
        title: 'Existing Shoe',
        sellingEntityId: new Types.ObjectId(mockSellingEntityId),
        approvalStatus: ProductApprovalStatusEnum.APPROVED,
        productType: ProductTypeEnum.VARIABLE,
        variants: [
          {
            _id: variantId,
            sku: 'SHOE-BLACK-42',
            price: 300,
            attributes: { color: 'black' },
            isActive: true,
          },
        ],
      };

      mockProductRepo.getOne.mockResolvedValue(existingProduct);
      mockInventoryRepo.getOne.mockResolvedValue({
        sku: 'SHOE-BLACK-42',
        productId: existingProduct._id,
        availableStock: 10,
        reservedStock: 2,
        variantId: variantId.toString(),
      });

      const updateDto = {
        variants: [
          {
            _id: variantId.toString(),
            sku: 'SHOE-BLACK-42',
            price: 350,
            attributes: { color: 'black' },
            initialStock: 999, // Should be ignored!
          },
        ],
      };

      await service.updateProduct(
        mockProductId,
        updateDto as any,
        mockSellerUser,
      );

      // Verify no inventory creation occurred for existing variant
      expect(mockInventoryRepo.create).not.toHaveBeenCalled();
      // Verify updateOne on inventory did NOT alter availableStock or reservedStock
      expect(mockInventoryRepo.updateOne).not.toHaveBeenCalled();
    });

    it('re-associates variantId on existing inventory without altering existing availableStock or reservedStock', async () => {
      const variantId = new Types.ObjectId();
      const existingProduct = {
        _id: new Types.ObjectId(mockProductId),
        title: 'Shoe',
        sellingEntityId: new Types.ObjectId(mockSellingEntityId),
        approvalStatus: ProductApprovalStatusEnum.APPROVED,
        productType: ProductTypeEnum.VARIABLE,
        variants: [
          {
            _id: variantId,
            sku: 'SHOE-42',
            price: 250,
            attributes: { size: '42' },
            isActive: true,
          },
        ],
      };

      const invId = new Types.ObjectId();
      mockProductRepo.getOne.mockResolvedValue(existingProduct);
      // Legacy inventory with missing/null variantId
      mockInventoryRepo.getOne.mockResolvedValue({
        _id: invId,
        sku: 'SHOE-42',
        productId: existingProduct._id,
        availableStock: 18,
        reservedStock: 3,
        variantId: null,
      });

      const updateDto = {
        variants: [
          {
            _id: variantId.toString(),
            sku: 'SHOE-42',
            price: 260,
            attributes: { size: '42' },
            initialStock: 50, // Should be ignored!
          },
        ],
      };

      await service.updateProduct(
        mockProductId,
        updateDto as any,
        mockSellerUser,
      );

      // Verify updateOne re-associated variantId only, without modifying stock
      expect(mockInventoryRepo.model.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({ _id: invId, productId: existingProduct._id }),
        { $set: { variantId: variantId.toString() } },
      );
    });
  });

  // =========================================================================
  // 3. PT-10: variantId Population and Alignment
  // =========================================================================
  describe('PT-10: variantId Population & Alignment', () => {
    it('sets variantId as string representation of variant._id during product creation', async () => {
      const createDto = {
        title: 'Laptop Pro',
        categoryId: mockCategoryId,
        sellingEntityId: mockSellingEntityId,
        productType: ProductTypeEnum.VARIABLE,
        variants: [
          {
            sku: 'LAP-16GB',
            price: 2000,
            attributes: { ram: '16GB' },
            initialStock: 10,
          },
        ],
      };

      await service.createProduct(mockSellerUser, createDto as any);

      const createdInvCall = mockInventoryRepo.create.mock.calls[0][0];
      expect(createdInvCall.variantId).toBeDefined();
      expect(typeof createdInvCall.variantId).toBe('string');
      expect(Types.ObjectId.isValid(createdInvCall.variantId)).toBe(true);
    });

    it('sets variantId for newly added variants in updateProduct', async () => {
      const variantId1 = new Types.ObjectId();
      const existingProduct = {
        _id: new Types.ObjectId(mockProductId),
        title: 'Laptop Pro',
        sellingEntityId: new Types.ObjectId(mockSellingEntityId),
        approvalStatus: ProductApprovalStatusEnum.APPROVED,
        productType: ProductTypeEnum.VARIABLE,
        variants: [
          {
            _id: variantId1,
            sku: 'LAP-16GB',
            price: 2000,
            attributes: { ram: '16GB' },
            isActive: true,
          },
        ],
      };

      mockProductRepo.getOne.mockResolvedValue(existingProduct);

      const updateDto = {
        variants: [
          {
            _id: variantId1.toString(),
            sku: 'LAP-16GB',
            price: 2000,
            attributes: { ram: '16GB' },
            initialStock: 10,
          },
          {
            sku: 'LAP-32GB',
            price: 2500,
            attributes: { ram: '32GB' },
            initialStock: 5,
          },
        ],
      };

      await service.updateProduct(
        mockProductId,
        updateDto as any,
        mockSellerUser,
      );

      expect(mockInventoryRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          sku: 'LAP-32GB',
          availableStock: 5,
          variantId: expect.any(String),
        }),
      );
    });
  });

  // =========================================================================
  // 4. Group 3C Variant Removal Restriction & Deactivation
  // =========================================================================
  describe('Group 3C Variant Removal Restriction & Deactivation', () => {
    const variantId1 = new Types.ObjectId();
    const variantId2 = new Types.ObjectId();

    const existingProduct = {
      _id: new Types.ObjectId(mockProductId),
      title: 'Headphones',
      sellingEntityId: new Types.ObjectId(mockSellingEntityId),
      approvalStatus: ProductApprovalStatusEnum.APPROVED,
      productType: ProductTypeEnum.VARIABLE,
      variants: [
        {
          _id: variantId1,
          sku: 'HD-BLACK',
          price: 150,
          attributes: { color: 'black' },
          isActive: true,
        },
        {
          _id: variantId2,
          sku: 'HD-WHITE',
          price: 150,
          attributes: { color: 'white' },
          isActive: true,
        },
      ],
    };

    it('soft-retires omitted variant when reservedStock === 0 (Group 3D BUG-PROD-02)', async () => {
      mockProductRepo.getOne.mockResolvedValue(existingProduct);
      const invWhiteId = new Types.ObjectId();
      const invBlackId = new Types.ObjectId();

      mockInventoryRepo.getOne.mockImplementation((filter: any) => {
        if (filter.sku === 'HD-WHITE') {
          return Promise.resolve({
            _id: invWhiteId,
            productId: existingProduct._id,
            sku: 'HD-WHITE',
            variantId: variantId2.toString(),
            availableStock: 10,
            reservedStock: 0,
          });
        }
        if (filter.sku === 'HD-BLACK') {
          return Promise.resolve({
            _id: invBlackId,
            productId: existingProduct._id,
            sku: 'HD-BLACK',
            variantId: variantId1.toString(),
            availableStock: 10,
            reservedStock: 0,
          });
        }
        return Promise.resolve(null);
      });

      mockInventoryRepo.model.updateOne.mockResolvedValue({
        matchedCount: 1,
        modifiedCount: 1,
      });

      const updateDto = {
        variants: [
          {
            _id: variantId1.toString(),
            sku: 'HD-BLACK',
            price: 150,
            attributes: { color: 'black' },
            initialStock: 10,
          },
          // HD-WHITE is omitted -> soft-retired!
        ],
      };

      const result = await service.updateProduct(
        mockProductId,
        updateDto as any,
        mockSellerUser,
      );

      // Verify inventory soft-retirement occurred with concurrency fence
      expect(mockInventoryRepo.model.updateOne).toHaveBeenCalledWith(
        {
          _id: invWhiteId,
          reservedStock: 0,
        },
        {
          $set: {
            variantId: null,
            availableStock: 0,
          },
          $inc: { __v: 1 },
        },
      );

      // Verify productRepo.updateOne was called with only HD-BLACK
      expect(mockProductRepo.updateOne).toHaveBeenCalledWith(
        { _id: new Types.ObjectId(mockProductId) },
        expect.objectContaining({
          $set: expect.objectContaining({
            variants: [
              expect.objectContaining({
                sku: 'HD-BLACK',
              }),
            ],
          }),
        }),
      );

      expect(result.data.variants).toHaveLength(1);
      expect(result.data.variants[0].sku).toBe('HD-BLACK');
    });

    it('rejects omitting a variant when reservedStock > 0 with ConflictException (409)', async () => {
      mockProductRepo.getOne.mockResolvedValue(existingProduct);
      const invWhiteId = new Types.ObjectId();

      mockInventoryRepo.getOne.mockImplementation((filter: any) => {
        if (filter.sku === 'HD-WHITE') {
          return Promise.resolve({
            _id: invWhiteId,
            productId: existingProduct._id,
            sku: 'HD-WHITE',
            variantId: variantId2.toString(),
            availableStock: 8,
            reservedStock: 2, // Active reservation!
          });
        }
        return Promise.resolve(null);
      });

      // Concurrency fence fails because reservedStock > 0
      mockInventoryRepo.model.updateOne.mockResolvedValue({
        matchedCount: 0,
        modifiedCount: 0,
      });

      const updateDto = {
        variants: [
          {
            _id: variantId1.toString(),
            sku: 'HD-BLACK',
            price: 150,
            attributes: { color: 'black' },
            initialStock: 10,
          },
        ],
      };

      await expect(
        service.updateProduct(mockProductId, updateDto as any, mockSellerUser),
      ).rejects.toThrow(ConflictException);

      // Verify product was NOT updated
      expect(mockProductRepo.updateOne).not.toHaveBeenCalled();
    });

    it('rejects omitting a variant when inventory record is missing with NotFoundException (404)', async () => {
      mockProductRepo.getOne.mockResolvedValue(existingProduct);

      // Inventory record for omitted variant does not exist
      mockInventoryRepo.getOne.mockResolvedValue(null);

      const updateDto = {
        variants: [
          {
            _id: variantId1.toString(),
            sku: 'HD-BLACK',
            price: 150,
            attributes: { color: 'black' },
            initialStock: 10,
          },
        ],
      };

      await expect(
        service.updateProduct(mockProductId, updateDto as any, mockSellerUser),
      ).rejects.toThrow(NotFoundException);

      // Verify product was NOT updated
      expect(mockProductRepo.updateOne).not.toHaveBeenCalled();
    });

    it('allows non-destructive deactivation of a variant via isActive: false', async () => {
      mockProductRepo.getOne.mockResolvedValue(existingProduct);

      const updateDto = {
        variants: [
          {
            _id: variantId1.toString(),
            sku: 'HD-BLACK',
            price: 150,
            attributes: { color: 'black' },
            initialStock: 10,
            isActive: false, // Non-destructive deactivation
          },
          {
            _id: variantId2.toString(),
            sku: 'HD-WHITE',
            price: 150,
            attributes: { color: 'white' },
            initialStock: 10,
            isActive: true,
          },
        ],
      };

      const result = await service.updateProduct(
        mockProductId,
        updateDto as any,
        mockSellerUser,
      );

      expect(result).toBeDefined();
      expect(mockProductRepo.updateOne).toHaveBeenCalledWith(
        { _id: existingProduct._id },
        expect.objectContaining({
          $set: expect.objectContaining({
            variants: expect.arrayContaining([
              expect.objectContaining({
                _id: variantId1,
                sku: 'HD-BLACK',
                isActive: false,
              }),
            ]),
          }),
        }),
      );
    });
  });

  // =========================================================================
  // 5. ProductService Variant Existence Assertions
  // =========================================================================
  describe('ProductService Variant Existence Assertions', () => {
    const variantId = new Types.ObjectId();
    const existingProduct = {
      _id: new Types.ObjectId(mockProductId),
      title: 'T-Shirt',
      sellingEntityId: new Types.ObjectId(mockSellingEntityId),
      approvalStatus: ProductApprovalStatusEnum.APPROVED,
      productType: ProductTypeEnum.VARIABLE,
      variants: [
        {
          _id: variantId,
          sku: 'TSHIRT-RED',
          price: 50,
          isActive: true,
        },
      ],
    };

    it('updateInventoryStock throws BadRequestException if SKU does not belong to the product', async () => {
      mockInventoryRepo.getOne.mockResolvedValue({
        sku: 'NON-EXISTENT-SKU',
        productId: existingProduct._id,
      });
      mockProductRepo.getOne.mockResolvedValue(existingProduct);

      await expect(
        service.updateInventoryStock(mockSellerUser, {
          sku: 'NON-EXISTENT-SKU',
          quantity: 20,
          operation: 'set',
        } as any),
      ).rejects.toThrow(BadRequestException);
    });

    it('restock throws NotFoundException if restockAtomic returns false for unknown/retired SKU', async () => {
      mockInventoryRepo.restockAtomic = jest.fn().mockResolvedValue(false);

      await expect(
        service.restock('NON-EXISTENT-SKU', 15),
      ).rejects.toThrow(NotFoundException);
    });
  });

  // =========================================================================
  // 6. InventoryRepo Lifecycle Guards
  // =========================================================================
  describe('InventoryRepo Lifecycle Guards', () => {
    let mockModel: any;
    let repo: InventoryRepo;

    beforeEach(() => {
      mockModel = {
        updateOne: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
        }),
      };
      repo = new InventoryRepo(mockModel as any);
    });

    it('in migration mode (default/guard disabled), allows atomic operations without variantId check', async () => {
      repo.setLifecycleGuardEnabled(false);
      expect(repo.isLifecycleGuardEnforced()).toBe(false);

      const invId = new Types.ObjectId();
      await repo.addStockAtomic(invId, 10);
      expect(mockModel.updateOne).toHaveBeenCalledWith(
        expect.not.objectContaining({ variantId: { $ne: null } }),
        expect.anything(),
        undefined,
      );

      await repo.setStockAtomic(invId, 3, 25);
      expect(mockModel.updateOne).toHaveBeenCalledWith(
        expect.not.objectContaining({ variantId: { $ne: null } }),
        expect.anything(),
        undefined,
      );

      await repo.restockAtomic('SKU-101', 5);
      expect(mockModel.updateOne).toHaveBeenCalledWith(
        expect.not.objectContaining({ variantId: { $ne: null } }),
        expect.anything(),
        undefined,
      );
    });

    it('in enforced mode (guard enabled), adds { variantId: { $ne: null } } to filters', async () => {
      repo.setLifecycleGuardEnabled(true);
      expect(repo.isLifecycleGuardEnforced()).toBe(true);

      const invId = new Types.ObjectId();
      await repo.addStockAtomic(invId, 10);
      expect(mockModel.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({
          _id: invId,
          variantId: { $ne: null },
        }),
        expect.anything(),
        undefined,
      );

      await repo.setStockAtomic(invId, 2, 30);
      expect(mockModel.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({
          _id: invId,
          __v: 2,
          variantId: { $ne: null },
        }),
        expect.anything(),
        undefined,
      );

      await repo.restockAtomic('SKU-101', 7);
      expect(mockModel.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({
          sku: 'SKU-101',
          variantId: { $ne: null },
        }),
        expect.anything(),
        undefined,
      );
    });

    it('returns false when guard rejects mutation due to variantId being null', async () => {
      repo.setLifecycleGuardEnabled(true);
      mockModel.updateOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue({ modifiedCount: 0 }),
      });

      const invId = new Types.ObjectId();
      const resAdd = await repo.addStockAtomic(invId, 10);
      expect(resAdd).toBe(false);

      const resSet = await repo.setStockAtomic(invId, 1, 15);
      expect(resSet).toBe(false);

      const resRestock = await repo.restockAtomic('RETIRED-SKU', 5);
      expect(resRestock).toBe(false);
    });
  });

  // =========================================================================
  // 7. Backfill & Verification Utility (Safety-Corrected)
  // =========================================================================
  describe('Backfill & Verification Utility', () => {
    // 1. Exact productId + SKU match assigns the correct variantId
    it('exact productId + SKU match assigns the correct variantId', async () => {
      const parentProductId = new Types.ObjectId();
      const variantObjectId = new Types.ObjectId();
      const invId = new Types.ObjectId();

      const mockInventories = [
        {
          _id: invId,
          productId: parentProductId,
          sku: 'SKU-EXACT-1',
          variantId: null,
          availableStock: 10,
          reservedStock: 2,
          __v: 1,
        },
      ];

      const mockParentProduct = {
        _id: parentProductId,
        variants: [
          { _id: variantObjectId, sku: 'SKU-EXACT-1' },
          { _id: new Types.ObjectId(), sku: 'SKU-OTHER' },
        ],
      };

      const updateOneMock = jest.fn().mockResolvedValue({ modifiedCount: 1 });

      const mockConnection: any = {
        collection: (name: string) => {
          if (name === 'inventories') {
            return {
              find: () => ({
                batchSize: () => mockInventories[Symbol.iterator](),
              }),
              updateOne: updateOneMock,
            };
          }
          if (name === 'products') {
            return {
              findOne: async (query: any) => {
                if (
                  query.$or?.some(
                    (cond: any) =>
                      cond._id?.toString() === parentProductId.toString(),
                  )
                ) {
                  return mockParentProduct;
                }
                return null;
              },
            };
          }
        },
      };

      const result = await backfillInventoryVariantIds({
        connection: mockConnection,
        execute: true,
        logger: () => {},
      });

      expect(result.matched).toBe(1);
      expect(result.updated).toBe(1);
      expect(result.countsByStatus.UPDATED).toBe(1);
      expect(updateOneMock).toHaveBeenCalledWith(
        {
          _id: invId,
          productId: parentProductId,
          sku: 'SKU-EXACT-1',
          $or: [
            { variantId: null },
            { variantId: { $exists: false } },
            { variantId: '' },
          ],
        },
        { $set: { variantId: variantObjectId.toString() } },
      );
    });

    // 2. Same SKU in another Product does not cause cross-product assignment
    it('same SKU in another Product does not cause cross-product assignment', async () => {
      const parentProductId = new Types.ObjectId();
      const foreignProductId = new Types.ObjectId();
      const foreignVariantId = new Types.ObjectId();
      const invId = new Types.ObjectId();

      const mockInventories = [
        {
          _id: invId,
          productId: parentProductId,
          sku: 'SKU-SHARED',
          variantId: null,
        },
      ];

      // Parent product exists but does NOT have this variant SKU
      const mockParentProduct = {
        _id: parentProductId,
        variants: [{ _id: new Types.ObjectId(), sku: 'SKU-DIFFERENT' }],
      };

      // Foreign product contains the SKU
      const mockForeignProduct = {
        _id: foreignProductId,
        variants: [{ _id: foreignVariantId, sku: 'SKU-SHARED' }],
      };

      const updateOneMock = jest.fn();

      const mockConnection: any = {
        collection: (name: string) => {
          if (name === 'inventories') {
            return {
              find: () => ({
                batchSize: () => mockInventories[Symbol.iterator](),
              }),
              updateOne: updateOneMock,
            };
          }
          if (name === 'products') {
            return {
              findOne: async (query: any) => {
                if (
                  query.$or?.some(
                    (cond: any) =>
                      cond._id?.toString() === parentProductId.toString(),
                  )
                ) {
                  return mockParentProduct;
                }
                if (query['variants.sku'] === 'SKU-SHARED') {
                  return mockForeignProduct;
                }
                return null;
              },
            };
          }
        },
      };

      const result = await backfillInventoryVariantIds({
        connection: mockConnection,
        execute: true,
        logger: () => {},
      });

      expect(result.matched).toBe(0);
      expect(result.updated).toBe(0);
      expect(result.countsByStatus.GLOBAL_SKU_MATCH_DIFFERENT_PRODUCT).toBe(1);
      // Zero database writes!
      expect(updateOneMock).not.toHaveBeenCalled();
    });

    // 3. Duplicate SKU variants inside the parent Product are classified as ambiguous
    it('duplicate SKU variants inside parent Product are classified as ambiguous and not updated', async () => {
      const parentProductId = new Types.ObjectId();
      const variantId1 = new Types.ObjectId();
      const variantId2 = new Types.ObjectId();
      const invId = new Types.ObjectId();

      const mockInventories = [
        {
          _id: invId,
          productId: parentProductId,
          sku: 'SKU-DUPE',
          variantId: null,
        },
      ];

      const mockParentProduct = {
        _id: parentProductId,
        variants: [
          { _id: variantId1, sku: 'SKU-DUPE' },
          { _id: variantId2, sku: 'SKU-DUPE' },
        ],
      };

      const updateOneMock = jest.fn();

      const mockConnection: any = {
        collection: (name: string) => {
          if (name === 'inventories') {
            return {
              find: () => ({
                batchSize: () => mockInventories[Symbol.iterator](),
              }),
              updateOne: updateOneMock,
            };
          }
          if (name === 'products') {
            return {
              findOne: async (query: any) => {
                if (
                  query.$or?.some(
                    (cond: any) =>
                      cond._id?.toString() === parentProductId.toString(),
                  )
                ) {
                  return mockParentProduct;
                }
                return null;
              },
            };
          }
        },
      };

      const result = await backfillInventoryVariantIds({
        connection: mockConnection,
        execute: true,
        logger: () => {},
      });

      expect(result.matched).toBe(0);
      expect(result.updated).toBe(0);
      expect(result.countsByStatus.AMBIGUOUS_VARIANT_SKU_IN_PARENT).toBe(1);
      expect(updateOneMock).not.toHaveBeenCalled();
    });

    // 4. Missing parent Product remains unchanged
    it('missing parent Product remains unchanged with zero writes', async () => {
      const missingProductId = new Types.ObjectId();
      const invId = new Types.ObjectId();

      const mockInventories = [
        {
          _id: invId,
          productId: missingProductId,
          sku: 'SKU-ORPHAN',
          variantId: null,
        },
      ];

      const updateOneMock = jest.fn();

      const mockConnection: any = {
        collection: (name: string) => {
          if (name === 'inventories') {
            return {
              find: () => ({
                batchSize: () => mockInventories[Symbol.iterator](),
              }),
              updateOne: updateOneMock,
            };
          }
          if (name === 'products') {
            return {
              findOne: async () => null, // Product does not exist
            };
          }
        },
      };

      const result = await backfillInventoryVariantIds({
        connection: mockConnection,
        execute: true,
        logger: () => {},
      });

      expect(result.matched).toBe(0);
      expect(result.updated).toBe(0);
      expect(result.countsByStatus.PARENT_PRODUCT_MISSING).toBe(1);
      // Crucial: record is NOT set to variantId: null; zero writes!
      expect(updateOneMock).not.toHaveBeenCalled();
    });

    // 5. Existing parent Product with no matching SKU remains unchanged
    it('existing parent Product with no matching SKU remains unchanged with zero writes', async () => {
      const parentProductId = new Types.ObjectId();
      const invId = new Types.ObjectId();

      const mockInventories = [
        {
          _id: invId,
          productId: parentProductId,
          sku: 'SKU-ABSENT',
          variantId: null,
        },
      ];

      const mockParentProduct = {
        _id: parentProductId,
        variants: [{ _id: new Types.ObjectId(), sku: 'SKU-PRESENT' }],
      };

      const updateOneMock = jest.fn();

      const mockConnection: any = {
        collection: (name: string) => {
          if (name === 'inventories') {
            return {
              find: () => ({
                batchSize: () => mockInventories[Symbol.iterator](),
              }),
              updateOne: updateOneMock,
            };
          }
          if (name === 'products') {
            return {
              findOne: async (query: any) => {
                if (
                  query.$or?.some(
                    (cond: any) =>
                      cond._id?.toString() === parentProductId.toString(),
                  )
                ) {
                  return mockParentProduct;
                }
                return null;
              },
            };
          }
        },
      };

      const result = await backfillInventoryVariantIds({
        connection: mockConnection,
        execute: true,
        logger: () => {},
      });

      expect(result.matched).toBe(0);
      expect(result.updated).toBe(0);
      expect(result.countsByStatus.VARIANT_SKU_NOT_FOUND_IN_PARENT).toBe(1);
      expect(updateOneMock).not.toHaveBeenCalled();
    });

    // 6. Case-only mismatch is reported but not automatically matched
    it('case-only mismatch is reported as CASE_MISMATCH_SUSPECT and not automatically matched', async () => {
      const parentProductId = new Types.ObjectId();
      const invId = new Types.ObjectId();

      const mockInventories = [
        {
          _id: invId,
          productId: parentProductId,
          sku: 'sku-lowercase',
          variantId: null,
        },
      ];

      const mockParentProduct = {
        _id: parentProductId,
        variants: [{ _id: new Types.ObjectId(), sku: 'SKU-LOWERCASE' }],
      };

      const updateOneMock = jest.fn();

      const mockConnection: any = {
        collection: (name: string) => {
          if (name === 'inventories') {
            return {
              find: () => ({
                batchSize: () => mockInventories[Symbol.iterator](),
              }),
              updateOne: updateOneMock,
            };
          }
          if (name === 'products') {
            return {
              findOne: async (query: any) => {
                if (
                  query.$or?.some(
                    (cond: any) =>
                      cond._id?.toString() === parentProductId.toString(),
                  )
                ) {
                  return mockParentProduct;
                }
                return null;
              },
            };
          }
        },
      };

      const result = await backfillInventoryVariantIds({
        connection: mockConnection,
        execute: true,
        logger: () => {},
      });

      expect(result.matched).toBe(0);
      expect(result.updated).toBe(0);
      expect(result.countsByStatus.CASE_MISMATCH_SUSPECT).toBe(1);
      expect(updateOneMock).not.toHaveBeenCalled();
    });

    // 7. Whitespace-only mismatch is reported but not automatically matched
    it('whitespace-only mismatch is reported as WHITESPACE_MISMATCH_SUSPECT and not automatically matched', async () => {
      const parentProductId = new Types.ObjectId();
      const invId = new Types.ObjectId();

      const mockInventories = [
        {
          _id: invId,
          productId: parentProductId,
          sku: 'SKU-TRAILING-SPACE ',
          variantId: null,
        },
      ];

      const mockParentProduct = {
        _id: parentProductId,
        variants: [{ _id: new Types.ObjectId(), sku: 'SKU-TRAILING-SPACE' }],
      };

      const updateOneMock = jest.fn();

      const mockConnection: any = {
        collection: (name: string) => {
          if (name === 'inventories') {
            return {
              find: () => ({
                batchSize: () => mockInventories[Symbol.iterator](),
              }),
              updateOne: updateOneMock,
            };
          }
          if (name === 'products') {
            return {
              findOne: async (query: any) => {
                if (
                  query.$or?.some(
                    (cond: any) =>
                      cond._id?.toString() === parentProductId.toString(),
                  )
                ) {
                  return mockParentProduct;
                }
                return null;
              },
            };
          }
        },
      };

      const result = await backfillInventoryVariantIds({
        connection: mockConnection,
        execute: true,
        logger: () => {},
      });

      expect(result.matched).toBe(0);
      expect(result.updated).toBe(0);
      expect(result.countsByStatus.WHITESPACE_MISMATCH_SUSPECT).toBe(1);
      expect(updateOneMock).not.toHaveBeenCalled();
    });

    // 8. Invalid product references are safely classified
    it('invalid product references are safely classified as INVALID_PRODUCT_REFERENCE', async () => {
      const invId = new Types.ObjectId();

      const mockInventories = [
        {
          _id: invId,
          productId: 'invalid-not-an-objectid',
          sku: 'SKU-INVALID-PROD',
          variantId: null,
        },
      ];

      const updateOneMock = jest.fn();

      const mockConnection: any = {
        collection: (name: string) => {
          if (name === 'inventories') {
            return {
              find: () => ({
                batchSize: () => mockInventories[Symbol.iterator](),
              }),
              updateOne: updateOneMock,
            };
          }
          if (name === 'products') {
            return {
              findOne: async () => null,
            };
          }
        },
      };

      const result = await backfillInventoryVariantIds({
        connection: mockConnection,
        execute: true,
        logger: () => {},
      });

      expect(result.matched).toBe(0);
      expect(result.updated).toBe(0);
      expect(result.countsByStatus.INVALID_PRODUCT_REFERENCE).toBe(1);
      expect(updateOneMock).not.toHaveBeenCalled();
    });

    // 9. Conditional update does not overwrite a record changed after it was read
    it('conditional update does not overwrite a record changed concurrently after read', async () => {
      const parentProductId = new Types.ObjectId();
      const variantObjectId = new Types.ObjectId();
      const invId = new Types.ObjectId();

      const mockInventories = [
        {
          _id: invId,
          productId: parentProductId,
          sku: 'SKU-RACE',
          variantId: null,
        },
      ];

      const mockParentProduct = {
        _id: parentProductId,
        variants: [{ _id: variantObjectId, sku: 'SKU-RACE' }],
      };

      // modifiedCount = 0 (simulates record was concurrently updated or variantId was already set)
      const updateOneMock = jest.fn().mockResolvedValue({ modifiedCount: 0 });

      const mockConnection: any = {
        collection: (name: string) => {
          if (name === 'inventories') {
            return {
              find: () => ({
                batchSize: () => mockInventories[Symbol.iterator](),
              }),
              updateOne: updateOneMock,
            };
          }
          if (name === 'products') {
            return {
              findOne: async (query: any) => {
                if (
                  query.$or?.some(
                    (cond: any) =>
                      cond._id?.toString() === parentProductId.toString(),
                  )
                ) {
                  return mockParentProduct;
                }
                return null;
              },
            };
          }
        },
      };

      const result = await backfillInventoryVariantIds({
        connection: mockConnection,
        execute: true,
        logger: () => {},
      });

      expect(result.matched).toBe(0);
      expect(result.updated).toBe(0);
      expect(result.skipped).toBe(1);
      expect(result.countsByStatus.CONCURRENT_MODIFICATION_SKIPPED).toBe(1);
    });

    // 10. Dry-run executes zero writes
    it('dry-run mode executes zero database writes even when matches exist', async () => {
      const parentProductId = new Types.ObjectId();
      const variantObjectId = new Types.ObjectId();
      const invId = new Types.ObjectId();

      const mockInventories = [
        {
          _id: invId,
          productId: parentProductId,
          sku: 'SKU-DRY',
          variantId: null,
        },
      ];

      const mockParentProduct = {
        _id: parentProductId,
        variants: [{ _id: variantObjectId, sku: 'SKU-DRY' }],
      };

      const updateOneMock = jest.fn();

      const mockConnection: any = {
        collection: (name: string) => {
          if (name === 'inventories') {
            return {
              find: () => ({
                batchSize: () => mockInventories[Symbol.iterator](),
              }),
              updateOne: updateOneMock,
            };
          }
          if (name === 'products') {
            return {
              findOne: async () => mockParentProduct,
            };
          }
        },
      };

      const result = await backfillInventoryVariantIds({
        connection: mockConnection,
        execute: false, // Dry run!
        logger: () => {},
      });

      expect(result.dryRun).toBe(true);
      expect(result.matched).toBe(1);
      expect(result.updated).toBe(0);
      expect(result.countsByStatus.MATCHED).toBe(1);
      expect(updateOneMock).not.toHaveBeenCalled();
    });

    // 11. Execute mode updates only eligible records
    it('execute mode updates only eligible records using the exact conditional filter', async () => {
      const parentProductId = new Types.ObjectId();
      const variantObjectId = new Types.ObjectId();
      const invId = new Types.ObjectId();

      const mockInventories = [
        {
          _id: invId,
          productId: parentProductId,
          sku: 'SKU-ELIGIBLE',
          variantId: null,
        },
      ];

      const mockParentProduct = {
        _id: parentProductId,
        variants: [{ _id: variantObjectId, sku: 'SKU-ELIGIBLE' }],
      };

      const updateOneMock = jest.fn().mockResolvedValue({ modifiedCount: 1 });

      const mockConnection: any = {
        collection: (name: string) => {
          if (name === 'inventories') {
            return {
              find: () => ({
                batchSize: () => mockInventories[Symbol.iterator](),
              }),
              updateOne: updateOneMock,
            };
          }
          if (name === 'products') {
            return {
              findOne: async () => mockParentProduct,
            };
          }
        },
      };

      const result = await backfillInventoryVariantIds({
        connection: mockConnection,
        execute: true,
        logger: () => {},
      });

      expect(result.updated).toBe(1);
      expect(updateOneMock).toHaveBeenCalledWith(
        expect.objectContaining({
          _id: invId,
          productId: parentProductId,
          sku: 'SKU-ELIGIBLE',
        }),
        { $set: { variantId: variantObjectId.toString() } },
      );
    });

    // 12. Existing non-null variantIds are never overwritten
    it('existing non-null variantIds are excluded from backfill and never overwritten', async () => {
      // Find filter in backfill explicitly excludes records where variantId is non-null
      const updateOneMock = jest.fn();

      const mockConnection: any = {
        collection: (name: string) => {
          if (name === 'inventories') {
            return {
              find: (filter: any) => {
                expect(filter).toEqual({
                  $or: [
                    { variantId: null },
                    { variantId: { $exists: false } },
                    { variantId: '' },
                  ],
                });
                return {
                  batchSize: () => [][Symbol.iterator](), // No records match because all have variantId populated
                };
              },
              updateOne: updateOneMock,
            };
          }
          if (name === 'products') {
            return { findOne: async () => null };
          }
        },
      };

      const result = await backfillInventoryVariantIds({
        connection: mockConnection,
        execute: true,
        logger: () => {},
      });

      expect(result.totalInspected).toBe(0);
      expect(updateOneMock).not.toHaveBeenCalled();
    });

    // 13. Stock fields and __v remain untouched
    it('backfill never touches stock fields or __v', async () => {
      const parentProductId = new Types.ObjectId();
      const variantObjectId = new Types.ObjectId();
      const invId = new Types.ObjectId();

      const mockInventories = [
        {
          _id: invId,
          productId: parentProductId,
          sku: 'SKU-STOCK-TEST',
          variantId: null,
          availableStock: 50,
          reservedStock: 10,
          __v: 5,
        },
      ];

      const mockParentProduct = {
        _id: parentProductId,
        variants: [{ _id: variantObjectId, sku: 'SKU-STOCK-TEST' }],
      };

      const updateOneMock = jest.fn().mockResolvedValue({ modifiedCount: 1 });

      const mockConnection: any = {
        collection: (name: string) => {
          if (name === 'inventories') {
            return {
              find: () => ({
                batchSize: () => mockInventories[Symbol.iterator](),
              }),
              updateOne: updateOneMock,
            };
          }
          if (name === 'products') {
            return { findOne: async () => mockParentProduct };
          }
        },
      };

      await backfillInventoryVariantIds({
        connection: mockConnection,
        execute: true,
        logger: () => {},
      });

      const updateArg = updateOneMock.mock.calls[0][1];
      expect(updateArg).toEqual({
        $set: { variantId: variantObjectId.toString() },
      });
      // Explicitly assert that availableStock, reservedStock, and __v are not in the update payload
      expect(updateArg.$set).not.toHaveProperty('availableStock');
      expect(updateArg.$set).not.toHaveProperty('reservedStock');
      expect(updateArg.$set).not.toHaveProperty('__v');
      expect(updateArg).not.toHaveProperty('$inc');
    });

    // 14. Repeated execution is idempotent
    it('repeated execution is idempotent and does not produce duplicate updates or modify unassigned records', async () => {
      const parentProductId = new Types.ObjectId();
      const variantObjectId = new Types.ObjectId();
      const invId1 = new Types.ObjectId();
      const invId2 = new Types.ObjectId();

      // In-memory collection state
      const dbInventories: any[] = [
        {
          _id: invId1,
          productId: parentProductId,
          sku: 'SKU-IDEMPOTENT-MATCH',
          variantId: null,
        },
        {
          _id: invId2,
          productId: parentProductId,
          sku: 'SKU-IDEMPOTENT-UNMATCHED',
          variantId: null,
        },
      ];

      const mockParentProduct = {
        _id: parentProductId,
        variants: [{ _id: variantObjectId, sku: 'SKU-IDEMPOTENT-MATCH' }],
      };

      const createConnection = () => ({
        collection: (name: string) => {
          if (name === 'inventories') {
            return {
              find: (query: any) => ({
                batchSize: () =>
                  dbInventories
                    .filter((inv) => inv.variantId === null)
                    [Symbol.iterator](),
              }),
              updateOne: async (query: any, update: any) => {
                const target = dbInventories.find(
                  (inv) =>
                    inv._id.toString() === query._id.toString() &&
                    inv.variantId === null,
                );
                if (target) {
                  Object.assign(target, update.$set);
                  return { modifiedCount: 1 };
                }
                return { modifiedCount: 0 };
              },
            };
          }
          if (name === 'products') {
            return {
              findOne: async (query: any) => {
                if (
                  query.$or?.some(
                    (c: any) =>
                      c._id?.toString() === parentProductId.toString(),
                  )
                ) {
                  return mockParentProduct;
                }
                return null;
              },
            };
          }
        },
      });

      // Pass 1:
      const res1 = await backfillInventoryVariantIds({
        connection: createConnection() as any,
        execute: true,
        logger: () => {},
      });

      expect(res1.updated).toBe(1);
      expect(res1.unresolved).toBe(1);
      // invId1 now has variantId populated
      expect(dbInventories[0].variantId).toBe(variantObjectId.toString());
      // invId2 was NOT matched, so its variantId remains null (not modified)
      expect(dbInventories[1].variantId).toBeNull();

      // Pass 2: Re-run
      const res2 = await backfillInventoryVariantIds({
        connection: createConnection() as any,
        execute: true,
        logger: () => {},
      });

      // invId1 was excluded because variantId is non-null
      // invId2 is inspected again and reported as unresolved again, with 0 updates!
      expect(res2.updated).toBe(0);
      expect(res2.unresolved).toBe(1);
      expect(dbInventories[0].variantId).toBe(variantObjectId.toString());
      expect(dbInventories[1].variantId).toBeNull();
    });

    // Verification helper audit
    it('verifyInventoryVariantIds accurately validates consistent state with parent product correlation', async () => {
      const parentProductId = new Types.ObjectId();
      const variantId = new Types.ObjectId();
      const mockInventories = [
        {
          _id: new Types.ObjectId(),
          productId: parentProductId,
          sku: 'SKU-OK',
          variantId: variantId.toString(),
        },
      ];

      const mockProducts = [
        {
          _id: parentProductId,
          variants: [{ _id: variantId, sku: 'SKU-OK' }],
        },
      ];

      const mockConnection: any = {
        collection: (name: string) => {
          if (name === 'inventories') {
            return {
              countDocuments: async (query?: any) => {
                if (query?.variantId?.$ne) return 1;
                if (query?.$or) return 0;
                return 1;
              },
              findOne: async (query: any) => {
                return (
                  mockInventories.find(
                    (i) =>
                      i.sku === query.sku &&
                      i.productId.toString() === query.productId?.toString(),
                  ) || null
                );
              },
              find: (query?: any) => {
                let filtered = mockInventories;
                if (query?.sku && query?.productId) {
                  filtered = filtered.filter(
                    (i) =>
                      i.sku === query.sku &&
                      i.productId.toString() === query.productId.toString(),
                  );
                } else if (query?.variantId?.$ne) {
                  filtered = filtered.filter(
                    (i) =>
                      i.variantId !== null &&
                      i.variantId !== undefined &&
                      i.variantId !== '',
                  );
                }
                return {
                  toArray: async () => filtered,
                  [Symbol.asyncIterator]: async function* () {
                    for (const inv of filtered) yield inv;
                  },
                };
              },
            };
          }
          if (name === 'products') {
            return {
              find: () => ({
                [Symbol.asyncIterator]: async function* () {
                  for (const prod of mockProducts) yield prod;
                },
              }),
              findOne: async (query?: any) =>
                mockProducts.find(
                  (p) =>
                    !query?._id || p._id.toString() === query._id.toString(),
                ) || null,
            };
          }
        },
      };

      const report = await verifyInventoryVariantIds({
        connection: mockConnection,
        logger: () => {},
      });

      expect(report.isValid).toBe(true);
      expect(report.totalInventories).toBe(1);
      expect(report.populatedVariantIdCount).toBe(1);
      expect(report.activeVariantsWithoutInventoryVariantId).toBe(0);
      expect(report.danglingVariantIds).toBe(0);
    });
  });

  // =========================================================================
  // Remediation B: UpdateVariantDto Contract
  // =========================================================================
  describe('Remediation B: UpdateVariantDto Contract', () => {
    it('1. accepts update variant payload without initialStock', async () => {
      const dto = plainToInstance(UpdateVariantDto, {
        sku: 'VAR-OPT-01',
        price: 99.99,
      });
      const errors = await validate(dto);
      expect(errors.length).toBe(0);
    });

    it('2. accepts update variant payload with valid initialStock', async () => {
      const dto = plainToInstance(UpdateVariantDto, {
        sku: 'VAR-OPT-02',
        price: 99.99,
        initialStock: 25,
      });
      const errors = await validate(dto);
      expect(errors.length).toBe(0);
    });

    it('3. rejects update variant payload with negative initialStock', async () => {
      const dto = plainToInstance(UpdateVariantDto, {
        sku: 'VAR-OPT-03',
        price: 99.99,
        initialStock: -5,
      });
      const errors = await validate(dto);
      expect(errors.length).toBeGreaterThan(0);
      expect(errors.some((e) => e.property === 'initialStock')).toBe(true);
    });

    it('4. rejects create variant payload without required initialStock', async () => {
      const dto = plainToInstance(CreateVariantDto, {
        sku: 'VAR-CREATE-01',
        price: 99.99,
      });
      const errors = await validate(dto);
      expect(errors.length).toBeGreaterThan(0);
      expect(errors.some((e) => e.property === 'initialStock')).toBe(true);
    });
  });

  // =========================================================================
  // Remediation C: Direct Reservation Product & Variant State Enforcement
  // =========================================================================
  describe('Remediation C: Direct Reservation Product & Variant State Enforcement', () => {
    const parentProdId = new Types.ObjectId();
    const vId = new Types.ObjectId();
    const activeProduct = {
      _id: parentProdId,
      title: 'Active Product',
      approvalStatus: ProductApprovalStatusEnum.APPROVED,
      isActive: true,
      variants: [
        {
          _id: vId,
          sku: 'RES-SKU-01',
          price: 50,
          isActive: true,
        },
      ],
    };

    it('rejects reservation if Inventory record does not exist', async () => {
      mockInventoryRepo.getOne.mockResolvedValue(null);

      await expect(
        service.reserveStockAtomic('RES-SKU-01', 2),
      ).rejects.toThrow(NotFoundException);
    });

    it('rejects reservation if parent Product does not exist', async () => {
      mockInventoryRepo.getOne.mockResolvedValue({
        _id: new Types.ObjectId(),
        productId: parentProdId,
        sku: 'RES-SKU-01',
        variantId: vId.toString(),
      });
      mockProductRepo.getOne.mockResolvedValue(null);

      await expect(
        service.reserveStockAtomic('RES-SKU-01', 2),
      ).rejects.toThrow(NotFoundException);
    });

    it('rejects reservation if parent Product is unapproved (PENDING_APPROVAL)', async () => {
      mockInventoryRepo.getOne.mockResolvedValue({
        _id: new Types.ObjectId(),
        productId: parentProdId,
        sku: 'RES-SKU-01',
        variantId: vId.toString(),
      });
      mockProductRepo.getOne.mockResolvedValue({
        ...activeProduct,
        approvalStatus: ProductApprovalStatusEnum.PENDING_APPROVAL,
      });

      await expect(
        service.reserveStockAtomic('RES-SKU-01', 2),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects reservation if parent Product has isActive: false', async () => {
      mockInventoryRepo.getOne.mockResolvedValue({
        _id: new Types.ObjectId(),
        productId: parentProdId,
        sku: 'RES-SKU-01',
        variantId: vId.toString(),
      });
      mockProductRepo.getOne.mockResolvedValue({
        ...activeProduct,
        isActive: false,
      });

      await expect(
        service.reserveStockAtomic('RES-SKU-01', 2),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects reservation if variant has isActive: false', async () => {
      mockInventoryRepo.getOne.mockResolvedValue({
        _id: new Types.ObjectId(),
        productId: parentProdId,
        sku: 'RES-SKU-01',
        variantId: vId.toString(),
      });
      mockProductRepo.getOne.mockResolvedValue({
        ...activeProduct,
        variants: [
          {
            _id: vId,
            sku: 'RES-SKU-01',
            price: 50,
            isActive: false, // Inactive variant!
          },
        ],
      });

      await expect(
        service.reserveStockAtomic('RES-SKU-01', 2),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects reservation if variant does not exist on parent Product', async () => {
      mockInventoryRepo.getOne.mockResolvedValue({
        _id: new Types.ObjectId(),
        productId: parentProdId,
        sku: 'RES-SKU-01',
        variantId: vId.toString(),
      });
      mockProductRepo.getOne.mockResolvedValue({
        ...activeProduct,
        variants: [], // No variants
      });

      await expect(
        service.reserveStockAtomic('RES-SKU-01', 2),
      ).rejects.toThrow(NotFoundException);
    });

    it('rejects reservation if inventory variantId does not match product variant ID', async () => {
      const differentVariantId = new Types.ObjectId();
      mockInventoryRepo.getOne.mockResolvedValue({
        _id: new Types.ObjectId(),
        productId: parentProdId,
        sku: 'RES-SKU-01',
        variantId: differentVariantId.toString(), // Mismatched!
      });
      mockProductRepo.getOne.mockResolvedValue(activeProduct);

      await expect(
        service.reserveStockAtomic('RES-SKU-01', 2),
      ).rejects.toThrow(ConflictException);
    });

    it('allows reservation for active approved Product and Variant', async () => {
      mockInventoryRepo.getOne.mockResolvedValue({
        _id: new Types.ObjectId(),
        productId: parentProdId,
        sku: 'RES-SKU-01',
        variantId: vId.toString(),
      });
      mockProductRepo.getOne.mockResolvedValue(activeProduct);
      mockInventoryRepo.reserveStockAtomic.mockResolvedValue(true);

      const res = await service.reserveStockAtomic('RES-SKU-01', 2);
      expect(res.success).toBe(true);
      expect(mockInventoryRepo.reserveStockAtomic).toHaveBeenCalledWith('RES-SKU-01', 2);
    });
  });

  // =========================================================================
  // Remediation F: Protect Non-Null Inventory.variantId Associations
  // =========================================================================
  describe('Remediation F: Protect Non-Null Inventory.variantId Associations', () => {
    const parentProdId = new Types.ObjectId();
    const vId1 = new Types.ObjectId();
    const baseProduct = {
      _id: parentProdId,
      title: 'Variant Product',
      sellingEntityId: mockSellingEntityId,
      approvalStatus: ProductApprovalStatusEnum.APPROVED,
      variants: [
        {
          _id: vId1,
          sku: 'SKU-RECON-1',
          price: 100,
          isActive: true,
        },
      ],
    };

    beforeEach(() => {
      mockProductRepo.getOne.mockResolvedValue(baseProduct);
      mockProductRepo.updateOne.mockResolvedValue({ modifiedCount: 1 });
    });

    it('Case 1: Null legacy variantId with exact parent+SKU match — safe alignment', async () => {
      const invId = new Types.ObjectId();
      mockInventoryRepo.getOne.mockResolvedValue({
        _id: invId,
        productId: parentProdId,
        sku: 'SKU-RECON-1',
        variantId: null,
      });

      await service.updateProduct(
        parentProdId.toString(),
        {
          variants: [
            { _id: vId1.toString(), sku: 'SKU-RECON-1', price: 100 },
          ],
        } as any,
        mockSellerUser,
      );

      expect(mockInventoryRepo.model.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({ _id: invId, productId: parentProdId }),
        { $set: { variantId: vId1.toString() } },
      );
    });

    it('Case 2: Missing variantId with exact parent+SKU match — safe alignment', async () => {
      const invId = new Types.ObjectId();
      mockInventoryRepo.getOne.mockResolvedValue({
        _id: invId,
        productId: parentProdId,
        sku: 'SKU-RECON-1',
      });

      await service.updateProduct(
        parentProdId.toString(),
        {
          variants: [
            { _id: vId1.toString(), sku: 'SKU-RECON-1', price: 100 },
          ],
        } as any,
        mockSellerUser,
      );

      expect(mockInventoryRepo.model.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({ _id: invId, productId: parentProdId }),
        { $set: { variantId: vId1.toString() } },
      );
    });

    it('Case 3: Empty string legacy variantId with exact parent+SKU match — safe alignment', async () => {
      const invId = new Types.ObjectId();
      mockInventoryRepo.getOne.mockResolvedValue({
        _id: invId,
        productId: parentProdId,
        sku: 'SKU-RECON-1',
        variantId: '',
      });

      await service.updateProduct(
        parentProdId.toString(),
        {
          variants: [
            { _id: vId1.toString(), sku: 'SKU-RECON-1', price: 100 },
          ],
        } as any,
        mockSellerUser,
      );

      expect(mockInventoryRepo.model.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({ _id: invId, productId: parentProdId }),
        { $set: { variantId: vId1.toString() } },
      );
    });

    it('Case 4: Correct non-null variantId is preserved without writes', async () => {
      const invId = new Types.ObjectId();
      mockInventoryRepo.getOne.mockResolvedValue({
        _id: invId,
        productId: parentProdId,
        sku: 'SKU-RECON-1',
        variantId: vId1.toString(),
      });
      mockInventoryRepo.model.updateOne.mockClear();

      await service.updateProduct(
        parentProdId.toString(),
        {
          variants: [
            { _id: vId1.toString(), sku: 'SKU-RECON-1', price: 100 },
          ],
        } as any,
        mockSellerUser,
      );

      expect(mockInventoryRepo.model.updateOne).not.toHaveBeenCalled();
    });

    it('Case 5: Non-null mismatched variantId belonging to another variant — conflict, no overwrite', async () => {
      const invId = new Types.ObjectId();
      const otherVariantId = new Types.ObjectId();
      mockInventoryRepo.getOne.mockResolvedValue({
        _id: invId,
        productId: parentProdId,
        sku: 'SKU-RECON-1',
        variantId: otherVariantId.toString(),
      });

      await expect(
        service.updateProduct(
          parentProdId.toString(),
          {
            variants: [
              { _id: vId1.toString(), sku: 'SKU-RECON-1', price: 100 },
            ],
          } as any,
          mockSellerUser,
        ),
      ).rejects.toThrow(ConflictException);
    });

    it('Case 6: Non-null mismatched unresolvable variantId — conflict, no overwrite', async () => {
      const invId = new Types.ObjectId();
      mockInventoryRepo.getOne.mockResolvedValue({
        _id: invId,
        productId: parentProdId,
        sku: 'SKU-RECON-1',
        variantId: 'unresolvable-id',
      });

      await expect(
        service.updateProduct(
          parentProdId.toString(),
          {
            variants: [
              { _id: vId1.toString(), sku: 'SKU-RECON-1', price: 100 },
            ],
          } as any,
          mockSellerUser,
        ),
      ).rejects.toThrow(ConflictException);
    });

    it('Case 7: Cross-product ownership mismatch — conflict, no overwrite', async () => {
      const invId = new Types.ObjectId();
      const anotherProductId = new Types.ObjectId();
      mockInventoryRepo.getOne.mockResolvedValue({
        _id: invId,
        productId: anotherProductId,
        sku: 'SKU-RECON-1',
        variantId: vId1.toString(),
      });

      await expect(
        service.updateProduct(
          parentProdId.toString(),
          {
            variants: [
              { _id: vId1.toString(), sku: 'SKU-RECON-1', price: 100 },
            ],
          } as any,
          mockSellerUser,
        ),
      ).rejects.toThrow(ConflictException);
    });
  });

  // =========================================================================
  // Remediation A: Enhanced Verifier Integrity
  // =========================================================================
  describe('Remediation A: Enhanced Verifier Integrity', () => {
    it('detects duplicate Inventory records for the same (productId, sku) and reports non-success', async () => {
      const parentProductId = new Types.ObjectId();
      const variantId = new Types.ObjectId();
      const mockInventories = [
        {
          _id: new Types.ObjectId(),
          productId: parentProductId,
          sku: 'SKU-DUP',
          variantId: variantId.toString(),
        },
        {
          _id: new Types.ObjectId(),
          productId: parentProductId,
          sku: 'SKU-DUP',
          variantId: variantId.toString(),
        },
      ];
      const mockProducts = [
        {
          _id: parentProductId,
          variants: [{ _id: variantId, sku: 'SKU-DUP' }],
        },
      ];

      const mockConn: any = {
        collection: (name: string) => {
          if (name === 'inventories') {
            return {
              countDocuments: async () => 2,
              find: () => ({
                toArray: async () => mockInventories,
                [Symbol.asyncIterator]: async function* () {
                  for (const inv of mockInventories) yield inv;
                },
              }),
            };
          }
          if (name === 'products') {
            return {
              find: () => ({
                [Symbol.asyncIterator]: async function* () {
                  for (const prod of mockProducts) yield prod;
                },
              }),
              findOne: async () => mockProducts[0],
            };
          }
        },
      };

      const result = await verifyInventoryVariantIds({
        connection: mockConn,
        logger: () => {},
      });

      expect(result.isValid).toBe(false);
      expect(result.duplicateInventoryCount).toBe(2);
      expect(result.details.duplicateInventoryGroups.length).toBe(1);
      expect(result.details.duplicateInventoryGroups[0].sku).toBe('SKU-DUP');
    });

    it('detects SKU mismatch between Inventory record and variant and reports non-success', async () => {
      const parentProductId = new Types.ObjectId();
      const variantId = new Types.ObjectId();
      const mockInventories = [
        {
          _id: new Types.ObjectId(),
          productId: parentProductId,
          sku: 'SKU-RED',
          variantId: variantId.toString(),
        },
      ];
      const mockProducts = [
        {
          _id: parentProductId,
          variants: [{ _id: variantId, sku: 'SKU-BLUE' }],
        },
      ];

      const mockConn: any = {
        collection: (name: string) => {
          if (name === 'inventories') {
            return {
              countDocuments: async () => 1,
              find: () => ({
                toArray: async () => mockInventories,
                [Symbol.asyncIterator]: async function* () {
                  for (const inv of mockInventories) yield inv;
                },
              }),
            };
          }
          if (name === 'products') {
            return {
              find: () => ({
                [Symbol.asyncIterator]: async function* () {
                  for (const prod of mockProducts) yield prod;
                },
              }),
              findOne: async () => mockProducts[0],
            };
          }
        },
      };

      const result = await verifyInventoryVariantIds({
        connection: mockConn,
        logger: () => {},
      });

      expect(result.isValid).toBe(false);
      expect(result.skuMismatchedVariantCount).toBe(1);
      expect(result.details.skuMismatchedVariantIds.length).toBe(1);
    });

    it('detects duplicate variant IDs and duplicate variant SKUs inside a Product', async () => {
      const parentProductId = new Types.ObjectId();
      const sharedVariantId = new Types.ObjectId();
      const mockProducts = [
        {
          _id: parentProductId,
          variants: [
            { _id: sharedVariantId, sku: 'SKU-A' },
            { _id: sharedVariantId, sku: 'SKU-A' },
          ],
        },
      ];

      const mockConn: any = {
        collection: (name: string) => {
          if (name === 'inventories') {
            return {
              countDocuments: async () => 0,
              find: () => ({
                toArray: async () => [],
                [Symbol.asyncIterator]: async function* () {},
              }),
            };
          }
          if (name === 'products') {
            return {
              find: () => ({
                [Symbol.asyncIterator]: async function* () {
                  for (const prod of mockProducts) yield prod;
                },
              }),
              findOne: async () => mockProducts[0],
            };
          }
        },
      };

      const result = await verifyInventoryVariantIds({
        connection: mockConn,
        logger: () => {},
      });

      expect(result.isValid).toBe(false);
      expect(result.productVariantDefectCount).toBeGreaterThan(0);
      expect(result.details.duplicateVariantIdsInProducts.length).toBe(1);
      expect(result.details.duplicateVariantSkusInProducts.length).toBe(1);
    });

    it('detects orphaned Inventory records whose parent Product does not exist', async () => {
      const missingProductId = new Types.ObjectId();
      const variantId = new Types.ObjectId();
      const mockInventories = [
        {
          _id: new Types.ObjectId(),
          productId: missingProductId,
          sku: 'SKU-ORPHAN',
          variantId: variantId.toString(),
        },
      ];

      const mockConn: any = {
        collection: (name: string) => {
          if (name === 'inventories') {
            return {
              countDocuments: async () => 1,
              find: () => ({
                toArray: async () => mockInventories,
                [Symbol.asyncIterator]: async function* () {
                  for (const inv of mockInventories) yield inv;
                },
              }),
            };
          }
          if (name === 'products') {
            return {
              find: () => ({
                [Symbol.asyncIterator]: async function* () {},
              }),
              findOne: async () => null,
            };
          }
        },
      };

      const result = await verifyInventoryVariantIds({
        connection: mockConn,
        logger: () => {},
      });

      expect(result.isValid).toBe(false);
      expect(result.details.orphanedInventoryIds.length).toBe(1);
    });
  });
});
