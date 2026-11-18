import { PaymentMethod } from '../enums/payment-method.enum';

export interface ProcessPaymentDto {
  amount: number;
  currency: string;
  customerId: string;
  orderId: string;
  paymentId?: string;
  attemptId?: string;
  merchantOrderReference?: string;
  idempotencyKey?: string;
  walletNumber?: string;
  transferReference?: string;
  metadata?: Record<string, any>;
}

export interface PaymentResult {
  success: boolean;
  transactionId: string;
  method: PaymentMethod;
  status: 'CAPTURED' | 'FAILED' | 'PENDING';
  providerOrderId?: string;
  providerTransactionId?: string;
  merchantOrderReference?: string;
  attemptId?: string;
  rawResponse?: any;
  errorMessage?: string;
  isNetworkTimeout?: boolean;
}

export interface RefundResult {
  success: boolean;
  refundId: string;
  status: 'REFUNDED' | 'FAILED' | 'UNKNOWN' | 'RECONCILIATION_REQUIRED';
  rawResponse?: any;
  errorMessage?: string;
}

export interface IPaymentStrategy {
  readonly method: PaymentMethod;
  processPayment(payload: ProcessPaymentDto): Promise<PaymentResult>;
  refundPayment(transactionId: string, amount: number): Promise<RefundResult>;
  verifyWebhook(signature: string, payload: any): Promise<boolean>;
}

