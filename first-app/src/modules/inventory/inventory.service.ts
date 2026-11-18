import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Types } from 'mongoose';
import { InventoryRepo } from '../../models/inventory/inventory.repository';

@Injectable()
export class InventoryService {
  constructor(private readonly inventoryRepo: InventoryRepo) {}

  async getInventoryBySku(sku: string) {
    if (!sku || !sku.trim()) {
      throw new BadRequestException('SKU must be provided');
    }
    const inventory = await this.inventoryRepo.getOne({ sku: sku.trim() });
    if (!inventory) {
      throw new NotFoundException(`Inventory for SKU "${sku}" not found`);
    }
    return inventory;
  }

  async getInventoryByProductId(productId: string | Types.ObjectId) {
    if (!Types.ObjectId.isValid(productId.toString())) {
      throw new BadRequestException('Invalid product ID');
    }
    return this.inventoryRepo.getAll({
      productId: new Types.ObjectId(productId.toString()),
    });
  }

  async reserveStockAtomic(sku: string, quantity: number): Promise<boolean> {
    if (!sku || quantity <= 0) {
      throw new BadRequestException('Valid SKU and positive quantity required');
    }
    return this.inventoryRepo.reserveStockAtomic(sku.trim(), quantity);
  }

  async releaseStockAtomic(sku: string, quantity: number) {
    if (!sku || quantity <= 0) {
      throw new BadRequestException('Valid SKU and positive quantity required');
    }
    return this.inventoryRepo.releaseStockAtomic(sku.trim(), quantity);
  }

  async commitStockAtomic(sku: string, quantity: number) {
    if (!sku || quantity <= 0) {
      throw new BadRequestException('Valid SKU and positive quantity required');
    }
    return this.inventoryRepo.commitStockAtomic(sku.trim(), quantity);
  }

  async restockAtomic(sku: string, quantity: number) {
    if (!sku || quantity <= 0) {
      throw new BadRequestException('Valid SKU and positive quantity required');
    }
    return this.inventoryRepo.restockAtomic(sku.trim(), quantity);
  }
}
