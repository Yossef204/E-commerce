export const PAYMENT_PROVIDER_TOKEN = 'PAYMENT_PROVIDER_TOKEN';

export interface PaymentProcessParams {
  amount: number;
  currency: string;
  paymentMethod: string;
  customerId: string;
  orderId: string;
  paymentId?: string;
  attemptId?: string;
  merchantOrderReference?: string;
  idempotencyKey?: string;
  metadata?: Record<string, any>;
}

export interface PaymentProcessResult {
  success: boolean;
  transactionId: string;
  provider: string;
  status: 'CAPTURED' | 'FAILED' | 'PENDING';
  providerOrderId?: string;
  providerTransactionId?: string;
  merchantOrderReference?: string;
  attemptId?: string;
  rawResponse?: any;
  errorMessage?: string;
  isNetworkTimeout?: boolean;
}

export interface PaymentRefundParams {
  transactionId: string;
  amount?: number;
  reason?: string;
}

export interface PaymentRefundResult {
  success: boolean;
  refundId: string;
  status: 'REFUNDED' | 'FAILED' | 'UNKNOWN' | 'RECONCILIATION_REQUIRED';
  rawResponse?: any;
  errorMessage?: string;
  isNetworkTimeout?: boolean;
}

export interface IPaymentProvider {
  processPayment(params: PaymentProcessParams): Promise<PaymentProcessResult>;
  refundPayment(params: PaymentRefundParams): Promise<PaymentRefundResult>;
  getTransaction?(transactionId: string | number): Promise<any>;
  verifyWebhook(payload: any, signature: string): Promise<boolean>;
}

export type PaymentProviderInterface = IPaymentProvider;


