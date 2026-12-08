import { BadRequestException, ConflictException } from '@nestjs/common';
import { Types } from 'mongoose';
import { ProductService } from '../product.service';
import { ProductFactory } from '../factory/product.factory';
import { ProductTypeEnum } from '../../../common/enums/product-type.enum';
import { ProductApprovalStatusEnum } from '../../../common/enums/product-approval-status.enum';
import { EntityStatusEnum } from '../../../common/enums/entity-status.enum';
import { RolesEnum } from '../../../common/enums/roles';
import { CreateProductDto } from '../dto/create-product.dto';
import { UpdateProductDto } from '../dto/update-product.dto';

describe('Group 3A: ProductType & Variant Integrity', () => {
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
    name: 'Apparel',
    slug: 'apparel',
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
  // 1. Attribute Normalization & Deduplication Unit Tests
  // =========================================================================
  describe('Attribute Normalization & Deduplication', () => {
    it('normalizes attributes: case folding, trimming, and deterministic key ordering to canonical JSON', () => {
      const key1 = service.normalizeAttributeKey({
        Color: ' Red ',
        Size: ' Large ',
      });
      const key2 = service.normalizeAttributeKey({
        size: 'large',
        color: 'red',
      });
      const expectedJson = JSON.stringify([
        ['color', 'red'],
        ['size', 'large'],
      ]);
      expect(key1).toBe(expectedJson);
      expect(key2).toBe(expectedJson);
      expect(key1).toBe(key2);
    });

    it('deterministic code-unit lexical sorting produces identical canonical keys regardless of input property order', () => {
      const orderA = {
        zeta: 'last',
        alpha: 'first',
        gamma: 'third',
        beta: 'second',
      };
      const orderB = {
        beta: 'second',
        gamma: 'third',
        alpha: 'first',
        zeta: 'last',
      };
      const orderC = {
        alpha: 'first',
        beta: 'second',
        gamma: 'third',
        zeta: 'last',
      };

      const keyA = service.normalizeAttributeKey(orderA);
      const keyB = service.normalizeAttributeKey(orderB);
      const keyC = service.normalizeAttributeKey(orderC);

      const expected = JSON.stringify([
        ['alpha', 'first'],
        ['beta', 'second'],
        ['gamma', 'third'],
        ['zeta', 'last'],
      ]);

      expect(keyA).toBe(expected);
      expect(keyB).toBe(expected);
      expect(keyC).toBe(expected);
      expect(keyA).toBe(keyB);
      expect(keyB).toBe(keyC);
    });

    it('handles empty, null, or undefined attributes by returning empty string', () => {
      expect(service.normalizeAttributeKey(null)).toBe('');
      expect(service.normalizeAttributeKey(undefined)).toBe('');
      expect(service.normalizeAttributeKey({})).toBe('');
    });

    it('rejects blank or whitespace-only attribute keys with BadRequestException', () => {
      expect(() => service.normalizeAttributeKey({ '   ': 'val' })).toThrow(
        BadRequestException,
      );
      expect(() => service.normalizeAttributeKey({ '': 'val' })).toThrow(
        BadRequestException,
      );
    });

    it('rejects non-object attributes (arrays, primitives) with BadRequestException', () => {
      expect(() => service.normalizeAttributeKey('string-attrs' as any)).toThrow(
        BadRequestException,
      );
      expect(() => service.normalizeAttributeKey([1, 2] as any)).toThrow(
        BadRequestException,
      );
      expect(() => service.normalizeAttributeKey(123 as any)).toThrow(
        BadRequestException,
      );
    });

    // -----------------------------------------------------------------------
    // Strict DTO contract: reject non-string runtime values
    // -----------------------------------------------------------------------
    it('rejects numeric attribute values with BadRequestException (no silent coercion)', () => {
      expect(() =>
        service.normalizeAttributeKey({ size: 42 as any }),
      ).toThrow(BadRequestException);
    });

    it('rejects boolean attribute values with BadRequestException', () => {
      expect(() =>
        service.normalizeAttributeKey({ inStock: true as any }),
      ).toThrow(BadRequestException);
    });

    it('rejects explicit null attribute values with BadRequestException', () => {
      expect(() =>
        service.normalizeAttributeKey({ color: null as any }),
      ).toThrow(BadRequestException);
    });

    it('rejects explicit undefined attribute values with BadRequestException', () => {
      expect(() =>
        service.normalizeAttributeKey({ color: undefined as any }),
      ).toThrow(BadRequestException);
    });

    it('rejects nested-object attribute values with BadRequestException', () => {
      expect(() =>
        service.normalizeAttributeKey({ meta: { hex: '#ff0000' } as any }),
      ).toThrow(BadRequestException);
    });

    it('rejects array attribute values with BadRequestException', () => {
      expect(() =>
        service.normalizeAttributeKey({ tags: ['sale', 'summer'] as any }),
      ).toThrow(BadRequestException);
    });

    // -----------------------------------------------------------------------
    // Intra-object key collision detection
    // -----------------------------------------------------------------------
    it('rejects duplicate keys within the same attributes object after trimming/casing normalization', () => {
      expect(() =>
        service.normalizeAttributeKey({
          Color: 'red',
          color: 'blue',
        }),
      ).toThrow(BadRequestException);

      expect(() =>
        service.normalizeAttributeKey({
          ' size ': 'M',
          SIZE: 'L',
        }),
      ).toThrow(BadRequestException);
    });

    // -----------------------------------------------------------------------
    // Exact framing collision tests demonstrated in audit
    // -----------------------------------------------------------------------
    it('resolves the exact "|" delimiter collision demonstrated in audit without false collision', () => {
      // In the old delimiter format:
      // Variant 1: { color: "red|size=large" } => "color=red|size=large"
      // Variant 2: { color: "red", size: "large" } => "color=red|size=large"
      // Under canonical JSON, they produce distinct JSON tuples and do NOT collide.
      const variants = [
        { sku: 'VAR-1', attributes: { color: 'red|size=large' } },
        { sku: 'VAR-2', attributes: { color: 'red', size: 'large' } },
      ];
      expect(() => service.assertNoDuplicateAttributes(variants)).not.toThrow();
    });

    it('resolves the exact "=" delimiter collision demonstrated in audit without false collision', () => {
      // In the old delimiter format:
      // Variant 1: { tag: "x=y" } => "tag=x=y"
      // Variant 2: { "tag=x": "y" } => "tag=x=y"
      // Under canonical JSON, they produce distinct JSON tuples and do NOT collide.
      const variants = [
        { sku: 'VAR-1', attributes: { tag: 'x=y' } },
        { sku: 'VAR-2', attributes: { 'tag=x': 'y' } },
      ];
      expect(() => service.assertNoDuplicateAttributes(variants)).not.toThrow();
    });

    // -----------------------------------------------------------------------
    // Duplicate detection across variants
    // -----------------------------------------------------------------------
    it('rejects duplicate attributes with different casing and whitespace in assertNoDuplicateAttributes', () => {
      const variants = [
        { sku: 'SKU-RED-1', attributes: { Color: ' RED ' } },
        { sku: 'SKU-RED-2', attributes: { color: 'red' } },
      ];
      expect(() => service.assertNoDuplicateAttributes(variants)).toThrow(
        ConflictException,
      );
    });

    it('rejects duplicate attributes with different key ordering', () => {
      const variants = [
        { sku: 'SKU-1', attributes: { a: '1', b: '2' } },
        { sku: 'SKU-2', attributes: { b: '2', a: '1' } },
      ];
      expect(() => service.assertNoDuplicateAttributes(variants)).toThrow(
        ConflictException,
      );
    });

    it('accepts different attribute combinations', () => {
      const variants = [
        { sku: 'SKU-RED-S', attributes: { color: 'red', size: 's' } },
        { sku: 'SKU-RED-M', attributes: { color: 'red', size: 'm' } },
        { sku: 'SKU-BLUE-S', attributes: { color: 'blue', size: 's' } },
      ];
      expect(() => service.assertNoDuplicateAttributes(variants)).not.toThrow();
    });

    it('empty attributes behavior: allows single variant with empty attributes', () => {
      const variants = [{ sku: 'SKU-STD', attributes: {} }];
      expect(() => service.assertNoDuplicateAttributes(variants)).not.toThrow();
    });

    it('empty attributes behavior: rejects two variants with empty attributes', () => {
      const variants = [
        { sku: 'SKU-1', attributes: {} },
        { sku: 'SKU-2', attributes: undefined },
      ];
      expect(() => service.assertNoDuplicateAttributes(variants)).toThrow(
        ConflictException,
      );
    });

    it('empty attributes behavior: allows one empty-attribute variant alongside configured variants', () => {
      const variants = [
        { sku: 'SKU-BASE', attributes: {} },
        { sku: 'SKU-PLUS', attributes: { tier: 'plus' } },
      ];
      expect(() => service.assertNoDuplicateAttributes(variants)).not.toThrow();
    });
  });

  // =========================================================================
  // 2. Product Creation (createProduct) Tests
  // =========================================================================
  describe('Product Creation Rules (ProductType & Variant Count)', () => {
    const baseCreateDto: CreateProductDto = {
      title: 'Test Product',
      categoryId: mockCategoryId,
      brandId: mockBrandId,
      price: 100,
    };

    it('ProductType omitted on creation: defaults to SIMPLE and auto-generates 1 default variant', async () => {
      const dto: CreateProductDto = { ...baseCreateDto };
      const result = await service.createProduct(mockSellerUser, dto);

      expect(result.data.productType).toBe(ProductTypeEnum.SIMPLE);
      expect(result.data.variants).toHaveLength(1);
      expect(result.data.variants[0].sku).toMatch(/^SKU-/);
    });

    it('SIMPLE with zero variants (omitted): auto-generates 1 default variant', async () => {
      const dto: CreateProductDto = {
        ...baseCreateDto,
        productType: ProductTypeEnum.SIMPLE,
      };
      const result = await service.createProduct(mockSellerUser, dto);

      expect(result.data.productType).toBe(ProductTypeEnum.SIMPLE);
      expect(result.data.variants).toHaveLength(1);
    });

    it('SIMPLE with zero variants (empty array): auto-generates 1 default variant', async () => {
      const dto: CreateProductDto = {
        ...baseCreateDto,
        productType: ProductTypeEnum.SIMPLE,
        variants: [],
      };
      const result = await service.createProduct(mockSellerUser, dto);

      expect(result.data.productType).toBe(ProductTypeEnum.SIMPLE);
      expect(result.data.variants).toHaveLength(1);
    });

    it('SIMPLE with one variant: successfully created', async () => {
      const dto: CreateProductDto = {
        ...baseCreateDto,
        productType: ProductTypeEnum.SIMPLE,
        variants: [
          { sku: 'SIMPLE-SKU-1', price: 150, initialStock: 20, attributes: {} },
        ],
      };
      const result = await service.createProduct(mockSellerUser, dto);

      expect(result.data.productType).toBe(ProductTypeEnum.SIMPLE);
      expect(result.data.variants).toHaveLength(1);
      expect(result.data.variants[0].sku).toBe('SIMPLE-SKU-1');
    });

    it('SIMPLE with multiple variants: throws BadRequestException', async () => {
      const dto: CreateProductDto = {
        ...baseCreateDto,
        productType: ProductTypeEnum.SIMPLE,
        variants: [
          { sku: 'SIMPLE-SKU-1', price: 100, initialStock: 10, attributes: { a: '1' } },
          { sku: 'SIMPLE-SKU-2', price: 120, initialStock: 10, attributes: { a: '2' } },
        ],
      };
      await expect(service.createProduct(mockSellerUser, dto)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('VARIABLE with zero variants (omitted): throws BadRequestException', async () => {
      const dto: CreateProductDto = {
        ...baseCreateDto,
        productType: ProductTypeEnum.VARIABLE,
      };
      await expect(service.createProduct(mockSellerUser, dto)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('VARIABLE with zero variants (empty array): throws BadRequestException', async () => {
      const dto: CreateProductDto = {
        ...baseCreateDto,
        productType: ProductTypeEnum.VARIABLE,
        variants: [],
      };
      await expect(service.createProduct(mockSellerUser, dto)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('VARIABLE with one variant: successfully created (preserves rule that VARIABLE may have 1 variant)', async () => {
      const dto: CreateProductDto = {
        ...baseCreateDto,
        productType: ProductTypeEnum.VARIABLE,
        variants: [
          { sku: 'VAR-SKU-1', price: 200, initialStock: 15, attributes: { size: 'M' } },
        ],
      };
      const result = await service.createProduct(mockSellerUser, dto);

      expect(result.data.productType).toBe(ProductTypeEnum.VARIABLE);
      expect(result.data.variants).toHaveLength(1);
      expect(result.data.variants[0].sku).toBe('VAR-SKU-1');
    });

    it('VARIABLE with multiple variants: successfully created', async () => {
      const dto: CreateProductDto = {
        ...baseCreateDto,
        productType: ProductTypeEnum.VARIABLE,
        variants: [
          { sku: 'VAR-S', price: 200, initialStock: 10, attributes: { size: 'S' } },
          { sku: 'VAR-M', price: 200, initialStock: 10, attributes: { size: 'M' } },
          { sku: 'VAR-L', price: 220, initialStock: 10, attributes: { size: 'L' } },
        ],
      };
      const result = await service.createProduct(mockSellerUser, dto);

      expect(result.data.productType).toBe(ProductTypeEnum.VARIABLE);
      expect(result.data.variants).toHaveLength(3);
    });

    it('VARIABLE creation rejects duplicate attribute combinations', async () => {
      const dto: CreateProductDto = {
        ...baseCreateDto,
        productType: ProductTypeEnum.VARIABLE,
        variants: [
          { sku: 'VAR-1', price: 100, initialStock: 5, attributes: { Color: 'Red', Size: 'XL' } },
          { sku: 'VAR-2', price: 100, initialStock: 5, attributes: { size: 'xl', color: 'red' } },
        ],
      };
      await expect(service.createProduct(mockSellerUser, dto)).rejects.toThrow(
        ConflictException,
      );
    });

    it('createProduct rejects non-string attribute values (numbers, booleans, null, nested) with BadRequestException', async () => {
      const dtoWithNumber: CreateProductDto = {
        ...baseCreateDto,
        variants: [
          { sku: 'VAR-NUM', price: 100, initialStock: 5, attributes: { size: 42 as any } },
        ],
      };
      await expect(service.createProduct(mockSellerUser, dtoWithNumber)).rejects.toThrow(
        BadRequestException,
      );

      const dtoWithBool: CreateProductDto = {
        ...baseCreateDto,
        variants: [
          { sku: 'VAR-BOOL', price: 100, initialStock: 5, attributes: { available: true as any } },
        ],
      };
      await expect(service.createProduct(mockSellerUser, dtoWithBool)).rejects.toThrow(
        BadRequestException,
      );

      const dtoWithNull: CreateProductDto = {
        ...baseCreateDto,
        variants: [
          { sku: 'VAR-NULL', price: 100, initialStock: 5, attributes: { color: null as any } },
        ],
      };
      await expect(service.createProduct(mockSellerUser, dtoWithNull)).rejects.toThrow(
        BadRequestException,
      );

      const dtoWithNested: CreateProductDto = {
        ...baseCreateDto,
        variants: [
          { sku: 'VAR-NEST', price: 100, initialStock: 5, attributes: { meta: { tag: 'vip' } as any } },
        ],
      };
      await expect(service.createProduct(mockSellerUser, dtoWithNested)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('createProduct rejects intra-object colliding keys within variant attributes with BadRequestException', async () => {
      const dto: CreateProductDto = {
        ...baseCreateDto,
        variants: [
          { sku: 'VAR-INTRA', price: 100, initialStock: 5, attributes: { Color: 'red', color: 'blue' } },
        ],
      };
      await expect(service.createProduct(mockSellerUser, dto)).rejects.toThrow(
        BadRequestException,
      );
    });
  });

  // =========================================================================
  // 3. Product Update (updateProduct) Tests
  // =========================================================================
  describe('Product Update Rules (ProductType & Variant State Consistency)', () => {
    const existingSimpleProduct = {
      _id: new Types.ObjectId(mockProductId),
      title: 'Existing Simple',
      sellingEntityId: new Types.ObjectId(mockSellingEntityId),
      productType: ProductTypeEnum.SIMPLE,
      variants: [
        {
          _id: new Types.ObjectId(),
          sku: 'EXISTING-SIMPLE-1',
          price: 100,
          isActive: true,
          attributes: { default: 'standard' },
        },
      ],
    };

    const existingVariableProduct = {
      _id: new Types.ObjectId(mockProductId),
      title: 'Existing Variable',
      sellingEntityId: new Types.ObjectId(mockSellingEntityId),
      productType: ProductTypeEnum.VARIABLE,
      variants: [
        {
          _id: new Types.ObjectId(),
          sku: 'VAR-RED',
          price: 100,
          isActive: true,
          attributes: { color: 'red' },
        },
        {
          _id: new Types.ObjectId(),
          sku: 'VAR-BLUE',
          price: 110,
          isActive: true,
          attributes: { color: 'blue' },
        },
      ],
    };

    it('SIMPLE product update with 1 variant: succeeds', async () => {
      mockProductRepo.getOne.mockResolvedValue({ ...existingSimpleProduct });

      const dto: UpdateProductDto = {
        variants: [
          { sku: 'EXISTING-SIMPLE-1', price: 120, initialStock: 10, attributes: {} },
        ],
      };

      const result = await service.updateProduct(mockProductId, dto, mockSellerUser);
      expect(result.data.variants).toHaveLength(1);
    });

    it('SIMPLE product update with multiple variants: throws BadRequestException', async () => {
      mockProductRepo.getOne.mockResolvedValue({ ...existingSimpleProduct });

      const dto: UpdateProductDto = {
        variants: [
          { sku: 'SKU-1', price: 100, initialStock: 10, attributes: { a: '1' } },
          { sku: 'SKU-2', price: 100, initialStock: 10, attributes: { a: '2' } },
        ],
      };

      await expect(
        service.updateProduct(mockProductId, dto, mockSellerUser),
      ).rejects.toThrow(BadRequestException);
    });

    it('SIMPLE product update with empty variants array: allowed (0 variants <= 1)', async () => {
      mockProductRepo.getOne.mockResolvedValue({
        ...existingSimpleProduct,
        variants: [],
      });

      const dto: UpdateProductDto = {
        variants: [],
      };

      const result = await service.updateProduct(mockProductId, dto, mockSellerUser);
      expect(result.data.variants).toHaveLength(0);
    });

    it('VARIABLE product update with empty variants array: throws BadRequestException', async () => {
      mockProductRepo.getOne.mockResolvedValue({ ...existingVariableProduct });

      const dto: UpdateProductDto = {
        variants: [],
      };

      await expect(
        service.updateProduct(mockProductId, dto, mockSellerUser),
      ).rejects.toThrow(BadRequestException);
    });

    it('VARIABLE product update with 1 variant: succeeds', async () => {
      mockProductRepo.getOne.mockResolvedValue({
        ...existingVariableProduct,
        variants: [
          {
            _id: new Types.ObjectId(),
            sku: 'VAR-SOLO',
            price: 150,
            isActive: true,
            attributes: { color: 'green' },
          },
        ],
      });

      const dto: UpdateProductDto = {
        variants: [
          { sku: 'VAR-SOLO', price: 150, initialStock: 10, attributes: { color: 'green' } },
        ],
      };

      const result = await service.updateProduct(mockProductId, dto, mockSellerUser);
      expect(result.data.variants).toHaveLength(1);
    });

    it('ProductType changed on update: VARIABLE (2 variants) changed to SIMPLE without updating variants throws BadRequestException', async () => {
      // Existing product has 2 variants. User tries to PATCH productType to SIMPLE without trimming variants.
      mockProductRepo.getOne.mockResolvedValue({ ...existingVariableProduct });

      const dto: UpdateProductDto = {
        productType: ProductTypeEnum.SIMPLE,
      };

      await expect(
        service.updateProduct(mockProductId, dto, mockSellerUser),
      ).rejects.toThrow(BadRequestException);
    });

    it('ProductType changed on update: VARIABLE (2 variants) changed to SIMPLE while reducing to 1 variant succeeds with soft-retirement when reservedStock === 0 (Group 3D)', async () => {
      mockProductRepo.getOne.mockResolvedValue({ ...existingVariableProduct });
      const invBlueId = new Types.ObjectId();
      const invRedId = new Types.ObjectId();
      const redVariant = existingVariableProduct.variants[0];
      const blueVariant = existingVariableProduct.variants[1];

      mockInventoryRepo.getOne.mockImplementation((filter: any) => {
        if (filter.sku === 'VAR-BLUE') {
          return Promise.resolve({
            _id: invBlueId,
            productId: existingVariableProduct._id,
            sku: 'VAR-BLUE',
            variantId: blueVariant._id.toString(),
            availableStock: 10,
            reservedStock: 0,
          });
        }
        if (filter.sku === 'VAR-RED') {
          return Promise.resolve({
            _id: invRedId,
            productId: existingVariableProduct._id,
            sku: 'VAR-RED',
            variantId: redVariant._id.toString(),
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

      const dto: UpdateProductDto = {
        productType: ProductTypeEnum.SIMPLE,
        variants: [
          { sku: 'VAR-RED', price: 100, initialStock: 10, attributes: {} },
        ],
      };

      const result = await service.updateProduct(mockProductId, dto, mockSellerUser);

      // Verify transition succeeded and returned 1 variant
      expect(result.data.productType).toBe(ProductTypeEnum.SIMPLE);
      expect(result.data.variants).toHaveLength(1);
      expect(result.data.variants[0].sku).toBe('VAR-RED');

      // Verify soft-retirement fence was executed on omitted variant VAR-BLUE
      expect(mockInventoryRepo.model.updateOne).toHaveBeenCalledWith(
        {
          _id: invBlueId,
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
    });

    it('ProductType changed on update: VARIABLE changed to SIMPLE rejects with ConflictException when omitted variant has active reservations (reservedStock > 0)', async () => {
      mockProductRepo.getOne.mockResolvedValue({ ...existingVariableProduct });
      const invBlueId = new Types.ObjectId();
      const blueVariant = existingVariableProduct.variants[1];

      mockInventoryRepo.getOne.mockImplementation((filter: any) => {
        if (filter.sku === 'VAR-BLUE') {
          return Promise.resolve({
            _id: invBlueId,
            productId: existingVariableProduct._id,
            sku: 'VAR-BLUE',
            variantId: blueVariant._id.toString(),
            availableStock: 8,
            reservedStock: 2,
          });
        }
        return Promise.resolve(null);
      });

      mockInventoryRepo.model.updateOne.mockResolvedValue({
        matchedCount: 0,
        modifiedCount: 0,
      });

      const dto: UpdateProductDto = {
        productType: ProductTypeEnum.SIMPLE,
        variants: [
          { sku: 'VAR-RED', price: 100, initialStock: 10, attributes: {} },
        ],
      };

      await expect(
        service.updateProduct(mockProductId, dto, mockSellerUser),
      ).rejects.toThrow(ConflictException);

      expect(mockProductRepo.updateOne).not.toHaveBeenCalled();
    });

    it('ProductType changed on update: SIMPLE (1 variant) changed to VARIABLE succeeds', async () => {
      mockProductRepo.getOne.mockResolvedValue({ ...existingSimpleProduct });

      const dto: UpdateProductDto = {
        productType: ProductTypeEnum.VARIABLE,
      };

      const result = await service.updateProduct(mockProductId, dto, mockSellerUser);
      expect(result.data.productType).toBe(ProductTypeEnum.VARIABLE);
    });

    it('Preserves existing ProductType when productType is omitted on update', async () => {
      mockProductRepo.getOne.mockResolvedValue({ ...existingVariableProduct });

      const dto: UpdateProductDto = {
        title: 'New Variable Title',
      };

      const result = await service.updateProduct(mockProductId, dto, mockSellerUser);
      expect(result.data.title).toBe('New Variable Title');
      // ProductType was not touched
      expect(result.data.productType).toBeUndefined();
    });

    it('Rejects duplicate attributes on variant update', async () => {
      mockProductRepo.getOne.mockResolvedValue({ ...existingVariableProduct });

      const dto: UpdateProductDto = {
        variants: [
          { sku: 'VAR-1', price: 100, initialStock: 5, attributes: { flavor: ' Mint ' } },
          { sku: 'VAR-2', price: 100, initialStock: 5, attributes: { FLAVOR: 'mint' } },
        ],
      };

      await expect(
        service.updateProduct(mockProductId, dto, mockSellerUser),
      ).rejects.toThrow(ConflictException);
    });

    it('updateProduct rejects non-string attribute values (numbers, booleans, null, nested) with BadRequestException', async () => {
      mockProductRepo.getOne.mockResolvedValue({ ...existingVariableProduct });

      const dtoWithNumber: UpdateProductDto = {
        variants: [
          { sku: 'VAR-1', price: 100, initialStock: 5, attributes: { size: 42 as any } },
        ],
      };
      await expect(
        service.updateProduct(mockProductId, dtoWithNumber, mockSellerUser),
      ).rejects.toThrow(BadRequestException);

      const dtoWithBool: UpdateProductDto = {
        variants: [
          { sku: 'VAR-1', price: 100, initialStock: 5, attributes: { active: true as any } },
        ],
      };
      await expect(
        service.updateProduct(mockProductId, dtoWithBool, mockSellerUser),
      ).rejects.toThrow(BadRequestException);
    });

    it('updateProduct rejects intra-object colliding keys within variant attributes with BadRequestException', async () => {
      mockProductRepo.getOne.mockResolvedValue({ ...existingVariableProduct });

      const dto: UpdateProductDto = {
        variants: [
          { sku: 'VAR-1', price: 100, initialStock: 5, attributes: { Color: 'red', color: 'blue' } },
        ],
      };
      await expect(
        service.updateProduct(mockProductId, dto, mockSellerUser),
      ).rejects.toThrow(BadRequestException);
    });
  });
});
