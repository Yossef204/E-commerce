import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, QueryOptions, Types } from 'mongoose';
import { AbstractRepo } from '../abstract.repository';
import {
  StockReservation,
  StockReservationStatusEnum,
  TStockReservation,
} from './stock-reservation.schema';

@Injectable()
export class StockReservationRepo extends AbstractRepo<TStockReservation> {
  constructor(
    @InjectModel(StockReservation.name)
    reservationModel: Model<TStockReservation>,
  ) {
    super(reservationModel);
  }

  /**
   * Atomically transitions a reservation from RESERVED to COMMITTED.
   * Conditional update ensures a reservation is committed at most once.
   */
  public async commitReservationAtomic(
    orderId: Types.ObjectId | string,
    sku: string,
    options?: QueryOptions<TStockReservation>,
  ): Promise<TStockReservation | null> {
    const oId = new Types.ObjectId(orderId.toString());
    const queryOptions: QueryOptions<TStockReservation> = {
      ...options,
      returnDocument: 'after',
      upsert: false,
    };

    return this._model
      .findOneAndUpdate(
        {
          orderId: oId,
          sku: sku.trim(),
          status: StockReservationStatusEnum.RESERVED,
        },
        {
          $set: {
            status: StockReservationStatusEnum.COMMITTED,
          },
        },
        queryOptions,
      )
      .exec();
  }

  /**
   * Atomically transitions a reservation from RESERVED to RELEASED.
   * Conditional update ensures a reservation is released at most once.
   */
  public async releaseReservationAtomic(
    orderId: Types.ObjectId | string,
    sku: string,
    options?: QueryOptions<TStockReservation>,
  ): Promise<TStockReservation | null> {
    const oId = new Types.ObjectId(orderId.toString());
    const queryOptions: QueryOptions<TStockReservation> = {
      ...options,
      returnDocument: 'after',
      upsert: false,
    };

    return this._model
      .findOneAndUpdate(
        {
          orderId: oId,
          sku: sku.trim(),
          status: StockReservationStatusEnum.RESERVED,
        },
        {
          $set: {
            status: StockReservationStatusEnum.RELEASED,
          },
        },
        queryOptions,
      )
      .exec();
  }

  /**
   * Finds all active (RESERVED) reservations for a specific order.
   */
  public async findActiveByOrderId(
    orderId: Types.ObjectId | string,
    options?: QueryOptions<TStockReservation>,
  ): Promise<TStockReservation[]> {
    const oId = new Types.ObjectId(orderId.toString());
    return this._model
      .find(
        {
          orderId: oId,
          status: StockReservationStatusEnum.RESERVED,
        },
        null,
        options,
      )
      .exec();
  }

  /**
   * Finds expired active reservations for background cleanup.
   * Supports batch limit to prevent unbounded memory growth.
   */
  public async findExpiredReservations(
    cutoffDate: Date = new Date(),
    limit: number = 100,
    options?: QueryOptions<TStockReservation>,
  ): Promise<TStockReservation[]> {
    return this._model
      .find(
        {
          status: StockReservationStatusEnum.RESERVED,
          expiresAt: { $lte: cutoffDate },
        },
        null,
        { ...options, limit, sort: { expiresAt: 1, _id: 1 } },
      )
      .exec();
  }
}
