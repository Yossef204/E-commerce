import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';
import { CartService } from '../cart.service';
import { CartRepo } from '../../../models/cart/cart.repository';
import { ProductRepo } from '../../../models/product/product.repository';
import { SellingEntityRepo } from '../../../models/selling-entity/selling-entity.repository';
import { MerchantEligibilityService } from '../../selling-entity/merchant-eligibility.service';
import { ProductApprovalStatusEnum } from '../../../common/enums/product-approval-status.enum';
import { EntityStatusEnum } from '../../../common/enums/entity-status.enum';

describe('Group 3D-B2 — Cart Merchant & Product Validation', () => {
  let service: CartService;
  let mockCartRepo: any;
  let mockProductRepo: any;
  let mockSellingEntityRepo: any;
  let mockMerchantEligibilityService: any;

  const customerId = new Types.ObjectId('650000000000000000000100');
  const eligibleEntityId = new Types.ObjectId('650000000000000000000001');
  const activeEntityId = new Types.ObjectId('650000000000000000000002');
  const pendingEntityId = new Types.ObjectId('650000000000000000000003');
  const suspendedEntityId = new Types.ObjectId('650000000000000000000004');
  const rejectedEntityId = new Types.ObjectId('650000000000000000000005');
  const deactivatedEntityId = new Types.ObjectId('650000000000000000000006');
  const corruptEntityId = new Types.ObjectId('650000000000000000000007');

  const validProductId = new Types.ObjectId('650000000000000000000011');
  const validSku = 'SKU-VAL-1';

  const mockApprovedProduct = {
    _id: validProductId,
    title: 'Approved Product',
    approvalStatus: ProductApprovalStatusEnum.APPROVED,
    isActive: true,
    sellingEntityId: eligibleEntityId,
    variants: [
      { sku: validSku, price: 100, isActive: true },
      { sku: 'SKU-INACTIVE', price: 100, isActive: false },
    ],
    image: 'https://example.com/p1.png',
  };

  beforeEach(async () => {
    mockCartRepo = {
      getOne: jest.fn(),
      create: jest.fn(),
    };

    mockProductRepo = {
      getOne: jest.fn(),
      getAll: jest.fn(),
    };

    mockSellingEntityRepo = {
      model: {
        find: jest.fn(),
      },
    };

    mockMerchantEligibilityService = {
      isEligible: jest.fn((status) => {
        return (
          status === EntityStatusEnum.APPROVED ||
          status === EntityStatusEnum.ACTIVE
        );
      }),
      assertEntityEligible: jest.fn(async (entityId) => {
        const idStr = entityId?.toString();
        if (!idStr || !Types.ObjectId.isValid(idStr)) {
          throw new NotFoundException('متجر البائع المطلوب غير موجود');
        }
        if (idStr === eligibleEntityId.toString()) {
          return { _id: eligibleEntityId, status: EntityStatusEnum.APPROVED };
        }
        if (idStr === activeEntityId.toString()) {
          return { _id: activeEntityId, status: EntityStatusEnum.ACTIVE };
        }
        if (idStr === pendingEntityId.toString()) {
          throw new BadRequestException(
            'حساب التاجر قيد المراجعة والاعتماد وغير متاح للشراء',
          );
        }
        if (
          idStr === suspendedEntityId.toString() ||
          idStr === deactivatedEntityId.toString()
        ) {
          throw new BadRequestException(
            'متجر البائع معلق حالياً من قبل الإدارة وغير متاح للشراء',
          );
        }
        if (idStr === rejectedEntityId.toString()) {
          throw new BadRequestException(
            'متجر البائع غير معتمد أو محظور من قبل الإدارة',
          );
        }
        if (idStr === corruptEntityId.toString()) {
          throw new BadRequestException('متجر البائع غير متاح للشراء');
        }
        throw new NotFoundException('متجر البائع المطلوب غير موجود');
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CartService,
        { provide: CartRepo, useValue: mockCartRepo },
        { provide: ProductRepo, useValue: mockProductRepo },
        { provide: SellingEntityRepo, useValue: mockSellingEntityRepo },
        {
          provide: MerchantEligibilityService,
          useValue: mockMerchantEligibilityService,
        },
      ],
    }).compile();

    service = module.get<CartService>(CartService);
  });

  describe('Add to Cart (addToCart)', () => {
    const setupEmptyCart = () => {
      const cartDoc = {
        customerId,
        items: [],
        totalQuantity: 0,
        totalPrice: 0,
        save: jest.fn().mockResolvedValue(true),
      };
      mockCartRepo.getOne.mockResolvedValue(cartDoc);
      return cartDoc;
    };

    it('should successfully add product when merchant is APPROVED', async () => {
      setupEmptyCart();
      mockProductRepo.getOne.mockResolvedValue(mockApprovedProduct);

      const res = await service.addToCart(customerId, {
        productId: validProductId.toString(),
        variantSku: validSku,
        quantity: 2,
      });

      expect(res.success).toBe(true);
      expect(mockMerchantEligibilityService.assertEntityEligible).toHaveBeenCalledWith(
        eligibleEntityId,
      );
      expect(res.data.items).toHaveLength(1);
      expect(res.data.items[0].quantity).toBe(2);
      expect(res.data.totalPrice).toBe(200);
    });

    it('should successfully add product when merchant is legacy ACTIVE', async () => {
      setupEmptyCart();
      const activeProd = { ...mockApprovedProduct, sellingEntityId: activeEntityId };
      mockProductRepo.getOne.mockResolvedValue(activeProd);

      const res = await service.addToCart(customerId, {
        productId: validProductId.toString(),
        variantSku: validSku,
        quantity: 1,
      });

      expect(res.success).toBe(true);
      expect(mockMerchantEligibilityService.assertEntityEligible).toHaveBeenCalledWith(
        activeEntityId,
      );
    });

    it('should reject add to cart when merchant is PENDING_APPROVAL', async () => {
      setupEmptyCart();
      const pendingProd = { ...mockApprovedProduct, sellingEntityId: pendingEntityId };
      mockProductRepo.getOne.mockResolvedValue(pendingProd);

      await expect(
        service.addToCart(customerId, {
          productId: validProductId.toString(),
          variantSku: validSku,
          quantity: 1,
        }),
      ).rejects.toThrow(
        new BadRequestException('حساب التاجر قيد المراجعة والاعتماد وغير متاح للشراء'),
      );
    });

    it('should reject add to cart when merchant is SUSPENDED', async () => {
      setupEmptyCart();
      const suspendedProd = { ...mockApprovedProduct, sellingEntityId: suspendedEntityId };
      mockProductRepo.getOne.mockResolvedValue(suspendedProd);

      await expect(
        service.addToCart(customerId, {
          productId: validProductId.toString(),
          variantSku: validSku,
          quantity: 1,
        }),
      ).rejects.toThrow(
        new BadRequestException('متجر البائع معلق حالياً من قبل الإدارة وغير متاح للشراء'),
      );
    });

    it('should reject add to cart when merchant is DEACTIVATED', async () => {
      setupEmptyCart();
      const deactProd = { ...mockApprovedProduct, sellingEntityId: deactivatedEntityId };
      mockProductRepo.getOne.mockResolvedValue(deactProd);

      await expect(
        service.addToCart(customerId, {
          productId: validProductId.toString(),
          variantSku: validSku,
          quantity: 1,
        }),
      ).rejects.toThrow(
        new BadRequestException('متجر البائع معلق حالياً من قبل الإدارة وغير متاح للشراء'),
      );
    });

    it('should reject add to cart when merchant is REJECTED', async () => {
      setupEmptyCart();
      const rejectedProd = { ...mockApprovedProduct, sellingEntityId: rejectedEntityId };
      mockProductRepo.getOne.mockResolvedValue(rejectedProd);

      await expect(
        service.addToCart(customerId, {
          productId: validProductId.toString(),
          variantSku: validSku,
          quantity: 1,
        }),
      ).rejects.toThrow(
        new BadRequestException('متجر البائع غير معتمد أو محظور من قبل الإدارة'),
      );
    });

    it('should reject add to cart when merchant has unknown/corrupt status', async () => {
      setupEmptyCart();
      const corruptProd = { ...mockApprovedProduct, sellingEntityId: corruptEntityId };
      mockProductRepo.getOne.mockResolvedValue(corruptProd);

      await expect(
        service.addToCart(customerId, {
          productId: validProductId.toString(),
          variantSku: validSku,
          quantity: 1,
        }),
      ).rejects.toThrow(
        new BadRequestException('متجر البائع غير متاح للشراء'),
      );
    });

    it('should reject add to cart when merchant is missing in DB', async () => {
      setupEmptyCart();
      const missingMerchantId = new Types.ObjectId('650000000000000000000099');
      const missingProd = { ...mockApprovedProduct, sellingEntityId: missingMerchantId };
      mockProductRepo.getOne.mockResolvedValue(missingProd);

      await expect(
        service.addToCart(customerId, {
          productId: validProductId.toString(),
          variantSku: validSku,
          quantity: 1,
        }),
      ).rejects.toThrow(NotFoundException);
    });

    it('should reject add to cart when product is not found', async () => {
      setupEmptyCart();
      mockProductRepo.getOne.mockResolvedValue(null);

      await expect(
        service.addToCart(customerId, {
          productId: validProductId.toString(),
          variantSku: validSku,
          quantity: 1,
        }),
      ).rejects.toThrow(NotFoundException);
    });

    it('should reject add to cart when product approvalStatus is not APPROVED', async () => {
      setupEmptyCart();
      const unapprovedProd = {
        ...mockApprovedProduct,
        approvalStatus: ProductApprovalStatusEnum.PENDING_APPROVAL,
      };
      mockProductRepo.getOne.mockResolvedValue(unapprovedProd);

      await expect(
        service.addToCart(customerId, {
          productId: validProductId.toString(),
          variantSku: validSku,
          quantity: 1,
        }),
      ).rejects.toThrow(
        new BadRequestException('المنتج غير متاح للشراء أو لم يتم اعتماده بعد'),
      );
    });

    it('should reject add to cart when variant is inactive', async () => {
      setupEmptyCart();
      mockProductRepo.getOne.mockResolvedValue(mockApprovedProduct);

      await expect(
        service.addToCart(customerId, {
          productId: validProductId.toString(),
          variantSku: 'SKU-INACTIVE',
          quantity: 1,
        }),
      ).rejects.toThrow(
        new BadRequestException('نوع أو مواصفات المنتج المحددة غير متوفرة حالياً'),
      );
    });

    it('should revalidate merchant eligibility before incrementing existing cart item', async () => {
      const existingCartDoc = {
        customerId,
        items: [
          {
            productId: validProductId,
            variantSku: validSku,
            title: 'Approved Product',
            price: 100,
            quantity: 1,
            sellingEntityId: suspendedEntityId, // merchant suspended after initial add!
          },
        ],
        totalQuantity: 1,
        totalPrice: 100,
        save: jest.fn().mockResolvedValue(true),
      };
      mockCartRepo.getOne.mockResolvedValue(existingCartDoc);

      const suspendedProd = { ...mockApprovedProduct, sellingEntityId: suspendedEntityId };
      mockProductRepo.getOne.mockResolvedValue(suspendedProd);

      await expect(
        service.addToCart(customerId, {
          productId: validProductId.toString(),
          variantSku: validSku,
          quantity: 1,
        }),
      ).rejects.toThrow(
        new BadRequestException('متجر البائع معلق حالياً من قبل الإدارة وغير متاح للشراء'),
      );

      // Verify item quantity was NOT incremented
      expect(existingCartDoc.items[0].quantity).toBe(1);
    });
  });

  describe('Retrieve Cart (getCart)', () => {
    it('should return all available items with normal totals when merchants are eligible', async () => {
      const cartDoc = {
        customerId,
        items: [
          {
            productId: validProductId,
            variantSku: validSku,
            title: 'Product 1',
            price: 50,
            quantity: 2,
            sellingEntityId: eligibleEntityId,
          },
        ],
        totalQuantity: 2,
        totalPrice: 100,
      };
      mockCartRepo.getOne.mockResolvedValue(cartDoc);
      mockProductRepo.getAll.mockResolvedValue([mockApprovedProduct]);
      mockSellingEntityRepo.model.find.mockReturnValue({
        exec: jest.fn().mockResolvedValue([
          { _id: eligibleEntityId, status: EntityStatusEnum.APPROVED },
        ]),
      });

      const res = await service.getCart(customerId);

      expect(res.success).toBe(true);
      expect(res.data.items).toHaveLength(1);
      expect(res.data.items[0].isAvailable).toBe(true);
      expect(res.data.items[0].unavailableReason).toBeNull();
      expect(res.data.totalQuantity).toBe(2);
      expect(res.data.totalPrice).toBe(100);
    });

    it('should preserve unavailable items in response but exclude them from totals in mixed cart', async () => {
      const product2Id = new Types.ObjectId('650000000000000000000022');
      const cartDoc = {
        customerId,
        items: [
          {
            productId: validProductId,
            variantSku: validSku,
            title: 'Available Product',
            price: 100,
            quantity: 1,
            sellingEntityId: eligibleEntityId,
          },
          {
            productId: product2Id,
            variantSku: 'SKU-SUSPENDED-1',
            title: 'Suspended Seller Product',
            price: 250,
            quantity: 2,
            sellingEntityId: suspendedEntityId,
          },
        ],
        totalQuantity: 3,
        totalPrice: 600,
      };
      mockCartRepo.getOne.mockResolvedValue(cartDoc);

      const prod2 = {
        _id: product2Id,
        title: 'Suspended Seller Product',
        approvalStatus: ProductApprovalStatusEnum.APPROVED,
        isActive: true,
        sellingEntityId: suspendedEntityId,
        variants: [{ sku: 'SKU-SUSPENDED-1', price: 250, isActive: true }],
      };
      mockProductRepo.getAll.mockResolvedValue([mockApprovedProduct, prod2]);

      mockSellingEntityRepo.model.find.mockReturnValue({
        exec: jest.fn().mockResolvedValue([
          { _id: eligibleEntityId, status: EntityStatusEnum.APPROVED },
          { _id: suspendedEntityId, status: EntityStatusEnum.SUSPENDED },
        ]),
      });

      const res = await service.getCart(customerId);

      expect(res.success).toBe(true);
      expect(res.data.items).toHaveLength(2);

      // Available item
      const item1 = res.data.items[0];
      expect(item1.isAvailable).toBe(true);
      expect(item1.unavailableReason).toBeNull();

      // Suspended item
      const item2 = res.data.items[1];
      expect(item2.isAvailable).toBe(false);
      expect(item2.unavailableReason).toBe('متجر البائع معلق حالياً من قبل الإدارة وغير متاح للشراء');

      // Totals should strictly exclude the unavailable item!
      expect(res.data.totalQuantity).toBe(1);
      expect(res.data.totalPrice).toBe(100);
    });

    it('should safely mark missing product as unavailable without crashing', async () => {
      const missingProdId = new Types.ObjectId('650000000000000000000099');
      const cartDoc = {
        customerId,
        items: [
          {
            productId: missingProdId,
            variantSku: 'SKU-MISSING',
            title: 'Deleted Product',
            price: 150,
            quantity: 1,
            sellingEntityId: eligibleEntityId,
          },
        ],
        totalQuantity: 1,
        totalPrice: 150,
      };
      mockCartRepo.getOne.mockResolvedValue(cartDoc);
      mockProductRepo.getAll.mockResolvedValue([]); // product deleted
      mockSellingEntityRepo.model.find.mockReturnValue({
        exec: jest.fn().mockResolvedValue([
          { _id: eligibleEntityId, status: EntityStatusEnum.APPROVED },
        ]),
      });

      const res = await service.getCart(customerId);

      expect(res.success).toBe(true);
      expect(res.data.items[0].isAvailable).toBe(false);
      expect(res.data.items[0].unavailableReason).toBe('المنتج غير موجود أو تم حذفه');
      expect(res.data.totalQuantity).toBe(0);
      expect(res.data.totalPrice).toBe(0);
    });

    it('should safely mark missing merchant as unavailable without crashing', async () => {
      const cartDoc = {
        customerId,
        items: [
          {
            productId: validProductId,
            variantSku: validSku,
            title: 'Product with Missing Merchant',
            price: 100,
            quantity: 1,
            sellingEntityId: new Types.ObjectId('650000000000000000000099'),
          },
        ],
        totalQuantity: 1,
        totalPrice: 100,
      };
      mockCartRepo.getOne.mockResolvedValue(cartDoc);
      mockProductRepo.getAll.mockResolvedValue([mockApprovedProduct]);
      mockSellingEntityRepo.model.find.mockReturnValue({
        exec: jest.fn().mockResolvedValue([]), // merchant not found
      });

      const res = await service.getCart(customerId);

      expect(res.success).toBe(true);
      expect(res.data.items[0].isAvailable).toBe(false);
      expect(res.data.items[0].unavailableReason).toBe('متجر البائع غير موجود');
    });

    it('should safely represent inactive variant without crashing', async () => {
      const cartDoc = {
        customerId,
        items: [
          {
            productId: validProductId,
            variantSku: 'SKU-INACTIVE',
            title: 'Product Variant Disabled',
            price: 100,
            quantity: 1,
            sellingEntityId: eligibleEntityId,
          },
        ],
        totalQuantity: 1,
        totalPrice: 100,
      };
      mockCartRepo.getOne.mockResolvedValue(cartDoc);
      mockProductRepo.getAll.mockResolvedValue([mockApprovedProduct]);
      mockSellingEntityRepo.model.find.mockReturnValue({
        exec: jest.fn().mockResolvedValue([
          { _id: eligibleEntityId, status: EntityStatusEnum.APPROVED },
        ]),
      });

      const res = await service.getCart(customerId);

      expect(res.success).toBe(true);
      expect(res.data.items[0].isAvailable).toBe(false);
      expect(res.data.items[0].unavailableReason).toBe('مواصفات المنتج المحددة غير متوفرة حالياً');
      expect(res.data.totalPrice).toBe(0);
    });
  });

  describe('Update Cart (updateItemQuantity)', () => {
    it('should update quantity for available item', async () => {
      const cartDoc = {
        customerId,
        items: [
          {
            productId: validProductId,
            variantSku: validSku,
            price: 100,
            quantity: 1,
            sellingEntityId: eligibleEntityId,
          },
        ],
        totalQuantity: 1,
        totalPrice: 100,
        save: jest.fn().mockResolvedValue(true),
      };
      mockCartRepo.getOne.mockResolvedValue(cartDoc);
      mockProductRepo.getOne.mockResolvedValue(mockApprovedProduct);

      const res = await service.updateItemQuantity(customerId, {
        productId: validProductId.toString(),
        variantSku: validSku,
        quantity: 3,
      });

      expect(res.success).toBe(true);
      expect(cartDoc.items[0].quantity).toBe(3);
      expect(cartDoc.totalQuantity).toBe(3);
      expect(cartDoc.totalPrice).toBe(300);
      expect(cartDoc.save).toHaveBeenCalled();
    });

    it('should reject quantity update if merchant became SUSPENDED', async () => {
      const cartDoc = {
        customerId,
        items: [
          {
            productId: validProductId,
            variantSku: validSku,
            price: 100,
            quantity: 1,
            sellingEntityId: suspendedEntityId,
          },
        ],
        totalQuantity: 1,
        totalPrice: 100,
        save: jest.fn().mockResolvedValue(true),
      };
      mockCartRepo.getOne.mockResolvedValue(cartDoc);

      const suspendedProd = { ...mockApprovedProduct, sellingEntityId: suspendedEntityId };
      mockProductRepo.getOne.mockResolvedValue(suspendedProd);

      await expect(
        service.updateItemQuantity(customerId, {
          productId: validProductId.toString(),
          variantSku: validSku,
          quantity: 2,
        }),
      ).rejects.toThrow(
        new BadRequestException('متجر البائع معلق حالياً من قبل الإدارة وغير متاح للشراء'),
      );
    });

    it('should reject quantity update if product is unapproved', async () => {
      const cartDoc = {
        customerId,
        items: [
          {
            productId: validProductId,
            variantSku: validSku,
            price: 100,
            quantity: 1,
            sellingEntityId: eligibleEntityId,
          },
        ],
        totalQuantity: 1,
        totalPrice: 100,
        save: jest.fn().mockResolvedValue(true),
      };
      mockCartRepo.getOne.mockResolvedValue(cartDoc);

      const unapprovedProd = {
        ...mockApprovedProduct,
        approvalStatus: ProductApprovalStatusEnum.REJECTED,
      };
      mockProductRepo.getOne.mockResolvedValue(unapprovedProd);

      await expect(
        service.updateItemQuantity(customerId, {
          productId: validProductId.toString(),
          variantSku: validSku,
          quantity: 2,
        }),
      ).rejects.toThrow(
        new BadRequestException('لا يمكن تعديل كمية منتج غير معتمد أو غير متاح للشراء'),
      );
    });

    it('should reject quantity update if variant became inactive', async () => {
      const cartDoc = {
        customerId,
        items: [
          {
            productId: validProductId,
            variantSku: 'SKU-INACTIVE',
            price: 100,
            quantity: 1,
            sellingEntityId: eligibleEntityId,
          },
        ],
        totalQuantity: 1,
        totalPrice: 100,
        save: jest.fn().mockResolvedValue(true),
      };
      mockCartRepo.getOne.mockResolvedValue(cartDoc);
      mockProductRepo.getOne.mockResolvedValue(mockApprovedProduct);

      await expect(
        service.updateItemQuantity(customerId, {
          productId: validProductId.toString(),
          variantSku: 'SKU-INACTIVE',
          quantity: 2,
        }),
      ).rejects.toThrow(
        new BadRequestException('لا يمكن تعديل كمية مواصفة منتج غير متوفرة'),
      );
    });

    it('should remove item when quantity is 0', async () => {
      const cartDoc = {
        customerId,
        items: [
          {
            productId: validProductId,
            variantSku: validSku,
            price: 100,
            quantity: 1,
            sellingEntityId: eligibleEntityId,
          },
        ],
        totalQuantity: 1,
        totalPrice: 100,
        save: jest.fn().mockResolvedValue(true),
      };
      mockCartRepo.getOne.mockResolvedValue(cartDoc);

      const res = await service.updateItemQuantity(customerId, {
        productId: validProductId.toString(),
        variantSku: validSku,
        quantity: 0,
      });

      expect(res.success).toBe(true);
      expect(cartDoc.items).toHaveLength(0);
      expect(cartDoc.totalQuantity).toBe(0);
      expect(cartDoc.totalPrice).toBe(0);
    });
  });
});
