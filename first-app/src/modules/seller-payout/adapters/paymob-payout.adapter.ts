import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';
import {
  IPayoutProvider,
  PayoutDisbursementRequest,
  PayoutDisbursementResult,
  PayoutUnknownReasonEnum,
} from '../interfaces/payout-provider.interface';

export function sanitizeProviderErrorString(input: string, maxLen = 200): string {
  const redacted = input
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]')
    .replace(/Token\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Token [REDACTED]')
    .replace(/\b[A-Z]{2}\d{2}[A-Z0-9]{10,30}\b/gi, '[REDACTED_IBAN]')
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[REDACTED_EMAIL]')
    .replace(/(?:\+?\d[\d\s-]{7,15}\d)/g, '[REDACTED_PHONE]');
  return redacted.slice(0, maxLen);
}

@Injectable()
export class PaymobPayoutAdapter implements IPayoutProvider {
  // Set to true ONLY after Paymob's official Payout specs are independently confirmed and implemented.
  private static readonly OFFICIAL_PAYOUT_HMAC_IMPLEMENTED = false;
  private static readonly OFFICIAL_PAYOUT_AMOUNT_UNIT_IMPLEMENTED = false;
  private static readonly OFFICIAL_PAYOUT_TERMINAL_STATUS_IMPLEMENTED = false;
  private static readonly OFFICIAL_PAYOUT_NON_EXECUTION_IMPLEMENTED = false;
  private static readonly OFFICIAL_PAYOUT_PRE_EXEC_REJECTION_IMPLEMENTED = false;
  private readonly logger = new Logger(PaymobPayoutAdapter.name);

  constructor(private readonly configService: ConfigService) {}

  private get apiKey(): string {
    return this.configService.get<string>('paymob.payoutApiKey') || '';
  }

  private get baseUrl(): string {
    return (
      this.configService.get<string>('paymob.payoutBaseUrl') ||
      'https://payouts.paymob.com/api/v1'
    );
  }

  private get hmacSecret(): string {
    return this.configService.get<string>('paymob.payoutHmacSecret') || '';
  }

  public isDisbursementEnabled(): boolean {
    return this.isCallbackSchemeConfirmed() && this.isAmountUnitConfirmed();
  }

  public isAmountUnitConfirmed(): boolean {
    return PaymobPayoutAdapter.OFFICIAL_PAYOUT_AMOUNT_UNIT_IMPLEMENTED;
  }

  public isCallbackSchemeConfirmed(): boolean {
    if (!PaymobPayoutAdapter.OFFICIAL_PAYOUT_HMAC_IMPLEMENTED) {
      return false;
    }
    const isProd = process.env.NODE_ENV === 'production';
    if (!isProd) return true;
    return this.configService.get<string>('PAYMOB_PAYOUT_CALLBACK_VERIFIED') === 'true' ||
      process.env.PAYMOB_PAYOUT_CALLBACK_VERIFIED === 'true';
  }

  public supportsAuthoritativeTerminalStatus(): boolean {
    return PaymobPayoutAdapter.OFFICIAL_PAYOUT_TERMINAL_STATUS_IMPLEMENTED;
  }

  public supportsAuthoritativeNonExecutionCheck(): boolean {
    return PaymobPayoutAdapter.OFFICIAL_PAYOUT_NON_EXECUTION_IMPLEMENTED;
  }

  public supportsDeterministicPreExecutionRejection(): boolean {
    return PaymobPayoutAdapter.OFFICIAL_PAYOUT_PRE_EXEC_REJECTION_IMPLEMENTED;
  }

  public supportsKnownPendingStatus(): boolean {
    return false;
  }

