import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Types } from 'mongoose';

import { ProductService } from '../product.service';
import { ProductFactory } from '../factory/product.factory';
import { ProductRepo } from '../../../models/product/product.repository';
import { InventoryRepo } from '../../../models/inventory/inventory.repository';
import { SellingEntityRepo } from '../../../models/selling-entity/selling-entity.repository';
import { UserRepo } from '../../../models/user/user.repository';
import { BrandRepo } from '../../../models/brand/brand.repository';
import { CategoryRepo } from '../../../models/category/category.repository';
import { Product } from '../../../models/product/product.schema';
import { Inventory } from '../../../models/inventory/inventory.schema';
import { Category } from '../../../models/category/category.schema';
import { SellingEntity } from '../../../models/selling-entity/selling-entity.schema';
import { ProductApprovalStatusEnum } from '../../../common/enums/product-approval-status.enum';
import { ProductTypeEnum } from '../../../common/enums/product-type.enum';

describe('ProductService — Inventory Read & Aggregation', () => {
  let service: ProductService;
  let productRepo: any;
  let inventoryRepo: any;
  let sellingEntityRepo: any;
  let userRepo: any;
  let brandRepo: any;
  let categoryRepo: any;

  const mockProductId = new Types.ObjectId('650000000000000000000050');
  const mockProductId2 = new Types.ObjectId('650000000000000000000051');
  const mockEntityId = new Types.ObjectId('650000000000000000000020');
  const mockCategoryId = new Types.ObjectId('650000000000000000000030');
  const mockBrandId = new Types.ObjectId('650000000000000000000040');

  // ---------- Simple Product ----------
  const simpleProduct = {
    _id: mockProductId,
    title: 'Simple Widget',
    slug: 'simple-widget',
    desc: 'A simple widget',
    productType: ProductTypeEnum.SIMPLE,
    approvalStatus: ProductApprovalStatusEnum.APPROVED,
    sellingEntityId: { _id: mockEntityId, tradeName: 'TestStore', legalName: 'Test LLC' },
    categoryId: { _id: mockCategoryId, name: 'Gadgets' },
    brandId: { _id: mockBrandId, name: 'WidgetCo' },
    image: 'widget.jpg',
    subImages: [],
    variants: [
      {
        _id: new Types.ObjectId('aaa000000000000000000001'),
        sku: 'SIMPLE-SKU-1',
        price: 50,
        attributes: { default: 'standard' },
        isActive: true,
      },
    ],
    toObject() {
      return { ...this };
    },
  };

  const simpleInventory = {
    _id: new Types.ObjectId('bbb000000000000000000001'),
    productId: mockProductId,
    sku: 'SIMPLE-SKU-1',
    availableStock: 20,
    reservedStock: 3,
  };

  // ---------- Variable Product ----------
  const variableProduct = {
    _id: mockProductId2,
    title: 'Variable T-Shirt',
    slug: 'variable-tshirt',
    desc: 'Multi-variant T-Shirt',
    productType: ProductTypeEnum.VARIABLE,
    approvalStatus: ProductApprovalStatusEnum.APPROVED,
    sellingEntityId: { _id: mockEntityId, tradeName: 'TestStore', legalName: 'Test LLC' },
    categoryId: { _id: mockCategoryId, name: 'Clothing' },
    brandId: { _id: mockBrandId, name: 'FashionBrand' },
    image: 'tshirt.jpg',
    subImages: [],
    variants: [
      {
        _id: new Types.ObjectId('aaa000000000000000000010'),
        sku: 'RED-M',
        price: 100,
        attributes: { color: 'Red', size: 'M' },
        isActive: true,
      },
      {
        _id: new Types.ObjectId('aaa000000000000000000011'),
        sku: 'BLUE-L',
        price: 110,
        attributes: { color: 'Blue', size: 'L' },
        isActive: true,
      },
    ],
    toObject() {
      return { ...this };
    },
  };

  const variableInventories = [
    {
      _id: new Types.ObjectId('bbb000000000000000000010'),
      productId: mockProductId2,
      sku: 'RED-M',
      availableStock: 10,
      reservedStock: 2,
    },
    {
      _id: new Types.ObjectId('bbb000000000000000000011'),
      productId: mockProductId2,
      sku: 'BLUE-L',
      availableStock: 15,
      reservedStock: 0,
    },
  ];

  beforeEach(async () => {
    productRepo = {
      getOne: jest.fn().mockResolvedValue(null),
      getAll: jest.fn().mockResolvedValue([]),
      create: jest.fn(),
      updateOne: jest.fn(),
      deleteOne: jest.fn(),
      deleteMany: jest.fn(),
      model: {
        find: jest.fn().mockReturnThis(),
        findById: jest.fn().mockReturnThis(),
        populate: jest.fn().mockReturnThis(),
        sort: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue([]),
      },
    };

    inventoryRepo = {
      getOne: jest.fn().mockResolvedValue(null),
      getAll: jest.fn().mockResolvedValue([]),
      create: jest.fn(),
      updateOne: jest.fn(),
      deleteOne: jest.fn(),
      deleteMany: jest.fn(),
      addStockAtomic: jest.fn(),
      setStockAtomic: jest.fn(),
      restockAtomic: jest.fn(),
      reserveStockAtomic: jest.fn(),
      releaseStockAtomic: jest.fn(),
      commitStockAtomic: jest.fn(),
      findByProductIds: jest.fn().mockResolvedValue([]),
    };

    sellingEntityRepo = { getOne: jest.fn().mockResolvedValue(null) };
    userRepo = { getOne: jest.fn(), updateOne: jest.fn() };
    brandRepo = { getOne: jest.fn(), create: jest.fn() };
    categoryRepo = { getOne: jest.fn() };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ProductService,
        ProductFactory,
        { provide: ProductRepo, useValue: productRepo },
        { provide: InventoryRepo, useValue: inventoryRepo },
        { provide: SellingEntityRepo, useValue: sellingEntityRepo },
        { provide: UserRepo, useValue: userRepo },
        { provide: BrandRepo, useValue: brandRepo },
        { provide: CategoryRepo, useValue: categoryRepo },
        { provide: EventEmitter2, useValue: { emit: jest.fn() } },
        { provide: getModelToken(Product.name), useValue: {} },
        { provide: getModelToken(Inventory.name), useValue: {} },
        { provide: getModelToken(Category.name), useValue: {} },
        { provide: getModelToken(SellingEntity.name), useValue: {} },
      ],
    }).compile();

    service = module.get<ProductService>(ProductService);
  });

  afterEach(() => jest.clearAllMocks());

  // ──────────────────────────────────────────────────────────────
  // findById (GET /products/:id)
  // ──────────────────────────────────────────────────────────────

  describe('findById — SIMPLE product inventory aggregation', () => {
    it('should return stock = availableStock from the Inventory collection', async () => {
      productRepo.model.exec.mockResolvedValue(simpleProduct);
      inventoryRepo.findByProductIds.mockResolvedValue([simpleInventory]);

      const result = await service.findById(mockProductId.toString());

      expect(result.success).toBe(true);
      expect(result.data.stock).toBe(20);
      expect(result.data.variants[0].availableStock).toBe(20);
      expect(result.data.variants[0].reservedStock).toBe(3);
      expect(inventoryRepo.findByProductIds).toHaveBeenCalledWith([mockProductId]);
    });
  });

  describe('findById — VARIABLE product inventory aggregation', () => {
    it('should return stock = sum of availableStock from active variants', async () => {
      productRepo.model.exec.mockResolvedValue(variableProduct);
      inventoryRepo.findByProductIds.mockResolvedValue(variableInventories);

      const result = await service.findById(mockProductId2.toString());

      expect(result.success).toBe(true);
      // RED-M (10) + BLUE-L (15) = 25
      expect(result.data.stock).toBe(25);
      // Individual variants carry their own stock values
      const redVariant = result.data.variants.find((v: any) => v.sku === 'RED-M');
      const blueVariant = result.data.variants.find((v: any) => v.sku === 'BLUE-L');
      expect(redVariant.availableStock).toBe(10);
      expect(redVariant.reservedStock).toBe(2);
      expect(blueVariant.availableStock).toBe(15);
      expect(blueVariant.reservedStock).toBe(0);
    });
  });

  describe('findById — inactive variants excluded from total stock', () => {
    it('should exclude inactive variant availableStock from the total', async () => {
      const productWithInactive = {
        ...variableProduct,
        variants: [
          { ...variableProduct.variants[0], isActive: true },
          { ...variableProduct.variants[1], isActive: false },
        ],
        toObject() { return { ...this }; },
      };
      productRepo.model.exec.mockResolvedValue(productWithInactive);
      inventoryRepo.findByProductIds.mockResolvedValue(variableInventories);

      const result = await service.findById(mockProductId2.toString());

      // Only RED-M (active, 10) contributes; BLUE-L (inactive, 15) excluded
      expect(result.data.stock).toBe(10);
      // But BLUE-L still carries its own values for visibility
      const blueVariant = result.data.variants.find((v: any) => v.sku === 'BLUE-L');
      expect(blueVariant.availableStock).toBe(15);
      expect(blueVariant.reservedStock).toBe(0);
    });
  });

  describe('findById — missing inventory records treated as zero', () => {
    it('should return stock = 0 when no inventory documents exist', async () => {
      productRepo.model.exec.mockResolvedValue(simpleProduct);
      inventoryRepo.findByProductIds.mockResolvedValue([]);

      const result = await service.findById(mockProductId.toString());

      expect(result.data.stock).toBe(0);
      expect(result.data.variants[0].availableStock).toBe(0);
      expect(result.data.variants[0].reservedStock).toBe(0);
    });
  });

  describe('findById — product with no variants', () => {
    it('should return stock = 0 for a product with empty variants array', async () => {
      const noVariantProduct = {
        ...simpleProduct,
        variants: [],
        toObject() { return { ...this }; },
      };
      productRepo.model.exec.mockResolvedValue(noVariantProduct);
      inventoryRepo.findByProductIds.mockResolvedValue([]);

      const result = await service.findById(mockProductId.toString());

      expect(result.data.stock).toBe(0);
      expect(result.data.variants).toEqual([]);
    });
  });

  describe('findById — reserved stock remains separate from available stock', () => {
    it('should not mix reservedStock into the stock total', async () => {
      const inv = {
        ...simpleInventory,
        availableStock: 20,
        reservedStock: 8,
      };
      productRepo.model.exec.mockResolvedValue(simpleProduct);
      inventoryRepo.findByProductIds.mockResolvedValue([inv]);

      const result = await service.findById(mockProductId.toString());

      // stock = availableStock only, NOT availableStock + reservedStock
      expect(result.data.stock).toBe(20);
      expect(result.data.variants[0].reservedStock).toBe(8);
    });
  });

  describe('findById — existing product response fields remain unchanged', () => {
    it('should preserve image, description, sellingEntityName, brandName, categoryName, price', async () => {
      productRepo.model.exec.mockResolvedValue(simpleProduct);
      inventoryRepo.findByProductIds.mockResolvedValue([simpleInventory]);

      const result = await service.findById(mockProductId.toString());
      const data = result.data;

      expect(data.title).toBe('Simple Widget');
      expect(data.description).toBe('A simple widget');
      expect(data.sellingEntityName).toBe('TestStore');
      expect(data.brandName).toBe('WidgetCo');
      expect(data.categoryName).toBe('Gadgets');
      expect(data.price).toBe(50);
      // normalizeImageUrl prepends the S3 base URL; verify it's truthy and based on the original
      expect(data.image).toBeDefined();
      expect(data.image).toContain('widget.jpg');
    });
  });

  // ──────────────────────────────────────────────────────────────
  // findAllForAdmin — batch retrieval (no N+1)
  // ──────────────────────────────────────────────────────────────

  describe('findAllForAdmin — batch inventory fetch (no N+1)', () => {
    it('should call findByProductIds once for multiple products', async () => {
      const products = [simpleProduct, variableProduct];
      productRepo.model.exec.mockResolvedValue(products);
      inventoryRepo.findByProductIds.mockResolvedValue([
        simpleInventory,
        ...variableInventories,
      ]);

      const result = await service.findAllForAdmin();

      expect(result.success).toBe(true);
      // Single batch call, NOT one per product
      expect(inventoryRepo.findByProductIds).toHaveBeenCalledTimes(1);
      expect(inventoryRepo.findByProductIds).toHaveBeenCalledWith([
        mockProductId,
        mockProductId2,
      ]);

      // Verify aggregation results
      const simpleResult = result.data.find(
        (p: any) => p._id.toString() === mockProductId.toString(),
      );
      const variableResult = result.data.find(
        (p: any) => p._id.toString() === mockProductId2.toString(),
      );

      expect(simpleResult.stock).toBe(20);
      expect(variableResult.stock).toBe(25); // 10 + 15
    });

    it('should not call findByProductIds when product list is empty', async () => {
      productRepo.model.exec.mockResolvedValue([]);

      const result = await service.findAllForAdmin();

      expect(result.data).toEqual([]);
      expect(inventoryRepo.findByProductIds).not.toHaveBeenCalled();
    });
  });

  describe('findAllForAdmin — per-product inventory correctness', () => {
    it('should enrich each admin product with variant-level stock and total', async () => {
      productRepo.model.exec.mockResolvedValue([variableProduct]);
      inventoryRepo.findByProductIds.mockResolvedValue(variableInventories);

      const result = await service.findAllForAdmin();
      const product = result.data[0];

      expect(product.stock).toBe(25);
      expect(product.variants).toHaveLength(2);
      expect(product.variants[0].availableStock).toBeDefined();
      expect(product.variants[0].reservedStock).toBeDefined();
    });
  });

  // ──────────────────────────────────────────────────────────────
  // findEntityProducts — batch retrieval
  // ──────────────────────────────────────────────────────────────

  describe('findEntityProducts — batch inventory fetch', () => {
    it('should batch-fetch inventory and enrich entity products', async () => {
      productRepo.getAll.mockResolvedValue([simpleProduct]);
      inventoryRepo.findByProductIds.mockResolvedValue([simpleInventory]);

      const result = await service.findEntityProducts(mockEntityId.toString());

      expect(result.success).toBe(true);
      expect(inventoryRepo.findByProductIds).toHaveBeenCalledTimes(1);
      expect(result.data[0].stock).toBe(20);
      expect(result.data[0].variants[0].availableStock).toBe(20);
    });
  });

  // ──────────────────────────────────────────────────────────────
  // formatProductDoc — unit-level
  // ──────────────────────────────────────────────────────────────

  describe('formatProductDoc — direct unit test', () => {
    it('should return null for null product', () => {
      expect(service.formatProductDoc(null)).toBeNull();
    });

    it('should compute stock from inventory records, not from variant fields', () => {
      const result = service.formatProductDoc(simpleProduct, [simpleInventory]);

      expect(result!.stock).toBe(20);
      expect(result!.variants[0].availableStock).toBe(20);
      expect(result!.variants[0].reservedStock).toBe(3);
    });

    it('should return stock = 0 when no inventory records are supplied', () => {
      const result = service.formatProductDoc(simpleProduct, []);

      expect(result!.stock).toBe(0);
      expect(result!.variants[0].availableStock).toBe(0);
      expect(result!.variants[0].reservedStock).toBe(0);
    });

    it('should default inventoryRecords to empty array when omitted', () => {
      const result = service.formatProductDoc(simpleProduct);

      expect(result!.stock).toBe(0);
    });
  });

  // ──────────────────────────────────────────────────────────────
  // findPublicProducts — should NOT expose inventory fields
  // ──────────────────────────────────────────────────────────────

  describe('findPublicProducts — does not add inventory fields', () => {
    it('should not enrich public product variants with availableStock or reservedStock', async () => {
      productRepo.getAll.mockResolvedValue([simpleProduct]);

      const result = await service.findPublicProducts({});

      // Public endpoint should not have called findByProductIds
      expect(inventoryRepo.findByProductIds).not.toHaveBeenCalled();
      // Variants should not have availableStock/reservedStock injected
      const variant = result.data[0].variants?.[0];
      if (variant) {
        // The original variant object does not have these fields
        expect(variant).not.toHaveProperty('availableStock');
        expect(variant).not.toHaveProperty('reservedStock');
      }
    });
  });
});
