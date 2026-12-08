import {
  BadRequestException,
  ConflictException,
  InternalServerErrorException,
  Body,
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  HttpStatus,
  Logger,
  Param,
  Post,
  Query,
  Req,
  UnauthorizedException,
  Optional,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';
import { MainOrderRepo } from '../../models/order/main-order.repository';
import { PaymentRepo } from '../../models/payment/payment.repository';
import { IdempotencyService } from '../../shared/payment/services/idempotency.service';
import { PaymentStatusEnum } from '../../common/enums/payment-status.enum';
import { PaymentMethodEnum } from '../../common/enums/payment-method.enum';
import { MainOrderStatusEnum } from '../../common/enums/main-order-status.enum';
import { EntityOrderStatusEnum } from '../../common/enums/entity-order-status.enum';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Public } from '../../common/decorators/public.decorator';
import { PaymobService } from './paymob.service';
import { EntityOrderRepo } from '../../models/order/entity-order.repository';
import {
  validateHmacFormat,
  timingSafeHexEqual,
} from '../../shared/payment/crypto/paymob-crypto.util';
import { PaymentWebhookReceiptRepo } from '../../models/payment/payment-webhook-receipt.repository';
import { WebhookReceiptStatusEnum } from '../../models/payment/payment-webhook-receipt.schema';
import { Connection, Types } from 'mongoose';
import { InjectConnection } from '@nestjs/mongoose';
import { runSafeTransaction } from '../../common/utils/transaction.util';
import { InventoryRepo } from '../../models/inventory/inventory.repository';
import { StockReservationRepo } from '../../models/inventory/stock-reservation.repository';
import { PaymentOutboxService } from './payment-outbox.service';
import { PaymentAttemptRepo } from '../../models/payment/payment-attempt.repository';
import { PaymentAttemptStatusEnum } from '../../models/payment/payment-attempt.schema';
import { SellingEntityRepo } from '../../models/selling-entity/selling-entity.repository';
import { MerchantEligibilityService } from '../selling-entity/merchant-eligibility.service';
import {
  parseAndValidateAllowedOrigins,
  validateFrontendOrigin,
  resolveSessionTargetOrigin,
} from '../../common/utils/origin-validator.util';
import {
  validateMonetaryAmount,
  validateProviderAmountCents,
} from '../../common/utils/financial-precision.util';

@Public()
@Controller('payments/webhook')
export class PaymentWebhookController implements OnModuleInit {
  private readonly logger = new Logger(PaymentWebhookController.name);
  private targetFrontendOrigin: string = 'http://localhost:5173';

  onModuleInit() {
    const configured =
      this.configService.get<string>('FRONTEND_URL') ||
      this.configService.get<string>('FRONTEND_ORIGIN') ||
      this.configService.get<string>('ALLOWED_FRONTEND_ORIGIN');
    const isProd = process.env.NODE_ENV === 'production';
    try {
      this.targetFrontendOrigin = validateFrontendOrigin(configured, {
        isProduction: isProd,
      });
      this.logger.log(
        `[SEC-05] Configured single target frontend postMessage origin: ${this.targetFrontendOrigin}`,
      );
    } catch (err: any) {
      this.logger.error(
        `[SEC-05 Startup Guard] Invalid frontend origin configuration: ${err.message}`,
      );
      if (isProd) {
        throw err;
      }
      this.targetFrontendOrigin = 'http://localhost:5173';
    }
  }

  public getTargetOriginForSession(): string {
    return this.targetFrontendOrigin;
  }

  constructor(
    private readonly configService: ConfigService,
    private readonly idempotencyService: IdempotencyService,
    private readonly mainOrderRepo: MainOrderRepo,
    private readonly paymentRepo: PaymentRepo,
    private readonly entityOrderRepo: EntityOrderRepo,
    private readonly eventEmitter: EventEmitter2,
    private readonly paymobService: PaymobService,
    private readonly webhookReceiptRepo: PaymentWebhookReceiptRepo,
    @InjectConnection() private readonly connection: Connection,
    private readonly outboxService: PaymentOutboxService,
    private readonly paymentAttemptRepo: PaymentAttemptRepo,
    private readonly inventoryRepo: InventoryRepo,
    private readonly stockReservationRepo: StockReservationRepo,
    @Optional() private readonly merchantEligibilityService?: MerchantEligibilityService,
    @Optional() private readonly sellingEntityRepo?: SellingEntityRepo,
  ) {}

