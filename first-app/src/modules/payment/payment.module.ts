import { Module, OnModuleInit } from '@nestjs/common';
import { validateProductionPaymentConfig } from '../../common/utils/production-payment-guard.util';
import { JwtModule } from '@nestjs/jwt';
import { PaymentMongoModule } from '../../shared/modules/payment.mongo.module';
import { EscrowMongoModule } from '../../shared/modules/escrow.mongo.module';
import { PayoutMongoModule } from '../../shared/modules/payout.mongo.module';
import { LedgerMongoModule } from '../../shared/modules/ledger.mongo.module';
import { OrderMongoModule } from '../../shared/modules/order.mongo.module';
import { SellingEntityMongoModule } from '../../shared/modules/selling-entity.mongo.module';
import { UserMongoModule } from '../../shared/modules/user.mongo.module';
import { InventoryMongoModule } from '../../shared/modules/inventory.mongo.module';
import { PaymentService } from './payment.service';
import { PaymobService } from './paymob.service';
import { PaymentController } from './payment.controller';
import { PaymentFactory } from './factory/payment.factory';

import { PaymentWebhookController } from './payment-webhook.controller';
import { SharedPaymentModule } from '../../shared/payment/shared-payment.module';
import { PaymentOutboxService } from './payment-outbox.service';
import { DuplicateCaptureRefundService } from './duplicate-capture-refund.service';
import { PaymentReconciliationService } from './payment-reconciliation.service';

@Module({
  imports: [
    PaymentMongoModule,
    EscrowMongoModule,
    PayoutMongoModule,
    LedgerMongoModule,
    OrderMongoModule,
    SellingEntityMongoModule,
    UserMongoModule,
    InventoryMongoModule,
    SharedPaymentModule,
    JwtModule,
  ],
  controllers: [PaymentController, PaymentWebhookController],
  providers: [
    PaymentService,
    PaymentFactory,
    PaymobService,
    PaymentOutboxService,
    DuplicateCaptureRefundService,
    PaymentReconciliationService,
  ],
  exports: [
    PaymentService,
    PaymobService,
    PaymentOutboxService,
    DuplicateCaptureRefundService,
    PaymentReconciliationService,
  ],
})
export class PaymentModule implements OnModuleInit {
  onModuleInit(): void {
    validateProductionPaymentConfig();
  }
}
