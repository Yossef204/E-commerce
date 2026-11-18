
import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { AbstractRepo } from '../abstract.repository';
import { Inventory, TInventory } from './inventory.schema';

export type InventoryUpdateOptions = Parameters<Model<TInventory>['updateOne']>[2];

@Injectable()
export class InventoryRepo extends AbstractRepo<TInventory> {
  constructor(@InjectModel(Inventory.name) inventoryModel: Model<TInventory>) {
    super(inventoryModel);
  }

  public get model(): Model<TInventory> {
    return this._model;
  }

  /**
   * Atomically add stock.
   * Increments the inventory version to support optimistic concurrency.
   */
  public async addStockAtomic(
    inventoryId: Types.ObjectId,
    quantity: number,
    options?: InventoryUpdateOptions,
  ): Promise<boolean> {
    if (!Number.isSafeInteger(quantity) || quantity <= 0 || quantity > Number.MAX_SAFE_INTEGER) {
      throw new BadRequestException('Quantity must be a positive safe integer');
    }
    const result = await this._model
      .updateOne(
        {
          _id: inventoryId,
          availableStock: { $lte: Number.MAX_SAFE_INTEGER - quantity },
        },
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
    const result = await this._model
      .updateOne(
        {
          _id: inventoryId,
          __v: expectedVersion,
        },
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
   */
  public async restockAtomic(
    sku: string,
    quantity: number,
    options?: InventoryUpdateOptions,
  ): Promise<boolean> {
    if (!Number.isSafeInteger(quantity) || quantity <= 0 || quantity > Number.MAX_SAFE_INTEGER) {
      throw new BadRequestException('Restock quantity must be a positive safe integer');
    }
    const result = await this._model
      .updateOne(
        {
          sku,
          availableStock: { $lte: Number.MAX_SAFE_INTEGER - quantity },
        },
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