  /**
   * Primary Webhook Receiver (Server-to-Server POST Callback)
   * Guaranteed Idempotent by Atomic Redis Lock (SEC-04 Step 2)
   * and Durable Database Unique Constraints (SEC-04 Step 3).
   */
  @Post(':gateway')
  @HttpCode(HttpStatus.OK)
  async handleWebhook(
    @Param('gateway') gateway: string,
    @Body() body: any = {},
    @Query() query: any = {},
    @Headers() headers: Record<string, string> = {},
    @Req() req: any = {},
  ) {
    const normalizedGateway = (gateway || '').toLowerCase();
    this.logger.log(`Received payment webhook for gateway: ${normalizedGateway}`);

    // 1. Verify Gateway Signature (Strict: no environment bypass)
    this.verifyPostWebhookSignature(normalizedGateway, body, query, headers);

    // 2. Extract Event & Transaction Identifiers
    const { transactionId, orderIdentifier, isSuccess } = this.extractDetails(
      normalizedGateway,
      body,
      query,
    );

    if (!transactionId) {
      this.logger.warn(`Webhook received without identifiable transaction ID`);
      return { success: true, message: 'Ignored: No transaction ID found' };
    }

    const obj = body?.obj || body || query;
    const isPending = Boolean(obj?.pending === true || obj?.pending === 'true');
    const amountCents = Number(obj?.amount_cents ?? query?.amount_cents ?? 0);
    const currency = String(obj?.currency || query?.currency || 'EGP').trim().toUpperCase();

    // Canonical payload fingerprint to detect conflicting transaction data (Requirement 12)
    const payloadFingerprint = crypto
      .createHash('sha256')
      .update(`${normalizedGateway}:${transactionId}:${amountCents}:${currency}:${orderIdentifier}`)
      .digest('hex');

    // 3. LAYER 1: Distributed Atomic Redis Lock (SET key ownerToken NX EX 60)
    const idempotencyKey = `webhook:${normalizedGateway}:${transactionId}`;
    const ownerToken = crypto.randomUUID();

    const lockResult = await this.idempotencyService.acquireLock(
      idempotencyKey,
      60, // 60 seconds processing lock TTL
      ownerToken,
    );

    if (!lockResult.acquired) {
      this.logger.log(
        `[CONCURRENCY GUARD] Lock for transaction ${transactionId} currently held by another worker. Inspecting durable state.`,
      );

      // Inspect durable database receipt
      const existingReceipt = await this.webhookReceiptRepo.getOne({
        gateway: normalizedGateway,
        transactionId,
      });

      if (existingReceipt) {
        if (existingReceipt.status === WebhookReceiptStatusEnum.PROCESSED_SUCCESS) {
          if (
            existingReceipt.payloadFingerprint &&
            existingReceipt.payloadFingerprint !== payloadFingerprint
          ) {
            this.logger.error(
              `[SECURITY AUDIT] Conflicting payload for previously processed transaction ${transactionId}`,
            );
            return {
              success: false,
              status: 'CONFLICT_DETECTED',
              message: 'Conflicting financial payload for previously processed transaction',
              gateway: normalizedGateway,
              transactionId,
            };
          }

          return {
            success: true,
            message: 'Webhook already processed (Idempotent response)',
            gateway: normalizedGateway,
            transactionId,
            status: 'PROCESSED_SUCCESS',
            isDuplicate: true,
          };
        }

        if (existingReceipt.status === WebhookReceiptStatusEnum.PROCESSING) {
          return {
            success: true,
            message: 'Webhook transaction currently being processed by another worker. Please retry shortly.',
            gateway: normalizedGateway,
            transactionId,
            status: 'PROCESSING',
            isDuplicate: true,
          };
        }
      }

      return {
        success: true,
        message: 'Webhook lock held by another worker. Please retry shortly.',
        gateway: normalizedGateway,
        transactionId,
        status: 'PROCESSING',
        isDuplicate: true,
      };
    }

    // 4. LAYER 2: Durable Database-Level Idempotency Registration (Unique Index on gateway + transactionId)
    let receiptResult;
    try {
      receiptResult = await this.webhookReceiptRepo.registerReceipt({
        gateway: normalizedGateway,
        transactionId,
        orderIdentifier,
        amountCents,
        currency,
        payloadFingerprint,
        lockOwnerToken: ownerToken,
      });
    } catch (dbErr: any) {
      await this.idempotencyService.releaseLock(idempotencyKey, ownerToken);
      throw dbErr;
    }

    const { isFirstAttempt, receipt } = receiptResult;
    let activeReceipt = receipt;

    if (!isFirstAttempt) {
      // Transaction already recorded in database
      if (activeReceipt.status === WebhookReceiptStatusEnum.PROCESSED_SUCCESS) {
        if (
          activeReceipt.payloadFingerprint &&
          activeReceipt.payloadFingerprint !== payloadFingerprint
        ) {
          this.logger.error(
            `[SECURITY AUDIT] Conflicting payload for previously processed transaction ${transactionId}`,
          );
          await this.idempotencyService.releaseLock(idempotencyKey, ownerToken);
          return {
            success: false,
            status: 'CONFLICT_DETECTED',
            message: 'Conflicting financial payload for previously processed transaction',
            gateway: normalizedGateway,
            transactionId,
          };
        }

        await this.idempotencyService.releaseLock(idempotencyKey, ownerToken);
        return {
          success: true,
          message: 'Webhook already processed (Idempotent response)',
          gateway: normalizedGateway,
          transactionId,
          status: 'PROCESSED_SUCCESS',
          isDuplicate: true,
        };
      }

      if (activeReceipt.status === WebhookReceiptStatusEnum.PROCESSING) {
        const isLeaseActive = activeReceipt.leaseExpiresAt
          ? new Date(activeReceipt.leaseExpiresAt).getTime() > Date.now()
          : (Date.now() - new Date(activeReceipt.updatedAt || activeReceipt.firstReceivedAt || new Date()).getTime()) < 60000;

        if (isLeaseActive) {
          await this.idempotencyService.releaseLock(idempotencyKey, ownerToken);
          return {
            success: true,
            message: 'Webhook transaction currently being processed by another worker. Please retry shortly.',
            gateway: normalizedGateway,
            transactionId,
            status: 'PROCESSING',
            isDuplicate: true,
          };
        }

        this.logger.warn(
          `[CRASH RECOVERY] Transaction ${transactionId} lease expired. Attempting atomic fenced takeover.`,
        );

        // Atomic lease takeover with monotonically incremented fencingToken
        const recoveredReceipt = await this.webhookReceiptRepo.takeoverStaleLease(
          activeReceipt._id,
          activeReceipt.fencingToken || 1,
          ownerToken,
          60000,
        );

        if (!recoveredReceipt) {
          this.logger.warn(
            `[CRASH RECOVERY] Another worker acquired lease or state changed for ${transactionId}. Aborting duplicate attempt.`,
          );
          await this.idempotencyService.releaseLock(idempotencyKey, ownerToken);
          return {
            success: true,
            message: 'Webhook transaction currently being processed by another worker. Please retry shortly.',
            gateway: normalizedGateway,
            transactionId,
            status: 'PROCESSING',
            isDuplicate: true,
          };
        }

        // Successfully acquired lease
        activeReceipt = recoveredReceipt;
      }
    }

    const leaseContext = {
      receiptId: activeReceipt._id,
      fencingToken: activeReceipt.fencingToken || 1,
      leaseOwnerToken: ownerToken,
    };

    // 5. Execute Processing with Guaranteed Safe Lock Release in finally
    try {
      if (isSuccess) {
        const result = await this.processSuccessfulPayment(
          transactionId,
          orderIdentifier,
          body,
          leaseContext,
        );

        if (!result.success) {
          if (result.duplicateCapture) {
            return {
              success: false,
              gateway: normalizedGateway,
              transactionId,
              status: 'DUPLICATE_CAPTURE_REQUIRES_REFUND',
              message: result.reason,
              mismatchType: result.mismatchType,
              duplicateCapture: true,
            };
          }
          if (result.mismatchType !== 'FENCING_VIOLATION') {
            await this.webhookReceiptRepo.markFailed(
              activeReceipt._id,
              result.reason || 'Financial reconciliation failed',
              true,
              activeReceipt.fencingToken,
              ownerToken,
            );
          }
          return {
            success: false,
            gateway: normalizedGateway,
            transactionId,
            status: result.mismatchType === 'FENCING_VIOLATION' ? 'FENCING_REJECTED' : 'RECONCILIATION_FAILED',
            message: result.reason,
            mismatchType: result.mismatchType,
          };
        }

        return {
          success: true,
          gateway: normalizedGateway,
          transactionId,
          status: 'PROCESSED_SUCCESS',
        };
      } else {
        if (isPending) {
          this.logger.log(
            `Payment webhook indicated pending authorization for transaction: ${transactionId}. Preserving non-terminal receipt state.`,
          );
          return {
            success: true,
            gateway: normalizedGateway,
            transactionId,
            status: 'PENDING',
          };
        }

        await this.processFailedPayment(transactionId, orderIdentifier, body);
        await this.webhookReceiptRepo.markFailed(
          activeReceipt._id,
          'Declined by provider',
          false,
          activeReceipt.fencingToken,
          ownerToken,
        );
        this.logger.warn(
          `Payment webhook indicated failure for transaction: ${transactionId}`,
        );

        return {
          success: true,
          gateway: normalizedGateway,
          transactionId,
          status: 'PROCESSED_FAILED',
        };
      }
    } finally {
      // Safe release: verifies owner token before deleting lock
      await this.idempotencyService.releaseLock(idempotencyKey, ownerToken);
    }
  }

  /**
   * Browser Redirection Receiver (Client GET Callback from iFrame)
   * Handles user redirect when 3D Secure / transaction finishes
   */
  @Get()
  @Header('Content-Type', 'text/html; charset=utf-8')
  async handleDefaultRedirect(
    @Query() query: any = {},
    @Headers() headers: Record<string, string> = {},
    @Req() req: any = {},
  ) {
    return this.handleRedirect('paymob', query, headers, req);
  }

