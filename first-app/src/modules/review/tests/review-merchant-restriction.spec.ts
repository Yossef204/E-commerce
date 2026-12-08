import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';
import { ReviewService } from '../review.service';
import { EntityOrderStatusEnum } from '../../../common/enums/entity-order-status.enum';

describe('Review Merchant Restriction (BUG-3DB-012)', () => {
  let reviewService: ReviewService;
  let reviewRepo: any;
  let productRepo: any;
  let mainOrderRepo: any;
  let entityOrderRepo: any;
  let sellingEntityRepo: any;

  beforeEach(() => {
    reviewRepo = {
      getOne: jest.fn(),
      create: jest.fn().mockImplementation((doc) => Promise.resolve({ _id: new Types.ObjectId(), ...doc })),
      getAll: jest.fn(),
      model: {
        aggregate: jest.fn().mockResolvedValue([
          {
            _id: null,
            avgRating: 4.5,
            totalReviews: 2,
            fiveStar: 1,
            fourStar: 1,
            threeStar: 0,
            twoStar: 0,
            oneStar: 0,
          },
        ]),
      },
    };
    productRepo = {
      getOne: jest.fn(),
      updateOne: jest.fn().mockResolvedValue({}),
      model: {
        updateOne: jest.fn().mockResolvedValue({}),
      },
    };
    mainOrderRepo = {
      getAll: jest.fn(),
    };
    entityOrderRepo = {
      getAll: jest.fn(),
    };
    sellingEntityRepo = {
      getOne: jest.fn(),
    };

    reviewService = new ReviewService(
      reviewRepo,
      productRepo,
      mainOrderRepo,
      entityOrderRepo,
      sellingEntityRepo,
    );
  });

  const setupProductAndDeliveredOrder = (
    merchantStatus = 'APPROVED',
    sellerId = new Types.ObjectId(),
    customerId = new Types.ObjectId(),
  ) => {
    const productId = new Types.ObjectId();
    const mainOrderId = new Types.ObjectId();

    productRepo.getOne.mockResolvedValue({
      _id: productId,
      title: 'Test Product',
      sellingEntityId: sellerId,
    });

    sellingEntityRepo.getOne.mockResolvedValue({
      _id: sellerId,
      status: merchantStatus,
    });

    // Mock customer has DELIVERED order with this product
    mainOrderRepo.getAll.mockResolvedValue([
      { _id: mainOrderId, customerId, status: 'DELIVERED' },
    ]);

    entityOrderRepo.getAll.mockResolvedValue([
      {
        _id: new Types.ObjectId(),
        mainOrderId,
        status: EntityOrderStatusEnum.DELIVERED,
        items: [{ productId, quantity: 1, title: 'Test Product' }],
      },
    ]);

    // No existing review
    reviewRepo.getOne.mockResolvedValue(null);

    return { productId, sellerId, mainOrderId };
  };

  it('1. APPROVED merchant: Successfully creates review for verified delivered purchase', async () => {
    const customerId = new Types.ObjectId();
    const { productId } = setupProductAndDeliveredOrder('APPROVED', undefined, customerId);

    const result = await reviewService.createReview(customerId.toString(), {
      productId: productId.toString(),
      rating: 5,
      comment: 'Excellent product!',
    });

    expect(result).toBeDefined();
    expect(result.success).toBe(true);
    expect(reviewRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        productId,
        customerId,
        rating: 5,
        comment: 'Excellent product!',
        isVerifiedPurchase: true,
      }),
    );
  });

  it('2. Legacy ACTIVE merchant: Successfully creates review for verified delivered purchase', async () => {
    const customerId = new Types.ObjectId();
    const { productId } = setupProductAndDeliveredOrder('ACTIVE', undefined, customerId);

    const result = await reviewService.createReview(customerId.toString(), {
      productId: productId.toString(),
      rating: 4,
      comment: 'Very good product',
    });

    expect(result).toBeDefined();
    expect(result.success).toBe(true);
  });

  it('3. SUSPENDED merchant: ALLOWED to submit review for past verified delivered purchase', async () => {
    const customerId = new Types.ObjectId();
    const { productId } = setupProductAndDeliveredOrder('SUSPENDED', undefined, customerId);

    const result = await reviewService.createReview(customerId.toString(), {
      productId: productId.toString(),
      rating: 3,
      comment: 'Item arrived before store suspended, quality was okay',
    });

    expect(result).toBeDefined();
    expect(result.success).toBe(true);
    expect(reviewRepo.create).toHaveBeenCalled();
  });

  it('4. REJECTED merchant: Strictly REJECTS new review creation with 403 Forbidden', async () => {
    const customerId = new Types.ObjectId();
    const { productId } = setupProductAndDeliveredOrder('REJECTED', undefined, customerId);

    await expect(
      reviewService.createReview(customerId.toString(), {
        productId: productId.toString(),
        rating: 1,
        comment: 'Fraudulent store!',
      }),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      reviewService.createReview(customerId.toString(), {
        productId: productId.toString(),
        rating: 1,
        comment: 'Fraudulent store!',
      }),
    ).rejects.toThrow('لا يمكن إضافة تقييمات لمنتجات متجر تم حظره أو رفضه من قبل الإدارة');

    // Rating recalculation must NOT be triggered
    expect(reviewRepo.create).not.toHaveBeenCalled();
    expect(productRepo.updateOne).not.toHaveBeenCalled();
  });

  it('5. Missing merchant in DB: Rejects review creation with NotFoundException', async () => {
    const customerId = new Types.ObjectId();
    const { productId } = setupProductAndDeliveredOrder('APPROVED', undefined, customerId);
    sellingEntityRepo.getOne.mockResolvedValue(null); // merchant missing

    await expect(
      reviewService.createReview(customerId.toString(), {
        productId: productId.toString(),
        rating: 5,
        comment: 'Great',
      }),
    ).rejects.toThrow(NotFoundException);
  });

  it('6. Missing product in DB: Rejects review creation with NotFoundException', async () => {
    const customerId = new Types.ObjectId();
    productRepo.getOne.mockResolvedValue(null);

    await expect(
      reviewService.createReview(customerId.toString(), {
        productId: new Types.ObjectId().toString(),
        rating: 5,
        comment: 'Great',
      }),
    ).rejects.toThrow(NotFoundException);
  });

  it('7. Unverified purchase (no delivered order): Rejects with ForbiddenException', async () => {
    const customerId = new Types.ObjectId();
    const { productId } = setupProductAndDeliveredOrder('APPROVED', undefined, customerId);
    // Overwrite: customer has no delivered orders
    mainOrderRepo.getAll.mockResolvedValue([]);
    entityOrderRepo.getAll.mockResolvedValue([]);

    await expect(
      reviewService.createReview(customerId.toString(), {
        productId: productId.toString(),
        rating: 5,
        comment: 'Did not buy',
      }),
    ).rejects.toThrow(ForbiddenException);

    expect(reviewRepo.create).not.toHaveBeenCalled();
  });

  it('8. Duplicate review: Rejects with ConflictException if already reviewed', async () => {
    const customerId = new Types.ObjectId();
    const { productId } = setupProductAndDeliveredOrder('APPROVED', undefined, customerId);
    // Overwrite: existing review found
    reviewRepo.getOne.mockResolvedValue({
      _id: new Types.ObjectId(),
      customerId,
      productId,
      rating: 5,
    });

    await expect(
      reviewService.createReview(customerId.toString(), {
        productId: productId.toString(),
        rating: 5,
        comment: 'Second review',
      }),
    ).rejects.toThrow(ConflictException);

    expect(reviewRepo.create).not.toHaveBeenCalled();
  });
});
