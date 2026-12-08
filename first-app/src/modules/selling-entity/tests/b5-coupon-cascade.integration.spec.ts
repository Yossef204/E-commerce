import { Test, TestingModule } from '@nestjs/testing';
import { MongooseModule, getConnectionToken } from '@nestjs/mongoose';
import { Connection, Types } from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { BadRequestException } from '@nestjs/common';
import { SellingEntityService } from '../selling-entity.service';
import { MerchantEligibilityService } from '../merchant-eligibility.service';
import { CouponService } from '../../coupon/coupon.service';
import { CouponRepo } from '../../../models/coupon/coupon.repository';
import { CouponUsageRepo } from '../../../models/coupon/coupon-usage.repository';
import { SellingEntityRepo } from '../../../models/selling-entity/selling-entity.repository';
import { BrandRepo } from '../../../models/brand/brand.repository';
import { UserRepo } from '../../../models/user/user.repository';
import { ProductRepo } from '../../../models/product/product.repository';
import { EntityOrderRepo } from '../../../models/order/entity-order.repository';
import { EscrowRepo } from '../../../models/escrow/escrow.repository';
import { PayoutRepo } from '../../../models/payout/payout.repository';
import { PermissionRepo } from '../../../models/permission/permission.repository';
import { AuditLogRepo } from '../../../models/audit-log/audit-log.repository';
import { InventoryRepo } from '../../../models/inventory/inventory.repository';
import { SellingEntityFactory } from '../factory/selling-entity.factory';
import { CACHE_SERVICE } from '../../../shared/cache/interfaces/cache-service.interface';
import { Coupon, CouponSchema } from '../../../models/coupon/coupon.schema';
import { CouponUsage, CouponUsageSchema } from '../../../models/coupon/coupon-usage.schema';
import { SellingEntity, SellingEntitySchema } from '../../../models/selling-entity/selling-entity.schema';
import { Brand, BrandSchema } from '../../../models/brand/brand.schema';
import { User, userSchema } from '../../../models/user/user.schema';
import { AuditLog, AuditLogSchema } from '../../../models/audit-log/audit-log.schema';
import { Inventory, InventorySchema } from '../../../models/inventory/inventory.schema';
import { Product, ProductSchema } from '../../../models/product/product.schema';
import { EntityStatusEnum } from '../../../common/enums/entity-status.enum';
import { EntityTypeEnum } from '../../../common/enums/entity-type.enum';
import { CouponScopeEnum } from '../../../common/enums/coupon-scope.enum';
import { DiscountTypeEnum } from '../../../common/enums/discount-type.enum';
import { ProductApprovalStatusEnum } from '../../../common/enums/product-approval-status.enum';