  @Get(':gateway')
  @Header('Content-Type', 'text/html; charset=utf-8')
  async handleRedirect(
    @Param('gateway') gateway: string,
    @Query() query: any = {},
    @Headers() headers: Record<string, string> = {},
    @Req() req: any = {},
  ) {
    const normalizedGateway = (gateway || 'paymob').toLowerCase();
    this.logger.log(`Received payment redirect for gateway: ${normalizedGateway}`);

    let isSuccess = false;
    let transactionId = '';
    let orderIdentifier = '';

    // 1. Verify Redirect Signature strictly (throws 401 Unauthorized if missing/invalid)
    this.verifyGetRedirectSignature(normalizedGateway, query, headers);

    const details = this.extractDetails(normalizedGateway, {}, query);
    transactionId = details.transactionId;
    orderIdentifier = details.orderIdentifier;
    isSuccess = details.isSuccess;

    // SEC-05 & SEC-06: Correlate with persisted PaymentAttempt and MainOrder
    let persistedAttempt: any = null;
    const rawMerchantOrderId = String(
      query?.merchant_order_id || query?.order || '',
    ).trim();
    const paymobOrderId = String(query?.order || '').trim();

    if (this.paymentAttemptRepo) {
      if (rawMerchantOrderId) {
        persistedAttempt = await this.paymentAttemptRepo.findByMerchantReference('PAYMOB', rawMerchantOrderId);
      }
      if (!persistedAttempt && paymobOrderId) {
        persistedAttempt = await this.paymentAttemptRepo.findByProviderOrderId('PAYMOB', paymobOrderId);
      }
      if (!persistedAttempt && transactionId) {
        persistedAttempt = await this.paymentAttemptRepo.findByProviderTransactionId('PAYMOB', transactionId);
      }
    }

    let persistedAttemptId = persistedAttempt?.attemptId || '';
    let persistedOrderNumber = '';
    if (persistedAttempt?.orderId) {
      const order = await this.mainOrderRepo.getOne({ _id: persistedAttempt.orderId });
      if (order) persistedOrderNumber = order.orderNumber;
    }
    if (!persistedOrderNumber && orderIdentifier) {
      const order = await this.mainOrderRepo.getOne({ orderNumber: orderIdentifier });
      if (order) persistedOrderNumber = order.orderNumber;
    }

    const finalOrderIdentifier = persistedOrderNumber || orderIdentifier;
    const targetOrigin = this.getTargetOriginForSession();

    // SEC-03: Zero financial mutations on GET redirect callbacks.
    // Payment capture, order fulfillment, and wallet credits are strictly reserved for server-to-server POST webhooks.
    this.logger.log(
      `[SEC-03 Safe Redirect Receiver] GET redirect received for order "${finalOrderIdentifier}", txn: "${transactionId}", attempt: "${persistedAttemptId}", success: ${isSuccess}. Zero database mutations performed.`,
    );

    // Return responsive HTML informing customer and broadcasting message to parent window
    return `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>نتيجة عملية الدفع</title>
  <style>
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      display: flex;
      align-items: center;
      justify-content: center;
      min-height: 100vh;
      margin: 0;
      background: #f1f5f9;
      color: #1e293b;
    }
    .card {
      background: #ffffff;
      padding: 2.5rem;
      border-radius: 1.25rem;
      box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.1), 0 8px 10px -6px rgba(0, 0, 0, 0.05);
      max-width: 440px;
      width: 90%;
      text-align: center;
      animation: fadeIn 0.4s ease-out;
    }
    @keyframes fadeIn {
      from { opacity: 0; transform: scale(0.95); }
      to { opacity: 1; transform: scale(1); }
    }
    .icon {
      width: 72px;
      height: 72px;
      margin: 0 auto 1.5rem;
      border-radius: 50%;
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 2.5rem;
    }
    .icon-success {
      background: #dcfce7;
      color: #16a34a;
    }
    .icon-fail {
      background: #fee2e2;
      color: #dc2626;
    }
    h2 {
      margin: 0 0 0.5rem;
      font-size: 1.5rem;
      font-weight: 700;
    }
    p {
      color: #64748b;
      font-size: 0.95rem;
      line-height: 1.6;
      margin: 0 0 1.5rem;
    }
    .badge {
      display: inline-block;
      padding: 0.35rem 0.75rem;
      border-radius: 0.5rem;
      background: #f8fafc;
      border: 1px solid #e2e8f0;
      font-family: monospace;
      font-size: 0.85rem;
      color: #475569;
      margin-bottom: 1.5rem;
    }
  </style>
</head>
<body>
  <div class="card">
    <div class="icon ${isSuccess ? 'icon-success' : 'icon-fail'}">
      ${isSuccess ? '✓' : '✕'}
    </div>
    <h2>${isSuccess ? 'تم استلام المعاملة' : 'تعذر إتمام عملية الدفع'}</h2>
    <p>
      ${
        isSuccess
          ? 'تم استلام بيانات المعاملة بنجاح. جاري التحقق النهائي من حالة الدفع وتأكيد الطلب...'
          : 'حدث خطأ أثناء معالجة البطاقة البنكية أو تم إلغاء المعاملة. يمكنك إعادة المحاولة.'
      }
    </p>
    ${
      transactionId
        ? `<div class="badge">رقم المعاملة: ${transactionId}</div>`
        : ''
    }
  </div>

  <script>
    (function() {
      var targetOrigin = ${JSON.stringify(targetOrigin)};
      var payload = {
        type: 'PAYMOB_PAYMENT_COMPLETED',
        orderIdentifier: '${finalOrderIdentifier || ''}',
        attemptId: '${persistedAttemptId || ''}',
        isAuthoritative: false
      };

      // SEC-05: Strict single target origin enforcement - NEVER broadcast or emit wildcard '*'
      if (targetOrigin && targetOrigin !== '*') {
        // 1. Send cross-origin message to parent window (inside iFrame)
        if (window.parent && window.parent !== window) {
          window.parent.postMessage(payload, targetOrigin);
        }

        // 2. Send to opener window (if popup/external window)
        if (window.opener && !window.opener.closed) {
          window.opener.postMessage(payload, targetOrigin);
        }
      }
    })();
  </script>
</body>
</html>`;
  }

  /**
   * Strict Cryptographic Signature Verification for Server-to-Server POST Webhooks
   * Every environment (prod, staging, test, dev, unset) MUST strictly validate signatures.
   * Missing, malformed, or invalid signatures are unconditionally rejected with HTTP 401.
   */
  private verifyPostWebhookSignature(
    gateway: string,
    body: any,
    query: any,
    headers: Record<string, string>,
  ) {
    if (gateway === 'paymob') {
      const receivedHmac =
        query?.hmac || headers['x-paymob-hmac'] || body?.hmac || headers['hmac'];

      if (!receivedHmac || typeof receivedHmac !== 'string' || !receivedHmac.trim()) {
        throw new UnauthorizedException('Missing Paymob HMAC signature in webhook');
      }

      const formatCheck = validateHmacFormat(receivedHmac);
      if (!formatCheck.valid) {
        throw new UnauthorizedException('Invalid Paymob signature format');
      }

      if (!body || typeof body !== 'object' || Object.keys(body).length === 0) {
        throw new BadRequestException('Invalid Paymob webhook payload structure');
      }

      const isValid = this.paymobService.verifyWebhookHmac(body, receivedHmac);
      if (!isValid) {
        this.logger.warn('Paymob POST webhook HMAC signature verification failed');
        throw new UnauthorizedException('Invalid Paymob signature');
      }
    } else if (gateway === 'stripe') {
      const stripeSecret = this.configService.get<string>('STRIPE_WEBHOOK_SECRET');
      if (!stripeSecret) {
        throw new InternalServerErrorException(
          'STRIPE_WEBHOOK_SECRET configuration is missing',
        );
      }

      const sigHeader = headers['stripe-signature'];
      if (!sigHeader) {
        throw new UnauthorizedException('Missing Stripe signature header');
      }

      try {
        const parts = sigHeader.split(',').reduce((acc: any, part: string) => {
          const [k, v] = part.split('=');
          if (k && v) acc[k.trim()] = v.trim();
          return acc;
        }, {});

        const timestamp = parts['t'];
        const signature = parts['v1'];
        if (!timestamp || !signature) {
          throw new UnauthorizedException('Malformed Stripe signature header');
        }

        const payloadStr =
          typeof body === 'string' ? body : JSON.stringify(body);
        const expectedSig = crypto
          .createHmac('sha256', stripeSecret)
          .update(`${timestamp}.${payloadStr}`)
          .digest('hex');

        const expectedBuf = Buffer.from(expectedSig);
        const receivedBuf = Buffer.from(signature);
        if (
          expectedBuf.length !== receivedBuf.length ||
          !crypto.timingSafeEqual(expectedBuf, receivedBuf)
        ) {
          throw new UnauthorizedException('Invalid Stripe webhook signature');
        }
      } catch (e: any) {
        if (e instanceof UnauthorizedException || e instanceof InternalServerErrorException) throw e;
        this.logger.warn(`Stripe signature verification issue: ${e.message}`);
        throw new UnauthorizedException('Invalid Stripe webhook signature');
      }
    } else {
      // Internal gateway signature
      const webhookSecret =
        this.configService.get<string>('PAYMENT_WEBHOOK_SECRET');

      if (!webhookSecret && process.env.NODE_ENV === 'production') {
        throw new InternalServerErrorException(
          'PAYMENT_WEBHOOK_SECRET configuration is missing in production environment',
        );
      }

      const receivedSecret = headers['x-webhook-secret'] || query?.secret;
      if (
        webhookSecret &&
        (!receivedSecret ||
          receivedSecret.length !== webhookSecret.length ||
          !crypto.timingSafeEqual(
            Buffer.from(receivedSecret),
            Buffer.from(webhookSecret),
          ))
      ) {
        throw new UnauthorizedException('Invalid internal webhook secret');
      }
    }
  }

  /**
   * Cryptographic Signature Verification for Client GET Redirect Callbacks
   * Uses sorted query parameter concatenation.
   */
  private verifyGetRedirectSignature(
    gateway: string,
    query: any,
    headers: Record<string, string>,
  ) {
    if (gateway === 'paymob') {
      const receivedHmac =
        query?.hmac || headers['x-paymob-hmac'] || headers['hmac'];

      if (!receivedHmac || typeof receivedHmac !== 'string' || !receivedHmac.trim()) {
        throw new UnauthorizedException('Missing Paymob HMAC signature in redirect');
      }

      const formatCheck = validateHmacFormat(receivedHmac);
      if (!formatCheck.valid) {
        throw new UnauthorizedException('Invalid Paymob signature format');
      }

      const isValid = this.paymobService.verifyRedirectHmac(query, receivedHmac);
      if (!isValid) {
        this.logger.warn('Paymob GET redirect HMAC signature verification failed');
        throw new UnauthorizedException('Invalid Paymob signature');
      }
    }
  }

