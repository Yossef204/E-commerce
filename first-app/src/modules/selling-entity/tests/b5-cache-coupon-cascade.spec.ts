import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { Types } from 'mongoose';
import { getConnectionToken } from '@nestjs/mongoose';
import { SellingEntityService } from '../selling-entity.service';
import { MerchantEligibilityService } from '../merchant-eligibility.service';
import { SellingEntityRepo } from '../../../models/selling-entity/selling-entity.repository';
import { UserRepo } from '../../../models/user/user.repository';
import { ProductRepo } from '../../../models/product/product.repository';
import { EntityOrderRepo } from '../../../models/order/entity-order.repository';
import { EscrowRepo } from '../../../models/escrow/escrow.repository';
import { PayoutRepo } from '../../../models/payout/payout.repository';
import { BrandRepo } from '../../../models/brand/brand.repository';
import { PermissionRepo } from '../../../models/permission/permission.repository';
import { SellingEntityFactory } from '../factory/selling-entity.factory';
import { AuditLogRepo } from '../../../models/audit-log/audit-log.repository';
import { CouponRepo } from '../../../models/coupon/coupon.repository';
import { CouponService } from '../../coupon/coupon.service';
import { CouponUsageRepo } from '../../../models/coupon/coupon-usage.repository';
import { InventoryRepo } from '../../../models/inventory/inventory.repository';
import { CACHE_SERVICE } from '../../../shared/cache/interfaces/cache-service.interface';
import { EntityStatusEnum } from '../../../common/enums/entity-status.enum';
import { CouponScopeEnum } from '../../../common/enums/coupon-scope.enum';
import { DiscountTypeEnum } from '../../../common/enums/discount-type.enum';
import { ProductApprovalStatusEnum } from '../../../common/enums/product-approval-status.enum';