  public sanitizeProviderData(input: any): any {
    if (typeof input === 'string') {
      return sanitizeProviderErrorString(input, 200);
    }
    if (!input || typeof input !== 'object') {
      return input;
    }
    const sensitiveKeys = new Set([
      'iban', 'walletnumber', 'wallet_number', 'phone', 'phonenumber', 'phone_number',
      'msisdn', 'address', 'full_name', 'fullname', 'swift_code', 'swiftcode',
      'accountnumber', 'account_number', 'token', 'secret', 'apikey', 'api_key',
      'authorization', 'password', 'instapayaddress', 'ipa', 'email',
    ]);
    const out: Record<string, any> = Array.isArray(input) ? [] : {};
    for (const [k, v] of Object.entries(input)) {
      if (sensitiveKeys.has(k.toLowerCase())) {
        out[k] = '[REDACTED]';
      } else if (typeof v === 'string') {
        out[k] = sanitizeProviderErrorString(v, 200);
      } else if (v && typeof v === 'object') {
        out[k] = this.sanitizeProviderData(v);
      } else {
        out[k] = v;
      }
    }
    return out;
  }

  private classifyHttpErrorOutcome(
    httpStatus: number,
    isInquiry: boolean,
    sanitizedErr?: any,
  ): PayoutDisbursementResult {
    let unknownReason: PayoutUnknownReasonEnum = PayoutUnknownReasonEnum.HTTP_5XX;
    if (httpStatus === 404 && isInquiry) {
      unknownReason = PayoutUnknownReasonEnum.TEMP_NOT_FOUND;
    } else if (httpStatus === 408) {
      unknownReason = PayoutUnknownReasonEnum.HTTP_408;
    } else if (httpStatus === 409) {
      unknownReason = PayoutUnknownReasonEnum.HTTP_409;
    } else if (httpStatus === 429) {
      unknownReason = PayoutUnknownReasonEnum.HTTP_429;
    } else if (httpStatus >= 400 && httpStatus < 500) {
      unknownReason = PayoutUnknownReasonEnum.HTTP_4XX_AMBIGUOUS;
    }

    return {
      success: false,
      status: 'PROCESSING',
      isAsynchronous: true,
      outcomeUnknown: true,
      unknownReason,
      ...(httpStatus === 404 && isInquiry ? { nonExecutionConfirmedByProvider: false } : {}),
      errorMessage: sanitizeProviderErrorString(
        `Paymob ${isInquiry ? 'inquiry' : 'disbursement'} returned HTTP ${httpStatus}`,
      ),
      ...(sanitizedErr !== undefined ? { rawResponse: sanitizedErr } : {}),
    };
  }

  private classify2xxOutcome(data: any, _isBank: boolean): PayoutDisbursementResult {
    if (!data || typeof data !== 'object') {
      return {
        success: false,
        status: 'PROCESSING',
        isAsynchronous: true,
        outcomeUnknown: true,
        unknownReason: PayoutUnknownReasonEnum.MALFORMED_PROVIDER_RESPONSE,
        rawResponse: this.sanitizeProviderData(data),
      };
    }

    const providerTxId =
      data?.id?.toString() || data?.transaction_id?.toString() || data?.disbursement_id?.toString();
    const rawStatus = (data?.status || data?.txn_status || '').toString().trim().toUpperCase();
    const sanitizedData = this.sanitizeProviderData(data);

    const terminalSuccess = ['SUCCESS', 'SUCCESSFUL', 'PAID', 'SETTLED'].includes(rawStatus);
    const terminalFailed = ['FAILED', 'REJECTED', 'CANCELLED', 'DECLINED'].includes(rawStatus);
    const explicitPending = ['PENDING', 'PROCESSING', 'IN_PROGRESS'].includes(rawStatus);

    if (terminalSuccess && this.supportsAuthoritativeTerminalStatus()) {
      return {
        success: true,
        providerTransactionId: providerTxId,
        status: 'COMPLETED',
        isAsynchronous: false,
        outcomeUnknown: false,
        rawResponse: sanitizedData,
      };
    }

    if (terminalFailed && this.supportsAuthoritativeTerminalStatus()) {
      return {
        success: false,
        providerTransactionId: providerTxId,
        status: 'FAILED',
        isAsynchronous: false,
        outcomeUnknown: false,
        rawResponse: sanitizedData,
      };
    }

    if (explicitPending && this.supportsKnownPendingStatus()) {
      return {
        success: true,
        providerTransactionId: providerTxId,
        status: 'PROCESSING',
        isAsynchronous: true,
        outcomeUnknown: false,
        rawResponse: sanitizedData,
      };
    }

    const unknownReason =
      rawStatus === 'APPROVED' || rawStatus === 'ERROR'
        ? PayoutUnknownReasonEnum.UNVERIFIED_PROVIDER_STATUS
        : terminalSuccess || terminalFailed || explicitPending
          ? PayoutUnknownReasonEnum.UNDOCUMENTED_PROVIDER_CONTRACT
          : rawStatus
            ? PayoutUnknownReasonEnum.UNVERIFIED_PROVIDER_STATUS
            : PayoutUnknownReasonEnum.MALFORMED_PROVIDER_RESPONSE;

    return {
      success: false,
      providerTransactionId: providerTxId,
      status: 'PROCESSING',
      isAsynchronous: true,
      outcomeUnknown: true,
      unknownReason,
      rawResponse: sanitizedData,
    };
  }

