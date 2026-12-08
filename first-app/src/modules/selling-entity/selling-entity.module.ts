import { Module } from '@nestjs/common';
import { SellingEntityController } from './selling-entity.controller';
import { MerchantController } from './merchant.controller';
import { SellingEntityService } from './selling-entity.service';
import { SellingEntityFactory } from './factory/selling-entity.factory';
import { SellingEntityMongoModule } from '../../shared/modules/selling-entity.mongo.module';
import { UserMongoModule } from '../../shared/modules/user.mongo.module';
import { ProductMongoModule } from '../../shared/modules/product.mongo.module';
import { OrderMongoModule } from '../../shared/modules/order.mongo.module';
import { EscrowMongoModule } from '../../shared/modules/escrow.mongo.module';
import { PayoutMongoModule } from '../../shared/modules/payout.mongo.module';
import { BrandMongoModule } from '../../shared/modules/brand.mongo.module';
import { VerificationDocumentMongoModule } from '../../shared/modules/verification-document.mongo.module';
import { FileUploadsModule } from '../../shared/file-uploads/file-uploads.module';
import { JwtModule } from '@nestjs/jwt';
import { PermissionsModule } from '../permissions/permissions.module';
import { CouponModule } from '../coupon/coupon.module';
import { SellerPayoutModule } from '../seller-payout/seller-payout.module';
import { AuditLogMongoModule } from '../../shared/modules/audit-log.mongo.module';

@Module({
  imports: [
    SellingEntityMongoModule,
    UserMongoModule,
    BrandMongoModule,
    VerificationDocumentMongoModule,
    FileUploadsModule,
    ProductMongoModule,
    OrderMongoModule,
    EscrowMongoModule,
    PayoutMongoModule,
    PermissionsModule,
    JwtModule,
    CouponModule,
    SellerPayoutModule,
    AuditLogMongoModule,
  ],
  controllers: [SellingEntityController, MerchantController],
  providers: [SellingEntityService, SellingEntityFactory],
  exports: [SellingEntityService],
})
export class SellingEntityModule {}
