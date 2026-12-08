export interface PayoutDisbursementRecipient {
  accountHolderName?: string;
  bankName?: string;
  iban?: string;
  swiftCode?: string;
  walletNumber?: string;
  instaPayAddress?: string;
}

export interface PayoutDisbursementRequest {
  payoutRequestId: string;
  sellingEntityId: string;
  amount: number;
  currency: string;
  channel: string; // 'BANK_ACCOUNT' | 'VODAFONE_CASH' | 'INSTAPAY'
  recipient: PayoutDisbursementRecipient;
  clientReferenceId: string;
}

export interface PayoutDisbursementResult {
  success: boolean;
  providerTransactionId?: string;
  status: 'COMPLETED' | 'PROCESSING' | 'FAILED';
  rawResponse?: any;
  errorMessage?: string;
  isAsynchronous: boolean;
}

export const PAYMOB_PAYOUT_AMOUNT_SUBUNIT_MULTIPLIER = 100; // TODO-CONFIRM-WITH-PAYMOB-DOCS: confirm whether Paymob Payout API/callback uses EGP or piasters

export interface IPayoutProvider {
  disburse(request: PayoutDisbursementRequest): Promise<PayoutDisbursementResult>;
  inquire(providerTransactionId: string, clientReferenceId?: string): Promise<PayoutDisbursementResult>;
  verifyCallbackSignature?(payload: any, signature: string, rawBody?: string | Buffer): boolean;
  isDisbursementEnabled?(): boolean;
}

export const PAYOUT_PROVIDER = 'PAYOUT_PROVIDER';
