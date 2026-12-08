import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpStatus,
  NotFoundException,
} from '@nestjs/common';
import { Connection, Model, Types } from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';

import { ProductService } from '../product.service';
import { ProductFactory } from '../factory/product.factory';
import { ProductRepo } from '../../../models/product/product.repository';
import { InventoryRepo } from '../../../models/inventory/inventory.repository';
import { SellingEntityRepo } from '../../../models/selling-entity/selling-entity.repository';
import { CategoryRepo } from '../../../models/category/category.repository';
import { BrandRepo } from '../../../models/brand/brand.repository';
import { UserRepo } from '../../../models/user/user.repository';

import {
  Product,
  ProductSchema,
  TProduct,
} from '../../../models/product/product.schema';
import {
  Inventory,
  InventorySchema,
  TInventory,
} from '../../../models/inventory/inventory.schema';
import {
  SellingEntity,
  SellingEntitySchema,
  TSellingEntity,
} from '../../../models/selling-entity/selling-entity.schema';
import {
  Category,
  CategorySchema,
  TCategory,
} from '../../../models/category/category.schema';
import {
  Brand,
  BrandSchema,
  TBrand,
} from '../../../models/brand/brand.schema';
import {
  User,
  userSchema,
  TUser,
} from '../../../models/user/user.schema';

import { ProductTypeEnum } from '../../../common/enums/product-type.enum';
import { ProductApprovalStatusEnum } from '../../../common/enums/product-approval-status.enum';
import { EntityStatusEnum } from '../../../common/enums/entity-status.enum';
import { EntityTypeEnum } from '../../../common/enums/entity-type.enum';
import { RolesEnum } from '../../../common/enums/roles';
import { runSafeTransaction } from '../../../common/utils/transaction.util';