describe('Batch 3D-B5: Brand Coupon Cascade & Cache Invalidation (Real MongoDB Replica Set)', () => {
  let replset: MongoMemoryReplSet;
  let connection: Connection;
  let sellingEntityService: SellingEntityService;
  let merchantEligibilityService: MerchantEligibilityService;
  let couponService: CouponService;
  let couponRepo: CouponRepo;
  let sellingEntityRepo: SellingEntityRepo;
  let brandRepo: BrandRepo;
  let userRepo: UserRepo;
  let inventoryRepo: InventoryRepo;
  let productRepo: ProductRepo;

  let deletedCacheKeys: string[];
  const mockCacheService = {
    get: jest.fn().mockResolvedValue(null),
    set: jest.fn().mockResolvedValue(undefined),
    del: jest.fn().mockImplementation((key: string) => {
      deletedCacheKeys.push(key);
      return Promise.resolve();
    }),
  };

  const merchantAId = new Types.ObjectId('6500000000000000000000a1');
  const merchantBId = new Types.ObjectId('6500000000000000000000b1');
  const userAId = new Types.ObjectId('6500000000000000000000a2');
  const userBId = new Types.ObjectId('6500000000000000000000b2');
  const adminActorId = new Types.ObjectId('650000000000000000000099');

  const couponA1Id = new Types.ObjectId('650000000000000000000ca1');
  const couponA2Id = new Types.ObjectId('650000000000000000000ca2');
  const couponB1Id = new Types.ObjectId('650000000000000000000cb1');
  const platformCouponId = new Types.ObjectId('650000000000000000000cf1');

  beforeAll(async () => {
    replset = await MongoMemoryReplSet.create({
      binary: { systemBinary: 'C:\\Program Files\\MongoDB\\Server\\9.0\\bin\\mongod.exe' },
      replSet: { count: 1, storageEngine: 'wiredTiger' },
    });

    const uri = replset.getUri();

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [
        MongooseModule.forRoot(uri),
        MongooseModule.forFeature([
          { name: Coupon.name, schema: CouponSchema },
          { name: CouponUsage.name, schema: CouponUsageSchema },
          { name: SellingEntity.name, schema: SellingEntitySchema },
          { name: Brand.name, schema: BrandSchema },
          { name: User.name, schema: userSchema },
          { name: AuditLog.name, schema: AuditLogSchema },
          { name: Inventory.name, schema: InventorySchema },
          { name: Product.name, schema: ProductSchema },
        ]),
      ],
      providers: [
        SellingEntityService,
        MerchantEligibilityService,
        CouponService,
        SellingEntityFactory,
        CouponRepo,
        CouponUsageRepo,
        SellingEntityRepo,
        BrandRepo,
        UserRepo,
        InventoryRepo,
        ProductRepo,
        AuditLogRepo,
        { provide: EntityOrderRepo, useValue: { getOne: jest.fn().mockResolvedValue(null) } },
        { provide: EscrowRepo, useValue: { getOne: jest.fn().mockResolvedValue(null) } },
        { provide: PayoutRepo, useValue: { getOne: jest.fn().mockResolvedValue(null) } },
        { provide: PermissionRepo, useValue: { getOne: jest.fn().mockResolvedValue(null) } },
        { provide: CACHE_SERVICE, useValue: mockCacheService },
      ],
    }).compile();

    connection = moduleRef.get<Connection>(getConnectionToken());
    sellingEntityService = moduleRef.get<SellingEntityService>(SellingEntityService);
    merchantEligibilityService = moduleRef.get<MerchantEligibilityService>(MerchantEligibilityService);
    couponService = moduleRef.get<CouponService>(CouponService);
    couponRepo = moduleRef.get<CouponRepo>(CouponRepo);
    sellingEntityRepo = moduleRef.get<SellingEntityRepo>(SellingEntityRepo);
    brandRepo = moduleRef.get<BrandRepo>(BrandRepo);
    userRepo = moduleRef.get<UserRepo>(UserRepo);
    inventoryRepo = moduleRef.get<InventoryRepo>(InventoryRepo);
    productRepo = moduleRef.get<ProductRepo>(ProductRepo);
  }, 30000);

  afterAll(async () => {
    if (connection) await connection.close();
    if (replset) await replset.stop();
  });

  beforeEach(async () => {
    deletedCacheKeys = [];
    jest.clearAllMocks();

    // Clean collections
    await connection.collection('coupons').deleteMany({});
    await connection.collection('couponusages').deleteMany({});
    await connection.collection('sellingentities').deleteMany({});
    await connection.collection('brands').deleteMany({});
    await connection.collection('users').deleteMany({});
    await connection.collection('auditlogs').deleteMany({});
    await connection.collection('inventories').deleteMany({});
    await connection.collection('products').deleteMany({});

    // Seed Users
    await userRepo.create({
      _id: userAId,
      userName: 'ownerA',
      email: 'ownerA@marketplace.test',
      password: 'HashedPassword123!',
      sellingEntityId: merchantAId,
      tokenVersion: 1,
    } as any);
    await userRepo.create({
      _id: userBId,
      userName: 'ownerB',
      email: 'ownerB@marketplace.test',
      password: 'HashedPassword123!',
      sellingEntityId: merchantBId,
      tokenVersion: 1,
    } as any);

    // Seed Selling Entities
    await sellingEntityRepo.create({
      _id: merchantAId,
      legalName: 'Merchant Brand Alpha Real',
      tradeName: 'Alpha Real',
      type: EntityTypeEnum.COMPANY,
      status: EntityStatusEnum.APPROVED,
      primaryOwnerId: userAId,
    } as any);
    await sellingEntityRepo.create({
      _id: merchantBId,
      legalName: 'Merchant Brand Beta Real',
      tradeName: 'Beta Real',
      type: EntityTypeEnum.COMPANY,
      status: EntityStatusEnum.APPROVED,
      primaryOwnerId: userBId,
    } as any);

    // Seed Brands
    await brandRepo.create({
      name: 'Brand Alpha',
      slug: 'brand-alpha',
      categoryId: [new Types.ObjectId()],
      sellingEntityId: merchantAId,
      isActive: true,
    } as any);
    await brandRepo.create({
      name: 'Brand Beta',
      slug: 'brand-beta',
      categoryId: [new Types.ObjectId()],
      sellingEntityId: merchantBId,
      isActive: true,
    } as any);

    // Seed Coupons
    // A1: Active Vendor Coupon
    await couponRepo.create({
      _id: couponA1Id,
      code: 'ALPHA10',
      scope: CouponScopeEnum.VENDOR,
      sellingEntityId: merchantAId,
      discountType: DiscountTypeEnum.PERCENTAGE,
      discountValue: 10,
      minOrderValue: 0,
      startDate: new Date(Date.now() - 86400000),
      endDate: new Date(Date.now() + 86400000),
      usageLimit: 100,
      usedCount: 5,
      usagePerUser: 1,
      isActive: true,
    } as any);

    // A2: Already Inactive Vendor Coupon
    await couponRepo.create({
      _id: couponA2Id,
      code: 'ALPHAOLD',
      scope: CouponScopeEnum.VENDOR,
      sellingEntityId: merchantAId,
      discountType: DiscountTypeEnum.FIXED_AMOUNT,
      discountValue: 20,
      minOrderValue: 0,
      startDate: new Date(Date.now() - 86400000),
      endDate: new Date(Date.now() + 86400000),
      usageLimit: 50,
      usedCount: 50,
      usagePerUser: 1,
      isActive: false,
    } as any);

    // B1: Active Vendor Coupon for Merchant B
    await couponRepo.create({
      _id: couponB1Id,
      code: 'BETA20',
      scope: CouponScopeEnum.VENDOR,
      sellingEntityId: merchantBId,
      discountType: DiscountTypeEnum.PERCENTAGE,
      discountValue: 20,
      minOrderValue: 0,
      startDate: new Date(Date.now() - 86400000),
      endDate: new Date(Date.now() + 86400000),
      usageLimit: 100,
      usedCount: 2,
      usagePerUser: 1,
      isActive: true,
    } as any);

    // Platform Coupon
    await couponRepo.create({
      _id: platformCouponId,
      code: 'PLATFORM15',
      scope: CouponScopeEnum.PLATFORM,
      sellingEntityId: null,
      discountType: DiscountTypeEnum.PERCENTAGE,
      discountValue: 15,
      minOrderValue: 0,
      startDate: new Date(Date.now() - 86400000),
      endDate: new Date(Date.now() + 86400000),
      usageLimit: 1000,
      usedCount: 12,
      usagePerUser: 2,
      isActive: true,
    } as any);

    // Seed Product & Inventory for checkout redemption testing
    const prodA = await productRepo.create({
      title: 'Product A1',
      slug: 'product-a1',
      categoryId: new Types.ObjectId(),
      sellingEntityId: merchantAId,
      approvalStatus: ProductApprovalStatusEnum.APPROVED,
      variants: [{ sku: 'SKU-A1', isActive: true, price: 100 }],
    } as any);
    await inventoryRepo.create({
      sku: 'SKU-A1',
      productId: prodA._id,
      stock: 50,
    } as any);
  });

  describe('Real Replica Set Transactional Atomicity & Cascade', () => {
    it('should atomically transition status to SUSPENDED, deactivate brand, soft-deactivate vendor coupons, and invalidate both caches', async () => {
      // Act: Suspend Merchant A via real transaction
      const res = await sellingEntityService.updateStatus(
        merchantAId.toString(),
        {
          status: EntityStatusEnum.SUSPENDED,
          reason: 'Regulatory non-compliance audit trigger',
        },
        adminActorId.toString(),
      );

      expect(res.success).toBe(true);

      // Verify persisted state in MongoDB WiredTiger
      const updatedEntity = await sellingEntityRepo.getOne({ _id: merchantAId });
      expect(updatedEntity?.status).toBe(EntityStatusEnum.SUSPENDED);

      const brandA = await brandRepo.getOne({ sellingEntityId: merchantAId });
      expect(brandA?.isActive).toBe(false);

      // Coupon A1 must be soft-deactivated in real MongoDB
      const couponA1 = await couponRepo.getOne({ _id: couponA1Id });
      expect(couponA1?.isActive).toBe(false);
      expect(couponA1?.usedCount).toBe(5); // historical preserved

      // Coupon A2 remains inactive and unmodified
      const couponA2 = await couponRepo.getOne({ _id: couponA2Id });
      expect(couponA2?.isActive).toBe(false);
      expect(couponA2?.usedCount).toBe(50); // historical preserved

      // Merchant B coupon must NOT be affected
      const couponB1 = await couponRepo.getOne({ _id: couponB1Id });
      expect(couponB1?.isActive).toBe(true);

      // Platform coupon must NOT be affected
      const platformCoupon = await couponRepo.getOne({ _id: platformCouponId });
      expect(platformCoupon?.isActive).toBe(true);

      // Verify both caches invalidated post-commit
      expect(deletedCacheKeys).toContain(`entity:status:${merchantAId.toString()}`);
      expect(deletedCacheKeys).toContain(MerchantEligibilityService.CACHE_KEY);
    });

    it('should reject checkout redemption against real MongoDB when coupon is deactivated by brand suspension', async () => {
      // 1. Suspend Merchant A
      await sellingEntityService.updateStatus(
        merchantAId.toString(),
        {
          status: EntityStatusEnum.SUSPENDED,
          reason: 'Brand audit suspension',
        },
        adminActorId.toString(),
      );

      // 2. Customer attempts to apply ALPHA10
      const cartItems = [{ sku: 'SKU-A1', quantity: 1 }];

      await expect(
        couponService.validateAndApplyCoupon('ALPHA10', userAId.toString(), cartItems),
      ).rejects.toThrow(BadRequestException);

      await expect(
        couponService.validateAndApplyCoupon('ALPHA10', userAId.toString(), cartItems),
      ).rejects.toThrow('Coupon is currently inactive');
    });

    it('should allow platform coupon redemption against real MongoDB even after a vendor is suspended', async () => {
      // Suspend Merchant A
      await sellingEntityService.updateStatus(
        merchantAId.toString(),
        {
          status: EntityStatusEnum.SUSPENDED,
          reason: 'Brand audit suspension',
        },
        adminActorId.toString(),
      );

      // Platform coupon must still be valid for any approved items
      const prodB = await productRepo.create({
        title: 'Product B1',
        slug: 'product-b1',
        categoryId: new Types.ObjectId(),
        sellingEntityId: merchantBId,
        approvalStatus: ProductApprovalStatusEnum.APPROVED,
        variants: [{ sku: 'SKU-B1', isActive: true, price: 150 }],
      } as any);
      await inventoryRepo.create({
        sku: 'SKU-B1',
        productId: prodB._id,
        stock: 50,
      } as any);

      const cartItems = [{ sku: 'SKU-B1', quantity: 1 }];
      const result = await couponService.validateAndApplyCoupon(
        'PLATFORM15',
        userBId.toString(),
        cartItems,
      );

      expect(result.coupon).toBeDefined();
      expect(result.scope).toBe(CouponScopeEnum.PLATFORM);
      expect(result.discountAmount).toBe(22.5); // 15% of 150
    });
  });
});
