import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';
import { MerchantEligibilityService } from '../merchant-eligibility.service';
import { SellingEntityRepo } from '../../../models/selling-entity/selling-entity.repository';
import { EntityStatusEnum } from '../../../common/enums/entity-status.enum';
import { CACHE_SERVICE } from '../../../shared/cache/interfaces/cache-service.interface';

describe('MerchantEligibilityService', () => {
  let service: MerchantEligibilityService;
  let sellingEntityRepo: {
    model: {
      findById: jest.Mock;
      find: jest.Mock;
    };
  };
  let cacheService: {
    get: jest.Mock;
    set: jest.Mock;
    del: jest.Mock;
  };

  const mockApprovedId = new Types.ObjectId('650000000000000000000001');
  const mockActiveId = new Types.ObjectId('650000000000000000000002');
  const mockPendingId = new Types.ObjectId('650000000000000000000003');
  const mockSuspendedId = new Types.ObjectId('650000000000000000000004');
  const mockRejectedId = new Types.ObjectId('650000000000000000000005');
  const mockDeactivatedId = new Types.ObjectId('650000000000000000000006');

  beforeEach(async () => {
    sellingEntityRepo = {
      model: {
        findById: jest.fn(),
        find: jest.fn(),
      },
    };

    cacheService = {
      get: jest.fn(),
      set: jest.fn(),
      del: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        MerchantEligibilityService,
        {
          provide: SellingEntityRepo,
          useValue: sellingEntityRepo,
        },
        {
          provide: CACHE_SERVICE,
          useValue: cacheService,
        },
      ],
    }).compile();

    service = module.get<MerchantEligibilityService>(MerchantEligibilityService);
  });

  describe('isEligible', () => {
    it('should return true for APPROVED and ACTIVE statuses', () => {
      expect(service.isEligible(EntityStatusEnum.APPROVED)).toBe(true);
      expect(service.isEligible(EntityStatusEnum.ACTIVE)).toBe(true);
    });

    it('should fail closed (return false) for PENDING_APPROVAL, SUSPENDED, REJECTED, DEACTIVATED', () => {
      expect(service.isEligible(EntityStatusEnum.PENDING_APPROVAL)).toBe(false);
      expect(service.isEligible(EntityStatusEnum.SUSPENDED)).toBe(false);
      expect(service.isEligible(EntityStatusEnum.REJECTED)).toBe(false);
      expect(service.isEligible(EntityStatusEnum.DEACTIVATED)).toBe(false);
    });

    it('should fail closed (return false) for null, undefined, empty, or unknown strings', () => {
      expect(service.isEligible(null)).toBe(false);
      expect(service.isEligible(undefined)).toBe(false);
      expect(service.isEligible('')).toBe(false);
      expect(service.isEligible('UNKNOWN_STATUS')).toBe(false);
    });
  });

  describe('validateEntity', () => {
    it('should return { isEligible: false } on invalid or missing entity ID', async () => {
      expect(await service.validateEntity('invalid-id')).toEqual({
        isEligible: false,
      });
      expect(await service.validateEntity(null as any)).toEqual({
        isEligible: false,
      });
    });

    it('should return { isEligible: false } when entity does not exist in DB', async () => {
      sellingEntityRepo.model.findById.mockReturnValue({
        session: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue(null),
      });

      const res = await service.validateEntity(mockApprovedId);
      expect(res).toEqual({ isEligible: false });
    });

    it('should return { isEligible: true, status, entity } when entity is APPROVED', async () => {
      const mockDoc = {
        _id: mockApprovedId,
        legalName: 'Approved Merchant',
        status: EntityStatusEnum.APPROVED,
      };
      sellingEntityRepo.model.findById.mockReturnValue({
        session: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue(mockDoc),
      });

      const res = await service.validateEntity(mockApprovedId);
      expect(res.isEligible).toBe(true);
      expect(res.status).toBe(EntityStatusEnum.APPROVED);
      expect(res.entity).toBeDefined();
    });

    it('should return { isEligible: false, status, entity } when entity is SUSPENDED', async () => {
      const mockDoc = {
        _id: mockSuspendedId,
        legalName: 'Suspended Merchant',
        status: EntityStatusEnum.SUSPENDED,
      };
      sellingEntityRepo.model.findById.mockReturnValue({
        session: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue(mockDoc),
      });

      const res = await service.validateEntity(mockSuspendedId);
      expect(res.isEligible).toBe(false);
      expect(res.status).toBe(EntityStatusEnum.SUSPENDED);
    });
  });

  describe('assertEntityEligible', () => {
    it('should throw NotFoundException on invalid entity ID or missing entity', async () => {
      await expect(service.assertEntityEligible('invalid-id')).rejects.toThrow(
        NotFoundException,
      );

      sellingEntityRepo.model.findById.mockReturnValue({
        session: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue(null),
      });
      await expect(
        service.assertEntityEligible(mockApprovedId),
      ).rejects.toThrow(NotFoundException);
    });

    it('should return entity when status is APPROVED or ACTIVE', async () => {
      const mockDoc = {
        _id: mockApprovedId,
        legalName: 'Approved Merchant',
        status: EntityStatusEnum.APPROVED,
      };
      sellingEntityRepo.model.findById.mockReturnValue({
        session: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue(mockDoc),
      });

      const result = await service.assertEntityEligible(mockApprovedId);
      expect(result).toEqual(mockDoc);
    });

    it('should throw BadRequestException with specific Arabic message when PENDING_APPROVAL', async () => {
      const mockDoc = {
        _id: mockPendingId,
        status: EntityStatusEnum.PENDING_APPROVAL,
      };
      sellingEntityRepo.model.findById.mockReturnValue({
        session: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue(mockDoc),
      });

      await expect(
        service.assertEntityEligible(mockPendingId),
      ).rejects.toThrow(
        new BadRequestException('حساب التاجر قيد المراجعة والاعتماد وغير متاح للشراء'),
      );
    });

    it('should throw BadRequestException with specific Arabic message when SUSPENDED or DEACTIVATED', async () => {
      const mockDoc = {
        _id: mockSuspendedId,
        status: EntityStatusEnum.SUSPENDED,
      };
      sellingEntityRepo.model.findById.mockReturnValue({
        session: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue(mockDoc),
      });

      await expect(
        service.assertEntityEligible(mockSuspendedId),
      ).rejects.toThrow(
        new BadRequestException('متجر البائع معلق حالياً من قبل الإدارة وغير متاح للشراء'),
      );

      const mockDeactivatedDoc = {
        _id: mockDeactivatedId,
        status: EntityStatusEnum.DEACTIVATED,
      };
      sellingEntityRepo.model.findById.mockReturnValue({
        session: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue(mockDeactivatedDoc),
      });

      await expect(
        service.assertEntityEligible(mockDeactivatedId),
      ).rejects.toThrow(
        new BadRequestException('متجر البائع معلق حالياً من قبل الإدارة وغير متاح للشراء'),
      );
    });

    it('should throw BadRequestException with specific Arabic message when REJECTED', async () => {
      const mockDoc = {
        _id: mockRejectedId,
        status: EntityStatusEnum.REJECTED,
      };
      sellingEntityRepo.model.findById.mockReturnValue({
        session: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue(mockDoc),
      });

      await expect(
        service.assertEntityEligible(mockRejectedId),
      ).rejects.toThrow(
        new BadRequestException('متجر البائع غير معتمد أو محظور من قبل الإدارة'),
      );
    });

    it('should throw BadRequestException for entity with persisted unknown/corrupt status', async () => {
      const mockCorruptId = new Types.ObjectId('650000000000000000000009');
      const mockCorruptDoc = {
        _id: mockCorruptId,
        legalName: 'Corrupt Status Merchant',
        status: 'CORRUPT_STATUS',
      };
      sellingEntityRepo.model.findById.mockReturnValue({
        session: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue(mockCorruptDoc),
      });

      await expect(
        service.assertEntityEligible(mockCorruptId),
      ).rejects.toThrow(
        new BadRequestException('متجر البائع غير متاح للشراء'),
      );
    });
  });

  describe('assertEntitiesEligible (batch)', () => {
    it('should return empty map when entityIds is empty or null', async () => {
      const res = await service.assertEntitiesEligible([]);
      expect(res.size).toBe(0);
    });

    it('should throw NotFoundException if any ID in list is invalid', async () => {
      await expect(
        service.assertEntitiesEligible([mockApprovedId.toString(), 'invalid-hex']),
      ).rejects.toThrow(NotFoundException);
    });

    it('should deduplicate IDs, batch query, and return map when all are eligible', async () => {
      const doc1 = { _id: mockApprovedId, status: EntityStatusEnum.APPROVED };
      const doc2 = { _id: mockActiveId, status: EntityStatusEnum.ACTIVE };

      sellingEntityRepo.model.find.mockReturnValue({
        session: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue([doc1, doc2]),
      });

      const res = await service.assertEntitiesEligible([
        mockApprovedId.toString(),
        mockApprovedId.toString(), // duplicate
        mockActiveId.toString(),
      ]);

      expect(res.size).toBe(2);
      expect(res.get(mockApprovedId.toString())).toEqual(doc1);
      expect(res.get(mockActiveId.toString())).toEqual(doc2);
    });

    it('should throw NotFoundException if any requested merchant is missing in DB', async () => {
      const doc1 = { _id: mockApprovedId, status: EntityStatusEnum.APPROVED };

      sellingEntityRepo.model.find.mockReturnValue({
        session: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue([doc1]), // only doc1 returned, doc2 missing
      });

      await expect(
        service.assertEntitiesEligible([mockApprovedId, mockActiveId]),
      ).rejects.toThrow(NotFoundException);
    });

    it('should fail closed and throw BadRequestException if one merchant is SUSPENDED in mixed batch', async () => {
      const doc1 = { _id: mockApprovedId, status: EntityStatusEnum.APPROVED };
      const doc2 = { _id: mockSuspendedId, status: EntityStatusEnum.SUSPENDED };

      sellingEntityRepo.model.find.mockReturnValue({
        session: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue([doc1, doc2]),
      });

      await expect(
        service.assertEntitiesEligible([mockApprovedId, mockSuspendedId]),
      ).rejects.toThrow(
        new BadRequestException('متجر البائع معلق حالياً من قبل الإدارة وغير متاح للشراء'),
      );
    });

    it('should fail closed and throw BadRequestException if one merchant has persisted unknown/corrupt status in batch', async () => {
      const mockCorruptId = new Types.ObjectId('650000000000000000000009');
      const doc1 = { _id: mockApprovedId, status: EntityStatusEnum.APPROVED };
      const docCorrupt = { _id: mockCorruptId, status: 'CORRUPT_STATUS' };

      sellingEntityRepo.model.find.mockReturnValue({
        session: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue([doc1, docCorrupt]),
      });

      await expect(
        service.assertEntitiesEligible([mockApprovedId, mockCorruptId]),
      ).rejects.toThrow(
        new BadRequestException('متجر البائع غير متاح للشراء'),
      );
    });

    it('should fail closed if session is in active transaction but updateMany is unavailable', async () => {
      const mockSession: any = {
        inTransaction: jest.fn().mockReturnValue(true),
      };
      (sellingEntityRepo.model as any).updateMany = undefined;

      await expect(
        service.assertEntitiesEligible([mockApprovedId], mockSession),
      ).rejects.toThrow(BadRequestException);
    });

    it('should fail closed if session is in active transaction and updateMany returns mismatched matchedCount', async () => {
      const mockSession: any = {
        inTransaction: jest.fn().mockReturnValue(true),
      };
      (sellingEntityRepo.model as any).updateMany = jest.fn().mockResolvedValue({ matchedCount: 0 });
      const doc1 = { _id: mockApprovedId, status: EntityStatusEnum.APPROVED };
      sellingEntityRepo.model.find.mockReturnValue({
        session: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue([doc1]),
      });

      await expect(
        service.assertEntitiesEligible([mockApprovedId], mockSession),
      ).rejects.toThrow(BadRequestException);
    });

    it('should execute fence write touch and succeed when session is in active transaction and all are eligible', async () => {
      const mockSession: any = {
        inTransaction: jest.fn().mockReturnValue(true),
      };
      (sellingEntityRepo.model as any).updateMany = jest.fn().mockResolvedValue({ matchedCount: 1 });
      const doc1 = { _id: mockApprovedId, status: EntityStatusEnum.APPROVED };
      sellingEntityRepo.model.find.mockReturnValue({
        session: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue([doc1]),
      });

      const res = await service.assertEntitiesEligible([mockApprovedId], mockSession);
      expect(res.size).toBe(1);
      expect((sellingEntityRepo.model as any).updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          _id: { $in: [mockApprovedId] },
          status: { $in: [EntityStatusEnum.APPROVED, EntityStatusEnum.ACTIVE] },
        }),
        expect.objectContaining({
          $set: expect.objectContaining({ concurrencyFence: expect.any(Types.ObjectId) }),
        }),
        { session: mockSession },
      );
    });
  });

  describe('getEligibleEntityIds', () => {
    it('should return cached IDs from Redis when cache hit', async () => {
      cacheService.get.mockResolvedValue([
        mockApprovedId.toString(),
        mockActiveId.toString(),
      ]);

      const ids = await service.getEligibleEntityIds();
      expect(ids).toHaveLength(2);
      expect(ids[0]).toEqual(mockApprovedId);
      expect(ids[1]).toEqual(mockActiveId);
      expect(sellingEntityRepo.model.find).not.toHaveBeenCalled();
    });

    it('should query MongoDB and populate Redis cache when cache miss', async () => {
      cacheService.get.mockResolvedValue(null);
      sellingEntityRepo.model.find.mockReturnValue({
        distinct: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue([mockApprovedId, mockActiveId]),
        }),
      });

      const ids = await service.getEligibleEntityIds();
      expect(ids).toHaveLength(2);
      expect(ids[0]).toEqual(mockApprovedId);
      expect(cacheService.set).toHaveBeenCalledWith(
        MerchantEligibilityService.CACHE_KEY,
        [mockApprovedId.toString(), mockActiveId.toString()],
        MerchantEligibilityService.CACHE_TTL_SECONDS,
      );
    });

    it('should safely fall back to DB query when Redis get throws an error', async () => {
      cacheService.get.mockRejectedValue(new Error('Redis connection failure'));
      sellingEntityRepo.model.find.mockReturnValue({
        distinct: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue([mockApprovedId]),
        }),
      });

      const ids = await service.getEligibleEntityIds();
      expect(ids).toHaveLength(1);
      expect(ids[0]).toEqual(mockApprovedId);
    });

    it('should safely return DB results when Redis set throws an error', async () => {
      cacheService.get.mockResolvedValue(null);
      sellingEntityRepo.model.find.mockReturnValue({
        distinct: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue([mockApprovedId]),
        }),
      });
      cacheService.set.mockRejectedValue(new Error('Redis write timeout'));

      const ids = await service.getEligibleEntityIds();
      expect(ids).toHaveLength(1);
      expect(ids[0]).toEqual(mockApprovedId);
    });
  });

  describe('invalidateEligibleEntitiesCache', () => {
    it('should call cacheService.del with the correct cache key', async () => {
      cacheService.del.mockResolvedValue(true);
      await service.invalidateEligibleEntitiesCache();
      expect(cacheService.del).toHaveBeenCalledWith(
        MerchantEligibilityService.CACHE_KEY,
      );
    });

    it('should catch Redis del error without throwing', async () => {
      cacheService.del.mockRejectedValue(new Error('Redis del failed'));
      await expect(
        service.invalidateEligibleEntitiesCache(),
      ).resolves.not.toThrow();
    });
  });
});
