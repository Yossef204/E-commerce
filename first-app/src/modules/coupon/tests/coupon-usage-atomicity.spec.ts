import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { Test, TestingModule } from '@nestjs/testing';
import { MongooseModule, getConnectionToken } from '@nestjs/mongoose';
import { Connection, Types } from 'mongoose';
import { BadRequestException } from '@nestjs/common';
import { Coupon, CouponSchema } from '../../../models/coupon/coupon.schema';
import { CouponUsage, CouponUsageSchema } from '../../../models/coupon/coupon-usage.schema';
import { CouponRepo } from '../../../models/coupon/coupon.repository';
import { CouponUsageRepo } from '../../../models/coupon/coupon-usage.repository';
import { CouponService } from '../coupon.service';
import { CouponScopeEnum } from '../../../common/enums/coupon-scope.enum';
import { DiscountTypeEnum } from '../../../common/enums/discount-type.enum';
import { runSafeTransaction } from '../../../common/utils/transaction.util';
import { SellingEntity, SellingEntitySchema } from '../../../models/selling-entity/selling-entity.schema';
import { SellingEntityRepo } from '../../../models/selling-entity/selling-entity.repository';
import { MerchantEligibilityService } from '../../selling-entity/merchant-eligibility.service';
import { InventoryRepo } from '../../../models/inventory/inventory.repository';
import { ProductRepo } from '../../../models/product/product.repository';

