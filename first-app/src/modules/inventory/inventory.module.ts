import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import {
  Inventory,
  InventorySchema,
} from '../../models/inventory/inventory.schema';
import { InventoryRepo } from '../../models/inventory/inventory.repository';
import { InventoryService } from './inventory.service';
import {
  StockReservation,
  StockReservationSchema,
} from '../../models/inventory/stock-reservation.schema';
import { StockReservationRepo } from '../../models/inventory/stock-reservation.repository';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Inventory.name, schema: InventorySchema },
      { name: StockReservation.name, schema: StockReservationSchema },
    ]),
  ],
  providers: [InventoryRepo, StockReservationRepo, InventoryService],
  exports: [InventoryRepo, StockReservationRepo, InventoryService],
})
export class InventoryModule {}
