import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import mongoose, { Document, Types } from 'mongoose';

export type TStockReservation = StockReservation & Document;

export enum StockReservationStatusEnum {
  RESERVED = 'RESERVED',
  COMMITTED = 'COMMITTED',
  RELEASED = 'RELEASED',
}

@Schema({ timestamps: true })
export class StockReservation {
  _id: Types.ObjectId;

  @Prop({
    type: String,
    required: true,
    unique: true,
    trim: true,
  })
  reservationId: string;

  @Prop({
    type: mongoose.Schema.Types.ObjectId,
    ref: 'MainOrder',
    required: true,
  })
  orderId: Types.ObjectId;

  @Prop({
    type: String,
    required: true,
    trim: true,
  })
  sku: string;

  @Prop({
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Product',
    required: true,
  })
  productId: Types.ObjectId;

  @Prop({
    type: Number,
    required: true,
    min: 1,
    validate: {
      validator: (v: number) => Number.isSafeInteger(v) && v > 0,
      message: 'Quantity must be a positive safe integer greater than zero',
    },
  })
  quantity: number;

  @Prop({
    type: String,
    enum: Object.values(StockReservationStatusEnum),
    default: StockReservationStatusEnum.RESERVED,
  })
  status: StockReservationStatusEnum;

  @Prop({
    type: Date,
    required: true,
    default: () => new Date(Date.now() + 15 * 60 * 1000),
  })
  expiresAt: Date;
}

export const StockReservationSchema =
  SchemaFactory.createForClass(StockReservation);

// 1. Unique compound index: enforces at most one reservation per order and SKU.
// Also covers queries filtering by leading prefix { orderId: 1 }.
StockReservationSchema.index({ orderId: 1, sku: 1 }, { unique: true });

// 2. Compound lifecycle index: optimizes active expiration scans and reconciliation.
// Matches query: { status: 'RESERVED', expiresAt: { $lte: cutoffDate } }
// Note: Active reservation records must NEVER have a MongoDB TTL index (expireAfterSeconds)
// because expired reservations must be read and reconciled by workers to restore inventory.
StockReservationSchema.index({ status: 1, expiresAt: 1 });
