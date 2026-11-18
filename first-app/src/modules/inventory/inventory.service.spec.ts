import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';
import { InventoryService } from './inventory.service';
import { InventoryRepo } from '../../models/inventory/inventory.repository';

describe('InventoryService', () => {
  let service: InventoryService;
  let inventoryRepo: any;

  const mockInventoryId = new Types.ObjectId('650000000000000000000060');
  const mockProductId = new Types.ObjectId('650000000000000000000050');

  const mockInventory = {
    _id: mockInventoryId,
    productId: mockProductId,
    sku: 'TEST-SKU-1',
    availableStock: 25,
    reservedStock: 5,
  };

  beforeEach(async () => {
    inventoryRepo = {
      getOne: jest.fn().mockResolvedValue(null),
      getAll: jest.fn().mockResolvedValue([]),
      reserveStockAtomic: jest.fn().mockResolvedValue(true),
      releaseStockAtomic: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
      commitStockAtomic: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
      restockAtomic: jest.fn().mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        InventoryService,
        { provide: InventoryRepo, useValue: inventoryRepo },
      ],
    }).compile();

    service = module.get<InventoryService>(InventoryService);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('getInventoryBySku', () => {
    it('should return inventory document when found', async () => {
      inventoryRepo.getOne.mockResolvedValue(mockInventory);

      const result = await service.getInventoryBySku('TEST-SKU-1');

      expect(result).toEqual(mockInventory);
      expect(inventoryRepo.getOne).toHaveBeenCalledWith({ sku: 'TEST-SKU-1' });
    });

    it('should throw NotFoundException when inventory is not found', async () => {
      inventoryRepo.getOne.mockResolvedValue(null);

      await expect(service.getInventoryBySku('UNKNOWN-SKU')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('should throw BadRequestException for empty SKU', async () => {
      await expect(service.getInventoryBySku('')).rejects.toThrow(
        BadRequestException,
      );
    });
  });

  describe('atomic operations', () => {
    it('should delegate reserveStockAtomic to repo', async () => {
      const res = await service.reserveStockAtomic('TEST-SKU-1', 5);
      expect(res).toBe(true);
      expect(inventoryRepo.reserveStockAtomic).toHaveBeenCalledWith(
        'TEST-SKU-1',
        5,
      );
    });

    it('should delegate releaseStockAtomic to repo', async () => {
      await service.releaseStockAtomic('TEST-SKU-1', 2);
      expect(inventoryRepo.releaseStockAtomic).toHaveBeenCalledWith(
        'TEST-SKU-1',
        2,
      );
    });

    it('should delegate commitStockAtomic to repo', async () => {
      await service.commitStockAtomic('TEST-SKU-1', 2);
      expect(inventoryRepo.commitStockAtomic).toHaveBeenCalledWith(
        'TEST-SKU-1',
        2,
      );
    });

    it('should delegate restockAtomic to repo', async () => {
      await service.restockAtomic('TEST-SKU-1', 10);
      expect(inventoryRepo.restockAtomic).toHaveBeenCalledWith(
        'TEST-SKU-1',
        10,
      );
    });
  });
});