  private async fetchWithTimeout(url: string, init: RequestInit, timeoutMs = 15000): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(url, { ...init, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Execute external disbursement via Paymob Payout (Paymob Send)
   */
  async disburse(request: PayoutDisbursementRequest): Promise<PayoutDisbursementResult> {
    if (!this.isDisbursementEnabled()) {
      this.logger.error(
        `[PaymobPayoutAdapter] Payout disbursement disabled in production until PAYMOB_PAYOUT_CALLBACK_VERIFIED=true and amount unit is confirmed`,
      );
      return {
        success: false,
        status: 'FAILED',
        isAsynchronous: false,
        errorMessage: 'Payout disbursement is disabled in production until callback signing scheme and amount unit are confirmed',
      };
    }

    const key = this.apiKey;
    if (!key) {
      this.logger.warn(
        `[PaymobPayoutAdapter] External credentials not configured. Disbursement blocked for PayoutRequest #${request.payoutRequestId}`,
      );
      return {
        success: false,
        status: 'FAILED',
        isAsynchronous: false,
        errorMessage: 'Paymob Payout credentials not configured in environment',
      };
    }

    const isBank = request.channel === 'BANK_ACCOUNT';
    const isWallet = request.channel === 'VODAFONE_CASH';
    const isInstaPay = request.channel === 'INSTAPAY';

    const payload: Record<string, any> = {
      client_reference_id: request.clientReferenceId,
      amount: request.amount,
      currency: request.currency || 'EGP',
    };

    if (isBank) {
      payload.disbursement_type = 'bank_account';
      payload.bank_account = {
        full_name: request.recipient.accountHolderName,
        bank_name: request.recipient.bankName,
        iban: request.recipient.iban,
        swift_code: request.recipient.swiftCode,
      };
    } else if (isWallet) {
      payload.disbursement_type = 'wallet';
      payload.wallet = {
        msisdn: request.recipient.walletNumber,
      };
    } else if (isInstaPay) {
      payload.disbursement_type = 'instapay';
      payload.instapay = {
        address: request.recipient.instaPayAddress,
      };
    }

    try {
      this.logger.log(
        `[PaymobPayoutAdapter] Initiating Paymob disbursement for ${request.amount} EGP via ${request.channel} [Ref: ${request.clientReferenceId}]`,
      );

      const timeoutMs = Number(this.configService.get<string>('PAYMOB_PAYOUT_TIMEOUT_MS') || 15000);
      const response = await this.fetchWithTimeout(
        `${this.baseUrl}/disbursement`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Token ${key}`,
          },
          body: JSON.stringify(payload),
        },
        timeoutMs,
      );

      if (!response.ok) {
        const errorText = await response.text();
        const sanitizedErr = this.sanitizeProviderData(errorText);
        this.logger.error(
          `[PaymobPayoutAdapter] Disbursement non-OK HTTP ${response.status}`,
        );
        return this.classifyHttpErrorOutcome(response.status, false, sanitizedErr);
      }

      const data = await response.json();
      return this.classify2xxOutcome(data, isBank);
    } catch (err: any) {
      const safeMsg = sanitizeProviderErrorString(err?.message || 'Unknown error');
      const isTimeout = err?.name === 'AbortError' || /timeout|ETIMEDOUT|aborted/i.test(safeMsg);
      this.logger.error(
        `[PaymobPayoutAdapter] Network or communication error during disbursement: ${safeMsg}`,
      );
      return {
        success: false,
        status: 'PROCESSING',
        isAsynchronous: true,
        outcomeUnknown: true,
        unknownReason: isTimeout
          ? PayoutUnknownReasonEnum.PROVIDER_TIMEOUT
          : PayoutUnknownReasonEnum.PROVIDER_NETWORK_ERROR,
        errorMessage: `Ambiguous network response: ${safeMsg}`,
      };
    }
  }

  /**
   * Query status of an inflight disbursement
   */
  async inquire(providerTransactionId: string, clientReferenceId?: string): Promise<PayoutDisbursementResult> {
    const key = this.apiKey;
    if (!key) {
      return {
        success: false,
        status: 'PROCESSING',
        isAsynchronous: true,
        errorMessage: 'Paymob Payout credentials not configured',
      };
    }

    if (!providerTransactionId && !clientReferenceId) {
      return {
        success: false,
        status: 'PROCESSING',
        isAsynchronous: true,
        errorMessage: 'Missing inquiry reference',
      };
    }

    try {
      const timeoutMs = Number(this.configService.get<string>('PAYMOB_PAYOUT_TIMEOUT_MS') || 15000);
      const url = providerTransactionId
        ? `${this.baseUrl}/disbursement/${encodeURIComponent(providerTransactionId)}${clientReferenceId ? `?client_reference_id=${encodeURIComponent(clientReferenceId)}` : ''}`
        : `${this.baseUrl}/disbursement?client_reference_id=${encodeURIComponent(clientReferenceId!)}`;
      const response = await this.fetchWithTimeout(
        url,
        {
          method: 'GET',
          headers: {
            Authorization: `Token ${key}`,
          },
        },
        timeoutMs,
      );

      if (!response.ok) {
        return this.classifyHttpErrorOutcome(response.status, true);
      }

      const data = await response.json();
      return this.classify2xxOutcome(data, false);
    } catch (err: any) {
      const safeMsg = sanitizeProviderErrorString(err?.message || 'Unknown error');
      const isTimeout = err?.name === 'AbortError' || /timeout|ETIMEDOUT|aborted/i.test(safeMsg);
      return {
        success: false,
        status: 'PROCESSING',
        isAsynchronous: true,
        outcomeUnknown: true,
        unknownReason: isTimeout
          ? PayoutUnknownReasonEnum.PROVIDER_TIMEOUT
          : PayoutUnknownReasonEnum.PROVIDER_NETWORK_ERROR,
        errorMessage: `Inquiry network error: ${safeMsg}`,
      };
    }
  }

  /**
   * Cryptographic verification of asynchronous payout callback webhook.
   * Requires original raw request bytes (never JSON.stringify fallback) and confirmed HMAC scheme.
   */
  verifyCallbackSignature(payload: any, signature: string, rawBody?: string | Buffer): boolean {
    if (!this.isCallbackSchemeConfirmed()) {
      this.logger.warn('[PaymobPayoutAdapter] Payout callback verification disabled in production until official HMAC spec is confirmed');
      return false;
    }
    const secret = this.hmacSecret;
    if (!secret || !signature) {
      this.logger.warn('[PaymobPayoutAdapter] Missing HMAC secret or signature for payout callback');
      return false;
    }
    if (!rawBody || (typeof rawBody === 'string' && rawBody.length === 0) || (Buffer.isBuffer(rawBody) && rawBody.length === 0)) {
      this.logger.warn('[PaymobPayoutAdapter] Missing rawBody for payout callback signature verification');
      return false;
    }

    try {
      const rawBuffer = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody, 'utf8');
      const computed = crypto
        .createHmac('sha512', secret)
        .update(rawBuffer)
        .digest('hex');

      const expectedBuf = Buffer.from(computed, 'utf8');
      const actualBuf = Buffer.from(signature, 'utf8');
      if (expectedBuf.length !== actualBuf.length) {
        return false;
      }

      return crypto.timingSafeEqual(expectedBuf, actualBuf);
    } catch {
      return false;
    }
  }
}
