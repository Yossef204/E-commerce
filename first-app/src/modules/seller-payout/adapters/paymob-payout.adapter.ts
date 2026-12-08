import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';
import {
  IPayoutProvider,
  PayoutDisbursementRequest,
  PayoutDisbursementResult,
} from '../interfaces/payout-provider.interface';

@Injectable()
export class PaymobPayoutAdapter implements IPayoutProvider {
  // Set to true ONLY after Paymob's official Payout HMAC & amount-unit specs are confirmed and implemented.
  private static readonly OFFICIAL_PAYOUT_HMAC_IMPLEMENTED = false;
  private static readonly OFFICIAL_PAYOUT_AMOUNT_UNIT_IMPLEMENTED = false;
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

  private isAmountUnitConfirmed(): boolean {
    if (!PaymobPayoutAdapter.OFFICIAL_PAYOUT_AMOUNT_UNIT_IMPLEMENTED) {
      return false;
    }
    return true;
  }

  private isCallbackSchemeConfirmed(): boolean {
    if (!PaymobPayoutAdapter.OFFICIAL_PAYOUT_HMAC_IMPLEMENTED) {
      return false;
    }
    const isProd = process.env.NODE_ENV === 'production';
    if (!isProd) return true;
    return this.configService.get<string>('PAYMOB_PAYOUT_CALLBACK_VERIFIED') === 'true' ||
      process.env.PAYMOB_PAYOUT_CALLBACK_VERIFIED === 'true';
  }

  private sanitizeProviderData(input: any): any {
    if (!input || typeof input !== 'object') {
      return typeof input === 'string' ? input.slice(0, 500) : input;
    }
    const sensitiveKeys = new Set([
      'iban', 'walletnumber', 'wallet_number', 'phone', 'phonenumber', 'phone_number',
      'accountnumber', 'account_number', 'token', 'secret', 'apikey', 'api_key',
      'authorization', 'password', 'instapayaddress', 'ipa',
    ]);
    const out: Record<string, any> = Array.isArray(input) ? [] : {};
    for (const [k, v] of Object.entries(input)) {
      if (sensitiveKeys.has(k.toLowerCase())) {
        out[k] = '[REDACTED]';
      } else if (v && typeof v === 'object') {
        out[k] = this.sanitizeProviderData(v);
      } else {
        out[k] = v;
      }
    }
    return out;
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
          `[PaymobPayoutAdapter] Disbursement rejected (${response.status})`,
        );
        return {
          success: false,
          status: response.status >= 400 && response.status < 500 ? 'FAILED' : 'PROCESSING',
          isAsynchronous: response.status >= 500,
          errorMessage: `Paymob disbursement rejected (${response.status})`,
          rawResponse: sanitizedErr,
        };
      }

      const data = await response.json();
      const providerTxId = data?.id?.toString() || data?.transaction_id?.toString() || data?.disbursement_id?.toString();

      if (isBank) {
        return {
          success: true,
          providerTransactionId: providerTxId,
          status: 'PROCESSING',
          isAsynchronous: true,
          rawResponse: this.sanitizeProviderData(data),
        };
      }

      const rawStatus = (data?.status || data?.txn_status || '').toString().toUpperCase();
      const isCompleted = ['SUCCESS', 'SUCCESSFUL', 'PAID', 'APPROVED'].includes(rawStatus);
      const isFailed = ['FAILED', 'REJECTED', 'CANCELLED', 'ERROR', 'DECLINED'].includes(rawStatus);
      return {
        success: isCompleted,
        providerTransactionId: providerTxId,
        status: isCompleted ? 'COMPLETED' : isFailed ? 'FAILED' : 'PROCESSING',
        isAsynchronous: !isCompleted && !isFailed,
        rawResponse: this.sanitizeProviderData(data),
      };
    } catch (err: any) {
      this.logger.error(
        `[PaymobPayoutAdapter] Network or communication error during disbursement: ${err.message}`,
      );
      // In case of ambiguous timeout/network failure, remain in PROCESSING to avoid duplicate transfers
      return {
        success: false,
        status: 'PROCESSING',
        isAsynchronous: true,
        errorMessage: `Ambiguous network response: ${err.message}`,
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
        return {
          success: false,
          status: 'PROCESSING',
          isAsynchronous: true,
          errorMessage: `Paymob inquiry failed with status ${response.status}`,
        };
      }

      const data = await response.json();
      const rawStatus = (data?.status || data?.txn_status || '').toString().toUpperCase();
      const isSuccess = ['SUCCESS', 'SUCCESSFUL', 'PAID', 'APPROVED'].includes(rawStatus);
      const isFailed = ['FAILED', 'REJECTED', 'CANCELLED', 'ERROR', 'DECLINED'].includes(rawStatus);

      return {
        success: isSuccess,
        providerTransactionId: data?.id?.toString() || data?.transaction_id?.toString(),
        status: isSuccess ? 'COMPLETED' : isFailed ? 'FAILED' : 'PROCESSING',
        isAsynchronous: !isSuccess && !isFailed,
        rawResponse: this.sanitizeProviderData(data),
      };
    } catch (err: any) {
      return {
        success: false,
        status: 'PROCESSING',
        isAsynchronous: true,
        errorMessage: `Inquiry network error: ${err.message}`,
      };
    }
  }

  /**
   * Cryptographic verification of asynchronous payout callback webhook
   */
  verifyCallbackSignature(payload: any, signature: string): boolean {
    if (!this.isCallbackSchemeConfirmed()) {
      this.logger.warn('[PaymobPayoutAdapter] Payout callback verification disabled in production until official HMAC spec is confirmed');
      return false;
    }
    const secret = this.hmacSecret;
    if (!secret || !signature) {
      this.logger.warn('[PaymobPayoutAdapter] Missing HMAC secret or signature for payout callback');
      return false;
    }

    try {
      const payloadString = typeof payload === 'string' ? payload : JSON.stringify(payload);
      const computed = crypto
        .createHmac('sha512', secret)
        .update(payloadString)
        .digest('hex');

      return crypto.timingSafeEqual(
        Buffer.from(computed, 'utf8'),
        Buffer.from(signature, 'utf8'),
      );
    } catch {
      return false;
    }
  }
}
