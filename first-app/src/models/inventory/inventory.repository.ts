
import { BadRequestException, Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { AbstractRepo } from '../abstract.repository';
import { Inventory, TInventory } from './inventory.schema';

export type InventoryUpdateOptions = Parameters<Model<TInventory>['updateOne']>[2];

@Injectable()
export class InventoryRepo extends AbstractRepo<TInventory> {
  private _lifecycleGuardEnabled: boolean | null = null;

  constructor(
    @InjectModel(Inventory.name) inventoryModel: Model<TInventory>,
    @Optional() private readonly configService?: ConfigService,
  ) {
    super(inventoryModel);
  }

  public isLifecycleGuardEnforced(): boolean {
    if (this._lifecycleGuardEnabled !== null) {
      return this._lifecycleGuardEnabled;
    }
    const envVal = process.env.INVENTORY_LIFECYCLE_GUARD_ENABLED;
    if (envVal === 'true' || envVal === '1') {
      return true;
    }
    if (this.configService) {
      const cfgVal = this.configService.get<string | boolean>('INVENTORY_LIFECYCLE_GUARD_ENABLED');
      return cfgVal === true || cfgVal === 'true' || cfgVal === '1';
    }
    return false;
  }

  public setLifecycleGuardEnabled(enabled: boolean | null): void {
    this._lifecycleGuardEnabled = enabled;
  }

  public get model(): Model<TInventory> {
    return this._model;
  }

  /**
   * Atomically add stock.
   * Increments the inventory version to support optimistic concurrency.
   * In enforced mode, requires an active variantId (variantId != null).
   */
  public async addStockAtomic(
    inventoryId: Types.ObjectId,
    quantity: number,
    options?: InventoryUpdateOptions,
  ): Promise<boolean> {
    if (!Number.isSafeInteger(quantity) || quantity <= 0 || quantity > Number.MAX_SAFE_INTEGER) {
      throw new BadRequestException('Quantity must be a positive safe integer');
    }
    const filter: Record<string, any> = {
      _id: inventoryId,
      availableStock: { $lte: Number.MAX_SAFE_INTEGER - quantity },
    };
    if (this.isLifecycleGuardEnforced()) {
      filter.variantId = { $ne: null };
    }
    const result = await this._model
      .updateOne(
        filter,
        {
          $inc: {
            availableStock: quantity,
            __v: 1,
          },
        },
        options,
      )
      .exec();

    return result.modifiedCount > 0;
  }

  /**
   * Set available stock only if the expected version still matches.
   * Returns modifiedCount = 0 when the record changed concurrently.
   * In enforced mode, requires an active variantId (variantId != null).
   */
  public async setStockAtomic(
    inventoryId: Types.ObjectId,
    expectedVersion: number,
    quantity: number,
    options?: InventoryUpdateOptions,
  ): Promise<boolean> {
    if (!Number.isSafeInteger(quantity) || quantity < 0 || quantity > Number.MAX_SAFE_INTEGER) {
      throw new BadRequestException('Quantity must be a non-negative safe integer');
    }
    const filter: Record<string, any> = {
      _id: inventoryId,
      __v: expectedVersion,
    };
    if (this.isLifecycleGuardEnforced()) {
      filter.variantId = { $ne: null };
    }
    const result = await this._model
      .updateOne(
        filter,
        {
          $set: {
            availableStock: quantity,
          },
          $inc: {
            __v: 1,
          },
        },
        options,
      )
      .exec();

    return result.modifiedCount > 0;
  }

  /**
   * Atomically restock inventory.
   * In enforced mode, requires an active variantId (variantId != null).
   */
  public async restockAtomic(
    sku: string,
    quantity: number,
    options?: InventoryUpdateOptions,
  ): Promise<boolean> {
    if (!Number.isSafeInteger(quantity) || quantity <= 0 || quantity > Number.MAX_SAFE_INTEGER) {
      throw new BadRequestException('Restock quantity must be a positive safe integer');
    }
    const filter: Record<string, any> = {
      sku,
      availableStock: { $lte: Number.MAX_SAFE_INTEGER - quantity },
    };
    if (this.isLifecycleGuardEnforced()) {
      filter.variantId = { $ne: null };
    }
    const result = await this._model
      .updateOne(
        filter,
        {
          $inc: {
            availableStock: quantity,
            __v: 1,
          },
        },
        options,
      )
      .exec();

    return result.modifiedCount > 0;
  }

  /**
   * Atomically reserve stock if sufficient quantity is available.
   */
  public async reserveStockAtomic(
    sku: string,
    quantity: number,
    options?: InventoryUpdateOptions,
  ): Promise<boolean> {
    if (!Number.isSafeInteger(quantity) || quantity <= 0 || quantity > Number.MAX_SAFE_INTEGER) {
      throw new BadRequestException('Reservation quantity must be a positive safe integer');
    }
    const result = await this._model
      .updateOne(
        {
          sku: sku.trim(),
          availableStock: { $gte: quantity },
          reservedStock: { $lte: Number.MAX_SAFE_INTEGER - quantity },
        },
        {
          $inc: {
            availableStock: -quantity,
            reservedStock: quantity,
            __v: 1,
          },
        },
        { ...options, upsert: false },
      )
      .exec();

    return result.modifiedCount > 0;
  }

  /**
   * Atomically release reserved stock back to available stock.
   */
  public async releaseStockAtomic(
    sku: string,
    quantity: number,
    options?: InventoryUpdateOptions,
  ): Promise<boolean> {
    if (!Number.isSafeInteger(quantity) || quantity <= 0 || quantity > Number.MAX_SAFE_INTEGER) {
      throw new BadRequestException('Release quantity must be a positive safe integer');
    }
    const result = await this._model
      .updateOne(
        {
          sku: sku.trim(),
          reservedStock: { $gte: quantity },
          availableStock: { $lte: Number.MAX_SAFE_INTEGER - quantity },
        },
        {
          $inc: {
            availableStock: quantity,
            reservedStock: -quantity,
            __v: 1,
          },
        },
        { ...options, upsert: false },
      )
      .exec();

    return result.modifiedCount > 0;
  }

  /**
   * Atomically commit reserved stock after payment confirmation.
   */
  public async commitStockAtomic(
    sku: string,
    quantity: number,
    options?: InventoryUpdateOptions,
  ): Promise<boolean> {
    if (!Number.isSafeInteger(quantity) || quantity <= 0 || quantity > Number.MAX_SAFE_INTEGER) {
      throw new BadRequestException('Commit quantity must be a positive safe integer');
    }
    const result = await this._model
      .updateOne(
        {
          sku: sku.trim(),
          reservedStock: { $gte: quantity },
        },
        {
          $inc: {
            reservedStock: -quantity,
            __v: 1,
          },
        },
        { ...options, upsert: false },
      )
      .exec();

    return result.modifiedCount > 0;
  }

  /**
   * Batch fetch inventories by product IDs for DataLoaders.
   */
  public async findByProductIds(
    productIds: (string | Types.ObjectId)[],
  ): Promise<TInventory[]> {
    const validIds = productIds
      .filter((id) => Boolean(id) && Types.ObjectId.isValid(id.toString()))
      .map((id) => new Types.ObjectId(id.toString()));

    if (validIds.length === 0) {
      return [];
    }

    return this._model
      .find({ productId: { $in: validIds } })
      .exec();
  }
}