describe('Track A Group 3D: Transactional Product Operations & Concurrency Fencing (TX-P01 - TX-P09)', () => {
  let replset: MongoMemoryReplSet;
  let connection: Connection;

  let productModel: Model<TProduct>;
  let inventoryModel: Model<TInventory>;
  let sellingEntityModel: Model<TSellingEntity>;
  let categoryModel: Model<TCategory>;
  let brandModel: Model<TBrand>;
  let userModel: Model<TUser>;

  let productRepo: ProductRepo;
  let inventoryRepo: InventoryRepo;
  let sellingEntityRepo: SellingEntityRepo;
  let categoryRepo: CategoryRepo;
  let brandRepo: BrandRepo;
  let userRepo: UserRepo;

  let service: ProductService;

  const mockSellerUserId = new Types.ObjectId().toString();
  const mockSellingEntityId = new Types.ObjectId().toString();
  const mockCategoryId = new Types.ObjectId().toString();
  const mockBrandId = new Types.ObjectId().toString();

  const sellerUser = {
    id: mockSellerUserId,
    sub: mockSellerUserId,
    role: RolesEnum.SELLER,
    sellingEntityId: mockSellingEntityId,
    permissions: [],
  };

  beforeAll(async () => {
    // Start real replica set with WiredTiger engine using local mongod binary
    replset = await MongoMemoryReplSet.create({
      binary: { systemBinary: 'C:\\Program Files\\MongoDB\\Server\\9.0\\bin\\mongod.exe' },
      replSet: { count: 1, storageEngine: 'wiredTiger' },
    });

    const uri = replset.getUri();
    const mongoose = await import('mongoose');
    const conn = await mongoose.createConnection(uri).asPromise();
    connection = conn as unknown as Connection;

    productModel = connection.model<TProduct>(Product.name, ProductSchema);
    inventoryModel = connection.model<TInventory>(Inventory.name, InventorySchema);
    sellingEntityModel = connection.model<TSellingEntity>(SellingEntity.name, SellingEntitySchema);
    categoryModel = connection.model<TCategory>(Category.name, CategorySchema);
    brandModel = connection.model<TBrand>(Brand.name, BrandSchema);
    userModel = connection.model<TUser>(User.name, userSchema);

    // Sync indexes to enforce unique SKU index on inventory
    await inventoryModel.syncIndexes();
    await productModel.syncIndexes();

    productRepo = new ProductRepo(productModel);
    inventoryRepo = new InventoryRepo(inventoryModel);
    sellingEntityRepo = new SellingEntityRepo(sellingEntityModel);
    categoryRepo = new CategoryRepo(categoryModel);
    brandRepo = new BrandRepo(brandModel);
    userRepo = new UserRepo(userModel);

    service = new ProductService(
      productRepo,
      inventoryRepo,
      sellingEntityRepo,
      userRepo,
      brandRepo,
      new ProductFactory(),
      categoryRepo,
      undefined,
      undefined,
      connection,
    );
  }, 45000);

  afterAll(async () => {
    if (connection) {
      await connection.close();
    }
    if (replset) {
      await replset.stop();
    }
  });

  beforeEach(async () => {
    jest.restoreAllMocks();
    await productModel.deleteMany({});
    await inventoryModel.deleteMany({});
    await sellingEntityModel.deleteMany({});
    await categoryModel.deleteMany({});
    await brandModel.deleteMany({});
    await userModel.deleteMany({});

    // Seed shared baseline merchant, category, and brand
    await sellingEntityModel.create({
      _id: new Types.ObjectId(mockSellingEntityId),
      legalName: 'Group 3D Merchant Corp',
      tradeName: 'Group 3D Store',
      type: EntityTypeEnum.COMPANY,
      status: EntityStatusEnum.APPROVED,
      primaryOwnerId: new Types.ObjectId(mockSellerUserId),
    });

    await categoryModel.create({
      _id: new Types.ObjectId(mockCategoryId),
      name: 'Electronics',
      slug: 'electronics',
    });

    await brandModel.create({
      _id: new Types.ObjectId(mockBrandId),
      name: 'Group3D-Brand',
      slug: 'group3d-brand',
      categoryId: [new Types.ObjectId(mockCategoryId)],
      sellingEntityId: new Types.ObjectId(mockSellingEntityId),
      isActive: true,
    });

    await userModel.create({
      _id: new Types.ObjectId(mockSellerUserId),
      userName: 'seller3d',
      email: 'seller-3d@test.com',
      password: 'password123',
      role: RolesEnum.SELLER,
      sellingEntityId: new Types.ObjectId(mockSellingEntityId),
    });
  });

  // =========================================================================
  // TX-P01: createProduct session passing (Unit - Mocked)
  // =========================================================================
  it('TX-P01: createProduct passes active session to productRepo.create and inventoryRepo.create', async () => {
    const mockSession = {
      startTransaction: jest.fn(),
      commitTransaction: jest.fn(),
      abortTransaction: jest.fn(),
      endSession: jest.fn(),
      inTransaction: () => true,
    } as any;

    const mockConn = {
      readyState: 1,
      startSession: jest.fn().mockResolvedValue(mockSession),
      getClient: () => ({
        topology: {
          description: {
            type: 'ReplicaSetWithPrimary',
          },
        },
      }),
    } as any;

    const mockProdRepo = {
      create: jest.fn().mockImplementation((doc, opts) =>
        Promise.resolve({
          _id: new Types.ObjectId(),
          ...doc,
          variants: (doc.variants || []).map((v: any) => ({
            _id: new Types.ObjectId(),
            sku: v.sku,
            price: v.price,
            attributes: v.attributes || {},
            isActive: true,
          })),
        }),
      ),
      getOne: jest.fn().mockResolvedValue(null),
    } as any;

    const mockInvRepo = {
      create: jest.fn().mockImplementation((doc, opts) => Promise.resolve(doc)),
      getOne: jest.fn().mockResolvedValue(null),
    } as any;

    const unitService = new ProductService(
      mockProdRepo,
      mockInvRepo,
      sellingEntityRepo,
      userRepo,
      brandRepo,
      new ProductFactory(),
      categoryRepo,
      undefined,
      undefined,
      mockConn,
    );

    const dto: any = {
      title: 'TX-P01 Test Product',
      desc: 'Description',
      categoryId: mockCategoryId,
      brandId: mockBrandId,
      productType: ProductTypeEnum.VARIABLE,
      variants: [
        { sku: 'TX01-SKU-1', price: 100, attributes: { color: 'red' }, initialStock: 10 },
        { sku: 'TX01-SKU-2', price: 150, attributes: { color: 'blue' }, initialStock: 20 },
      ],
    };

    const result = await unitService.createProduct(sellerUser, dto);
    expect(result.data).toBeDefined();

    // Verify session passed to productRepo.create
    expect(mockProdRepo.create).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ session: mockSession }),
    );

    // Verify session passed to inventoryRepo.create for every variant
    expect(mockInvRepo.create).toHaveBeenCalledTimes(2);
    expect(mockInvRepo.create).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ sku: 'TX01-SKU-1' }),
      expect.objectContaining({ session: mockSession }),
    );
    expect(mockInvRepo.create).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ sku: 'TX01-SKU-2' }),
      expect.objectContaining({ session: mockSession }),
    );
  });

  // =========================================================================
  // TX-P02: Rollback Product on Inventory failure (ReplicaSet Integration)
  // =========================================================================
  it('TX-P02: Rollback Product on Inventory failure leaves 0 products and 0 inventory in MongoDB', async () => {
    const dto: any = {
      title: 'TX-P02 Failure Product',
      desc: 'Testing atomic rollback',
      categoryId: mockCategoryId,
      brandId: mockBrandId,
      productType: ProductTypeEnum.VARIABLE,
      variants: [
        { sku: 'TX02-SKU-A', price: 100, attributes: { color: 'red' }, initialStock: 10 },
        { sku: 'TX02-SKU-B', price: 200, attributes: { color: 'blue' }, initialStock: 15 },
      ],
    };

    // Spy on inventoryRepo.create to fail on the second variant
    const originalInvCreate = inventoryRepo.create.bind(inventoryRepo);
    let invCreateCount = 0;
    jest.spyOn(inventoryRepo, 'create').mockImplementation(async (data: any, options: any) => {
      invCreateCount++;
      if (invCreateCount === 2) {
        throw new Error('Simulated Inventory Write Failure for Variant 2 (TX-P02)');
      }
      return originalInvCreate(data, options);
    });

    await expect(service.createProduct(sellerUser, dto)).rejects.toThrow(
      'Simulated Inventory Write Failure for Variant 2 (TX-P02)',
    );

    // Direct database assertions (MongoDB must contain 0 products and 0 inventory docs)
    const directProducts = await productModel.find({ title: dto.title }).exec();
    expect(directProducts.length).toBe(0);

    const directInventories = await inventoryModel
      .find({ sku: { $in: ['TX02-SKU-A', 'TX02-SKU-B'] } })
      .exec();
    expect(directInventories.length).toBe(0);
  });

  // =========================================================================
  // TX-P03: Pre-transaction validation abort (Unit - Mocked)
  // =========================================================================
  it('TX-P03: Pre-transaction validation aborts before session start', async () => {
    const startSessionSpy = jest.fn();
    const mockConn = {
      readyState: 1,
      startSession: startSessionSpy,
    } as any;

    const unitService = new ProductService(
      productRepo,
      inventoryRepo,
      sellingEntityRepo,
      userRepo,
      brandRepo,
      new ProductFactory(),
      categoryRepo,
      undefined,
      undefined,
      mockConn,
    );

    // Case A: Non-existent category ID
    const badCategoryDto: any = {
      title: 'Bad Category Product',
      categoryId: new Types.ObjectId().toString(),
      brandId: mockBrandId,
      productType: ProductTypeEnum.VARIABLE,
      variants: [{ sku: 'TX03-SKU-1', price: 50 }],
    };

    await expect(unitService.createProduct(sellerUser, badCategoryDto)).rejects.toThrow(
      BadRequestException,
    );
    expect(startSessionSpy).not.toHaveBeenCalled();

    // Case B: Brand owned by a different entity
    const foreignBrand = await brandModel.create({
      name: 'Foreign Brand',
      slug: 'foreign-brand',
      categoryId: [new Types.ObjectId(mockCategoryId)],
      sellingEntityId: new Types.ObjectId(), // Different merchant!
      isActive: true,
    });

    const badBrandDto: any = {
      title: 'Bad Brand Product',
      categoryId: mockCategoryId,
      brandId: foreignBrand._id.toString(),
      productType: ProductTypeEnum.VARIABLE,
      variants: [{ sku: 'TX03-SKU-2', price: 50 }],
    };

    await expect(unitService.createProduct(sellerUser, badBrandDto)).rejects.toThrow(
      ForbiddenException,
    );
    expect(startSessionSpy).not.toHaveBeenCalled();
  });

  // =========================================================================
  // TX-P04: Concurrent conflicting SKU creation (ReplicaSet Integration)
  // =========================================================================
  it('TX-P04: Concurrent creation of identical SKU produces 1 commit and 1 conflict rollback', async () => {
    const sharedSku = 'TX04-CONFLICT-SKU';

    const dto1: any = {
      title: 'Product One',
      desc: 'First product',
      categoryId: mockCategoryId,
      brandId: mockBrandId,
      productType: ProductTypeEnum.VARIABLE,
      variants: [{ sku: sharedSku, price: 100, initialStock: 10 }],
    };

    const dto2: any = {
      title: 'Product Two',
      desc: 'Second conflicting product',
      categoryId: mockCategoryId,
      brandId: mockBrandId,
      productType: ProductTypeEnum.VARIABLE,
      variants: [{ sku: sharedSku, price: 150, initialStock: 15 }],
    };

    // Launch both creations concurrently
    const [result1, result2] = await Promise.allSettled([
      service.createProduct(sellerUser, dto1),
      service.createProduct(sellerUser, dto2),
    ]);

    const fulfilled = [result1, result2].filter((r) => r.status === 'fulfilled');
    const rejected = [result1, result2].filter((r) => r.status === 'rejected');

    // Exactly one must succeed and exactly one must fail with ConflictException (409)
    expect(fulfilled.length).toBe(1);
    expect(rejected.length).toBe(1);

    const rejectionReason = (rejected[0] as PromiseRejectedResult).reason;
    expect(rejectionReason).toBeInstanceOf(ConflictException);
    expect(rejectionReason.getStatus()).toBe(HttpStatus.CONFLICT);

    // Direct database assertions: exactly 1 Product and 1 Inventory in MongoDB
    const directInventories = await inventoryModel.find({ sku: sharedSku }).exec();
    expect(directInventories.length).toBe(1);

    const directProducts = await productModel.find({ 'variants.sku': sharedSku }).exec();
    expect(directProducts.length).toBe(1);
  });

  // =========================================================================
  // TX-P05: Variant deletion queries conditional filter reservedStock: 0 (Unit - Mocked)
  // =========================================================================
  it('TX-P05: Variant deletion queries conditional filter { reservedStock: 0 }', async () => {
    const productId = new Types.ObjectId();
    const invIdA = new Types.ObjectId();
    const variantIdA = new Types.ObjectId();
    const variantIdB = new Types.ObjectId();

    const existingProductDoc = {
      _id: productId,
      title: 'Product with 2 variants',
      sellingEntityId: new Types.ObjectId(mockSellingEntityId),
      approvalStatus: ProductApprovalStatusEnum.APPROVED,
      productType: ProductTypeEnum.VARIABLE,
      variants: [
        { _id: variantIdA, sku: 'TX05-SKU-A', price: 100, isActive: true },
        { _id: variantIdB, sku: 'TX05-SKU-B', price: 150, isActive: true },
      ],
    };

    const mockProdRepo = {
      getOne: jest.fn().mockResolvedValue(existingProductDoc),
      updateOne: jest.fn().mockImplementation((filter, update) =>
        Promise.resolve({ _id: filter._id, ...update.$set }),
      ),
    } as any;

    const mockInvModelUpdateOne = jest
      .fn()
      .mockResolvedValue({ matchedCount: 1, modifiedCount: 1 });

    const mockInvRepo = {
      getOne: jest.fn().mockImplementation(({ sku }) => {
        if (sku === 'TX05-SKU-A') {
          return Promise.resolve({
            _id: invIdA,
            productId,
            sku: 'TX05-SKU-A',
            variantId: variantIdA.toString(),
            availableStock: 10,
            reservedStock: 0,
          });
        }
        if (sku === 'TX05-SKU-B') {
          return Promise.resolve({
            _id: new Types.ObjectId(),
            productId,
            sku: 'TX05-SKU-B',
            variantId: variantIdB.toString(),
            availableStock: 20,
            reservedStock: 0,
          });
        }
        return Promise.resolve(null);
      }),
      model: {
        updateOne: mockInvModelUpdateOne,
      },
      create: jest.fn(),
    } as any;

    const unitService = new ProductService(
      mockProdRepo,
      mockInvRepo,
      sellingEntityRepo,
      userRepo,
      brandRepo,
      new ProductFactory(),
      categoryRepo,
      undefined,
      undefined,
      undefined, // Standalone mode executes directly
    );

    // Update payload omits Variant A, keeping only Variant B
    const updateDto: any = {
      variants: [
        { _id: variantIdB.toString(), sku: 'TX05-SKU-B', price: 150 },
      ],
    };

    const res = await unitService.updateProduct(productId.toString(), updateDto, sellerUser);
    expect(res.data).toBeDefined();

    // Verify conditional retirement fence filter
    expect(mockInvModelUpdateOne).toHaveBeenCalledWith(
      expect.objectContaining({
        _id: invIdA,
        reservedStock: 0,
      }),
      expect.objectContaining({
        $set: expect.objectContaining({
          variantId: null,
          availableStock: 0,
        }),
        $inc: { __v: 1 },
      }),
    );
  });

  // =========================================================================
  // TX-P06: Reject variant deletion with active reservations (ReplicaSet Integration)
  // =========================================================================
  it('TX-P06: Reject variant deletion with active reservations throws 409 Conflict and retains variant', async () => {
    // 1. Create a product with 2 variants
    const createDto: any = {
      title: 'TX-P06 Active Reservation Product',
      desc: 'Active reservation fence test',
      categoryId: mockCategoryId,
      brandId: mockBrandId,
      productType: ProductTypeEnum.VARIABLE,
      variants: [
        { sku: 'TX06-SKU-RESERVED', price: 100, attributes: { color: 'red' }, initialStock: 10 },
        { sku: 'TX06-SKU-KEEP', price: 150, attributes: { color: 'blue' }, initialStock: 20 },
      ],
    };

    const created = await service.createProduct(sellerUser, createDto);
    const prodId = created.data._id.toString();

    // 2. Simulate active order reservation on Variant A in MongoDB directly
    await inventoryModel.updateOne(
      { sku: 'TX06-SKU-RESERVED' },
      { $set: { reservedStock: 3, availableStock: 7 } },
    );

    // 3. Attempt to update product omitting TX06-SKU-RESERVED
    const updateDto: any = {
      variants: [
        { sku: 'TX06-SKU-KEEP', price: 150, attributes: { color: 'blue' } },
      ],
    };

    await expect(service.updateProduct(prodId, updateDto, sellerUser)).rejects.toThrow(
      ConflictException,
    );

    // 4. Direct database assertions: Product still retains both variants
    const directProduct = await productModel.findById(prodId).exec();
    expect(directProduct?.variants.length).toBe(2);
    expect(directProduct?.variants.some((v: any) => v.sku === 'TX06-SKU-RESERVED')).toBe(true);

    // Inventory document is untouched
    const directInv = await inventoryModel.findOne({ sku: 'TX06-SKU-RESERVED' }).exec();
    expect(directInv?.variantId).not.toBeNull();
    expect(directInv?.reservedStock).toBe(3);
    expect(directInv?.availableStock).toBe(7);
  });

  // =========================================================================
  // TX-P07: Transactional inventory retirement succeeds when reservedStock is 0 (ReplicaSet Integration)
  // =========================================================================
  it('TX-P07: Transactional inventory retirement succeeds when reservedStock is 0', async () => {
    // 1. Create product with 2 variants (reservedStock is 0)
    const createDto: any = {
      title: 'TX-P07 Clean Retirement Product',
      desc: 'Retirement success test',
      categoryId: mockCategoryId,
      brandId: mockBrandId,
      productType: ProductTypeEnum.VARIABLE,
      variants: [
        { sku: 'TX07-SKU-RETIRE', price: 100, attributes: { color: 'red' }, initialStock: 10 },
        { sku: 'TX07-SKU-STAY', price: 150, attributes: { color: 'blue' }, initialStock: 20 },
      ],
    };

    const created = await service.createProduct(sellerUser, createDto);
    const prodId = created.data._id.toString();

    // 2. Update product omitting TX07-SKU-RETIRE
    const updateDto: any = {
      variants: [
        { sku: 'TX07-SKU-STAY', price: 150, attributes: { color: 'blue' } },
      ],
    };

    const updateResult = await service.updateProduct(prodId, updateDto, sellerUser);
    expect(updateResult.data).toBeDefined();

    // 3. Direct database assertions:
    // Product has only TX07-SKU-STAY
    const directProduct = await productModel.findById(prodId).exec();
    expect(directProduct?.variants.length).toBe(1);
    expect(directProduct?.variants[0].sku).toBe('TX07-SKU-STAY');

    // Retired Inventory document has variantId === null and availableStock === 0
    const retiredInv = await inventoryModel.findOne({ sku: 'TX07-SKU-RETIRE' }).exec();
    expect(retiredInv).toBeDefined();
    expect(retiredInv?.variantId).toBeNull();
    expect(retiredInv?.availableStock).toBe(0);
    expect(retiredInv?.reservedStock).toBe(0);
  });

  // =========================================================================
  // TX-P08: Rollback product update when inventory retirement write fails (ReplicaSet Integration)
  // =========================================================================
  it('TX-P08: Rollback product update when write operation fails inside transaction', async () => {
    // 1. Create product with 2 variants
    const createDto: any = {
      title: 'TX-P08 Rollback Test Product',
      desc: 'Rollback update test',
      categoryId: mockCategoryId,
      brandId: mockBrandId,
      productType: ProductTypeEnum.VARIABLE,
      variants: [
        { sku: 'TX08-SKU-A', price: 100, attributes: { color: 'red' }, initialStock: 10 },
        { sku: 'TX08-SKU-B', price: 150, attributes: { color: 'blue' }, initialStock: 20 },
      ],
    };

    const created = await service.createProduct(sellerUser, createDto);
    const prodId = created.data._id.toString();

    // 2. Spy on productRepo.updateOne to throw an error inside the transaction
    jest.spyOn(productRepo, 'updateOne').mockImplementationOnce(async () => {
      throw new Error('Injected Product Update Database Write Failure (TX-P08)');
    });

    // 3. Attempt update omitting TX08-SKU-A
    const updateDto: any = {
      variants: [
        { sku: 'TX08-SKU-B', price: 150, attributes: { color: 'blue' } },
      ],
    };

    await expect(service.updateProduct(prodId, updateDto, sellerUser)).rejects.toThrow(
      'Injected Product Update Database Write Failure (TX-P08)',
    );

    // 4. Direct database assertions:
    // Inventory retirement for TX08-SKU-A must be rolled back!
    const directInvA = await inventoryModel.findOne({ sku: 'TX08-SKU-A' }).exec();
    expect(directInvA?.variantId).not.toBeNull();
    expect(directInvA?.availableStock).toBe(10);

    // Product variants must be untouched in MongoDB
    const directProduct = await productModel.findById(prodId).exec();
    expect(directProduct?.variants.length).toBe(2);
  });

  // =========================================================================
  // TX-P09: Concurrent checkout vs variant retirement race fencing (ReplicaSet Integration)
  // =========================================================================
  it('TX-P09: Concurrent checkout vs variant retirement race fencing serializes safely', async () => {
    // 1. Seed product with Variant A (race target) and Variant B
    const createDto: any = {
      title: 'TX-P09 Race Fencing Product',
      desc: 'Concurrency race between reservation and retirement',
      categoryId: mockCategoryId,
      brandId: mockBrandId,
      productType: ProductTypeEnum.VARIABLE,
      variants: [
        { sku: 'TX09-RACE-A', price: 100, attributes: { color: 'red' }, initialStock: 5 },
        { sku: 'TX09-RACE-B', price: 200, attributes: { color: 'blue' }, initialStock: 10 },
      ],
    };

    const created = await service.createProduct(sellerUser, createDto);
    const prodId = created.data._id.toString();

    // Operation 1: Simulated Checkout reserving 2 units of Variant A in a safe transaction
    const checkoutReservation = async () => {
      return runSafeTransaction(connection, async (session) => {
        const reserved = await inventoryRepo.reserveStockAtomic('TX09-RACE-A', 2, { session });
        if (!reserved) {
          throw new ConflictException('Insufficient stock or variant unavailable for reservation');
        }
        return { success: true };
      });
    };

    // Operation 2: Variant Retirement omitting Variant A
    const variantRetirement = async () => {
      return service.updateProduct(
        prodId,
        {
          variants: [
            { sku: 'TX09-RACE-B', price: 200, attributes: { color: 'blue' } },
          ],
        },
        sellerUser,
      );
    };

    // Run both operations concurrently
    const [checkoutRes, retirementRes] = await Promise.allSettled([
      checkoutReservation(),
      variantRetirement(),
    ]);

    // Direct database assertions from MongoDB
    const invA = await inventoryModel.findOne({ sku: 'TX09-RACE-A' }).exec();
    const product = await productModel.findById(prodId).exec();

    expect(invA).toBeDefined();
    expect(product).toBeDefined();

    // CRITICAL NEGATIVE INVARIANT:
    // Under NO execution ordering can an Inventory record have variantId === null WHILE having reservedStock > 0
    const hasRetiredWithActiveReservation = invA!.variantId === null && invA!.reservedStock > 0;
    expect(hasRetiredWithActiveReservation).toBe(false);

    // Serialization Verification:
    if (checkoutRes.status === 'fulfilled') {
      // Checkout won first: reserved 2 units, variant must still exist on product, retirement threw 409
      expect(invA!.reservedStock).toBe(2);
      expect(invA!.availableStock).toBe(3);
      expect(invA!.variantId).not.toBeNull();
      expect(product!.variants.some((v: any) => v.sku === 'TX09-RACE-A')).toBe(true);

      // Retirement must have failed because reservedStock was 2 (> 0)
      expect(retirementRes.status).toBe('rejected');
      const err = (retirementRes as PromiseRejectedResult).reason;
      expect(err).toBeInstanceOf(ConflictException);
    } else {
      // Retirement won first: Variant A was retired, product updated to only Variant B, checkout threw Conflict
      expect(retirementRes.status).toBe('fulfilled');
      expect(invA!.variantId).toBeNull();
      expect(invA!.availableStock).toBe(0);
      expect(invA!.reservedStock).toBe(0);
      expect(product!.variants.length).toBe(1);
      expect(product!.variants[0].sku).toBe('TX09-RACE-B');

      // Checkout must have failed with ConflictException (stock was 0)
      expect(checkoutRes.status).toBe('rejected');
      const err = (checkoutRes as PromiseRejectedResult).reason;
      expect(err).toBeInstanceOf(ConflictException);
    }
  });
});
