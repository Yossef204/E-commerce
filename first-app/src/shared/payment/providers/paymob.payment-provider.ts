import {
  Injectable,
  Logger,
  BadRequestException,
  InternalServerErrorException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';
import {
  verifyPaymobPostWebhook,
  verifyPaymobGetRedirect,
} from '../crypto/paymob-crypto.util';
import {
  PaymentProviderInterface,
  PaymentProcessParams,
  PaymentProcessResult,
  PaymentRefundParams,
  PaymentRefundResult,
} from '../interfaces/payment-provider.interface';

@Injectable()
export class PaymobPaymentProvider implements PaymentProviderInterface {
  private readonly logger = new Logger(PaymobPaymentProvider.name);

  constructor(private readonly configService: ConfigService) {}

  private get apiKey(): string {
    return (
      this.configService.get<string>('paymob.apiKey') ||
      this.configService.get<string>('PAYMOB_API_KEY') ||
      ''
    );
  }

  private get integrationIdCard(): string {
    return (
      this.configService.get<string>('paymob.integrationIdCard') ||
      this.configService.get<string>('PAYMOB_INTEGRATION_ID_CARD') ||
      this.configService.get<string>('PAYMOB_INTEGRATION_ID') ||
      ''
    );
  }

  private get integrationIdWallet(): string {
    return (
      this.configService.get<string>('paymob.integrationIdWallet') ||
      this.configService.get<string>('PAYMOB_INTEGRATION_ID_WALLET') ||
      ''
    );
  }

  private get iframeId(): string {
    return (
      this.configService.get<string>('paymob.iframeId') ||
      this.configService.get<string>('PAYMOB_IFRAME_ID') ||
      ''
    );
  }

  private get hmacSecret(): string {
    return (
      this.configService.get<string>('paymob.hmacSecret') ||
      this.configService.get<string>('PAYMOB_HMAC_SECRET') ||
      this.configService.get<string>('PAYMOB_HMAC') ||
      ''
    );
  }

  private get baseUrl(): string {
    return (
      this.configService.get<string>('paymob.baseUrl') ||
      this.configService.get<string>('PAYMOB_BASE_URL') ||
      'https://accept.paymob.com/api'
    );
  }

  private get requestTimeoutMs(): number {
    return Number(this.configService.get('PAYMOB_HTTP_TIMEOUT_MS')) || 15000;
  }

  /**
   * Generates a unique Attempt Reference combining internal order ID and unique attempt token
   * to permanently prevent Paymob "duplicate" order registration collisions.
   * SEC-07: Avoids underscore splitting ambiguity.
   */
  public generateMerchantOrderId(internalOrderId: string, attemptId?: string): string {
    const token =
      attemptId ||
      `att_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;
    return `MO-${internalOrderId}-${token}`;
  }

  /**
   * Extracts the original internal order ID from a potentially suffixed Paymob merchant_order_id.
   * SEC-07: Never relies blindly on split('_') when order IDs contain underscores.
   */
  public extractInternalOrderId(rawMerchantOrderId: string): string {
    if (!rawMerchantOrderId) return '';
    // Structured format: MO-<internalOrderId>-att_<attemptId>
    const moMatch = rawMerchantOrderId.match(/^MO-(.+?)-(?:att_|ref_)/);
    if (moMatch) {
      return moMatch[1];
    }
    // Trailing timestamp format: <orderId>_<timestamp>
    const tsMatch = rawMerchantOrderId.match(/^(.*)_\d{10,16}$/);
    if (tsMatch) {
      return tsMatch[1];
    }
    // Legacy fallback
    return rawMerchantOrderId.includes('_')
      ? rawMerchantOrderId.split('_')[0]
      : rawMerchantOrderId;
  }

  /**
   * Step 1: Authentication Request
   * POST /auth/tokens
   */
  async authenticate(): Promise<string> {
    const key = this.apiKey;
    if (!key) {
      throw new InternalServerErrorException(
        '[PaymobPaymentProvider] Paymob API key is not configured',
      );
    }

    try {
      this.logger.log('[PaymobPaymentProvider] Step 1: Requesting Auth Token...');
      const response = await fetch(`${this.baseUrl}/auth/tokens`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ api_key: key }),
        signal: AbortSignal.timeout(this.requestTimeoutMs),
      });

      if (!response.ok) {
        const errorText = await response.text();
        this.logger.error(
          `[PaymobPaymentProvider] Auth failed: ${response.status} - ${errorText}`,
        );
        throw new UnauthorizedException(
          `Paymob authentication failed: ${errorText}`,
        );
      }

      const data = await response.json();
      return data.token;
    } catch (err: any) {
      if (err instanceof UnauthorizedException) throw err;
      this.logger.error(
        `[PaymobPaymentProvider] Network error during auth: ${err.message}`,
      );
      throw new InternalServerErrorException(
        `Failed to connect to Paymob authentication service: ${err.message}`,
      );
    }
  }

  /**
   * Step 2: Order Registration API
   * POST /ecommerce/orders
   * Uses unique merchant_order_id with timestamp suffix to eliminate {"message":"duplicate"} errors.
   */
  async registerOrder(
    authToken: string,
    amount: number,
    merchantOrderId: string,
    currency = 'EGP',
    items: any[] = [],
  ): Promise<any> {
    const amountCents = Math.round(Number(amount) * 100);
    if (isNaN(amountCents) || amountCents <= 0) {
      throw new BadRequestException('Invalid order amount for Paymob');
    }

    const payload = {
      auth_token: authToken,
      delivery_needed: 'false',
      amount_cents: amountCents,
      currency: currency || 'EGP',
      merchant_order_id: merchantOrderId,
      items: Array.isArray(items) ? items : [],
    };

    try {
      this.logger.log(
        `[PaymobPaymentProvider] Step 2: Registering order with unique merchant_order_id: ${merchantOrderId} for ${amount} ${currency}...`,
      );
      const response = await fetch(`${this.baseUrl}/ecommerce/orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(this.requestTimeoutMs),
      });

      if (!response.ok) {
        const errorText = await response.text();
        this.logger.error(
          `[PaymobPaymentProvider] Order registration failed: ${response.status} - ${errorText}`,
        );
        throw new BadRequestException(
          `Paymob order registration rejected: ${errorText}`,
        );
      }

      return await response.json();
    } catch (err: any) {
      if (err instanceof BadRequestException) throw err;
      this.logger.error(
        `[PaymobPaymentProvider] Order registration network error: ${err.message}`,
      );
      throw new InternalServerErrorException(
        `Failed to register order with Paymob: ${err.message}`,
      );
    }
  }

  /**
   * Step 3: Payment Key Request
   * POST /acceptance/payment_keys
   */
  async generatePaymentKey(
    authToken: string,
    paymobOrderId: number,
    amount: number,
    billingData?: any,
    integrationId?: string | number,
    currency = 'EGP',
  ): Promise<string> {
    const amountCents = Math.round(Number(amount) * 100);
    const intId = integrationId || this.integrationIdCard;

    if (!intId) {
      throw new InternalServerErrorException(
        '[PaymobPaymentProvider] Paymob integration ID is not configured',
      );
    }

    // Comprehensive billing_data (12 fields) to prevent 400 Bad Request
    const formattedBilling = {
      apartment: billingData?.apartment || 'NA',
      email: billingData?.email || 'customer@example.com',
      floor: billingData?.floor || 'NA',
      first_name:
        billingData?.firstName || billingData?.first_name || 'Customer',
      street: billingData?.street || 'NA',
      building: billingData?.building || 'NA',
      phone_number:
        billingData?.phoneNumber ||
        billingData?.phone_number ||
        '+201000000000',
      shipping_method: 'PKG',
      postal_code: billingData?.postalCode || billingData?.postal_code || 'NA',
      city: billingData?.city || 'Cairo',
      country: billingData?.country || 'EGY',
      last_name: billingData?.lastName || billingData?.last_name || 'Shopper',
      state: billingData?.state || 'Cairo',
    };

    const payload = {
      auth_token: authToken,
      amount_cents: amountCents,
      expiration: 3600,
      order_id: paymobOrderId,
      billing_data: formattedBilling,
      currency: currency || 'EGP',
      integration_id: Number(intId),
      lock_order_when_paid: 'false',
    };

    try {
      this.logger.log(
        `[PaymobPaymentProvider] Step 3: Generating payment key with integration ${intId}...`,
      );
      const response = await fetch(`${this.baseUrl}/acceptance/payment_keys`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(this.requestTimeoutMs),
      });

      if (!response.ok) {
        const errorText = await response.text();
        this.logger.error(
          `[PaymobPaymentProvider] Payment key request failed: ${response.status} - ${errorText}`,
        );
        throw new BadRequestException(
          `Paymob payment key generation rejected: ${errorText}`,
        );
      }

      const data = await response.json();
      return data.token;
    } catch (err: any) {
      if (err instanceof BadRequestException) throw err;
      this.logger.error(
        `[PaymobPaymentProvider] Payment key error: ${err.message}`,
      );
      throw new InternalServerErrorException(
        `Failed to generate Paymob payment key: ${err.message}`,
      );
    }
  }

  /**
   * Executes complete payment processing flow according to PaymentProviderInterface
   */
  async processPayment(
    params: PaymentProcessParams,
  ): Promise<PaymentProcessResult> {
    this.logger.log(
      `[PaymobPaymentProvider] Processing Paymob transaction of ${params.amount} ${params.currency} for order ${params.orderId}`,
    );

    try {
      // 1. Generate unique Attempt Reference to guarantee no duplicate error from Paymob (SEC-07)
      const attemptId =
        params.attemptId ||
        `att_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
      const merchantOrderId =
        params.merchantOrderReference ||
        this.generateMerchantOrderId(params.orderId, attemptId);

      // 2. Authenticate
      const authToken = await this.authenticate();

      // 3. Register Order with Paymob using unique merchant_order_id
      const paymobOrder = await this.registerOrder(
        authToken,
        params.amount,
        merchantOrderId,
        params.currency || 'EGP',
        params.metadata?.items || [],
      );

      // 4. Generate Payment Key
      const integrationId =
        params.paymentMethod === 'WALLET'
          ? this.integrationIdWallet || this.integrationIdCard
          : this.integrationIdCard;

      const paymentKey = await this.generatePaymentKey(
        authToken,
        paymobOrder.id,
        params.amount,
        params.metadata?.billingData,
        integrationId,
        params.currency || 'EGP',
      );

      // 5. Construct iframe URL
      const cleanBase = this.baseUrl.replace(/\/api\/?$/, '');
      const iframeUrl = `${cleanBase}/api/acceptance/iframes/${this.iframeId}?payment_token=${paymentKey}`;

      return {
        success: true,
        transactionId: params.paymentId || params.orderId,
        providerOrderId: String(paymobOrder.id), // SEC-06: Explicitly isolated Paymob Order ID
        providerTransactionId: undefined, // SEC-06: Explicitly undefined until payment transaction occurs
        merchantOrderReference: merchantOrderId, // SEC-07: Explicitly isolated merchant order reference
        attemptId,
        provider: 'PAYMOB',
        status: 'PENDING',
        rawResponse: {
          id: paymobOrder.id,
          orderId: params.orderId,
          internalOrderId: params.orderId,
          paymobOrderId: paymobOrder.id,
          merchantOrderId,
          merchantOrderReference: merchantOrderId,
          attemptId,
          paymentKey,
          iframeUrl,
          amount_cents: Math.round(params.amount * 100),
          currency: params.currency || 'EGP',
          success: true,
        },
      };
    } catch (err: any) {
      this.logger.error(
        `[PaymobPaymentProvider] Error processing Paymob payment: ${err.message}`,
      );

      const isNetworkTimeout =
        err.name === 'AbortError' ||
        err.name === 'TimeoutError' ||
        err.code === 'ECONNRESET' ||
        err.code === 'ETIMEDOUT' ||
        err.message?.toLowerCase().includes('timeout') ||
        err.message?.toLowerCase().includes('timed out');

      return {
        success: false,
        transactionId: `err_${Date.now()}`,
        provider: 'PAYMOB',
        status: 'FAILED',
        errorMessage: err.message,
        isNetworkTimeout,
        merchantOrderReference: params.merchantOrderReference,
        attemptId: params.attemptId,
        rawResponse: {
          error: err.message,
          isNetworkTimeout,
        },
      };
    }
  }

  /**
   * Refund Payment via Paymob Void/Refund API
   */
  async refundPayment(
    params: PaymentRefundParams,
  ): Promise<PaymentRefundResult> {
    this.logger.log(
      `[PaymobPaymentProvider] Refunding Paymob transaction ${params.transactionId}`,
    );

    try {
      const authToken = await this.authenticate();
      const payload: Record<string, any> = {
        auth_token: authToken,
        transaction_id: Number(params.transactionId),
      };

      if (params.amount) {
        payload.amount_cents = Math.round(params.amount * 100);
      }

      const response = await fetch(
        `${this.baseUrl}/acceptance/void_refund/refund`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(this.requestTimeoutMs),
        },
      );

      if (!response.ok) {
        const errorText = await response.text();
        this.logger.error(`[PaymobPaymentProvider] Refund failed: ${errorText}`);
        return {
          success: false,
          refundId: `ref_failed_${Date.now()}`,
          status: 'FAILED',
          errorMessage: errorText,
        };
      }

      const data = await response.json();
      return {
        success: true,
        refundId: String(data.id || `ref_${Date.now()}`),
        status: 'REFUNDED',
        rawResponse: data,
      };
    } catch (err: any) {
      this.logger.error(
        `[PaymobPaymentProvider] Refund network/timeout error: ${err.message}`,
      );
      return {
        success: false,
        refundId: `ref_err_${Date.now()}`,
        status: 'UNKNOWN',
        errorMessage: err.message,
        isNetworkTimeout: true,
      };
    }
  }

  /**
   * Paymob Authoritative Transaction Inquiry API
   * GET /acceptance/transactions/{id}
   * Used to reconcile payment or refund state after timeout or ambiguous responses
   */
  async getTransaction(transactionId: string | number): Promise<any> {
    const txnId = Number(transactionId);
    if (!txnId || isNaN(txnId)) {
      this.logger.warn(`[PaymobPaymentProvider] Invalid transaction ID for inquiry: ${transactionId}`);
      return null;
    }

    try {
      const authToken = await this.authenticate();
      const response = await fetch(
        `${this.baseUrl}/acceptance/transactions/${txnId}`,
        {
          method: 'GET',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${authToken}`,
          },
          signal: AbortSignal.timeout(this.requestTimeoutMs),
        },
      );

      if (!response.ok) {
        const errorText = await response.text();
        this.logger.warn(
          `[PaymobPaymentProvider] Get transaction ${txnId} returned HTTP ${response.status}: ${errorText}`,
        );
        return null;
      }

      return await response.json();
    } catch (err: any) {
      this.logger.error(
        `[PaymobPaymentProvider] Get transaction ${txnId} network error: ${err.message}`,
      );
      return null;
    }
  }

  /**
   * Inquires all transactions associated with a registered Paymob Order ID.
   * GET /ecommerce/orders/{orderId}/transactions
   */
  async inquireOrderTransactions(paymobOrderId: number | string): Promise<any[]> {
    const orderId = Number(paymobOrderId);
    if (!orderId || isNaN(orderId)) return [];
    try {
      const authToken = await this.authenticate();
      const response = await fetch(
        `${this.baseUrl}/ecommerce/orders/${orderId}/transactions`,
        {
          method: 'GET',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${authToken}`,
          },
          signal: AbortSignal.timeout(this.requestTimeoutMs),
        },
      );
      if (!response.ok) return [];
      const data = await response.json();
      return Array.isArray(data) ? data : data?.results || [];
    } catch (err: any) {
      this.logger.error(
        `[PaymobPaymentProvider] Inquire order ${orderId} transactions network error: ${err.message}`,
      );
      return [];
    }
  }

  /**
   * Cryptographic Signature Verification for Paymob Webhooks (HMAC-SHA512)
   * Follows the official 20-field standard specification with constant-time comparison.
   * Alphabetical query fallback is strictly disallowed for server-to-server POST webhooks.
   */
  async verifyWebhook(payload: any, signature: string): Promise<boolean> {
    const secret = this.hmacSecret;
    if (!secret) {
      this.logger.warn(
        '[PaymobPaymentProvider] Paymob HMAC secret not configured; signature verification skipped',
      );
      return false;
    }

    if (!signature) {
      return false;
    }

    const result = verifyPaymobPostWebhook(payload, signature, secret);
    if (!result.isValid) {
      this.logger.warn(
        `[PaymobPaymentProvider] Webhook signature verification rejected: ${result.reason || 'signature mismatch'}`,
      );
      return false;
    }

    return true;
  }

  /**
   * Cryptographic Signature Verification for Client GET Redirect Callbacks
   * Uses sorted query parameter concatenation.
   */
  verifyRedirect(query: Record<string, any>, signature: string): boolean {
    const secret = this.hmacSecret;
    if (!secret || !signature) {
      return false;
    }

    const result = verifyPaymobGetRedirect(query, signature, secret);
    return result.isValid;
  }
}