  /**
   * Backward compatibility delegate
   */
  private verifySignature(
    gateway: string,
    body: any,
    query: any,
    headers: Record<string, string>,
  ) {
    this.verifyPostWebhookSignature(gateway, body, query, headers);
  }

  /**
   * Extract standardized identifiers across various gateway payload formats
   */
  private extractDetails(gateway: string, body: any, query: any) {
    let transactionId = '';
    let orderIdentifier = '';
    let isSuccess = false;

    if (gateway === 'paymob') {
      const obj = body?.obj || body || query;
      transactionId = String(obj.id || query?.id || '');
      const rawMerchantOrderId = String(
        obj.order?.merchant_order_id ||
          obj.merchant_order_id ||
          query?.merchant_order_id ||
          obj.order?.id ||
          obj['order.id'] ||
          query?.order ||
          '',
      );
      // SEC-07: Extract internal order ID without fragile underscore splitting
      const moMatch = rawMerchantOrderId.match(/^MO-(.+?)-(?:att_|ref_)/);
      if (moMatch) {
        orderIdentifier = moMatch[1];
      } else {
        const timestampMatch = rawMerchantOrderId.match(/^(.*)_\d{10,16}$/);
        orderIdentifier = timestampMatch
          ? timestampMatch[1]
          : rawMerchantOrderId;
      }
      isSuccess = Boolean(
        obj.success === true ||
          obj.success === 'true' ||
          query?.success === 'true',
      );
    } else if (gateway === 'stripe') {
      const obj = body?.data?.object || body;
      transactionId = String(obj?.id || '');
      orderIdentifier = String(
        obj?.metadata?.orderNumber ||
          obj?.metadata?.orderId ||
          obj?.client_reference_id ||
          '',
      );
      isSuccess = Boolean(
        body?.type === 'payment_intent.succeeded' ||
          body?.type === 'checkout.session.completed' ||
          obj?.status === 'succeeded',
      );
    } else {
      transactionId = String(body?.transactionId || body?.id || query?.id || '');
      orderIdentifier = String(
        body?.orderNumber || body?.orderId || query?.orderNumber || '',
      );
      isSuccess = Boolean(body?.success ?? true);
    }

    return { transactionId, orderIdentifier, isSuccess };
  }

