import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { InventoryRepo } from '../../models/inventory/inventory.repository';
import {
  Inventory,
  InventorySchema,
} from '../../models/inventory/inventory.schema';
import { StockReservationRepo } from '../../models/inventory/stock-reservation.repository';
import {
  StockReservation,
  StockReservationSchema,
} from '../../models/inventory/stock-reservation.schema';

@Module({
  imports: [
    MongooseModule.forFeature([
      {
        name: Inventory.name,
        schema: InventorySchema,
      },
      {
        name: StockReservation.name,
        schema: StockReservationSchema,
      },
    ]),
  ],
  controllers: [],
  providers: [InventoryRepo, StockReservationRepo],
  exports: [InventoryRepo, StockReservationRepo],
})
export class InventoryMongoModule {}
