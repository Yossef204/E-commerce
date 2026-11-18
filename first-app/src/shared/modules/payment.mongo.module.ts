import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Payment, PaymentSchema } from '../../models/payment/payment.schema';
import { PaymentRepo } from '../../models/payment/payment.repository';
import {
  PaymentWebhookReceipt,
  PaymentWebhookReceiptSchema,
} from '../../models/payment/payment-webhook-receipt.schema';
import { PaymentWebhookReceiptRepo } from '../../models/payment/payment-webhook-receipt.repository';
import {
  PaymentOutbox,
  PaymentOutboxSchema,
} from '../../models/payment/payment-outbox.schema';
import { PaymentOutboxRepo } from '../../models/payment/payment-outbox.repository';
import {
  PaymentAttempt,
  PaymentAttemptSchema,
} from '../../models/payment/payment-attempt.schema';
import { PaymentAttemptRepo } from '../../models/payment/payment-attempt.repository';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Payment.name, schema: PaymentSchema },
      { name: PaymentWebhookReceipt.name, schema: PaymentWebhookReceiptSchema },
      { name: PaymentOutbox.name, schema: PaymentOutboxSchema },
      { name: PaymentAttempt.name, schema: PaymentAttemptSchema },
    ]),
  ],
  providers: [
    PaymentRepo,
    PaymentWebhookReceiptRepo,
    PaymentOutboxRepo,
    PaymentAttemptRepo,
  ],
  exports: [
    PaymentRepo,
    PaymentWebhookReceiptRepo,
    PaymentOutboxRepo,
    PaymentAttemptRepo,
  ],
})
export class PaymentMongoModule {}