  /**
   * Authoritative Financial Reconciliation Assertion Guard (SEC-02)
   * Strictly asserts that the incoming gateway transaction matches the persisted financial obligation
   * in integer minor units (cents/piastres) prior to any status change or wallet settlement.
   */
  private async reconcilePaymentTransaction(
    gateway: string,
    rawPayload: any,
    mainOrder: any,
    payment: any,
    paymentAttempt?: any,
  ): Promise<{
    isReconciled: boolean;
    reason?: string;
    mismatchType?: string;
    expectedAmountCents?: number;
    actualAmountCents?: number;
  }> {
    if (gateway !== 'paymob') {
      return {
        isReconciled: false,
        reason: `No authoritative capture validator is configured for gateway "${gateway}"`,
        mismatchType: 'PROVIDER_MISMATCH',
      };
    }

    // 1. Assert MainOrder presence and valid, positive financial source of truth
    if (
      !mainOrder ||
      typeof mainOrder.totalAmount !== 'number' ||
      !Number.isFinite(mainOrder.totalAmount) ||
      mainOrder.totalAmount <= 0
    ) {
      return {
        isReconciled: false,
        reason: 'MainOrder has invalid, non-finite, missing, or non-positive totalAmount financial source of truth',
        mismatchType: 'INVALID_DATA',
      };
    }

    // Persisted financial source of truth in integer minor units (cents/piastres)
    // Non-floating deterministic conversion and strict precision validation (>2 decimal places rejected)
    let expectedAmountCents: number;
    try {
      const validated = validateMonetaryAmount(mainOrder.totalAmount, payment?.currency || 'EGP');
      expectedAmountCents = validated.amountCents;
    } catch (err: any) {
      return {
        isReconciled: false,
        reason: `Invalid order amount precision or value: ${err.message}`,
        mismatchType: 'INVALID_DATA',
      };
    }

    // Assert PaymentAttempt financial consistency if present
    if (paymentAttempt && paymentAttempt.amountCents !== undefined) {
      if (
        !Number.isSafeInteger(paymentAttempt.amountCents) ||
        paymentAttempt.amountCents <= 0 ||
        paymentAttempt.amountCents !== expectedAmountCents
      ) {
        return {
          isReconciled: false,
          reason: `PaymentAttempt amount_cents (${paymentAttempt.amountCents}) does not match order expected obligation (${expectedAmountCents})`,
          mismatchType: 'AMOUNT_MISMATCH',
          expectedAmountCents,
          actualAmountCents: paymentAttempt.amountCents,
        };
      }
    }

    if (gateway === 'paymob') {
      const obj = rawPayload?.obj || rawPayload;
      if (!obj || typeof obj !== 'object') {
        return {
          isReconciled: false,
          reason: 'Missing Paymob transaction object (obj) in payload',
          mismatchType: 'INVALID_DATA',
        };
      }
      if (!paymentAttempt) {
        return {
          isReconciled: false,
          reason: 'No persisted Paymob payment attempt is associated with this transaction',
          mismatchType: 'ORDER_MISMATCH',
        };
      }
      if (obj.id === undefined || obj.id === null || String(obj.id).trim() === '') {
        return {
          isReconciled: false,
          reason: 'Missing Paymob provider transaction ID',
          mismatchType: 'ORDER_MISMATCH',
        };
      }

      // 1. Transaction Status, Pending & Error Flags
      const isSuccess = Boolean(obj.success === true || obj.success === 'true');
      const isPending = Boolean(obj.pending === true || obj.pending === 'true');
      const isError = Boolean(obj.error_occured === true || obj.error_occured === 'true');

      if (isPending) {
        return {
          isReconciled: false,
          reason: 'Paymob transaction is still pending completion / 3DS authorization',
          mismatchType: 'STATUS_INCOMPLETE',
        };
      }

      if (!isSuccess || isError) {
        return {
          isReconciled: false,
          reason: 'Paymob transaction was declined or an error occurred with provider',
          mismatchType: 'STATUS_INCOMPLETE',
        };
      }

      // 2. Strict Integer Minor Unit (Cents) Amount Reconciliation (SEC-02 Hardening)
      let actualAmountCents: number;
      try {
        actualAmountCents = validateProviderAmountCents(obj.amount_cents);
      } catch (err: any) {
        return {
          isReconciled: false,
          reason: err.message,
          mismatchType: 'INVALID_DATA',
        };
      }

      if (actualAmountCents !== expectedAmountCents) {
        const diff = actualAmountCents - expectedAmountCents;
        return {
          isReconciled: false,
          reason:
            diff < 0
              ? `Price tampering / underpayment detected! Actual paid: ${actualAmountCents} cents (${actualAmountCents / 100} EGP), Expected: ${expectedAmountCents} cents (${expectedAmountCents / 100} EGP)`
              : `Amount mismatch: Overpayment of ${diff} cents. Actual: ${actualAmountCents} cents, Expected: ${expectedAmountCents} cents`,
          mismatchType: 'AMOUNT_MISMATCH',
          expectedAmountCents,
          actualAmountCents,
        };
      }

      // 3. Currency Verification
      const expectedCurrency = (payment?.currency || 'EGP').trim().toUpperCase();
      const actualCurrency = String(obj.currency || '').trim().toUpperCase();
      if (!actualCurrency || actualCurrency !== expectedCurrency) {
        return {
          isReconciled: false,
          reason: `Currency mismatch: Paid in "${actualCurrency || 'NONE'}", expected "${expectedCurrency}"`,
          mismatchType: 'CURRENCY_MISMATCH',
        };
      }

      // 4. Paymob Integration ID Verification
      const configuredCardInt = String(
        this.configService.get<string>('paymob.integrationIdCard') ||
          this.configService.get<string>('PAYMOB_INTEGRATION_ID_CARD') ||
          this.configService.get<string>('PAYMOB_INTEGRATION_ID') ||
          '',
      ).trim();

      const configuredWalletInt = String(
        this.configService.get<string>('paymob.integrationIdWallet') ||
          this.configService.get<string>('PAYMOB_INTEGRATION_ID_WALLET') ||
          '',
      ).trim();

      const allowedIntegrations = [configuredCardInt, configuredWalletInt].filter(Boolean);
      const actualIntegrationId = String(obj.integration_id ?? '').trim();
      if (
        allowedIntegrations.length === 0 ||
        !actualIntegrationId ||
        !allowedIntegrations.includes(actualIntegrationId)
      ) {
        return {
          isReconciled: false,
          reason: 'Paymob integration could not be matched to a configured integration',
          mismatchType: 'INTEGRATION_MISMATCH',
        };
      }

      if (
        paymentAttempt?.integrationId !== undefined &&
        String(paymentAttempt.integrationId) !== actualIntegrationId
      ) {
        return {
          isReconciled: false,
          reason: 'Paymob integration does not match the persisted payment attempt',
          mismatchType: 'INTEGRATION_MISMATCH',
        };
      }

      // 5. Paymob Order ID & Merchant Order ID Mapping Verification
      const paymobOrder = obj.order;
      if (!paymobOrder || typeof paymobOrder !== 'object') {
        return {
          isReconciled: false,
          reason: 'Missing Paymob order association in transaction payload',
          mismatchType: 'ORDER_MISMATCH',
        };
      }
      {
        const paymobOrderId = Number(paymobOrder.id);
        if (!Number.isInteger(paymobOrderId) || paymobOrderId <= 0) {
          return {
            isReconciled: false,
            reason: `Invalid Paymob order ID in transaction payload: "${paymobOrder.id}"`,
            mismatchType: 'ORDER_MISMATCH',
          };
        }

        if (
          paymobOrder.amount_cents !== undefined &&
          paymobOrder.amount_cents !== null &&
          Number(paymobOrder.amount_cents) !== expectedAmountCents
        ) {
          return {
            isReconciled: false,
            reason: `Paymob order amount_cents (${paymobOrder.amount_cents}) does not match expected obligation (${expectedAmountCents})`,
            mismatchType: 'AMOUNT_MISMATCH',
            expectedAmountCents,
            actualAmountCents: Number(paymobOrder.amount_cents),
          };
        }
      }

      const rawMerchantOrderId = String(
        obj.order?.merchant_order_id ?? obj.merchant_order_id ?? '',
      ).trim();

      if (!rawMerchantOrderId) {
        return {
          isReconciled: false,
          reason: 'Missing merchant_order_id in provider transaction payload',
          mismatchType: 'ORDER_MISMATCH',
        };
      }

      // SEC-06 & SEC-07: PaymentAttempt Verification
      if (paymentAttempt) {
        // Assert attempt belongs to the expected internal Order and Payment
        if (paymentAttempt.orderId.toString() !== mainOrder._id.toString()) {
          return {
            isReconciled: false,
            reason: `Cross-order violation: Attempt belongs to Order ${paymentAttempt.orderId}, but reconciled against Order ${mainOrder._id}`,
            mismatchType: 'ORDER_MISMATCH',
          };
        }
        if (payment && paymentAttempt.paymentId.toString() !== payment._id.toString()) {
          return {
            isReconciled: false,
            reason: `Cross-payment violation: Attempt belongs to Payment ${paymentAttempt.paymentId}, but reconciled against Payment ${payment._id}`,
            mismatchType: 'ORDER_MISMATCH',
          };
        }
        if (
          paymentAttempt.merchantOrderReference &&
          rawMerchantOrderId !== paymentAttempt.merchantOrderReference
        ) {
          return {
            isReconciled: false,
            reason: `Attempt merchant reference mismatch: Expected "${paymentAttempt.merchantOrderReference}", received "${rawMerchantOrderId}"`,
            mismatchType: 'ORDER_MISMATCH',
          };
        }
        if (paymobOrder && paymentAttempt.providerOrderId) {
          if (String(paymobOrder.id) !== String(paymentAttempt.providerOrderId)) {
            return {
              isReconciled: false,
              reason: `Paymob order ID mismatch: Attempt expected "${paymentAttempt.providerOrderId}", payload has "${paymobOrder.id}"`,
              mismatchType: 'ORDER_MISMATCH',
            };
          }
        }
        if (!paymentAttempt.providerOrderId) {
          return {
            isReconciled: false,
            reason: 'Persisted payment attempt is missing its Paymob order ID',
            mismatchType: 'ORDER_MISMATCH',
          };
        }
      } else {
        // Backward compatibility fallback for legacy records
        const matchesOrderNumber =
          mainOrder.orderNumber &&
          (rawMerchantOrderId === mainOrder.orderNumber ||
            rawMerchantOrderId.startsWith(`${mainOrder.orderNumber}_`) ||
            rawMerchantOrderId.startsWith(`MO-${mainOrder.orderNumber}-`));
        const matchesOrderId =
          rawMerchantOrderId === mainOrder._id.toString() ||
          rawMerchantOrderId.startsWith(`${mainOrder._id.toString()}_`) ||
          rawMerchantOrderId.startsWith(`MO-${mainOrder._id.toString()}-`);

        if (!matchesOrderNumber && !matchesOrderId) {
          return {
            isReconciled: false,
            reason: `Order mapping mismatch: Provider transaction references merchant_order_id "${rawMerchantOrderId}", but expected order #${mainOrder.orderNumber}`,
            mismatchType: 'ORDER_MISMATCH',
          };
        }
      }

      // 6. Multi-Tenant / Selling Entity Association
      const entityOrders = await this.entityOrderRepo.getAll({
        mainOrderId: mainOrder._id,
      });

      if (!entityOrders || entityOrders.length === 0) {
        return {
          isReconciled: false,
          reason: `Multi-tenancy violation: No vendor/selling entity sub-orders found for Order ${mainOrder._id}`,
          mismatchType: 'TENANT_MISMATCH',
        };
      }

      // If payload or metadata specifies a selling entity, verify it belongs to this order
      const payloadVendorId =
        obj.metadata?.sellingEntityId ||
        obj.merchant_order_metadata?.sellingEntityId ||
        obj.order?.merchant_order_metadata?.sellingEntityId;
      if (payloadVendorId) {
        const isAuthorizedVendor = entityOrders.some(
          (eo) => eo.sellingEntityId.toString() === String(payloadVendorId),
        );
        if (!isAuthorizedVendor) {
          return {
            isReconciled: false,
            reason: `Cross-tenant violation: Selling entity "${payloadVendorId}" does not belong to Order ${mainOrder._id}`,
            mismatchType: 'TENANT_MISMATCH',
          };
        }
      }
    }

    return {
      isReconciled: true,
      expectedAmountCents,
    };
  }

