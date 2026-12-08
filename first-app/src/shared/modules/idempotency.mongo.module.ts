import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import {
  IdempotencyRecord,
  IdempotencyRecordSchema,
} from '../../models/idempotency/idempotency-record.schema';
import { IdempotencyRecordRepo } from '../../models/idempotency/idempotency-record.repository';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: IdempotencyRecord.name, schema: IdempotencyRecordSchema },
    ]),
  ],
  providers: [IdempotencyRecordRepo],
  exports: [IdempotencyRecordRepo, MongooseModule],
})
export class IdempotencyMongoModule {}
