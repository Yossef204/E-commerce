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

export enum PayoutUnknownReasonEnum {
  PROVIDER_TIMEOUT = 'PROVIDER_TIMEOUT',
  PROVIDER_NETWORK_ERROR = 'PROVIDER_NETWORK_ERROR',
  HTTP_4XX_AMBIGUOUS = 'HTTP_4XX_AMBIGUOUS',
  HTTP_408 = 'HTTP_408',
  HTTP_409 = 'HTTP_409',
  HTTP_429 = 'HTTP_429',
  HTTP_5XX = 'HTTP_5XX',
  TEMP_NOT_FOUND = 'TEMP_NOT_FOUND',
  UNVERIFIED_PROVIDER_STATUS = 'UNVERIFIED_PROVIDER_STATUS',
  UNDOCUMENTED_PROVIDER_CONTRACT = 'UNDOCUMENTED_PROVIDER_CONTRACT',
  MISSING_CALLBACK_AMOUNT_OR_CURRENCY = 'MISSING_CALLBACK_AMOUNT_OR_CURRENCY',
  CONTRADICTORY_CALLBACK_PAYLOAD = 'CONTRADICTORY_CALLBACK_PAYLOAD',
  MALFORMED_PROVIDER_RESPONSE = 'MALFORMED_PROVIDER_RESPONSE',
}

export interface PayoutDisbursementResult {
  success: boolean;
  providerTransactionId?: string;
  status: 'COMPLETED' | 'PROCESSING' | 'FAILED';
  rawResponse?: any;
  errorMessage?: string;
  isAsynchronous: boolean;
  outcomeUnknown?: boolean;
  unknownReason?: PayoutUnknownReasonEnum;
  nonExecutionConfirmedByProvider?: boolean;
  deterministicPreExecutionRejection?: boolean;
}

export const PAYMOB_PAYOUT_AMOUNT_SUBUNIT_MULTIPLIER = 100; // TODO-CONFIRM-WITH-PAYMOB-DOCS: confirm whether Paymob Payout API/callback uses EGP or piasters

export interface IPayoutProvider {
  disburse(request: PayoutDisbursementRequest): Promise<PayoutDisbursementResult>;
  inquire(providerTransactionId: string, clientReferenceId?: string): Promise<PayoutDisbursementResult>;
  verifyCallbackSignature?(payload: any, signature: string, rawBody?: string | Buffer): boolean;
  isDisbursementEnabled?(): boolean;
  isCallbackSchemeConfirmed?(): boolean;
  isAmountUnitConfirmed?(): boolean;
  supportsAuthoritativeTerminalStatus?(): boolean;
  supportsAuthoritativeNonExecutionCheck?(): boolean;
  supportsDeterministicPreExecutionRejection?(): boolean;
  supportsKnownPendingStatus?(): boolean;
}

export const PAYOUT_PROVIDER = 'PAYOUT_PROVIDER';