  /**
   * Process successful payment: update Payment & MainOrder to PAID / CAPTURED
   * Gated strictly by financial reconciliation assertion and worker lease fencing.
   * Leverages MongoDB transactional outbox for atomic event consistency.
   */
  private async processSuccessfulPayment(
    transactionId: string,
    orderIdentifier: string,
    rawPayload: any,
    leaseContext?: {
      receiptId: Types.ObjectId;
      fencingToken: number;
      leaseOwnerToken: string;
    },
  ): Promise<{
    success: boolean;
    reason?: string;
    mismatchType?: string;
    payment?: any;
    mainOrder?: any;
    isDuplicate?: boolean;
    duplicateCapture?: boolean;
    status?: string;
    message?: string;
  }> {
    // 0. ASSERT ACTIVE LEASE OWNERSHIP (SEC-04 Fencing Guard)
    if (leaseContext) {
      const isLeaseActive = await this.webhookReceiptRepo.assertActiveLease(
        leaseContext.receiptId,
        leaseContext.fencingToken,
        leaseContext.leaseOwnerToken,
      );

      if (!isLeaseActive) {
        this.logger.error(
          `[FENCING VIOLATION] Worker lost lease ownership for receipt ${leaseContext.receiptId} (fencingToken: ${leaseContext.fencingToken}). Aborting financial state changes.`,
        );
        return {
          success: false,
          reason: 'Fencing violation: worker lost processing lease to a newer worker',
          mismatchType: 'FENCING_VIOLATION',
        };
      }
    }

    // 1. Resolve PaymentAttempt (SEC-06 & SEC-07: Exact Provider Correlation)
    let paymentAttempt: any = null;
    let payment: any = null;
    let mainOrder: any = null;
    const obj = rawPayload?.obj || rawPayload || {};
    const paymobOrderId = String(obj.order?.id ?? obj['order.id'] ?? '').trim();
    const rawMerchantRef = String(
      obj.order?.merchant_order_id ??
        obj.merchant_order_id ??
        rawPayload?.merchant_order_id ??
        '',
    ).trim();
    const amountCents = Number(obj.amount_cents ?? rawPayload?.amount_cents ?? 0);
    const currency = String(obj.currency || rawPayload?.currency || 'EGP').trim().toUpperCase();

    if (this.paymentAttemptRepo) {
      // A. Check if this provider transaction is already bound to an attempt
      const existingTxnAttempt =
        await this.paymentAttemptRepo.findByProviderTransactionId(
          'PAYMOB',
          transactionId,
        );

      // B. Lookup attempt by merchantOrderReference (SEC-07: Structured Correlation)
      if (rawMerchantRef) {
        paymentAttempt =
          await this.paymentAttemptRepo.findByMerchantReference(
            'PAYMOB',
            rawMerchantRef,
          );
      }

      // C. Lookup attempt by providerOrderId (SEC-06: Paymob Order ID)
      if (!paymentAttempt && paymobOrderId && paymobOrderId !== '-1') {
        paymentAttempt = await this.paymentAttemptRepo.findByProviderOrderId(
          'PAYMOB',
          paymobOrderId,
        );
      }

      // D. Verify transaction association uniqueness
      if (existingTxnAttempt) {
        if (
          paymentAttempt &&
          existingTxnAttempt._id.toString() !== paymentAttempt._id.toString()
        ) {
          this.logger.error(
            `[SECURITY AUDIT] Provider transaction ${transactionId} is already bound to Attempt ${existingTxnAttempt.attemptId}, but incoming payload claims Attempt ${paymentAttempt.attemptId}!`,
          );

          if (this.paymentAttemptRepo) {
            await this.paymentAttemptRepo.updateOne(
              { _id: paymentAttempt._id },
              {
                $set: {
                  status: PaymentAttemptStatusEnum.CONFLICT,
                  errorMessage: `AMBIGUOUS_TRANSACTION: Provider transaction ID ${transactionId} already associated with attempt ${existingTxnAttempt.attemptId}`,
                  'providerMetadata.requiresManualReview': true,
                  'providerMetadata.ambiguousTransactionId': transactionId,
                  'providerMetadata.conflictingAttemptId': existingTxnAttempt.attemptId,
                },
              },
            );
          }

          return {
            success: false,
            reason:
              'Provider transaction ID is already associated with another payment attempt',
            mismatchType: 'AMBIGUOUS_TRANSACTION',
          };
        }
        if (!paymentAttempt) {
          paymentAttempt = existingTxnAttempt;
        }
      }

      // E. Resolve MainOrder and Payment from the validated attempt
      if (paymentAttempt) {
        mainOrder = await this.mainOrderRepo.getOne({
          _id: paymentAttempt.orderId,
        });
        payment = await this.paymentRepo.getOne({
          _id: paymentAttempt.paymentId,
        });
      }
    }

    // New Paymob captures must correlate to the persisted attempt. Do not fall back
    // to order-number-only correlation for a financial success transition.
    if (!paymentAttempt) {
      return {
        success: false,
        reason: 'No persisted Paymob payment attempt matches this transaction',
        mismatchType: 'ORDER_MISMATCH',
      };
    }
    if (String(obj.id ?? '') !== String(transactionId)) {
      return {
        success: false,
        reason: 'Provider transaction ID does not match the transaction payload',
        mismatchType: 'ORDER_MISMATCH',
      };
    }

    // 2. Legacy fallback if PaymentAttempt was not found (historical records)
    if (!payment) {
      payment = await this.paymentRepo.getOne({ transactionId });
    }
    if (!payment && orderIdentifier) {
      mainOrder = await this.mainOrderRepo.getOne({
        orderNumber: orderIdentifier,
      });
      if (!mainOrder && orderIdentifier.match(/^[0-9a-fA-F]{24}$/)) {
        mainOrder = await this.mainOrderRepo.getOne({
          _id: orderIdentifier as any,
        });
      }
      const rawMerchant = String(
        rawPayload?.obj?.order?.merchant_order_id ??
          rawPayload?.order?.merchant_order_id ??
          rawPayload?.merchant_order_id ??
          '',
      ).trim();
      if (!mainOrder && rawMerchant && rawMerchant !== orderIdentifier) {
        mainOrder = await this.mainOrderRepo.getOne({
          orderNumber: rawMerchant,
        });
      }

      if (mainOrder) {
        payment = await this.paymentRepo.getOne({
          mainOrderId: mainOrder._id,
        });
      }
    } else if (payment && payment.mainOrderId && !mainOrder) {
      mainOrder = await this.mainOrderRepo.getOne({
        _id: payment.mainOrderId,
      });
    }

    if (!mainOrder && payment?.mainOrderId) {
      mainOrder = await this.mainOrderRepo.getOne({
        _id: payment.mainOrderId,
      });
    }

    if (!mainOrder && !payment) {
      this.logger.warn(
        `Webhook verified but matching payment/order record not found for transaction: ${transactionId}, order: ${orderIdentifier}`,
      );
      return {
        success: false,
        reason: `Record not found for transaction: ${transactionId}, order: ${orderIdentifier}`,
        mismatchType: 'ORDER_MISMATCH',
      };
    }

    // Two different provider transactions attempting to fulfill the same Payment (Duplicate Capture Protection)
    if (
      payment &&
      payment.status === PaymentStatusEnum.CAPTURED &&
      payment.providerTransactionId &&
      payment.providerTransactionId !== transactionId
    ) {
      this.logger.error(
        `[DUPLICATE CAPTURE ALERT] Payment ${payment._id} (Order #${mainOrder?.orderNumber}) was already CAPTURED by transaction ${payment.providerTransactionId}. Second capture received: transaction ${transactionId} (${amountCents} cents). Quarantining for refund.`,
      );

      // Record duplicate capture on payment attempt
      if (paymentAttempt && this.paymentAttemptRepo) {
        await this.paymentAttemptRepo.updateOne(
          { _id: paymentAttempt._id },
          {
            $set: {
              status: PaymentAttemptStatusEnum.CONFLICT,
              providerTransactionId: transactionId,
              providerOrderId: paymobOrderId,
              errorMessage: `DUPLICATE_CAPTURE_REQUIRES_REFUND: Payment was already fulfilled by transaction ${payment.providerTransactionId}`,
              'providerMetadata.duplicateCapture': true,
              'providerMetadata.originalTransactionId': payment.providerTransactionId,
              'providerMetadata.amountCents': amountCents,
            },
          },
        );
      }

      // Record duplicate capture in payment duplicateCaptures audit list atomically (deduplicated by providerTransactionId)
      await this.paymentRepo.updateOne(
        {
          _id: payment._id,
          'duplicateCaptures.providerTransactionId': { $ne: transactionId },
        },
        {
          $push: {
            duplicateCaptures: {
              providerTransactionId: transactionId,
              amountCents,
              currency,
              capturedAt: new Date(),
              refundStatus: 'REQUIRES_REFUND',
              reason: 'DUPLICATE_CAPTURE_REQUIRES_REFUND',
              refundAttempts: 0,
            },
          },
        },
      );

      // Enqueue durable Transactional Outbox event for reconciliation / automated refund workflow
      await this.outboxService.enqueue(
        'payment.duplicate_capture_detected',
        payment._id.toString(),
        {
          paymentId: payment._id.toString(),
          mainOrderId: mainOrder ? mainOrder._id.toString() : payment.mainOrderId?.toString(),
          orderNumber: mainOrder?.orderNumber || '',
          duplicateTransactionId: transactionId,
          originalTransactionId: payment.providerTransactionId,
          amountCents,
          currency,
        },
      );

      if (leaseContext) {
        await this.webhookReceiptRepo.markSuccess(
          leaseContext.receiptId,
          leaseContext.fencingToken,
          leaseContext.leaseOwnerToken,
          mainOrder ? mainOrder._id : undefined,
          payment._id,
        );
      }

      return {
        success: false,
        duplicateCapture: true,
        mismatchType: 'DUPLICATE_FULFILLMENT',
        status: 'DUPLICATE_CAPTURE_REQUIRES_REFUND',
        reason: 'Payment has already been captured by another transaction. Quarantined for refund.',
      };
    }

    // If mainOrder exists but payment does not, initialize payment document with PENDING
    if (mainOrder && !payment) {
      payment = await this.paymentRepo.create({
        mainOrderId: mainOrder._id,
        customerId: mainOrder.customerId,
        amount: mainOrder.totalAmount,
        currency: 'EGP',
        paymentMethod: PaymentMethodEnum.CARD,
        status: PaymentStatusEnum.PENDING,
        transactionId,
        idempotencyKey: `paymob-webhook-${transactionId}`,
      });
    }

    // 3. EXECUTE STRICT FINANCIAL RECONCILIATION GUARD BEFORE ANY STATUS TRANSITION
    const reconciliation = await this.reconcilePaymentTransaction(
      'paymob',
      rawPayload,
      mainOrder,
      payment,
      paymentAttempt,
    );

    if (!reconciliation.isReconciled) {
      this.logger.error(
        `[SECURITY AUDIT] Financial reconciliation REJECTED for Order #${mainOrder.orderNumber} (MainOrder: ${mainOrder._id}, Txn: ${transactionId}): ${reconciliation.reason}`,
      );

      // Underpayment / Price Tampering / Mismatch Handling:
      // Preserve provider transaction evidence so money debited by provider is never lost or masked.
      // A captured but mismatched transaction must NEVER be marked ordinary FAILED.
      // It transitions to REQUIRES_MANUAL_REVIEW while PaymentAttempt transitions to CONFLICT.
      if (reconciliation.mismatchType) {
        if (
          payment &&
          (payment.status === PaymentStatusEnum.PENDING ||
            payment.status === PaymentStatusEnum.FAILED ||
            payment.status === PaymentStatusEnum.REQUIRES_MANUAL_REVIEW)
        ) {
          await this.paymentRepo.updateOne(
            { _id: payment._id },
            {
              $set: {
                status: PaymentStatusEnum.REQUIRES_MANUAL_REVIEW,
                providerTransactionId: transactionId,
                providerOrderId: paymobOrderId,
                'providerMetadata.reconciliationFailed': true,
                'providerMetadata.reconciliationReason': reconciliation.reason,
                'providerMetadata.mismatchType': reconciliation.mismatchType,
                'providerMetadata.requiresManualReview': true,
                'providerMetadata.rawTransaction': rawPayload?.obj || rawPayload,
              },
            },
          );
        }
        if (paymentAttempt && this.paymentAttemptRepo) {
          await this.paymentAttemptRepo.updateOne(
            { _id: paymentAttempt._id },
            {
              $set: {
                status: PaymentAttemptStatusEnum.CONFLICT,
                providerTransactionId: transactionId,
                providerOrderId: paymobOrderId,
                errorMessage: `RECONCILIATION_FAILED: ${reconciliation.reason}`,
                'providerMetadata.reconciliationReason': reconciliation.reason,
                'providerMetadata.mismatchType': reconciliation.mismatchType,
                'providerMetadata.requiresManualReview': true,
              },
            },
          );
        }
      }

      // DO NOT mark MainOrder as PAID!
      // DO NOT emit payment.received!
      // DO NOT credit vendor wallets!
      return {
        success: false,
        reason: reconciliation.reason,
        mismatchType: reconciliation.mismatchType,
      };
    }

    // 4. TRANSITION TO CAPTURED AND PAID WITH TRANSACTIONAL OUTBOX & LEASE FENCING
    if (payment.status !== PaymentStatusEnum.CAPTURED) {
      await runSafeTransaction(
        this.connection,
        async (session) => {
          // Re-verify current order status inside transaction session
          const currentOrder = await this.mainOrderRepo.getOne(
            { _id: payment.mainOrderId },
            undefined,
            { session },
          );

          if (currentOrder?.status === MainOrderStatusEnum.CANCELLED) {
            this.logger.error(
              `[SECURITY AUDIT] Late payment capture received for CANCELLED Order #${mainOrder.orderNumber} (MainOrder: ${mainOrder._id}, Txn: ${transactionId}). Quarantining for refund.`,
            );

            // Record captured payment in REQUIRES_MANUAL_REVIEW
            await this.paymentRepo.updateOne(
              { _id: payment._id },
              {
                status: PaymentStatusEnum.REQUIRES_MANUAL_REVIEW,
                transactionId: String(transactionId),
                $push: {
                  statusHistory: {
                    status: PaymentStatusEnum.REQUIRES_MANUAL_REVIEW,
                    updatedAt: new Date(),
                    note: `Late capture received for CANCELLED order via transaction ${transactionId}. Quarantined for refund.`,
                  },
                },
              },
              { session },
            );

            if (paymentAttempt) {
              await this.paymentAttemptRepo.updateOne(
                { _id: paymentAttempt._id },
                {
                  status: PaymentAttemptStatusEnum.SUCCESS,
                  providerTransactionId: String(transactionId),
                  'providerMetadata.lateCaptureAfterCancellation': true,
                },
                { session },
              );
            }

            // Enqueue outbox event for late capture refund
            await this.outboxService.enqueue(
              'payment.late_capture_cancelled_order',
              payment._id.toString(),
              {
                paymentId: payment._id.toString(),
                mainOrderId: mainOrder._id.toString(),
                orderNumber: mainOrder.orderNumber,
                transactionId,
                amountCents: Math.round(Number(obj.amount_cents || obj.amount || 0)),
                currency: obj.currency || 'EGP',
              },
              session,
            );

            if (leaseContext) {
              await this.webhookReceiptRepo.markSuccess(
                leaseContext.receiptId,
                leaseContext.fencingToken,
                leaseContext.leaseOwnerToken,
                mainOrder._id,
                payment._id,
                session,
              );
            }

            return;
          }

          // Verify that active reservations exist and match the order items count/quantity before marking payment as CAPTURED and order as PAID (H2)
          if (!this.stockReservationRepo || !this.inventoryRepo) {
            throw new ConflictException(
              `Stock reservation and inventory repositories are required to process webhook for order #${mainOrder.orderNumber}`,
            );
          }

          const activeReservations =
            await this.stockReservationRepo.findActiveByOrderId(
              payment.mainOrderId,
              { session },
            );

          const entityOrders = await this.entityOrderRepo.getAll(
            { mainOrderId: mainOrder._id },
            undefined,
            { session },
          );

          const expectedItemMap = new Map<string, number>();
          for (const eo of entityOrders) {
            for (const item of eo.items || []) {
              const s = (item.sku || '').trim();
              expectedItemMap.set(s, (expectedItemMap.get(s) || 0) + item.quantity);
            }
          }

          if (activeReservations.length === 0 && expectedItemMap.size > 0) {
            throw new ConflictException(
              `No active stock reservations found for order #${mainOrder.orderNumber}`,
            );
          }

          const reservedItemMap = new Map<string, number>();
          for (const res of activeReservations) {
            const s = res.sku.trim();
            reservedItemMap.set(s, (reservedItemMap.get(s) || 0) + res.quantity);
          }

          if (reservedItemMap.size !== expectedItemMap.size) {
            throw new ConflictException(
              `Stock reservation SKU count mismatch for order #${mainOrder.orderNumber}: expected ${expectedItemMap.size} distinct SKUs, found ${reservedItemMap.size}`,
            );
          }

          for (const [sku, expectedQty] of expectedItemMap.entries()) {
            const reservedQty = reservedItemMap.get(sku);
            if (reservedQty === undefined) {
              throw new ConflictException(
                `Missing stock reservation for SKU ${sku} in order #${mainOrder.orderNumber}`,
              );
            }
            if (reservedQty !== expectedQty) {
              throw new ConflictException(
                `Stock reservation quantity mismatch for SKU ${sku}: expected ${expectedQty}, reserved ${reservedQty}`,
              );
            }
          }

          // Atomically commit reserved inventory for this order (Dual-Key Fail-Closed Invariant)
          for (const res of activeReservations) {
            const comm = await this.stockReservationRepo.commitReservationAtomic(
              payment.mainOrderId,
              res.sku,
              { session },
            );
            if (!comm) {
              throw new ConflictException(
                `Failed to commit reservation for SKU ${res.sku}: reservation not in RESERVED state`,
              );
            }
            const commStock = await this.inventoryRepo.commitStockAtomic(
              res.sku,
              res.quantity,
              { session },
            );
            if (!commStock) {
              throw new ConflictException(
                `Failed to commit stock for SKU ${res.sku}: insufficient reservedStock`,
              );
            }
          }

          // Conditional update on PaymentAttempt to SUCCESS
          if (paymentAttempt) {
            await this.paymentAttemptRepo.updateOne(
              {
                _id: paymentAttempt._id,
                status: { $ne: PaymentAttemptStatusEnum.SUCCESS },
              },
              {
                $set: {
                  status: PaymentAttemptStatusEnum.SUCCESS,
                  providerTransactionId: transactionId,
                  providerOrderId: paymobOrderId,
                  'providerMetadata.capturedAt': new Date(),
                },
              },
              { session },
            );
          }

          // Conditional atomic update on Payment: only if not already CAPTURED
          const paymentRes = await this.paymentRepo.updateOne(
            { _id: payment._id, status: { $ne: PaymentStatusEnum.CAPTURED } },
            {
              $set: {
                status: PaymentStatusEnum.CAPTURED,
                transactionId,
                providerTransactionId: transactionId,
                providerOrderId: paymobOrderId,
                ...(paymentAttempt ? { activeAttemptId: paymentAttempt.attemptId } : {}),
              },
            },
            { session },
          );

          if (paymentRes) {
            // Replace { status: { $ne: MainOrderStatusEnum.PAID } } with explicit allowable source states (C4)
            const updatedOrder = await this.mainOrderRepo.updateOne(
              {
                _id: payment.mainOrderId,
                status: MainOrderStatusEnum.PENDING_PAYMENT,
              },
              {
                $set: {
                  status: MainOrderStatusEnum.PAID,
                },
              },
              { session },
            );

            if (!updatedOrder) {
              throw new ConflictException(
                `Order #${mainOrder.orderNumber} status could not be transitioned to PAID (current status: ${currentOrder?.status})`,
              );
            }

            // Transition vendor sub-orders according to operational merchant eligibility
            if (!this.merchantEligibilityService) {
              // Backward-compatibility: if service not injected, transition all vendor sub-orders
              await this.entityOrderRepo.updateMany(
                { mainOrderId: mainOrder._id },
                { $set: { status: EntityOrderStatusEnum.CONFIRMED } },
                { session },
              );
            } else {
              for (const eo of entityOrders) {
                let isMerchantEligible = true;
                if (eo.sellingEntityId) {
                  const check = await this.merchantEligibilityService.validateEntity(
                    eo.sellingEntityId,
                    session,
                  );
                  isMerchantEligible = check.isEligible;
                }

                if (isMerchantEligible) {
                  await this.entityOrderRepo.updateOne(
                    { _id: eo._id },
                    {
                      $set: { status: EntityOrderStatusEnum.CONFIRMED },
                      $push: {
                        statusHistory: {
                          status: EntityOrderStatusEnum.CONFIRMED,
                          updatedAt: new Date(),
                          note: 'تم تأكيد استلام الدفع الإلكتروني بنجاح وجاري تجهيز الطلب',
                        },
                      },
                    },
                    { session },
                  );
                } else {
                  await this.entityOrderRepo.updateOne(
                    { _id: eo._id },
                    {
                      $push: {
                        statusHistory: {
                          status: eo.status || EntityOrderStatusEnum.PENDING,
                          updatedAt: new Date(),
                          note: 'تم تجميد تأكيد الطلب الفرعي لأن التاجر قيد الإيقاف من قبل الإدارة',
                        },
                      },
                    },
                    { session },
                  );
                }
              }
            }

            // Enqueue durable Transactional Outbox event
            await this.outboxService.enqueue(
              'payment.received',
              payment._id.toString(),
              {
                paymentId: payment._id.toString(),
                mainOrderId: mainOrder._id.toString(),
                customerId: mainOrder.customerId?.toString() || payment.customerId?.toString() || '',
                amount: payment.amount,
                transactionId,
              },
              session,
            );
          }

          // Atomically commit receipt success with fencing check inside transaction
          if (leaseContext) {
            const committed = await this.webhookReceiptRepo.markSuccess(
              leaseContext.receiptId,
              leaseContext.fencingToken,
              leaseContext.leaseOwnerToken,
              mainOrder._id,
              payment._id,
              session,
            );

            if (!committed) {
              throw new Error(
                `[FENCING VIOLATION] Stale worker lease rejected during transaction commit for receipt ${leaseContext.receiptId}`,
              );
            }
          }
        },
        this.logger,
      );

      this.logger.log(
        `Payment for Order #${mainOrder.orderNumber} successfully reconciled and transitioned to CAPTURED / PAID`,
      );

      // Trigger asynchronous dispatch of pending outbox events (at-least-once delivery)
      await this.outboxService.dispatchPending();
    } else if (leaseContext) {
      // Payment already captured by this transaction; commit receipt as PROCESSED_SUCCESS
      await this.webhookReceiptRepo.markSuccess(
        leaseContext.receiptId,
        leaseContext.fencingToken,
        leaseContext.leaseOwnerToken,
        mainOrder._id,
        payment._id,
      );
    }

    return {
      success: true,
      payment,
      mainOrder,
    };
  }

