import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';
import { CouponService } from '../coupon.service';
import { CouponScopeEnum } from '../../../common/enums/coupon-scope.enum';
import { DiscountTypeEnum } from '../../../common/enums/discount-type.enum';

describe('Coupon Merchant Eligibility Restriction (BUG-3DB-010)', () => {
  let couponService: CouponService;
  let couponRepo: any;
  let couponUsageRepo: any;
  let inventoryRepo: any;
  let productRepo: any;
  let merchantEligibilityService: any;

  beforeEach(() => {
    couponRepo = {
      getOne: jest.fn(),
      create: jest.fn(),
      getAll: jest.fn(),
      updateOne: jest.fn(),
    };
    couponUsageRepo = {
      count: jest.fn().mockResolvedValue(0),
      create: jest.fn(),
    };
    inventoryRepo = {
      getOne: jest.fn(),
    };
    productRepo = {
      getOne: jest.fn(),
    };
    merchantEligibilityService = {
      isEligible: jest.fn((status) => status === 'APPROVED' || status === 'ACTIVE'),
      assertEntityEligible: jest.fn(),
    };

    couponService = new CouponService(
      couponRepo,
      couponUsageRepo,
      inventoryRepo,
      productRepo,
      merchantEligibilityService,
    );
  });

  const setupVendorCoupon = (
    sellerId: Types.ObjectId,
    couponCode = 'VENDOR20',
    discountValue = 20,
    isActive = true,
  ) => {
    const coupon = {
      _id: new Types.ObjectId(),
      code: couponCode,
      scope: CouponScopeEnum.VENDOR,
      sellingEntityId: sellerId,
      discountType: DiscountTypeEnum.PERCENTAGE,
      discountValue,
      isActive,
      startDate: new Date(Date.now() - 10000),
      endDate: new Date(Date.now() + 1000000),
      maxUses: 100,
      usedCount: 0,
      minOrderValue: 50,
      maxDiscountAmount: 100,
    };

    couponRepo.getOne.mockResolvedValue(coupon);
    return coupon;
  };

  const setupCartItem = (sellerId: Types.ObjectId, sku = 'SKU-ITEM-01', price = 100, qty = 2) => {
    const productId = new Types.ObjectId();
    productRepo.getOne.mockResolvedValue({
      _id: productId,
      sellingEntityId: sellerId,
      approvalStatus: 'APPROVED',
      variants: [{ sku, price, isActive: true }],
    });
    inventoryRepo.getOne.mockResolvedValue({
      sku,
      availableStock: 10,
    });
    return [{ productId: productId.toString(), sku, quantity: qty }];
  };

  it('1. APPROVED issuer: Successfully validates and applies vendor coupon', async () => {
    const sellerId = new Types.ObjectId();
    setupVendorCoupon(sellerId);
    const cartItems = setupCartItem(sellerId, 'SKU-01', 100, 2); // 200 total

    merchantEligibilityService.assertEntityEligible.mockResolvedValue({
      _id: sellerId,
      status: 'APPROVED',
    });

    const result = await couponService.validateAndApplyCoupon('VENDOR20', 'USER123', cartItems);

    expect(result).toBeDefined();
    expect(result.discountAmount).toBe(40); // 20% of 200
    expect(result.newTotalAmount).toBe(160);
    expect(merchantEligibilityService.assertEntityEligible).toHaveBeenCalledWith(sellerId);
  });

  it('2. Legacy ACTIVE issuer: Successfully validates and applies vendor coupon', async () => {
    const sellerId = new Types.ObjectId();
    setupVendorCoupon(sellerId);
    const cartItems = setupCartItem(sellerId, 'SKU-01', 100, 1);

    merchantEligibilityService.assertEntityEligible.mockResolvedValue({
      _id: sellerId,
      status: 'ACTIVE',
    });

    const result = await couponService.validateAndApplyCoupon('VENDOR20', 'USER123', cartItems);

    expect(result).toBeDefined();
    expect(result.discountAmount).toBe(20);
    expect(merchantEligibilityService.assertEntityEligible).toHaveBeenCalledWith(sellerId);
  });

  it('3. SUSPENDED issuer: Rejects vendor coupon redemption with 400', async () => {
    const sellerId = new Types.ObjectId();
    setupVendorCoupon(sellerId);
    const cartItems = setupCartItem(sellerId);

    merchantEligibilityService.assertEntityEligible.mockRejectedValue(
      new BadRequestException('متجر البائع معلق حالياً من قبل الإدارة وغير متاح للشراء'),
    );

    await expect(
      couponService.validateAndApplyCoupon('VENDOR20', 'USER123', cartItems),
    ).rejects.toThrow('متجر البائع معلق حالياً من قبل الإدارة وغير متاح للشراء');
  });

  it('4. REJECTED issuer: Rejects vendor coupon redemption with 400', async () => {
    const sellerId = new Types.ObjectId();
    setupVendorCoupon(sellerId);
    const cartItems = setupCartItem(sellerId);

    merchantEligibilityService.assertEntityEligible.mockRejectedValue(
      new BadRequestException('متجر البائع غير معتمد أو محظور من قبل الإدارة'),
    );

    await expect(
      couponService.validateAndApplyCoupon('VENDOR20', 'USER123', cartItems),
    ).rejects.toThrow('متجر البائع غير معتمد أو محظور من قبل الإدارة');
  });

  it('5. DEACTIVATED issuer: Rejects vendor coupon redemption with 400', async () => {
    const sellerId = new Types.ObjectId();
    setupVendorCoupon(sellerId);
    const cartItems = setupCartItem(sellerId);

    merchantEligibilityService.assertEntityEligible.mockRejectedValue(
      new BadRequestException('متجر البائع معلق حالياً من قبل الإدارة وغير متاح للشراء'),
    );

    await expect(
      couponService.validateAndApplyCoupon('VENDOR20', 'USER123', cartItems),
    ).rejects.toThrow('متجر البائع معلق حالياً من قبل الإدارة وغير متاح للشراء');
  });

  it('6. Missing issuer document in DB: Rejects vendor coupon with NotFoundException', async () => {
    const sellerId = new Types.ObjectId();
    setupVendorCoupon(sellerId);
    const cartItems = setupCartItem(sellerId);

    merchantEligibilityService.assertEntityEligible.mockRejectedValue(
      new NotFoundException('متجر البائع المطلوب غير موجود'),
    );

    await expect(
      couponService.validateAndApplyCoupon('VENDOR20', 'USER123', cartItems),
    ).rejects.toThrow(NotFoundException);
  });

  it('7. Malformed/missing sellingEntityId on vendor coupon: Rejects with BadRequestException', async () => {
    const coupon = setupVendorCoupon(null as any);
    coupon.sellingEntityId = null as any;
    const cartItems = setupCartItem(new Types.ObjectId());

    await expect(
      couponService.validateAndApplyCoupon('VENDOR20', 'USER123', cartItems),
    ).rejects.toThrow(/Vendor coupon lacks sellingEntityId/);
  });

  it('8. PLATFORM coupon: Retains normal platform behavior and does NOT call merchant eligibility', async () => {
    const sellerId = new Types.ObjectId();
    const platformCoupon = {
      _id: new Types.ObjectId(),
      code: 'PLATFORM10',
      scope: CouponScopeEnum.PLATFORM,
      sellingEntityId: null,
      discountType: DiscountTypeEnum.FIXED_AMOUNT,
      discountValue: 15,
      isActive: true,
      startDate: new Date(Date.now() - 10000),
      endDate: new Date(Date.now() + 1000000),
      maxUses: 100,
      usedCount: 0,
      minOrderValue: 20,
    };
    couponRepo.getOne.mockResolvedValue(platformCoupon);
    const cartItems = setupCartItem(sellerId, 'SKU-01', 50, 1);

    const result = await couponService.validateAndApplyCoupon('PLATFORM10', 'USER123', cartItems);

    expect(result).toBeDefined();
    expect(result.discountAmount).toBe(15);
    expect(merchantEligibilityService.assertEntityEligible).not.toHaveBeenCalled();
  });

  it('9. Expired coupon: Rejects with BadRequestException', async () => {
    const sellerId = new Types.ObjectId();
    const coupon = setupVendorCoupon(sellerId);
    coupon.endDate = new Date(Date.now() - 100000); // in past
    const cartItems = setupCartItem(sellerId);

    await expect(
      couponService.validateAndApplyCoupon('VENDOR20', 'USER123', cartItems),
    ).rejects.toThrow(/Coupon has expired/);
  });

  it('10. Inactive coupon: Rejects with BadRequestException', async () => {
    const sellerId = new Types.ObjectId();
    const coupon = setupVendorCoupon(sellerId, 'VENDOR20', 20, false); // isActive: false
    const cartItems = setupCartItem(sellerId);

    await expect(
      couponService.validateAndApplyCoupon('VENDOR20', 'USER123', cartItems),
    ).rejects.toThrow(/inactive/i);
  });

  it('11. Vendor coupon applied to cart with other vendor items: Rejects if no items match issuing vendor', async () => {
    const issuingSeller = new Types.ObjectId();
    const otherSeller = new Types.ObjectId();
    setupVendorCoupon(issuingSeller);
    const cartItems = setupCartItem(otherSeller); // Cart contains only other vendor items

    merchantEligibilityService.assertEntityEligible.mockResolvedValue({
      _id: issuingSeller,
      status: 'APPROVED',
    });

    await expect(
      couponService.validateAndApplyCoupon('VENDOR20', 'USER123', cartItems),
    ).rejects.toThrow(/valid only for products from the issuing vendor/);
  });

  it('12. createVendorCoupon: Blocks vendor coupon creation if merchant is SUSPENDED', async () => {
    const sellerId = new Types.ObjectId();
    merchantEligibilityService.assertEntityEligible.mockRejectedValue(
      new BadRequestException('متجر البائع معلق حالياً من قبل الإدارة وغير متاح للشراء'),
    );

    await expect(
      couponService.createVendorCoupon(sellerId.toString(), {
        code: 'NEWCOUPON',
        discountType: DiscountTypeEnum.PERCENTAGE,
        discountValue: 10,
        startDate: new Date(),
        endDate: new Date(Date.now() + 1000000),
      } as any),
    ).rejects.toThrow('متجر البائع معلق حالياً من قبل الإدارة وغير متاح للشراء');
  });
});
