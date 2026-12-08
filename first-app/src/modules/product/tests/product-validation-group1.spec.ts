import { ValidationPipe, BadRequestException } from '@nestjs/common';
import { ArgumentMetadata } from '@nestjs/common/interfaces';
import { ListProductsQueryDto } from '../dto/list-products-query.dto';
import { ReserveInventoryDto } from '../dto/reserve-inventory.dto';
import { ProductApprovalStatusEnum } from '../../../common/enums/product-approval-status.enum';
import { ProductController } from '../product.controller';
import { ProductService } from '../product.service';
import { Types } from 'mongoose';

describe('Group 1 Validation: ListProductsQueryDto & ReserveInventoryDto', () => {
  let targetPipe: ValidationPipe;

  beforeEach(() => {
    targetPipe = new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    });
  });

  describe('ListProductsQueryDto Validation', () => {
    const metadata: ArgumentMetadata = {
      type: 'query',
      metatype: ListProductsQueryDto,
      data: '',
    };

    it('should accept valid approvalStatus enum values', async () => {
      for (const status of Object.values(ProductApprovalStatusEnum)) {
        const result = await targetPipe.transform({ approvalStatus: status }, metadata);
        expect(result.approvalStatus).toBe(status);
      }
      const allResult = await targetPipe.transform({ approvalStatus: 'ALL' }, metadata);
      expect(allResult.approvalStatus).toBe('ALL');
    });

    it('should normalize lowercase approvalStatus to uppercase', async () => {
      const result = await targetPipe.transform({ approvalStatus: 'approved' }, metadata);
      expect(result.approvalStatus).toBe('APPROVED');

      const resultPending = await targetPipe.transform({ approvalStatus: 'pending_approval' }, metadata);
      expect(resultPending.approvalStatus).toBe('PENDING_APPROVAL');
    });

    it('should reject invalid approvalStatus enum values with BadRequestException', async () => {
      await expect(
        targetPipe.transform({ approvalStatus: 'INVALID_STATUS' }, metadata),
      ).rejects.toThrow(BadRequestException);

      await expect(
        targetPipe.transform({ approvalStatus: 'RANDOM_123' }, metadata),
      ).rejects.toThrow(BadRequestException);
    });

    it('should reject empty approvalStatus query (?approvalStatus=)', async () => {
      await expect(
        targetPipe.transform({ approvalStatus: '' }, metadata),
      ).rejects.toThrow(BadRequestException);
    });

    it('should accept valid status query values', async () => {
      const validStatuses = ['ACTIVE', 'INACTIVE', 'APPROVED', 'PENDING_APPROVAL', 'REJECTED', 'DRAFT', 'ALL'];
      for (const st of validStatuses) {
        const result = await targetPipe.transform({ status: st }, metadata);
        expect(result.status).toBe(st);
      }
    });

    it('should normalize lowercase status to uppercase', async () => {
      const resultActive = await targetPipe.transform({ status: 'active' }, metadata);
      expect(resultActive.status).toBe('ACTIVE');

      const resultInactive = await targetPipe.transform({ status: 'inactive' }, metadata);
      expect(resultInactive.status).toBe('INACTIVE');
    });

    it('should reject invalid status query values with BadRequestException', async () => {
      await expect(
        targetPipe.transform({ status: 'UNKNOWN_STATUS' }, metadata),
      ).rejects.toThrow(BadRequestException);

      await expect(
        targetPipe.transform({ status: 'PENDING' }, metadata), // Must be PENDING_APPROVAL
      ).rejects.toThrow(BadRequestException);
    });

    it('should reject empty status query (?status=)', async () => {
      await expect(
        targetPipe.transform({ status: '' }, metadata),
      ).rejects.toThrow(BadRequestException);
    });

    it('should reject non-whitelisted query parameters (forbidNonWhitelisted)', async () => {
      await expect(
        targetPipe.transform(
          { approvalStatus: 'APPROVED', unauthorizedParam: 'malicious' },
          metadata,
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('should allow omitted query parameters (both optional)', async () => {
      const result = await targetPipe.transform({}, metadata);
      expect(result).toBeDefined();
      expect(result.approvalStatus).toBeUndefined();
      expect(result.status).toBeUndefined();
    });
  });

  describe('ReserveInventoryDto Strict Type Validation', () => {
    const metadata: ArgumentMetadata = {
      type: 'body',
      metatype: ReserveInventoryDto,
      data: '',
    };

    it('should accept a valid SKU and positive safe integer quantity (number)', async () => {
      const validPayload = { sku: 'SKU-SHIRT-001', quantity: 5 };
      const result = await targetPipe.transform(validPayload, metadata);
      expect(result.sku).toBe('SKU-SHIRT-001');
      expect(result.quantity).toBe(5);
    });

    it('should accept quantity at lower boundary (quantity = 1)', async () => {
      const result = await targetPipe.transform({ sku: 'SKU-001', quantity: 1 }, metadata);
      expect(result.quantity).toBe(1);
    });

    it('should accept quantity at upper boundary (Number.MAX_SAFE_INTEGER)', async () => {
      const result = await targetPipe.transform(
        { sku: 'SKU-001', quantity: Number.MAX_SAFE_INTEGER },
        metadata,
      );
      expect(result.quantity).toBe(Number.MAX_SAFE_INTEGER);
    });

    it('should accept valid numeric string quantity and transform to integer', async () => {
      const result = await targetPipe.transform({ sku: 'SKU-001', quantity: '3' }, metadata);
      expect(result.quantity).toBe(3);
      expect(typeof result.quantity).toBe('number');
    });

    it('should reject boolean true (prevent coercion to 1)', async () => {
      await expect(
        targetPipe.transform({ sku: 'SKU-001', quantity: true }, metadata),
      ).rejects.toThrow(BadRequestException);
    });

    it('should reject boolean false (prevent coercion to 0)', async () => {
      await expect(
        targetPipe.transform({ sku: 'SKU-001', quantity: false }, metadata),
      ).rejects.toThrow(BadRequestException);
    });

    it('should reject array with single number [1] (prevent coercion to 1)', async () => {
      await expect(
        targetPipe.transform({ sku: 'SKU-001', quantity: [1] }, metadata),
      ).rejects.toThrow(BadRequestException);
    });

    it('should reject empty array [] (prevent coercion to 0)', async () => {
      await expect(
        targetPipe.transform({ sku: 'SKU-001', quantity: [] }, metadata),
      ).rejects.toThrow(BadRequestException);
    });

    it('should reject object literal {} (prevent coercion to NaN bypass)', async () => {
      await expect(
        targetPipe.transform({ sku: 'SKU-001', quantity: {} }, metadata),
      ).rejects.toThrow(BadRequestException);
    });

    it('should reject nested object payload { quantity: 1 }', async () => {
      await expect(
        targetPipe.transform({ sku: 'SKU-001', quantity: { quantity: 1 } }, metadata),
      ).rejects.toThrow(BadRequestException);
    });

    it('should reject null quantity', async () => {
      await expect(
        targetPipe.transform({ sku: 'SKU-001', quantity: null }, metadata),
      ).rejects.toThrow(BadRequestException);
    });

    it('should reject quantity = 0 (must be positive integer >= 1)', async () => {
      await expect(
        targetPipe.transform({ sku: 'SKU-SHIRT-001', quantity: 0 }, metadata),
      ).rejects.toThrow(BadRequestException);
    });

    it('should reject negative quantities (-1)', async () => {
      await expect(
        targetPipe.transform({ sku: 'SKU-SHIRT-001', quantity: -1 }, metadata),
      ).rejects.toThrow(BadRequestException);
    });

    it('should reject fractional / floating point numbers (1.5)', async () => {
      await expect(
        targetPipe.transform({ sku: 'SKU-SHIRT-001', quantity: 1.5 }, metadata),
      ).rejects.toThrow(BadRequestException);
    });

    it('should reject fractional numeric strings ("1.5")', async () => {
      await expect(
        targetPipe.transform({ sku: 'SKU-SHIRT-001', quantity: '1.5' }, metadata),
      ).rejects.toThrow(BadRequestException);
    });

    it('should reject non-numeric string quantities ("five")', async () => {
      await expect(
        targetPipe.transform({ sku: 'SKU-SHIRT-001', quantity: 'five' }, metadata),
      ).rejects.toThrow(BadRequestException);
    });

    it('should reject empty string quantity ("")', async () => {
      await expect(
        targetPipe.transform({ sku: 'SKU-SHIRT-001', quantity: '' }, metadata),
      ).rejects.toThrow(BadRequestException);
    });

    it('should reject Number.MAX_SAFE_INTEGER + 1 (numeric overflow protection)', async () => {
      await expect(
        targetPipe.transform(
          { sku: 'SKU-001', quantity: Number.MAX_SAFE_INTEGER + 1 },
          metadata,
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('should reject numeric string exceeding MAX_SAFE_INTEGER ("9007199254740992")', async () => {
      await expect(
        targetPipe.transform(
          { sku: 'SKU-001', quantity: '9007199254740992' },
          metadata,
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('should reject empty or missing SKU', async () => {
      await expect(
        targetPipe.transform({ quantity: 5 }, metadata),
      ).rejects.toThrow(BadRequestException);

      await expect(
        targetPipe.transform({ sku: '', quantity: 5 }, metadata),
      ).rejects.toThrow(BadRequestException);
    });

    it('should reject non-whitelisted properties in reservation payload', async () => {
      await expect(
        targetPipe.transform(
          { sku: 'SKU-001', quantity: 2, extraField: 'not_allowed' },
          metadata,
        ),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('ProductService.findAllForAdmin Semantics and Status Mapping', () => {
    let mockProductRepo: any;
    let mockInventoryRepo: any;
    let service: ProductService;

    beforeEach(() => {
      mockProductRepo = {
        model: {
          find: jest.fn().mockReturnThis(),
          populate: jest.fn().mockReturnThis(),
          sort: jest.fn().mockReturnThis(),
          exec: jest.fn().mockResolvedValue([]),
        },
      };

      mockInventoryRepo = {
        findByProductIds: jest.fn().mockResolvedValue([]),
      };

      service = new ProductService(
        mockProductRepo,
        mockInventoryRepo,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
      );
    });

    it('should reject invalid status with BadRequestException when called directly', async () => {
      await expect(service.findAllForAdmin('INVALID_STATUS')).rejects.toThrow(
        BadRequestException,
      );
      expect(mockProductRepo.model.find).not.toHaveBeenCalled();
    });

    it('should query MongoDB with approvalStatus: REJECTED when status is INACTIVE', async () => {
      await service.findAllForAdmin('INACTIVE');
      expect(mockProductRepo.model.find).toHaveBeenCalledWith({
        approvalStatus: ProductApprovalStatusEnum.REJECTED,
      });
    });

    it('should query MongoDB with approvalStatus: REJECTED when status is REJECTED', async () => {
      await service.findAllForAdmin('REJECTED');
      expect(mockProductRepo.model.find).toHaveBeenCalledWith({
        approvalStatus: ProductApprovalStatusEnum.REJECTED,
      });
    });

    it('should query MongoDB with approvalStatus: APPROVED when status is ACTIVE', async () => {
      await service.findAllForAdmin('ACTIVE');
      expect(mockProductRepo.model.find).toHaveBeenCalledWith({
        approvalStatus: ProductApprovalStatusEnum.APPROVED,
      });
    });

    it('should query MongoDB with approvalStatus: APPROVED when status is APPROVED', async () => {
      await service.findAllForAdmin('APPROVED');
      expect(mockProductRepo.model.find).toHaveBeenCalledWith({
        approvalStatus: ProductApprovalStatusEnum.APPROVED,
      });
    });

    it('should query MongoDB with no filter when status is ALL or omitted', async () => {
      await service.findAllForAdmin('ALL');
      expect(mockProductRepo.model.find).toHaveBeenCalledWith({});

      await service.findAllForAdmin();
      expect(mockProductRepo.model.find).toHaveBeenCalledWith({});
    });

    it('should correctly handle APPROVED products that have inactive variants (variant.isActive: false)', async () => {
      const productId = new Types.ObjectId();
      const productDoc = {
        _id: productId,
        title: 'Approved Product with Inactive Variant',
        approvalStatus: ProductApprovalStatusEnum.APPROVED,
        variants: [
          { sku: 'SKU-ACTIVE', price: 100, isActive: true },
          { sku: 'SKU-INACTIVE', price: 80, isActive: false },
        ],
        toObject() {
          return this;
        },
      };

      mockProductRepo.model.exec.mockResolvedValue([productDoc]);
      mockInventoryRepo.findByProductIds.mockResolvedValue([
        { sku: 'SKU-ACTIVE', productId, availableStock: 20 },
        { sku: 'SKU-INACTIVE', productId, availableStock: 30 },
      ]);

      const result = await service.findAllForAdmin('APPROVED');

      expect(mockProductRepo.model.find).toHaveBeenCalledWith({
        approvalStatus: ProductApprovalStatusEnum.APPROVED,
      });
      expect(result.success).toBe(true);
      expect(result.data).toHaveLength(1);
      // Inactive variant availableStock (30) is excluded from total stock; only active (20) counts
      expect(result.data[0].stock).toBe(20);
      expect(result.data[0].variants[0].isActive).toBe(true);
      expect(result.data[0].variants[1].isActive).toBe(false);
    });
  });

  describe('ProductController clean DTO injection (No un-annotated legacy parameters)', () => {
    let controller: ProductController;
    let mockProductService: any;

    beforeEach(() => {
      mockProductService = {
        findAllForAdmin: jest.fn().mockResolvedValue([]),
        reserveStockAtomic: jest.fn().mockResolvedValue({ success: true }),
      };
      controller = new ProductController(mockProductService);
    });

    it('should handle ListProductsQueryDto with approvalStatus in findAll', async () => {
      const queryDto = new ListProductsQueryDto();
      queryDto.approvalStatus = 'APPROVED';

      await controller.findAll(queryDto);
      expect(mockProductService.findAllForAdmin).toHaveBeenCalledWith('APPROVED');
    });

    it('should handle ListProductsQueryDto with status alias in findAll', async () => {
      const queryDto = new ListProductsQueryDto();
      queryDto.status = 'ACTIVE';

      await controller.findAll(queryDto);
      expect(mockProductService.findAllForAdmin).toHaveBeenCalledWith('ACTIVE');
    });

    it('should handle omitted query in findAll without throwing', async () => {
      await controller.findAll(undefined);
      expect(mockProductService.findAllForAdmin).toHaveBeenCalledWith(undefined);
    });

    it('should inject ReserveInventoryDto into reserveStockAtomic cleanly', async () => {
      const dto = new ReserveInventoryDto();
      dto.sku = 'SKU-SHIRT-001';
      dto.quantity = 4;

      await controller.reserveStockAtomic(dto);
      expect(mockProductService.reserveStockAtomic).toHaveBeenCalledWith('SKU-SHIRT-001', 4);
    });
  });
});
