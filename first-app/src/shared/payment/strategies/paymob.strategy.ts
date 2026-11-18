import { Injectable, Logger } from '@nestjs/common';
import { PaymentMethod } from '../enums/payment-method.enum';
import {
  IPaymentStrategy,
  ProcessPaymentDto,
  PaymentResult,
  RefundResult,
} from '../interfaces/payment-strategy.interface';
import { PaymobPaymentProvider } from '../providers/paymob.payment-provider';

@Injectable()
export class PaymobPaymentStrategy implements IPaymentStrategy {
  readonly method = PaymentMethod.PAYMOB;
  private readonly logger = new Logger(PaymobPaymentStrategy.name);

  constructor(private readonly paymobProvider: PaymobPaymentProvider) {}

  async processPayment(payload: ProcessPaymentDto): Promise<PaymentResult> {
    this.logger.log(
      `[PaymobStrategy] Processing ${payload.amount} ${payload.currency} for order ${payload.orderId}`,
    );

    const result = await this.paymobProvider.processPayment({
      amount: payload.amount,
      currency: payload.currency || 'EGP',
      paymentMethod: this.method,
      customerId: payload.customerId,
      orderId: payload.orderId,
      paymentId: payload.paymentId,
      attemptId: payload.attemptId,
      merchantOrderReference: payload.merchantOrderReference,
      idempotencyKey: payload.idempotencyKey,
      metadata: payload.metadata,
    });

    return {
      success: result.success,
      transactionId: result.transactionId,
      providerOrderId: result.providerOrderId,
      providerTransactionId: result.providerTransactionId,
      merchantOrderReference: result.merchantOrderReference,
      attemptId: result.attemptId,
      method: this.method,
      status: result.status,
      rawResponse: result.rawResponse,
      errorMessage: result.errorMessage,
      isNetworkTimeout: result.isNetworkTimeout,
    };
  }

  async refundPayment(transactionId: string, amount: number): Promise<RefundResult> {
    this.logger.log(`[PaymobStrategy] Refunding txn ${transactionId}, amount: ${amount}`);
    const result = await this.paymobProvider.refundPayment({
      transactionId,
      amount,
    });

    return {
      success: result.success,
      refundId: result.refundId,
      status: result.status,
      rawResponse: result.rawResponse,
      errorMessage: result.errorMessage,
    };
  }

  async verifyWebhook(signature: string, payload: any): Promise<boolean> {
    this.logger.log(`[PaymobStrategy] Validating Paymob HMAC signature via provider`);
    return this.paymobProvider.verifyWebhook(payload, signature);
  }
}