describe('Part A — Coupon Usage Atomicity & Concurrency (Real Replica Set Integration)', () => {
  let replset: MongoMemoryReplSet;
  let connection: Connection;
  let couponRepo: CouponRepo;
  let couponUsageRepo: CouponUsageRepo;
  let couponService: CouponService;
  let sellingEntityRepo: SellingEntityRepo;
  let merchantEligibilityService: MerchantEligibilityService;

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
        ]),
      ],
      providers: [
        CouponRepo,
        CouponUsageRepo,
        CouponService,
        SellingEntityRepo,
        MerchantEligibilityService,
        { provide: InventoryRepo, useValue: {} },
        { provide: ProductRepo, useValue: {} },
      ],
    }).compile();

    connection = moduleRef.get<Connection>(getConnectionToken());
    couponRepo = moduleRef.get<CouponRepo>(CouponRepo);
    couponUsageRepo = moduleRef.get<CouponUsageRepo>(CouponUsageRepo);
    couponService = moduleRef.get<CouponService>(CouponService);
    sellingEntityRepo = moduleRef.get<SellingEntityRepo>(SellingEntityRepo);
    merchantEligibilityService = moduleRef.get<MerchantEligibilityService>(MerchantEligibilityService);
  }, 30000);

  afterAll(async () => {
    if (connection) {
      await connection.close();
    }
    if (replset) {
      await replset.stop();
    }
  });

  beforeEach(async () => {
    await couponRepo.model.deleteMany({});
    await couponUsageRepo.model.deleteMany({});
    await sellingEntityRepo.model.deleteMany({});
  });

  it('A1: Atomicity — Coupon usage increment and CouponUsage persist atomically within transaction', async () => {
    const coupon = await couponRepo.create({
      code: 'ATOMIC10',
      scope: CouponScopeEnum.PLATFORM,
      discountType: DiscountTypeEnum.FIXED_AMOUNT,
      discountValue: 10,
      minOrderValue: 50,
      startDate: new Date(Date.now() - 3600000),
      endDate: new Date(Date.now() + 3600000),
      usageLimit: 100,
      usedCount: 0,
      usagePerUser: 1,
      isActive: true,
    });

    const userId = new Types.ObjectId();
    const orderId = new Types.ObjectId();

    await runSafeTransaction(connection, async (session) => {
      const options = { session };
      await couponService.recordCouponUsage(coupon._id, userId, orderId, 10, options);
    });

    // Verify both writes committed
    const updatedCoupon = await couponRepo.getOne({ _id: coupon._id });
    expect(updatedCoupon?.usedCount).toBe(1);

    const usages = await couponUsageRepo.getAll({ couponId: coupon._id });
    expect(usages.length).toBe(1);
    expect(usages[0].orderId.toString()).toBe(orderId.toString());
    expect(usages[0].discountAmount).toBe(10);
  });

  it('A2: Rollback — When transaction aborts after coupon write, no coupon usage persists', async () => {
    const coupon = await couponRepo.create({
      code: 'ABORT10',
      scope: CouponScopeEnum.PLATFORM,
      discountType: DiscountTypeEnum.FIXED_AMOUNT,
      discountValue: 10,
      minOrderValue: 50,
      startDate: new Date(Date.now() - 3600000),
      endDate: new Date(Date.now() + 3600000),
      usageLimit: 100,
      usedCount: 0,
      usagePerUser: 1,
      isActive: true,
    });

    const userId = new Types.ObjectId();
    const orderId = new Types.ObjectId();

    await expect(
      runSafeTransaction(connection, async (session) => {
        const options = { session };
        await couponService.recordCouponUsage(coupon._id, userId, orderId, 10, options);
        // Simulate downstream transaction failure (e.g. stock conflict or payment error)
        throw new Error('Simulated downstream transaction abort');
      }),
    ).rejects.toThrow('Simulated downstream transaction abort');

    // Verify complete rollback: zero usages and zero increment
    const updatedCoupon = await couponRepo.getOne({ _id: coupon._id });
    expect(updatedCoupon?.usedCount).toBe(0);

    const usages = await couponUsageRepo.getAll({ couponId: coupon._id });
    expect(usages.length).toBe(0);
  });

  it('A3: Rollback on Limit Reached — Entire transaction rolls back when global usage limit reached', async () => {
    const coupon = await couponRepo.create({
      code: 'MAXLIMIT1',
      scope: CouponScopeEnum.PLATFORM,
      discountType: DiscountTypeEnum.FIXED_AMOUNT,
      discountValue: 10,
      minOrderValue: 50,
      startDate: new Date(Date.now() - 3600000),
      endDate: new Date(Date.now() + 3600000),
      usageLimit: 1, // Max limit = 1
      usedCount: 1, // Already consumed
      usagePerUser: 5,
      isActive: true,
    });

    const userId = new Types.ObjectId();
    const orderId = new Types.ObjectId();

    await expect(
      runSafeTransaction(connection, async (session) => {
        const options = { session };
        await couponService.recordCouponUsage(coupon._id, userId, orderId, 10, options);
      }),
    ).rejects.toThrow(BadRequestException);

    // Verify usedCount was not incremented
    const updatedCoupon = await couponRepo.getOne({ _id: coupon._id });
    expect(updatedCoupon?.usedCount).toBe(1);

    const usages = await couponUsageRepo.getAll({ couponId: coupon._id });
    expect(usages.length).toBe(0);
  });

  it('A4: Rollback on Per-User Limit — Transaction rolls back when per-user limit exceeded', async () => {
    const coupon = await couponRepo.create({
      code: 'USERLIMIT1',
      scope: CouponScopeEnum.PLATFORM,
      discountType: DiscountTypeEnum.FIXED_AMOUNT,
      discountValue: 10,
      minOrderValue: 50,
      startDate: new Date(Date.now() - 3600000),
      endDate: new Date(Date.now() + 3600000),
      usageLimit: 100,
      usedCount: 1,
      usagePerUser: 1, // 1 per user
      isActive: true,
    });

    const userId = new Types.ObjectId();
    // Pre-insert 1 usage for this user
    await couponUsageRepo.create({
      couponId: coupon._id,
      userId,
      orderId: new Types.ObjectId(),
      discountAmount: 10,
    });

    const newOrderId = new Types.ObjectId();

    await expect(
      runSafeTransaction(connection, async (session) => {
        const options = { session };
        await couponService.recordCouponUsage(coupon._id, userId, newOrderId, 10, options);
      }),
    ).rejects.toThrow('لقد استنفدت الحد المسموح لك لاستخدام هذا الكوبون');

    // Verify usedCount was not incremented (rolled back)
    const updatedCoupon = await couponRepo.getOne({ _id: coupon._id });
    expect(updatedCoupon?.usedCount).toBe(1);

    const usages = await couponUsageRepo.getAll({ couponId: coupon._id });
    expect(usages.length).toBe(1); // Only the pre-inserted one
  });

  it('A5: Concurrency on Global Limit — Two concurrent checkouts compete for final global usage; exactly one succeeds', async () => {
    const coupon = await couponRepo.create({
      code: 'RACEGLOBAL',
      scope: CouponScopeEnum.PLATFORM,
      discountType: DiscountTypeEnum.FIXED_AMOUNT,
      discountValue: 10,
      minOrderValue: 50,
      startDate: new Date(Date.now() - 3600000),
      endDate: new Date(Date.now() + 3600000),
      usageLimit: 1, // Only 1 spot available!
      usedCount: 0,
      usagePerUser: 5,
      isActive: true,
    });

    const user1 = new Types.ObjectId();
    const user2 = new Types.ObjectId();

    // Two parallel transactions trying to redeem the final spot
    const p1 = runSafeTransaction(connection, async (session) => {
      await couponService.recordCouponUsage(coupon._id, user1, new Types.ObjectId(), 10, { session });
    });

    const p2 = runSafeTransaction(connection, async (session) => {
      await couponService.recordCouponUsage(coupon._id, user2, new Types.ObjectId(), 10, { session });
    });

    const results = await Promise.allSettled([p1, p2]);

    const successes = results.filter((r) => r.status === 'fulfilled');
    const failures = results.filter((r) => r.status === 'rejected');

    expect(successes.length).toBe(1);
    expect(failures.length).toBe(1);

    // Global usedCount MUST be exactly 1, NEVER 2!
    const updatedCoupon = await couponRepo.getOne({ _id: coupon._id });
    expect(updatedCoupon?.usedCount).toBe(1);

    // Exactly 1 usage record exists
    const usages = await couponUsageRepo.getAll({ couponId: coupon._id });
    expect(usages.length).toBe(1);
  });

  it('A6: Concurrency on Per-User Limit — Same user concurrent checkouts; exactly one succeeds', async () => {
    const coupon = await couponRepo.create({
      code: 'RACEUSER',
      scope: CouponScopeEnum.PLATFORM,
      discountType: DiscountTypeEnum.FIXED_AMOUNT,
      discountValue: 10,
      minOrderValue: 50,
      startDate: new Date(Date.now() - 3600000),
      endDate: new Date(Date.now() + 3600000),
      usageLimit: 100,
      usedCount: 0,
      usagePerUser: 1, // Only 1 per user!
      isActive: true,
    });

    const sameUser = new Types.ObjectId();

    const p1 = runSafeTransaction(connection, async (session) => {
      await couponService.recordCouponUsage(coupon._id, sameUser, new Types.ObjectId(), 10, { session });
    });

    const p2 = runSafeTransaction(connection, async (session) => {
      await couponService.recordCouponUsage(coupon._id, sameUser, new Types.ObjectId(), 10, { session });
    });

    const results = await Promise.allSettled([p1, p2]);

    const successes = results.filter((r) => r.status === 'fulfilled');
    const failures = results.filter((r) => r.status === 'rejected');

    expect(successes.length).toBe(1);
    expect(failures.length).toBe(1);

    // Exactly 1 usage recorded for this user
    const usages = await couponUsageRepo.getAll({ couponId: coupon._id, userId: sameUser });
    expect(usages.length).toBe(1);
  });
});