  /**
   * Process failed or declined transaction notification from provider
   */
  private async processFailedPayment(
    transactionId: string,
    orderIdentifier: string,
    rawPayload: any,
  ) {
    const obj = rawPayload?.obj || rawPayload;
    const isPending = Boolean(obj?.pending === true || obj?.pending === 'true');

    // If transaction is still pending, do not fail it prematurely
    if (isPending) {
      this.logger.log(`Payment transaction ${transactionId} for order ${orderIdentifier} is pending.`);
      return;
    }

    let paymentAttempt: any = null;
    const paymobOrderId = String(obj?.order?.id ?? obj?.['order.id'] ?? '').trim();
    const rawMerchant = String(
      obj?.order?.merchant_order_id ?? obj?.merchant_order_id ?? '',
    ).trim();

    if (this.paymentAttemptRepo) {
      if (rawMerchant) {
        paymentAttempt = await this.paymentAttemptRepo.findByMerchantReference(
          'PAYMOB',
          rawMerchant,
        );
      }
      if (!paymentAttempt && paymobOrderId && paymobOrderId !== '-1') {
        paymentAttempt = await this.paymentAttemptRepo.findByProviderOrderId(
          'PAYMOB',
          paymobOrderId,
        );
      }
      if (paymentAttempt) {
        await this.paymentAttemptRepo.updateOne(
          { _id: paymentAttempt._id },
          {
            $set: {
              status: PaymentAttemptStatusEnum.FAILED,
              providerTransactionId: transactionId,
              providerOrderId: paymobOrderId,
              errorMessage:
                obj?.data?.message ||
                obj?.data?.txn_response_code ||
                'Transaction declined or error occurred',
            },
          },
        );
      }
    }

    let payment = await this.paymentRepo.getOne({ transactionId });
    if (!payment && paymentAttempt) {
      payment = await this.paymentRepo.getOne({ _id: paymentAttempt.paymentId });
    }
    if (!payment && orderIdentifier) {
      let mainOrder = await this.mainOrderRepo.getOne({ orderNumber: orderIdentifier });
      if (!mainOrder && orderIdentifier.match(/^[0-9a-fA-F]{24}$/)) {
        mainOrder = await this.mainOrderRepo.getOne({ _id: orderIdentifier as any });
      }
      const rawMerchant = String(
        obj?.order?.merchant_order_id ?? obj?.merchant_order_id ?? '',
      ).trim();
      if (!mainOrder && rawMerchant && rawMerchant !== orderIdentifier) {
        mainOrder = await this.mainOrderRepo.getOne({ orderNumber: rawMerchant });
      }
      if (mainOrder) {
        payment = await this.paymentRepo.getOne({ mainOrderId: mainOrder._id });
      }
    }

    if (payment && payment.status === PaymentStatusEnum.PENDING) {
      await runSafeTransaction(this.connection, async (session) => {
        await this.paymentRepo.updateOne(
          { _id: payment._id, status: PaymentStatusEnum.PENDING },
          { $set: { status: PaymentStatusEnum.FAILED } },
          { session },
        );

        // Release active stock reservations so held inventory is unlocked
        if (this.stockReservationRepo && this.inventoryRepo && payment.mainOrderId) {
          const activeReservations = await this.stockReservationRepo.findActiveByOrderId(
            payment.mainOrderId,
            { session },
          );
          for (const res of activeReservations) {
            const rel = await this.stockReservationRepo.releaseReservationAtomic(
              payment.mainOrderId,
              res.sku,
              { session },
            );
            if (!rel) {
              throw new ConflictException(
                `Failed to release reservation for SKU ${res.sku}: reservation not in RESERVED state`,
              );
            }
            const relStock = await this.inventoryRepo.releaseStockAtomic(
              res.sku,
              res.quantity,
              { session },
            );
            if (!relStock) {
              throw new ConflictException(
                `Failed to release stock for SKU ${res.sku}: insufficient reservedStock`,
              );
            }
          }
        }
      }, this.logger);

      this.logger.log(`Payment ${payment._id} marked FAILED following provider notification`);
    }
  }
}