describe('Batch 3D-B5: Cache Invalidation & Brand Coupon Deactivation Cascade', () => {
  let sellingEntityService: SellingEntityService;
  let merchantEligibilityService: MerchantEligibilityService;
  let couponService: CouponService;

  // Stores for in-memory simulation
  let sellingEntityStore: Map<string, any>;
  let brandStore: Map<string, any>;
  let couponStore: Map<string, any>;
  let userStore: Map<string, any>;
  let couponUsageStore: any[];
  let deletedCacheKeys: string[];
  let cacheStore: Map<string, any>;
  let cacheFailMode = false;
  let transactionFailMode = false;

  const entityAId = new Types.ObjectId('650000000000000000000001');
  const entityBId = new Types.ObjectId('650000000000000000000002');
  const ownerAId = new Types.ObjectId('650000000000000000000011');
  const adminActorId = new Types.ObjectId('650000000000000000000099');
  const ownerBId = new Types.ObjectId('650000000000000000000012');

  const couponA1Id = new Types.ObjectId('650000000000000000000101');
  const couponA2Id = new Types.ObjectId('650000000000000000000102'); // already inactive
  const couponB1Id = new Types.ObjectId('650000000000000000000103');
  const platformCouponId = new Types.ObjectId('650000000000000000000104');

  const mockCacheService = {
    get: jest.fn().mockImplementation((key: string) => {
      if (cacheFailMode) throw new Error('Redis connection timeout');
      return Promise.resolve(cacheStore.get(key) || null);
    }),
    set: jest.fn().mockImplementation((key: string, val: any, ttl?: number) => {
      if (cacheFailMode) throw new Error('Redis connection timeout');
      cacheStore.set(key, val);
      return Promise.resolve();
    }),
    del: jest.fn().mockImplementation((key: string) => {
      if (cacheFailMode) throw new Error('Redis connection timeout');
      deletedCacheKeys.push(key);
      cacheStore.delete(key);
      return Promise.resolve();
    }),
  };

  const mockSellingEntityRepo = {
    getOne: jest.fn().mockImplementation((query: any) => {
      const id = query._id?.toString();
      const entity = sellingEntityStore.get(id);
      return Promise.resolve(entity ? { ...entity } : null);
    }),
    updateOne: jest.fn().mockImplementation((filter: any, update: any) => {
      if (transactionFailMode) throw new Error('Mongo write error during transaction');
      const id = filter._id?.toString();
      const entity = sellingEntityStore.get(id);
      if (!entity) return Promise.resolve(null);
      if (filter.status && entity.status !== filter.status) {
        return Promise.resolve(null); // optimistic locking
      }
      const updated = { ...entity, ...update };
      sellingEntityStore.set(id, updated);
      return Promise.resolve(updated);
    }),
    model: {
      find: jest.fn().mockImplementation((query: any) => ({
        distinct: jest.fn().mockImplementation((field: string) => ({
          exec: jest.fn().mockImplementation(() => {
            const matches: Types.ObjectId[] = [];
            for (const e of sellingEntityStore.values()) {
              if (
                query.status?.$in &&
                query.status.$in.includes(e.status)
              ) {
                matches.push(e._id);
              }
            }
            return Promise.resolve(matches);
          }),
        })),
        exec: jest.fn().mockResolvedValue([]),
      })),
      findById: jest.fn().mockImplementation((id: any) => ({
        exec: jest.fn().mockImplementation(() => {
          const entity = sellingEntityStore.get(id?.toString());
          return Promise.resolve(entity ? { ...entity } : null);
        }),
      })),
    },
  };

  const mockBrandRepo = {
    getOne: jest.fn().mockImplementation((query: any) => {
      for (const b of brandStore.values()) {
        if (query.sellingEntityId && b.sellingEntityId?.toString() === query.sellingEntityId.toString()) {
          return Promise.resolve({ ...b });
        }
      }
      return Promise.resolve(null);
    }),
    updateMany: jest.fn().mockImplementation((filter: any, update: any) => {
      let matchedCount = 0;
      for (const [id, b] of brandStore.entries()) {
        if (filter.sellingEntityId && b.sellingEntityId?.toString() === filter.sellingEntityId.toString()) {
          const updated = { ...b, ...update };
          brandStore.set(id, updated);
          matchedCount++;
        }
      }
      return Promise.resolve({ matchedCount, modifiedCount: matchedCount });
    }),
  };

  const mockCouponRepo = {
    getOne: jest.fn().mockImplementation((query: any) => {
      for (const c of couponStore.values()) {
        if (query.code && c.code === query.code) return Promise.resolve({ ...c });
        if (query._id && c._id.toString() === query._id.toString()) return Promise.resolve({ ...c });
      }
      return Promise.resolve(null);
    }),
    getAll: jest.fn().mockImplementation((query: any) => {
      const results: any[] = [];
      for (const c of couponStore.values()) {
        if (query.sellingEntityId && c.sellingEntityId?.toString() === query.sellingEntityId.toString()) {
          results.push({ ...c });
        }
      }
      return Promise.resolve(results);
    }),
    updateOne: jest.fn().mockImplementation((filter: any, update: any) => {
      for (const [id, c] of couponStore.entries()) {
        if (filter._id && c._id.toString() === filter._id.toString()) {
          const updated = { ...c, ...update };
          couponStore.set(id, updated);
          return Promise.resolve(updated);
        }
      }
      return Promise.resolve(null);
    }),
    updateMany: jest.fn().mockImplementation((filter: any, update: any, options?: any) => {
      let matchedCount = 0;
      for (const [id, c] of couponStore.entries()) {
        let match = true;
        if (filter.sellingEntityId && (!c.sellingEntityId || c.sellingEntityId.toString() !== filter.sellingEntityId.toString())) {
          match = false;
        }
        if (filter.scope && c.scope !== filter.scope) {
          match = false;
        }
        if (filter.isActive !== undefined && c.isActive !== filter.isActive) {
          match = false;
        }
        if (match) {
          const updated = { ...c, ...(update.$set || update) };
          couponStore.set(id, updated);
          matchedCount++;
        }
      }
      return Promise.resolve({ matchedCount, modifiedCount: matchedCount });
    }),
    model: {
      updateMany: jest.fn(),
    },
  };

  const mockUserRepo = {
    getOne: jest.fn().mockImplementation((query: any) => {
      const u = userStore.get(query._id?.toString());
      return Promise.resolve(u ? { ...u } : null);
    }),
    getAll: jest.fn().mockResolvedValue([]),
    updateOne: jest.fn().mockResolvedValue({}),
    updateMany: jest.fn().mockResolvedValue({ matchedCount: 1 }),
  };

  const mockCouponUsageRepo = {
    countUserUsages: jest.fn().mockResolvedValue(0),
    recordUsageAtomically: jest.fn().mockResolvedValue({}),
  };

  const mockInventoryRepo = {
    getOne: jest.fn().mockResolvedValue({
      _id: new Types.ObjectId(),
      sku: 'SKU-001',
      productId: new Types.ObjectId('650000000000000000000999'),
      stock: 10,
    }),
  };

  const mockProductRepo = {
    getOne: jest.fn().mockResolvedValue({
      _id: new Types.ObjectId('650000000000000000000999'),
      approvalStatus: ProductApprovalStatusEnum.APPROVED,
      variants: [{ sku: 'SKU-001', isActive: true, price: 100 }],
    }),
  };

  const mockConnection = {
    client: {
      topology: {
        description: {
          type: 'ReplicaSetWithPrimary',
          setName: 'rs0',
          servers: new Map([
            ['localhost:27017', { type: 'RSPrimary', setName: 'rs0' }],
          ]),
        },
      },
    },
    startSession: jest.fn().mockResolvedValue({
      startTransaction: jest.fn(),
      commitTransaction: jest.fn().mockResolvedValue(undefined),
      abortTransaction: jest.fn().mockResolvedValue(undefined),
      endSession: jest.fn().mockResolvedValue(undefined),
      inTransaction: jest.fn().mockReturnValue(true),
    }),
    models: {},
    model: jest.fn(),
  };

  beforeEach(async () => {
    cacheFailMode = false;
    transactionFailMode = false;
    deletedCacheKeys = [];
    cacheStore = new Map();
    sellingEntityStore = new Map();
    brandStore = new Map();
    couponStore = new Map();
    userStore = new Map();
    couponUsageStore = [];

    // Seed Selling Entities
    sellingEntityStore.set(entityAId.toString(), {
      _id: entityAId,
      legalName: 'Merchant Brand Alpha',
      tradeName: 'Alpha Brand',
      status: EntityStatusEnum.APPROVED,
      primaryOwnerId: ownerAId,
    });
    sellingEntityStore.set(entityBId.toString(), {
      _id: entityBId,
      legalName: 'Merchant Brand Beta',
      tradeName: 'Beta Brand',
      status: EntityStatusEnum.APPROVED,
      primaryOwnerId: ownerBId,
    });

    // Seed Brands
    brandStore.set('brandA', {
      _id: new Types.ObjectId(),
      name: 'Alpha Brand',
      sellingEntityId: entityAId,
      isActive: true,
    });
    brandStore.set('brandB', {
      _id: new Types.ObjectId(),
      name: 'Beta Brand',
      sellingEntityId: entityBId,
      isActive: true,
    });

    // Seed Coupons
    // A1: Active Vendor Coupon for Entity A
    couponStore.set(couponA1Id.toString(), {
      _id: couponA1Id,
      code: 'ALPHA10',
      scope: CouponScopeEnum.VENDOR,
      sellingEntityId: entityAId,
      discountType: DiscountTypeEnum.PERCENTAGE,
      discountValue: 10,
      minOrderValue: 0,
      startDate: new Date(Date.now() - 86400000),
      endDate: new Date(Date.now() + 86400000),
      usageLimit: 100,
      usedCount: 5,
      usagePerUser: 1,
      isActive: true,
    });
    // A2: Already-inactive Vendor Coupon for Entity A
    couponStore.set(couponA2Id.toString(), {
      _id: couponA2Id,
      code: 'ALPHAOLD',
      scope: CouponScopeEnum.VENDOR,
      sellingEntityId: entityAId,
      discountType: DiscountTypeEnum.FIXED_AMOUNT,
      discountValue: 15,
      minOrderValue: 0,
      startDate: new Date(Date.now() - 86400000),
      endDate: new Date(Date.now() + 86400000),
      usageLimit: 50,
      usedCount: 50,
      usagePerUser: 1,
      isActive: false, // already deactivated
    });
    // B1: Active Vendor Coupon for Entity B
    couponStore.set(couponB1Id.toString(), {
      _id: couponB1Id,
      code: 'BETA20',
      scope: CouponScopeEnum.VENDOR,
      sellingEntityId: entityBId,
      discountType: DiscountTypeEnum.PERCENTAGE,
      discountValue: 20,
      minOrderValue: 0,
      startDate: new Date(Date.now() - 86400000),
      endDate: new Date(Date.now() + 86400000),
      usageLimit: 100,
      usedCount: 0,
      usagePerUser: 1,
      isActive: true,
    });
    // Platform: Platform-wide Coupon
    couponStore.set(platformCouponId.toString(), {
      _id: platformCouponId,
      code: 'PLATFORM50',
      scope: CouponScopeEnum.PLATFORM,
      sellingEntityId: null,
      discountType: DiscountTypeEnum.PERCENTAGE,
      discountValue: 50,
      minOrderValue: 0,
      startDate: new Date(Date.now() - 86400000),
      endDate: new Date(Date.now() + 86400000),
      usageLimit: 1000,
      usedCount: 10,
      usagePerUser: 1,
      isActive: true,
    });

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SellingEntityService,
        MerchantEligibilityService,
        CouponService,
        SellingEntityFactory,
        { provide: SellingEntityRepo, useValue: mockSellingEntityRepo },
        { provide: BrandRepo, useValue: mockBrandRepo },
        { provide: CouponRepo, useValue: mockCouponRepo },
        { provide: UserRepo, useValue: mockUserRepo },
        { provide: ProductRepo, useValue: mockProductRepo },
        { provide: EntityOrderRepo, useValue: { getOne: jest.fn() } },
        { provide: EscrowRepo, useValue: { getOne: jest.fn() } },
        { provide: PayoutRepo, useValue: { getOne: jest.fn() } },
        { provide: PermissionRepo, useValue: { getOne: jest.fn() } },
        { provide: AuditLogRepo, useValue: { create: jest.fn().mockResolvedValue({}) } },
        { provide: CouponUsageRepo, useValue: mockCouponUsageRepo },
        { provide: InventoryRepo, useValue: mockInventoryRepo },
        { provide: CACHE_SERVICE, useValue: mockCacheService },
        { provide: getConnectionToken(), useValue: mockConnection },
      ],
    }).compile();

    sellingEntityService = module.get<SellingEntityService>(SellingEntityService);
    merchantEligibilityService = module.get<MerchantEligibilityService>(MerchantEligibilityService);
    couponService = module.get<CouponService>(CouponService);
  });

  describe('BUG-3DB-013: Merchant Eligibility Cache Invalidation', () => {
    it('should invalidate BOTH entity:status:${id} and cache:eligible_merchants when status changes from APPROVED to SUSPENDED', async () => {
      // Act
      const result = await sellingEntityService.updateStatus(
        entityAId.toString(),
        {
          status: EntityStatusEnum.SUSPENDED,
          reason: 'Suspension for operational audit compliance',
        },
        adminActorId.toString(),
      );

      // Assert
      expect(result.success).toBe(true);
      expect(sellingEntityStore.get(entityAId.toString()).status).toBe(EntityStatusEnum.SUSPENDED);

      // Verify both caches invalidated
      expect(deletedCacheKeys).toContain(`entity:status:${entityAId.toString()}`);
      expect(deletedCacheKeys).toContain(MerchantEligibilityService.CACHE_KEY);
    });

    it('should invalidate BOTH entity:status:${id} and cache:eligible_merchants when status changes from SUSPENDED to APPROVED', async () => {
      // Setup entity as SUSPENDED
      sellingEntityStore.get(entityAId.toString()).status = EntityStatusEnum.SUSPENDED;

      // Act
      const result = await sellingEntityService.updateStatus(
        entityAId.toString(),
        {
          status: EntityStatusEnum.APPROVED,
          reason: 'Entity satisfied audit requirements',
        },
        adminActorId.toString(),
      );

      // Assert
      expect(result.success).toBe(true);
      expect(sellingEntityStore.get(entityAId.toString()).status).toBe(EntityStatusEnum.APPROVED);
      expect(deletedCacheKeys).toContain(`entity:status:${entityAId.toString()}`);
      expect(deletedCacheKeys).toContain(MerchantEligibilityService.CACHE_KEY);
    });

    it('should NOT invalidate cache if the database transaction fails/aborts', async () => {
      transactionFailMode = true;

      await expect(
        sellingEntityService.updateStatus(
          entityAId.toString(),
          {
            status: EntityStatusEnum.SUSPENDED,
            reason: 'Suspension for operational audit',
          },
          adminActorId.toString(),
        ),
      ).rejects.toThrow('Mongo write error during transaction');

      // Verify ZERO cache invalidations occurred
      expect(deletedCacheKeys).toHaveLength(0);
      expect(deletedCacheKeys).not.toContain(`entity:status:${entityAId.toString()}`);
      expect(deletedCacheKeys).not.toContain(MerchantEligibilityService.CACHE_KEY);
    });

    it('should handle Redis invalidation failure resiliently post-commit without rolling back database status change', async () => {
      cacheFailMode = true; // Redis is down

      // Act: update should succeed despite Redis downtime
      const result = await sellingEntityService.updateStatus(
        entityAId.toString(),
        {
          status: EntityStatusEnum.SUSPENDED,
          reason: 'Suspension under offline Redis condition',
        },
        adminActorId.toString(),
      );

      // Assert: Database change committed successfully
      expect(result.success).toBe(true);
      expect(sellingEntityStore.get(entityAId.toString()).status).toBe(EntityStatusEnum.SUSPENDED);
    });

    it('should handle repeated identical status update as a true idempotent no-op without writing or invalidating', async () => {
      // Entity A is APPROVED
      deletedCacheKeys = [];

      // Act: update with same status APPROVED
      const result = await sellingEntityService.updateStatus(
        entityAId.toString(),
        {
          status: EntityStatusEnum.APPROVED,
        },
        adminActorId.toString(),
      );

      // Assert: noop returned, zero cache deletions
      expect(result.success).toBe(true);
      expect(result.noop).toBe(true);
      expect(deletedCacheKeys).toHaveLength(0);
    });

    it('should maintain database fallback and TTL semantics when fetching eligible entity IDs on cache miss', async () => {
      // Seed cache miss
      mockCacheService.get.mockResolvedValueOnce(null);

      const eligibleIds = await merchantEligibilityService.getEligibleEntityIds();

      // Assert
      expect(eligibleIds.map((id) => id.toString())).toContain(entityAId.toString());
      expect(eligibleIds.map((id) => id.toString())).toContain(entityBId.toString());
      expect(mockCacheService.set).toHaveBeenCalledWith(
        MerchantEligibilityService.CACHE_KEY,
        expect.any(Array),
        MerchantEligibilityService.CACHE_TTL_SECONDS,
      );
    });
  });

  describe('BUG-3DB-014: Brand Coupon Deactivation Cascade', () => {
    it('should soft-deactivate all active vendor coupons belonging to the suspended Brand', async () => {
      // Act: Suspend Entity A
      await sellingEntityService.updateStatus(
        entityAId.toString(),
        {
          status: EntityStatusEnum.SUSPENDED,
          reason: 'Violation of marketplace terms',
        },
        adminActorId.toString(),
      );

      // Assert: Coupon A1 (active vendor coupon for A) must be soft-deactivated (isActive: false)
      const couponA1 = couponStore.get(couponA1Id.toString());
      expect(couponA1.isActive).toBe(false);

      // Brand must also be deactivated
      expect(brandStore.get('brandA').isActive).toBe(false);
    });

    it('should NOT alter coupons belonging to other merchants/brands', async () => {
      // Act: Suspend Entity A
      await sellingEntityService.updateStatus(
        entityAId.toString(),
        {
          status: EntityStatusEnum.SUSPENDED,
          reason: 'Violation of marketplace terms',
        },
        adminActorId.toString(),
      );

      // Assert: Coupon B1 (Entity B) MUST remain isActive: true
      const couponB1 = couponStore.get(couponB1Id.toString());
      expect(couponB1.isActive).toBe(true);
      expect(brandStore.get('brandB').isActive).toBe(true);
    });

    it('should NOT alter platform-wide coupons when a brand is deactivated', async () => {
      // Act: Suspend Entity A
      await sellingEntityService.updateStatus(
        entityAId.toString(),
        {
          status: EntityStatusEnum.SUSPENDED,
          reason: 'Violation of marketplace terms',
        },
        adminActorId.toString(),
      );

      // Assert: Platform coupon must remain isActive: true
      const platformCoupon = couponStore.get(platformCouponId.toString());
      expect(platformCoupon.isActive).toBe(true);
      expect(platformCoupon.scope).toBe(CouponScopeEnum.PLATFORM);
    });

    it('should preserve already-deactivated coupons and historical usage counts without corruption', async () => {
      // Act: Suspend Entity A
      await sellingEntityService.updateStatus(
        entityAId.toString(),
        {
          status: EntityStatusEnum.SUSPENDED,
          reason: 'Violation of marketplace terms',
        },
        adminActorId.toString(),
      );

      // Assert: Coupon A2 was already inactive with usedCount = 50
      const couponA2 = couponStore.get(couponA2Id.toString());
      expect(couponA2.isActive).toBe(false);
      expect(couponA2.usedCount).toBe(50);
      expect(couponA2.usageLimit).toBe(50);

      // Coupon A1 usedCount preserved
      const couponA1 = couponStore.get(couponA1Id.toString());
      expect(couponA1.usedCount).toBe(5);
    });

    it('should be completely idempotent when brand deactivation is repeated', async () => {
      // Act 1: Suspend Entity A
      await sellingEntityService.updateStatus(
        entityAId.toString(),
        {
          status: EntityStatusEnum.SUSPENDED,
          reason: 'Violation of marketplace terms',
        },
        adminActorId.toString(),
      );

      // Act 2: Repeat suspension with DEACTIVATED alias
      const repeatResult = await sellingEntityService.updateStatus(
        entityAId.toString(),
        {
          status: 'DEACTIVATED' as any,
        },
        adminActorId.toString(),
      );

      // Assert: Repeated call is an idempotent no-op
      expect(repeatResult.noop).toBe(true);
      expect(couponStore.get(couponA1Id.toString()).isActive).toBe(false);
      expect(couponStore.get(couponB1Id.toString()).isActive).toBe(true);
    });

    it('should reject checkout redemption when a customer attempts to use a deactivated brand coupon', async () => {
      // Suspend Entity A to trigger coupon cascade
      await sellingEntityService.updateStatus(
        entityAId.toString(),
        {
          status: EntityStatusEnum.SUSPENDED,
          reason: 'Violation of marketplace terms',
        },
        adminActorId.toString(),
      );

      // Customer attempts to redeem ALPHA10
      const cartItems = [
        {
          sku: 'SKU-001',
          quantity: 1,
        },
      ];

      // Act & Assert: validateAndApplyCoupon must reject immediately
      await expect(
        couponService.validateAndApplyCoupon('ALPHA10', ownerAId.toString(), cartItems),
      ).rejects.toThrow(BadRequestException);

      await expect(
        couponService.validateAndApplyCoupon('ALPHA10', ownerAId.toString(), cartItems),
      ).rejects.toThrow('Coupon is currently inactive');
    });

    it('should soft-deactivate vendor coupons when entity status transitions to REJECTED', async () => {
      // Setup: Entity A is SUSPENDED
      sellingEntityStore.get(entityAId.toString()).status = EntityStatusEnum.SUSPENDED;
      couponStore.get(couponA1Id.toString()).isActive = true;

      // Act: Transition SUSPENDED -> REJECTED
      await sellingEntityService.updateStatus(
        entityAId.toString(),
        {
          status: EntityStatusEnum.REJECTED,
          reason: 'Permanent fraud rejection after investigation',
        },
        adminActorId.toString(),
      );

      // Assert: Coupon A1 soft-deactivated
      expect(couponStore.get(couponA1Id.toString()).isActive).toBe(false);
      expect(sellingEntityStore.get(entityAId.toString()).status).toBe(EntityStatusEnum.REJECTED);
    });

    it('should participate in the database transaction and roll back coupon deactivation if transaction aborts', async () => {
      transactionFailMode = true;

      await expect(
        sellingEntityService.updateStatus(
          entityAId.toString(),
          {
            status: EntityStatusEnum.SUSPENDED,
            reason: 'Testing transaction rollback',
          },
          adminActorId.toString(),
        ),
      ).rejects.toThrow('Mongo write error during transaction');

      // Assert: Coupon A1 must remain active because transaction aborted
      expect(couponStore.get(couponA1Id.toString()).isActive).toBe(true);
      expect(sellingEntityStore.get(entityAId.toString()).status).toBe(EntityStatusEnum.APPROVED);
    });
  });
});
