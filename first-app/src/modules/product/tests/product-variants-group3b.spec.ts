import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  ValidationPipe,
} from '@nestjs/common';
import { ArgumentMetadata } from '@nestjs/common/interfaces';
import { Types } from 'mongoose';
import { ProductService } from '../product.service';
import { ProductFactory } from '../factory/product.factory';
import { ProductTypeEnum } from '../../../common/enums/product-type.enum';
import { ProductApprovalStatusEnum } from '../../../common/enums/product-approval-status.enum';
import { EntityStatusEnum } from '../../../common/enums/entity-status.enum';
import { RolesEnum } from '../../../common/enums/roles';
import { CreateProductDto } from '../dto/create-product.dto';
import { UpdateProductDto } from '../dto/update-product.dto';
import { UpdateVariantDto } from '../dto/update-variant.dto';

describe('Group 3B: Variant Identity & Updates', () => {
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
    legalName: 'Test Seller LLC',
    tradeName: 'Test Store',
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
      model: {
        updateOne: jest
          .fn()
          .mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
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
  // 1. DTO & ValidationPipe Tests
  // =========================================================================
  describe('DTO Validation (UpdateVariantDto & UpdateProductDto)', () => {
    const pipe = new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    });

    const updateMetadata: ArgumentMetadata = {
      type: 'body',
      metatype: UpdateProductDto,
      data: '',
    };

    const createMetadata: ArgumentMetadata = {
      type: 'body',
      metatype: CreateProductDto,
      data: '',
    };

    it('UpdateProductDto accepts variant with valid MongoDB ObjectId _id', async () => {
      const validId = new Types.ObjectId().toString();
      const payload = {
        variants: [
          {
            _id: validId,
            sku: 'SKU-UPDATE-1',
            price: 150,
            initialStock: 10,
          },
        ],
      };

      const result = await pipe.transform(payload, updateMetadata);
      expect(result.variants).toBeDefined();
      expect(result.variants[0]._id).toBe(validId);
      expect(result.variants[0].sku).toBe('SKU-UPDATE-1');
      expect(result.variants[0].price).toBe(150);
    });

    it('UpdateProductDto accepts variant without _id (legacy/new variant)', async () => {
      const payload = {
        variants: [
          {
            sku: 'SKU-LEGACY-1',
            price: 99,
            initialStock: 5,
          },
        ],
      };

      const result = await pipe.transform(payload, updateMetadata);
      expect(result.variants).toBeDefined();
      expect(result.variants[0]._id).toBeUndefined();
      expect(result.variants[0].sku).toBe('SKU-LEGACY-1');
    });

    it('UpdateProductDto rejects invalid/malformed _id in variants', async () => {
      const payload = {
        variants: [
          {
            _id: 'not-a-valid-mongo-id',
            sku: 'SKU-BAD-ID',
            price: 50,
            initialStock: 10,
          },
        ],
      };

      await expect(pipe.transform(payload, updateMetadata)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('CreateProductDto rejects _id in variants (whitelisting prevents client injection)', async () => {
      const validId = new Types.ObjectId().toString();
      const payload = {
        title: 'New Product',
        categoryId: new Types.ObjectId().toString(),
        variants: [
          {
            _id: validId,
            sku: 'SKU-CREATE-1',
            price: 100,
            initialStock: 10,
          },
        ],
      };

      await expect(pipe.transform(payload, createMetadata)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('UpdateProductDto rejects unknown unexpected fields in variants', async () => {
      const payload = {
        variants: [
          {
            sku: 'SKU-1',
            price: 100,
            initialStock: 10,
            forbiddenField: 'hacker',
          },
        ],
      };

      await expect(pipe.transform(payload, updateMetadata)).rejects.toThrow(
        BadRequestException,
      );
    });
  });

  // =========================================================================
  // 2. Explicit _id Reconciliation Tests
  // =========================================================================
  describe('Explicit _id Reconciliation', () => {
    const existingVariantId1 = new Types.ObjectId();
    const existingVariantId2 = new Types.ObjectId();

    const existingProduct = {
      _id: new Types.ObjectId(mockProductId),
      title: 'Variable Product',
      sellingEntityId: new Types.ObjectId(mockSellingEntityId),
      productType: ProductTypeEnum.VARIABLE,
      variants: [
        {
          _id: existingVariantId1,
          sku: 'VAR-ORIGINAL-1',
          price: 100,
          attributes: { color: 'red', size: 'M' },
          isActive: true,
        },
        {
          _id: existingVariantId2,
          sku: 'VAR-ORIGINAL-2',
          price: 150,
          attributes: { color: 'blue', size: 'L' },
          isActive: false,
        },
      ],
    };

    it('updating an existing variant without changing its own SKU remains accepted and preserves variant identity (_id)', async () => {
      mockProductRepo.getOne.mockResolvedValue({ ...existingProduct });

      const dto: UpdateProductDto = {
        variants: [
          {
            _id: existingVariantId1.toString(),
            sku: 'VAR-ORIGINAL-1',
            price: 199,
            initialStock: 10,
          },
          {
            _id: existingVariantId2.toString(),
            sku: 'VAR-ORIGINAL-2',
            price: 150,
            initialStock: 10,
          },
        ],
      };

      const result = await service.updateProduct(
        mockProductId,
        dto,
        mockSellerUser,
      );
      expect(result.data.variants).toHaveLength(2);
      const updatedVariant = result.data.variants[0];
      expect(updatedVariant._id.toString()).toBe(existingVariantId1.toString());
      expect(updatedVariant.price).toBe(199);
      expect(updatedVariant.sku).toBe('VAR-ORIGINAL-1');
      // Preserved attributes from existing variant
      expect(updatedVariant.attributes).toEqual({ color: 'red', size: 'M' });
      // Preserved isActive from existing variant
      expect(updatedVariant.isActive).toBe(true);
    });

    it('updates variant attributes and preserves existing variant _id', async () => {
      mockProductRepo.getOne.mockResolvedValue({ ...existingProduct });

      const dto: UpdateProductDto = {
        variants: [
          {
            _id: existingVariantId1.toString(),
            sku: 'VAR-ORIGINAL-1',
            price: 100,
            initialStock: 10,
            attributes: { color: 'crimson', size: 'XL' },
          },
          {
            _id: existingVariantId2.toString(),
            sku: 'VAR-ORIGINAL-2',
            price: 150,
            initialStock: 10,
          },
        ],
      };

      const result = await service.updateProduct(
        mockProductId,
        dto,
        mockSellerUser,
      );
      const updatedVariant = result.data.variants[0];
      expect(updatedVariant._id.toString()).toBe(existingVariantId1.toString());
      expect(updatedVariant.attributes).toEqual({ color: 'crimson', size: 'XL' });
    });

    it('rejects explicit-ID SKU rename even to an unused SKU with ConflictException (PT-04)', async () => {
      mockProductRepo.getOne.mockResolvedValue({ ...existingProduct });

      const dto: UpdateProductDto = {
        variants: [
          {
            _id: existingVariantId1.toString(),
            sku: 'VAR-RENAMED-SKU',
            price: 120,
            initialStock: 10,
          },
          {
            _id: existingVariantId2.toString(),
            sku: 'VAR-ORIGINAL-2',
            price: 150,
            initialStock: 10,
          },
        ],
      };

      await expect(
        service.updateProduct(mockProductId, dto, mockSellerUser),
      ).rejects.toThrow(ConflictException);
    });

    it('rejects explicit-ID SKU rename to a SKU belonging to another existing variant that is also submitted with ConflictException', async () => {
      mockProductRepo.getOne.mockResolvedValue({ ...existingProduct });

      // Variant 1 tries to rename its SKU to Variant 2's SKU ('VAR-ORIGINAL-2'), while Variant 2 is also submitted
      const dto: UpdateProductDto = {
        variants: [
          {
            _id: existingVariantId1.toString(),
            sku: 'VAR-ORIGINAL-2',
            price: 110,
            initialStock: 10,
          },
          {
            _id: existingVariantId2.toString(),
            sku: 'VAR-NEW-SKU-2',
            price: 150,
            initialStock: 10,
          },
        ],
      };

      await expect(
        service.updateProduct(mockProductId, dto, mockSellerUser),
      ).rejects.toThrow(ConflictException);
    });

    it('rejects explicit-ID SKU rename to a SKU belonging to another existing variant that is omitted from the request with ConflictException', async () => {
      mockProductRepo.getOne.mockResolvedValue({ ...existingProduct });

      // Variant 1 tries to rename its SKU to Variant 2's SKU ('VAR-ORIGINAL-2'), while Variant 2 is omitted from the request
      const dto: UpdateProductDto = {
        variants: [
          {
            _id: existingVariantId1.toString(),
            sku: 'VAR-ORIGINAL-2',
            price: 110,
            initialStock: 10,
          },
        ],
      };

      await expect(
        service.updateProduct(mockProductId, dto, mockSellerUser),
      ).rejects.toThrow(ConflictException);
    });

    it('preserves existing isActive=false when omitted from update request', async () => {
      mockProductRepo.getOne.mockResolvedValue({ ...existingProduct });

      const dto: UpdateProductDto = {
        variants: [
          {
            _id: existingVariantId1.toString(),
            sku: 'VAR-ORIGINAL-1',
            price: 100,
            initialStock: 10,
          },
          {
            _id: existingVariantId2.toString(),
            sku: 'VAR-ORIGINAL-2',
            price: 160,
            initialStock: 10,
          },
        ],
      };

      const result = await service.updateProduct(
        mockProductId,
        dto,
        mockSellerUser,
      );
      const updatedVariant = result.data.variants[1];
      expect(updatedVariant._id.toString()).toBe(existingVariantId2.toString());
      expect(updatedVariant.isActive).toBe(false);
    });

    it('updates isActive when explicitly provided in request', async () => {
      mockProductRepo.getOne.mockResolvedValue({ ...existingProduct });

      const dto: UpdateProductDto = {
        variants: [
          {
            _id: existingVariantId1.toString(),
            sku: 'VAR-ORIGINAL-1',
            price: 100,
            initialStock: 10,
          },
          {
            _id: existingVariantId2.toString(),
            sku: 'VAR-ORIGINAL-2',
            price: 160,
            initialStock: 10,
            isActive: true,
          },
        ],
      };

      const result = await service.updateProduct(
        mockProductId,
        dto,
        mockSellerUser,
      );
      const updatedVariant = result.data.variants[1];
      expect(updatedVariant._id.toString()).toBe(existingVariantId2.toString());
      expect(updatedVariant.isActive).toBe(true);
    });

    it('rejects unknown/foreign _id not belonging to the product with BadRequestException', async () => {
      mockProductRepo.getOne.mockResolvedValue({ ...existingProduct });
      const foreignId = new Types.ObjectId().toString();

      const dto: UpdateProductDto = {
        variants: [
          {
            _id: foreignId,
            sku: 'VAR-UNKNOWN-ID',
            price: 100,
            initialStock: 10,
          },
        ],
      };

      await expect(
        service.updateProduct(mockProductId, dto, mockSellerUser),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects malformed _id with BadRequestException', async () => {
      mockProductRepo.getOne.mockResolvedValue({ ...existingProduct });

      const dto: UpdateProductDto = {
        variants: [
          {
            _id: 'malformed-not-valid-hex-id',
            sku: 'VAR-MALFORMED',
            price: 100,
            initialStock: 10,
          },
        ],
      };

      await expect(
        service.updateProduct(mockProductId, dto, mockSellerUser),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects duplicate _id values in update request with BadRequestException', async () => {
      mockProductRepo.getOne.mockResolvedValue({ ...existingProduct });

      const dto: UpdateProductDto = {
        variants: [
          {
            _id: existingVariantId1.toString(),
            sku: 'VAR-DUP-1',
            price: 100,
            initialStock: 10,
            attributes: { color: 'red' },
          },
          {
            _id: existingVariantId1.toString(),
            sku: 'VAR-DUP-2',
            price: 110,
            initialStock: 10,
            attributes: { color: 'blue' },
          },
        ],
      };

      await expect(
        service.updateProduct(mockProductId, dto, mockSellerUser),
      ).rejects.toThrow(BadRequestException);
    });
  });

  // =========================================================================
  // 3. Legacy SKU-Based Matching (_id omitted)
  // =========================================================================
  describe('Legacy SKU Fallback Matching (_id omitted)', () => {
    const existingVariantId = new Types.ObjectId();

    const existingProduct = {
      _id: new Types.ObjectId(mockProductId),
      title: 'Simple Product',
      sellingEntityId: new Types.ObjectId(mockSellingEntityId),
      productType: ProductTypeEnum.SIMPLE,
      variants: [
        {
          _id: existingVariantId,
          sku: 'LEGACY-SKU-1',
          price: 100,
          attributes: { size: 'M' },
          isActive: true,
        },
      ],
    };

    it('omitted _id matches existing variant by SKU and preserves its _id', async () => {
      mockProductRepo.getOne.mockResolvedValue({ ...existingProduct });

      const dto: UpdateProductDto = {
        variants: [
          {
            sku: 'LEGACY-SKU-1',
            price: 135,
            initialStock: 10,
          },
        ],
      };

      const result = await service.updateProduct(
        mockProductId,
        dto,
        mockSellerUser,
      );
      const updatedVariant = result.data.variants[0];
      expect(updatedVariant._id.toString()).toBe(existingVariantId.toString());
      expect(updatedVariant.price).toBe(135);
      expect(updatedVariant.attributes).toEqual({ size: 'M' });
      expect(updatedVariant.isActive).toBe(true);
    });

    it('omitted _id with non-matching SKU creates a new variant with a new ObjectId', async () => {
      mockProductRepo.getOne.mockResolvedValue({
        ...existingProduct,
        productType: ProductTypeEnum.VARIABLE,
      });

      const dto: UpdateProductDto = {
        productType: ProductTypeEnum.VARIABLE,
        variants: [
          {
            sku: 'LEGACY-SKU-1',
            price: 100,
            initialStock: 10,
            attributes: { size: 'M' },
          },
          {
            sku: 'BRAND-NEW-SKU-2',
            price: 200,
            initialStock: 15,
            attributes: { size: 'L' },
          },
        ],
      };

      const result = await service.updateProduct(
        mockProductId,
        dto,
        mockSellerUser,
      );
      expect(result.data.variants).toHaveLength(2);

      const [first, second] = result.data.variants;
      expect(first._id.toString()).toBe(existingVariantId.toString());
      expect(second._id).toBeDefined();
      expect(second._id.toString()).not.toBe(existingVariantId.toString());
      expect(Types.ObjectId.isValid(second._id.toString())).toBe(true);
      expect(second.sku).toBe('BRAND-NEW-SKU-2');
      expect(second.price).toBe(200);
    });
  });

  // =========================================================================
  // 4. Preventing Ambiguous or Duplicate Matching
  // =========================================================================
  describe('Preventing Ambiguous or Duplicate Matching', () => {
    const variantId1 = new Types.ObjectId();
    const variantId2 = new Types.ObjectId();

    const existingProduct = {
      _id: new Types.ObjectId(mockProductId),
      title: 'Variable Ambiguity Test',
      sellingEntityId: new Types.ObjectId(mockSellingEntityId),
      productType: ProductTypeEnum.VARIABLE,
      variants: [
        {
          _id: variantId1,
          sku: 'SKU-ALPHA',
          price: 100,
          attributes: { opt: 'alpha' },
          isActive: true,
        },
        {
          _id: variantId2,
          sku: 'SKU-BETA',
          price: 200,
          attributes: { opt: 'beta' },
          isActive: true,
        },
      ],
    };

    it('rejects ambiguous reconciliation when explicit _id match and legacy SKU match collide on same existing variant', async () => {
      mockProductRepo.getOne.mockResolvedValue({ ...existingProduct });

      // Variant 0 explicitly claims variantId1, renaming its SKU to SKU-GAMMA
      // Variant 1 omits _id, but provides SKU-ALPHA (which would resolve to variantId1)
      const dto: UpdateProductDto = {
        variants: [
          {
            _id: variantId1.toString(),
            sku: 'SKU-GAMMA',
            price: 110,
            initialStock: 10,
            attributes: { opt: 'gamma' },
          },
          {
            sku: 'SKU-ALPHA',
            price: 120,
            initialStock: 10,
            attributes: { opt: 'alpha' },
          },
        ],
      };

      await expect(
        service.updateProduct(mockProductId, dto, mockSellerUser),
      ).rejects.toThrow(ConflictException);
    });

    it('rejects ambiguous collision regardless of variant order in request (legacy SKU first, explicit _id second)', async () => {
      mockProductRepo.getOne.mockResolvedValue({ ...existingProduct });

      // Inverted order: legacy SKU first, explicit _id second
      const dto: UpdateProductDto = {
        variants: [
          {
            sku: 'SKU-ALPHA',
            price: 120,
            initialStock: 10,
            attributes: { opt: 'alpha' },
          },
          {
            _id: variantId1.toString(),
            sku: 'SKU-GAMMA',
            price: 110,
            initialStock: 10,
            attributes: { opt: 'gamma' },
          },
        ],
      };

      await expect(
        service.updateProduct(mockProductId, dto, mockSellerUser),
      ).rejects.toThrow(ConflictException);
    });

    it('rejects duplicate SKUs within update request with ConflictException', async () => {
      mockProductRepo.getOne.mockResolvedValue({ ...existingProduct });

      const dto: UpdateProductDto = {
        variants: [
          {
            _id: variantId1.toString(),
            sku: 'SKU-DUPLICATE',
            price: 100,
            initialStock: 10,
            attributes: { opt: '1' },
          },
          {
            _id: variantId2.toString(),
            sku: 'SKU-DUPLICATE',
            price: 120,
            initialStock: 10,
            attributes: { opt: '2' },
          },
        ],
      };

      await expect(
        service.updateProduct(mockProductId, dto, mockSellerUser),
      ).rejects.toThrow(ConflictException);
    });

    it('rejects empty variant SKU with BadRequestException', async () => {
      mockProductRepo.getOne.mockResolvedValue({ ...existingProduct });

      const dto: UpdateProductDto = {
        variants: [
          {
            _id: variantId1.toString(),
            sku: '   ',
            price: 100,
            initialStock: 10,
            attributes: { opt: '1' },
          },
        ],
      };

      await expect(
        service.updateProduct(mockProductId, dto, mockSellerUser),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects legacy match when multiple existing variants share the same SKU with ConflictException', async () => {
      const corruptProduct = {
        ...existingProduct,
        variants: [
          {
            _id: variantId1,
            sku: 'SHARED-SKU',
            price: 100,
            attributes: { opt: '1' },
          },
          {
            _id: variantId2,
            sku: 'SHARED-SKU',
            price: 200,
            attributes: { opt: '2' },
          },
        ],
      };
      mockProductRepo.getOne.mockResolvedValue(corruptProduct);

      const dto: UpdateProductDto = {
        variants: [
          {
            sku: 'SHARED-SKU',
            price: 150,
            initialStock: 10,
            attributes: { opt: '1' },
          },
        ],
      };

      await expect(
        service.updateProduct(mockProductId, dto, mockSellerUser),
      ).rejects.toThrow(ConflictException);
    });
  });

  // =========================================================================
  // 5. Preserving Data, Ordering, Independence & Deletion
  // =========================================================================
  describe('Array Ordering, Independence & Deletion', () => {
    const idA = new Types.ObjectId();
    const idB = new Types.ObjectId();
    const idC = new Types.ObjectId();

    const existingProduct = {
      _id: new Types.ObjectId(mockProductId),
      title: 'Ordering Product',
      sellingEntityId: new Types.ObjectId(mockSellingEntityId),
      productType: ProductTypeEnum.VARIABLE,
      variants: [
        {
          _id: idA,
          sku: 'SKU-A',
          price: 10,
          attributes: { size: 'S' },
          isActive: true,
        },
        {
          _id: idB,
          sku: 'SKU-B',
          price: 20,
          attributes: { size: 'M' },
          isActive: true,
        },
        {
          _id: idC,
          sku: 'SKU-C',
          price: 30,
          attributes: { size: 'L' },
          isActive: true,
        },
      ],
    };

    it('reordering variants in update request preserves each variant identity and matches submitted order', async () => {
      mockProductRepo.getOne.mockResolvedValue({ ...existingProduct });

      // Submit in reversed order: C, B, A
      const dto: UpdateProductDto = {
        variants: [
          {
            _id: idC.toString(),
            sku: 'SKU-C',
            price: 35,
            initialStock: 10,
          },
          {
            _id: idB.toString(),
            sku: 'SKU-B',
            price: 25,
            initialStock: 10,
          },
          {
            _id: idA.toString(),
            sku: 'SKU-A',
            price: 15,
            initialStock: 10,
          },
        ],
      };

      const result = await service.updateProduct(
        mockProductId,
        dto,
        mockSellerUser,
      );
      const variants = result.data.variants;
      expect(variants).toHaveLength(3);

      // Verify array order matches submitted order
      expect(variants[0]._id.toString()).toBe(idC.toString());
      expect(variants[0].sku).toBe('SKU-C');
      expect(variants[0].price).toBe(35);

      expect(variants[1]._id.toString()).toBe(idB.toString());
      expect(variants[1].sku).toBe('SKU-B');
      expect(variants[1].price).toBe(25);

      expect(variants[2]._id.toString()).toBe(idA.toString());
      expect(variants[2].sku).toBe('SKU-A');
      expect(variants[2].price).toBe(15);
    });

    it('rejects removing omitted variants when inventory record is missing with NotFoundException (Group 3D)', async () => {
      mockProductRepo.getOne.mockResolvedValue({ ...existingProduct });
      mockInventoryRepo.getOne.mockResolvedValue(null);

      // Omit SKU-B and SKU-C, keeping only SKU-A
      const dto: UpdateProductDto = {
        variants: [
          {
            _id: idA.toString(),
            sku: 'SKU-A',
            price: 12,
            initialStock: 10,
          },
        ],
      };

      await expect(
        service.updateProduct(mockProductId, dto, mockSellerUser),
      ).rejects.toThrow(NotFoundException);

      expect(mockInventoryRepo.model.updateOne).not.toHaveBeenCalled();
      expect(mockProductRepo.updateOne).not.toHaveBeenCalled();
    });

    it('rejects removing omitted variants when reservedStock > 0 with ConflictException (Group 3D)', async () => {
      mockProductRepo.getOne.mockResolvedValue({ ...existingProduct });
      const invIdB = new Types.ObjectId();

      mockInventoryRepo.getOne.mockImplementation(({ sku }: any) => {
        if (sku === 'SKU-B') {
          return Promise.resolve({
            _id: invIdB,
            productId: existingProduct._id,
            sku: 'SKU-B',
            variantId: idB.toString(),
            availableStock: 18,
            reservedStock: 2,
          });
        }
        return Promise.resolve(null);
      });
      mockInventoryRepo.model.updateOne.mockResolvedValueOnce({
        matchedCount: 0,
        modifiedCount: 0,
      });

      const dto: UpdateProductDto = {
        variants: [
          {
            _id: idA.toString(),
            sku: 'SKU-A',
            price: 12,
            initialStock: 10,
          },
        ],
      };

      await expect(
        service.updateProduct(mockProductId, dto, mockSellerUser),
      ).rejects.toThrow(ConflictException);

      expect(mockInventoryRepo.model.updateOne).toHaveBeenCalledWith(
        { _id: invIdB, reservedStock: 0 },
        { $set: { variantId: null, availableStock: 0 }, $inc: { __v: 1 } },
      );
      expect(mockProductRepo.updateOne).not.toHaveBeenCalled();
    });

    it('soft-retires omitted variants when reservedStock === 0 and retains kept variant identity (Group 3D)', async () => {
      mockProductRepo.getOne.mockResolvedValue({ ...existingProduct });
      const invIdA = new Types.ObjectId();
      const invIdB = new Types.ObjectId();
      const invIdC = new Types.ObjectId();

      mockInventoryRepo.getOne.mockImplementation(({ sku }: any) => {
        if (sku === 'SKU-A') {
          return Promise.resolve({
            _id: invIdA,
            productId: existingProduct._id,
            sku: 'SKU-A',
            variantId: idA.toString(),
            availableStock: 10,
            reservedStock: 0,
          });
        }
        if (sku === 'SKU-B') {
          return Promise.resolve({
            _id: invIdB,
            productId: existingProduct._id,
            sku: 'SKU-B',
            variantId: idB.toString(),
            availableStock: 20,
            reservedStock: 0,
          });
        }
        if (sku === 'SKU-C') {
          return Promise.resolve({
            _id: invIdC,
            productId: existingProduct._id,
            sku: 'SKU-C',
            variantId: idC.toString(),
            availableStock: 30,
            reservedStock: 0,
          });
        }
        return Promise.resolve(null);
      });

      const dto: UpdateProductDto = {
        variants: [
          {
            _id: idA.toString(),
            sku: 'SKU-A',
            price: 12,
            initialStock: 10,
          },
        ],
      };

      const result = await service.updateProduct(
        mockProductId,
        dto,
        mockSellerUser,
      );

      expect(mockInventoryRepo.model.updateOne).toHaveBeenCalledTimes(2);
      expect(mockInventoryRepo.model.updateOne).toHaveBeenCalledWith(
        { _id: invIdB, reservedStock: 0 },
        { $set: { variantId: null, availableStock: 0 }, $inc: { __v: 1 } },
      );
      expect(mockInventoryRepo.model.updateOne).toHaveBeenCalledWith(
        { _id: invIdC, reservedStock: 0 },
        { $set: { variantId: null, availableStock: 0 }, $inc: { __v: 1 } },
      );
      expect(result.data.variants).toHaveLength(1);
      expect(result.data.variants[0]._id.toString()).toBe(idA.toString());
      expect(result.data.variants[0].sku).toBe('SKU-A');
      expect(result.data.variants[0].price).toBe(12);
      expect(result.data.variants[0].attributes).toEqual({ size: 'S' });
    });

    it('interleaved explicit _id, legacy SKU, and brand new variant reconciles correctly', async () => {
      mockProductRepo.getOne.mockResolvedValue({ ...existingProduct });

      const dto: UpdateProductDto = {
        variants: [
          // 1. Explicit _id with unchanged SKU (PT-04)
          {
            _id: idA.toString(),
            sku: 'SKU-A',
            price: 15,
            initialStock: 10,
          },
          // 2. Legacy SKU match (no _id, matching SKU-B)
          {
            sku: 'SKU-B',
            price: 25,
            initialStock: 10,
          },
          // 3. Legacy SKU match (no _id, matching SKU-C)
          {
            sku: 'SKU-C',
            price: 40,
            initialStock: 10,
          },
          // 4. Brand new variant (no _id, new SKU)
          {
            sku: 'SKU-NEW-XL',
            price: 50,
            initialStock: 20,
            attributes: { size: 'XL' },
          },
        ],
      };

      const result = await service.updateProduct(
        mockProductId,
        dto,
        mockSellerUser,
      );
      const variants = result.data.variants;
      expect(variants).toHaveLength(4);

      // First: idA preserved with SKU-A
      expect(variants[0]._id.toString()).toBe(idA.toString());
      expect(variants[0].sku).toBe('SKU-A');
      expect(variants[0].price).toBe(15);
      expect(variants[0].attributes).toEqual({ size: 'S' }); // preserved

      // Second: SKU-B preserved
      expect(variants[1]._id.toString()).toBe(idB.toString());
      expect(variants[1].sku).toBe('SKU-B');

      // Third: SKU-C preserved
      expect(variants[2]._id.toString()).toBe(idC.toString());
      expect(variants[2].sku).toBe('SKU-C');

      // Fourth: brand new variant with unique new ObjectId
      expect(variants[3]._id).toBeDefined();
      expect(variants[3]._id.toString()).not.toBe(idA.toString());
      expect(variants[3]._id.toString()).not.toBe(idB.toString());
      expect(variants[3]._id.toString()).not.toBe(idC.toString());
      expect(variants[3].sku).toBe('SKU-NEW-XL');
      expect(variants[3].price).toBe(50);
      expect(variants[3].attributes).toEqual({ size: 'XL' });

      // Third: idC preserved via legacy SKU matching
      expect(variants[2]._id.toString()).toBe(idC.toString());
      expect(variants[2].sku).toBe('SKU-C');
      expect(variants[2].price).toBe(40);
      expect(variants[2].attributes).toEqual({ size: 'L' }); // preserved
    });
  });

  // =========================================================================
  // 6. Metadata-Only PATCH Updates
  // =========================================================================
  describe('Metadata-Only PATCH Updates', () => {
    it('persists metadata without updating variants and returns exact original variants with every field intact', async () => {
      const varId1 = new Types.ObjectId();
      const varId2 = new Types.ObjectId();

      const existingProduct = {
        _id: new Types.ObjectId(mockProductId),
        title: 'Original Title',
        desc: 'Original Description',
        sellingEntityId: new Types.ObjectId(mockSellingEntityId),
        productType: ProductTypeEnum.VARIABLE,
        variants: [
          {
            _id: varId1,
            sku: 'SKU-V1',
            price: 150,
            attributes: { color: 'red', size: 'M' },
            isActive: true,
          },
          {
            _id: varId2,
            sku: 'SKU-V2',
            price: 250,
            attributes: { color: 'blue', size: 'XL' },
            isActive: false,
          },
        ],
      };

      mockProductRepo.getOne.mockResolvedValue({ ...existingProduct });

      // Mock updateOne to simulate MongoDB findOneAndUpdate returning document after $set
      mockProductRepo.updateOne.mockImplementation((filter: any, update: any) =>
        Promise.resolve({
          ...existingProduct,
          _id: filter._id,
          ...update.$set,
        }),
      );

      // Call updateProduct with metadata only (no variants property)
      const dto: UpdateProductDto = {
        title: 'Updated Title Only',
        desc: 'Updated Description Only',
      };

      const result = await service.updateProduct(
        mockProductId,
        dto,
        mockSellerUser,
      );

      // 1. Verify mockProductRepo.updateOne was called
      expect(mockProductRepo.updateOne).toHaveBeenCalledTimes(1);

      // 2. Verify persisted update does not include variants in $set
      const updateCall = mockProductRepo.updateOne.mock.calls[0];
      const updatePayload = updateCall[1];
      expect(updatePayload.$set).toBeDefined();
      expect(updatePayload.$set.title).toBe('Updated Title Only');
      expect(updatePayload.$set.desc).toBe('Updated Description Only');
      expect(updatePayload.$set.variants).toBeUndefined();
      expect('variants' in updatePayload.$set).toBe(false);

      // 3. Verify returned product retains exact original variants, including every ID and field
      expect(result.data.variants).toHaveLength(2);

      const [resVar1, resVar2] = result.data.variants;
      expect(resVar1._id.toString()).toBe(varId1.toString());
      expect(resVar1.sku).toBe('SKU-V1');
      expect(resVar1.price).toBe(150);
      expect(resVar1.attributes).toEqual({ color: 'red', size: 'M' });
      expect(resVar1.isActive).toBe(true);

      expect(resVar2._id.toString()).toBe(varId2.toString());
      expect(resVar2.sku).toBe('SKU-V2');
      expect(resVar2.price).toBe(250);
      expect(resVar2.attributes).toEqual({ color: 'blue', size: 'XL' });
      expect(resVar2.isActive).toBe(false);
    });
  });
});
