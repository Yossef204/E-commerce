import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Connection, Types } from 'mongoose';
import { InjectConnection } from '@nestjs/mongoose';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import type { Cache } from 'cache-manager';
import {
  CACHE_SERVICE,
  ICacheService,
} from '../../shared/cache/interfaces/cache-service.interface';
import {
  MAILER_SERVICE,
  IMailerService,
} from '../../shared/mailer/interfaces/mailer.interface';
import { MainOrderRepo } from '../../models/order/main-order.repository';
import { EntityOrderRepo } from '../../models/order/entity-order.repository';
import { InventoryRepo } from '../../models/inventory/inventory.repository';
import { ProductRepo } from '../../models/product/product.repository';
import { SellingEntityRepo } from '../../models/selling-entity/selling-entity.repository';
import { UserRepo } from '../../models/user/user.repository';
import { EscrowRepo } from '../../models/escrow/escrow.repository';
import { LedgerRepo } from '../../models/ledger/ledger.repository';
import { PaymentRepo } from '../../models/payment/payment.repository';
import { PaymentAttemptRepo } from '../../models/payment/payment-attempt.repository';
import { PaymentAttemptStatusEnum } from '../../models/payment/payment-attempt.schema';
import { PaymentOutboxRepo } from '../../models/payment/payment-outbox.repository';
import { OutboxStatusEnum } from '../../models/payment/payment-outbox.schema';
import { StockReservationRepo } from '../../models/inventory/stock-reservation.repository';
import { StockReservationStatusEnum } from '../../models/inventory/stock-reservation.schema';
import { OrderFactory, ResolvedCartItem } from './factory/order.factory';
import { CheckoutDto } from './dto/checkout.dto';
import { UpdateEntityOrderStatusDto } from './dto/update-entity-order-status.dto';
import { ProductApprovalStatusEnum } from '../../common/enums/product-approval-status.enum';
import { EntityOrderStatusEnum } from '../../common/enums/entity-order-status.enum';
import { RolesEnum } from '../../common/enums/roles';
import { MainOrderStatusEnum } from '../../common/enums/main-order-status.enum';
import { EscrowStatusEnum } from '../../common/enums/escrow-status.enum';
import { LedgerAccountEnum } from '../../common/enums/ledger-account.enum';
import { LedgerEntryTypeEnum } from '../../common/enums/ledger-entry-type.enum';
import {
  LedgerMovementTypeEnum,
  LedgerEntryStatusEnum,
} from '../../models/ledger/ledger-entry.schema';
import { PaymentMethodEnum } from '../../common/enums/payment-method.enum';
import { PaymentStatusEnum } from '../../common/enums/payment-status.enum';
import { CouponScopeEnum } from '../../common/enums/coupon-scope.enum';
import { CouponService } from '../coupon/coupon.service';
import { Permission } from '../../common/enums/permission.enum';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { OrderPlacedEvent } from '../../common/events/order-placed.event';
import { AuditLogEvent } from '../../common/events/audit-log.event';
import { AuditActionEnum } from '../../common/enums/audit-action.enum';
import { AuditService, CanonicalTenantContext } from '../audit/audit.service';
import { ORDER_AUDIT_EVENTS, OrderAuditEvent } from './events/order-audit.event';
import {
  OrderCreatedEvent,
  OrderStatusUpdatedEvent,
} from '../notification/events/notification.events';
import { NotificationService } from '../notification/notification.service';
import { NotificationTypeEnum } from '../../common/enums/notification-type.enum';
import { NotificationChannelEnum } from '../../common/enums/notification-channel.enum';
import { PaymentContext } from '../../shared/payment/context/payment.context';
import { runSafeTransaction } from '../../common/utils/transaction.util';
import { MailService } from '../../shared/mailer/mail.service';
import * as crypto from 'crypto';
import { REDIS_CLIENT } from '../../shared/cache/custom-cache.module';
import { MerchantEligibilityService } from '../selling-entity/merchant-eligibility.service';
import { CheckoutIdempotencyService } from '../idempotency/checkout-idempotency.service';
import { IdempotencyRecordRepo } from '../../models/idempotency/idempotency-record.repository';

@Injectable()
export class OrderService {
  private readonly logger = new Logger(OrderService.name);

  constructor(
    @InjectConnection() private readonly connection: Connection,
    private readonly mainOrderRepo: MainOrderRepo,
    private readonly entityOrderRepo: EntityOrderRepo,
    private readonly inventoryRepo: InventoryRepo,
    private readonly productRepo: ProductRepo,
    private readonly sellingEntityRepo: SellingEntityRepo,
    private readonly userRepo: UserRepo,
    private readonly escrowRepo: EscrowRepo,
    private readonly ledgerRepo: LedgerRepo,
    private readonly paymentRepo: PaymentRepo,
    private readonly paymentContext: PaymentContext,
    private readonly orderFactory: OrderFactory,
    private readonly eventEmitter: EventEmitter2,
    private readonly couponService: CouponService,
    private readonly notificationService: NotificationService,
    private readonly paymentAttemptRepo: PaymentAttemptRepo,
    private readonly stockReservationRepo: StockReservationRepo,
    @Optional() @Inject(CACHE_SERVICE) private readonly cacheService?: ICacheService,
    @Optional() @Inject(CACHE_MANAGER) private readonly cacheManagerInstance?: Cache,
    @Optional() @Inject(MAILER_SERVICE) private readonly mailerService?: IMailerService,
    @Optional() private readonly mailServiceInstance?: MailService,
    @Optional() private readonly paymentOutboxRepo?: PaymentOutboxRepo,
    @Optional() @Inject(REDIS_CLIENT) private readonly redisClient?: any,
    @Optional() private readonly merchantEligibilityService?: MerchantEligibilityService,
    @Optional() private readonly checkoutIdempotencyService?: CheckoutIdempotencyService,
    @Optional() private readonly idempotencyRecordRepo?: IdempotencyRecordRepo,
    @Optional() private readonly auditService?: AuditService,
  ) {}

  private buildOrderAuditTenantContext(
    sellerIds: (string | Types.ObjectId)[],
  ): CanonicalTenantContext {
    const normalized = Array.from(
      new Set(
        (sellerIds || [])
          .filter((id) => Boolean(id) && Types.ObjectId.isValid(id.toString()))
          .map((id) => new Types.ObjectId(id.toString()).toHexString().toLowerCase()),
      ),
    ).sort();

    if (normalized.length === 0) {
      throw new InternalServerErrorException(
        'Cannot establish trusted tenant context for MainOrder audit: no valid seller IDs.',
      );
    }
    if (normalized.length === 1) {
      return {
        scope: 'SELLING_ENTITY',
        sellingEntityId: new Types.ObjectId(normalized[0]),
        canonicalKey: `SE:${normalized[0]}`,
      };
    }
    return {
      scope: 'CROSS_TENANT',
      sellingEntityIds: normalized.map((h) => new Types.ObjectId(h)),
      canonicalKey: `CT:${normalized.join(',')}`,
    };
  }

  private getEligibilityService(): MerchantEligibilityService | undefined {
    if (this.merchantEligibilityService) {
      return this.merchantEligibilityService;
    }
    if (this.sellingEntityRepo?.model) {
      return new MerchantEligibilityService(this.sellingEntityRepo);
    }
    return undefined;
  }

  /**
   * Safe lock acquisition for COD OTP verification.
   * Acquires lock:otp:{orderId} with a random token (NX PX).
   * Fails closed if Redis is unavailable.
   */
  public async acquireOtpLock(
    orderIdStr: string,
    token: string,
    ttlMs: number = 10000,
  ): Promise<boolean> {
    const lockKey = `lock:otp:${orderIdStr}`;
    if (!this.redisClient) {
      if (process.env.NODE_ENV === 'test') {
        return true;
      }
      throw new ServiceUnavailableException('Distributed lock service (Redis) is unavailable');
    }

    try {
      if (!this.redisClient.isOpen && typeof this.redisClient.connect === 'function') {
        await this.redisClient.connect();
      }
      const result = await this.redisClient.set(lockKey, token, {
        NX: true,
        PX: ttlMs,
      });
      return result === 'OK';
    } catch (err: any) {
      this.logger.error(
        `Redis lock acquisition failure for ${lockKey}: ${err.message}`,
      );
      throw new ServiceUnavailableException(
        'Distributed lock service (Redis) error during lock acquisition',
      );
    }
  }

  /**
   * Safe lock release: Only deletes the lock if the stored token matches.
   * Uses atomic Lua script on Redis. Prevents releasing an expired/reacquired lock.
   */
  public async releaseOtpLock(
    orderIdStr: string,
    token: string,
  ): Promise<boolean> {
    if (!token) return false;
    const lockKey = `lock:otp:${orderIdStr}`;

    if (!this.redisClient) {
      return true;
    }

    const LUA_SAFE_RELEASE = `
      if redis.call("get", KEYS[1]) == ARGV[1] then
        return redis.call("del", KEYS[1])
      else
        return 0
      end
    `;
    try {
      if (!this.redisClient.isOpen && typeof this.redisClient.connect === 'function') {
        await this.redisClient.connect();
      }
      const res = await this.redisClient.eval(LUA_SAFE_RELEASE, {
        keys: [lockKey],
        arguments: [token],
      });
      return Number(res) === 1;
    } catch (err: any) {
      this.logger.error(
        `Redis lock release error for ${lockKey}: ${err.message}`,
      );
      return false;
    }
  }

  /**
   * Concurrency-safe atomic OTP evaluation & attempt tracking via Redis Lua script.
   * Returns:
   *   status: 1 (Match), 0 (Mismatch), -1 (Expired/Missing), -2 (Max attempts exceeded)
   *   attempts: current attempt count
   */
  public async evaluateOtpAttempt(
    orderIdStr: string,
    submittedOtp: string,
    maxAttempts: number = 5,
    ttlSeconds: number = 300,
  ): Promise<{ status: number; attempts: number }> {
    const otpKey = `cod_otp:orderId:${orderIdStr}`;

    if (this.redisClient && (this.redisClient.isOpen || typeof this.redisClient.connect === 'function')) {
      const LUA_EVAL_OTP = `
        local pttl = redis.call('pttl', KEYS[1])
        if pttl <= 0 then
          return { -1, 0 }
        end
        local raw = redis.call('get', KEYS[1])
        if not raw then
          return { -1, 0 }
        end
        local data = cjson.decode(raw)
        local currentAttempts = tonumber(data.attempts or 0)
        if currentAttempts >= tonumber(ARGV[2]) then
          return { -2, currentAttempts }
        end
        local newAttempts = currentAttempts + 1
        data.attempts = newAttempts
        redis.call('set', KEYS[1], cjson.encode(data), 'PX', pttl)
        if tostring(data.otp) == tostring(ARGV[1]) then
          return { 1, newAttempts }
        else
          return { 0, newAttempts }
        end
      `;

      try {
        if (!this.redisClient.isOpen && typeof this.redisClient.connect === 'function') {
          await this.redisClient.connect();
        }
        const result: any = await this.redisClient.eval(LUA_EVAL_OTP, {
          keys: [otpKey],
          arguments: [
            submittedOtp.trim(),
            String(maxAttempts),
            String(ttlSeconds),
          ],
        });

        if (Array.isArray(result)) {
          return { status: Number(result[0]), attempts: Number(result[1]) };
        }
        throw new Error('Invalid Redis response format from OTP Lua evaluation');
      } catch (err: any) {
        this.logger.error(
          `Redis Lua OTP evaluation failed: ${err.message}`,
        );
        throw new ServiceUnavailableException(
          'Distributed cache service (Redis) error during OTP evaluation',
        );
      }
    }

    // Fail closed in production if Redis is missing. In test mode without Redis required, allow cacheManager fallback.
    if (process.env.NODE_ENV === 'test' && !process.env.REQUIRE_REDIS_FOR_TESTS) {
      const rawData = await this.cacheManager.get(otpKey);
      if (!rawData) {
        return { status: -1, attempts: 0 };
      }
      const data = typeof rawData === 'string' ? JSON.parse(rawData) : rawData;
      const currentAttempts = Number(data.attempts || 0);
      if (currentAttempts >= maxAttempts) {
        return { status: -2, attempts: currentAttempts };
      }
      let remainingMs = ttlSeconds * 1000;
      if (data.issuedAt) {
        const elapsed = Date.now() - Number(data.issuedAt);
        remainingMs = Math.round(ttlSeconds * 1000 - elapsed);
        if (remainingMs <= 0) {
          return { status: -1, attempts: 0 };
        }
      }
      const newAttempts = currentAttempts + 1;
      data.attempts = newAttempts;
      await this.cacheManager.set(otpKey, JSON.stringify(data), remainingMs);

      if (String(data.otp).trim() === submittedOtp.trim()) {
        return { status: 1, attempts: newAttempts };
      }
      return { status: 0, attempts: newAttempts };
    }

    throw new ServiceUnavailableException(
      'Distributed cache service (Redis) is unavailable for OTP evaluation',
    );
  }

  /**
   * Persists COD OTP strictly with Redis.
   * Fails closed if Redis is unavailable or disconnected.
   */
  public async storeCodOtpStrict(
    orderIdStr: string,
    otpData: {
      otp: string;
      attempts: number;
      customerId: string;
      orderId: string;
      issuedAt: number;
    },
    ttlSeconds: number = 300,
  ): Promise<void> {
    const otpKey = `cod_otp:orderId:${orderIdStr}`;
    const resendLockKey = `cod_otp_resend_lock:${orderIdStr}`;
    const serialized = JSON.stringify(otpData);

    if (this.redisClient && (this.redisClient.isOpen || typeof this.redisClient.connect === 'function')) {
      try {
        if (!this.redisClient.isOpen && typeof this.redisClient.connect === 'function') {
          await this.redisClient.connect();
        }
        await this.redisClient.set(otpKey, serialized, { EX: ttlSeconds });
        await this.redisClient.set(resendLockKey, 'locked', { EX: 60 });
        return;
      } catch (err: any) {
        this.logger.error(`Failed to store COD OTP in Redis: ${err.message}`);
        throw new ServiceUnavailableException(
          'Distributed cache service (Redis) failed while persisting COD OTP',
        );
      }
    }

    if (process.env.NODE_ENV === 'test' && !process.env.REQUIRE_REDIS_FOR_TESTS) {
      await this.cacheManager.set(otpKey, serialized, ttlSeconds * 1000);
      await this.cacheManager.set(resendLockKey, 'locked', 60 * 1000);
      return;
    }

    throw new ServiceUnavailableException(
      'Distributed cache service (Redis) is unavailable for storing COD OTP',
    );
  }

  /**
   * Atomically transitions unconfirmed ledger entries to CANCELLED upon order cancellation.
   * Scoped by orderId, entityOrderId, sellingEntityId, and exact payment method / status predicates.
   */
  private async cancelOrderLedgerEntriesAtomic(
    mainOrder: any,
    entityOrders: any[],
    ...passOptions: any[]
  ): Promise<void> {
    if (!this.ledgerRepo?.model) return;

    for (const eo of entityOrders) {
      // 1. COD commission entries: HELD_ESCROW -> CANCELLED
      await this.ledgerRepo.model.updateMany(
        {
          orderId: mainOrder._id,
          entityOrderId: eo._id,
          sellingEntityId: eo.sellingEntityId,
          entryType: LedgerMovementTypeEnum.PLATFORM_FEE_DEBIT,
          paymentMethod: PaymentMethodEnum.COD,
          status: LedgerEntryStatusEnum.HELD_ESCROW,
        },
        {
          $set: {
            status: LedgerEntryStatusEnum.CANCELLED,
            description: `إلغاء عمولة المنصة المعلقة لإلغاء طلب الدفع عند الاستلام #${mainOrder.orderNumber || eo._id}`,
          },
        },
        ...passOptions,
      );

      // 2. Online unconfirmed escrow holds: HELD_ESCROW -> CANCELLED
      await this.ledgerRepo.model.updateMany(
        {
          orderId: mainOrder._id,
          entityOrderId: eo._id,
          sellingEntityId: eo.sellingEntityId,
          entryType: LedgerMovementTypeEnum.ORDER_CREDIT,
          status: LedgerEntryStatusEnum.HELD_ESCROW,
        },
        {
          $set: {
            status: LedgerEntryStatusEnum.CANCELLED,
            description: `إلغاء حجز الضمان لإلغاء الطلب غير المؤكد #${mainOrder.orderNumber || eo._id}`,
          },
        },
        ...passOptions,
      );

      // 3. Online unconfirmed commission: SETTLED -> CANCELLED (only for unconfirmed/unpaid orders)
      await this.ledgerRepo.model.updateMany(
        {
          orderId: mainOrder._id,
          entityOrderId: eo._id,
          sellingEntityId: eo.sellingEntityId,
          entryType: LedgerMovementTypeEnum.PLATFORM_FEE_DEBIT,
          status: LedgerEntryStatusEnum.SETTLED,
          paymentMethod: { $ne: PaymentMethodEnum.COD },
        },
        {
          $set: {
            status: LedgerEntryStatusEnum.CANCELLED,
            description: `إلغاء استحقاق عمولة المنصة لإلغاء الطلب الإلكتروني غير المؤكد #${mainOrder.orderNumber || eo._id}`,
          },
        },
        ...passOptions,
      );
    }
  }

  /**
   * Transactionally cancels order and releases stock reservations if COD OTP persistence fails after checkout.
   * Atomic, ownership-aware, and fails closed with durable outbox recovery.
   */
  private async compensateFailedCodIssuance(
    mainOrder: any,
    entityOrders: any[],
  ): Promise<void> {
    const orderIdStr = mainOrder._id.toString();
    try {
      await runSafeTransaction(
        this.connection,
        async (session) => {
          const passOptions = session ? [{ session }] : [];

          // 1. Verify and conditionally transition MainOrder to CANCELLED
          const cancelledMain = await this.mainOrderRepo.updateOne(
            {
              _id: mainOrder._id,
              status: MainOrderStatusEnum.PENDING_COD_VERIFICATION,
            },
            { status: MainOrderStatusEnum.CANCELLED },
            ...passOptions,
          );

          if (!cancelledMain) {
            throw new ConflictException(
              `[Compensation] Failed to conditionally cancel MainOrder ${orderIdStr}: status is not PENDING_COD_VERIFICATION or order not found`,
            );
          }

          // 2. Fetch and strictly validate active stock reservations
          const reservations =
            await this.stockReservationRepo.findActiveByOrderId(
              mainOrder._id,
              ...passOptions,
            );

          // Build expected item map from entity orders
          const expectedItemMap = new Map<string, number>();
          for (const eo of entityOrders) {
            for (const item of eo.items || []) {
              const sku = (item.sku || '').trim();
              expectedItemMap.set(sku, (expectedItemMap.get(sku) || 0) + Number(item.quantity || 0));
            }
          }

          if (reservations.length === 0 && expectedItemMap.size > 0) {
            throw new ConflictException(
              `[Compensation] Missing active stock reservations for order ${orderIdStr}`,
            );
          }

          const reservedItemMap = new Map<string, number>();
          for (const res of reservations) {
            const sku = res.sku.trim();
            reservedItemMap.set(sku, (reservedItemMap.get(sku) || 0) + Number(res.quantity || 0));
          }

          if (reservedItemMap.size !== expectedItemMap.size) {
            throw new ConflictException(
              `[Compensation] SKU count mismatch for order ${orderIdStr}: expected ${expectedItemMap.size}, found ${reservedItemMap.size}`,
            );
          }

          for (const [sku, expectedQty] of expectedItemMap.entries()) {
            const reservedQty = reservedItemMap.get(sku);
            if (reservedQty !== expectedQty) {
              throw new ConflictException(
                `[Compensation] Quantity mismatch for SKU ${sku}: expected ${expectedQty}, reserved ${reservedQty}`,
              );
            }
          }

          // 3. Atomically release each reservation and corresponding inventory
          for (const res of reservations) {
            const relRes = await this.stockReservationRepo.releaseReservationAtomic(
              mainOrder._id,
              res.sku,
              ...passOptions,
            );
            if (!relRes) {
              throw new ConflictException(
                `[Compensation] Failed to release reservation for SKU ${res.sku}`,
              );
            }

            const relStock = await this.inventoryRepo.releaseStockAtomic(
              res.sku,
              res.quantity,
              ...passOptions,
            );
            if (!relStock) {
              throw new ConflictException(
                `[Compensation] Failed to release inventory stock for SKU ${res.sku}`,
              );
            }
          }

          // 4. Transition each EntityOrder
          for (const eo of entityOrders) {
            await this.entityOrderRepo.updateOne(
              { _id: eo._id },
              {
                status: EntityOrderStatusEnum.CANCELLED,
                $push: {
                  statusHistory: {
                    status: EntityOrderStatusEnum.CANCELLED,
                    updatedAt: new Date(),
                    note: 'Order cancelled due to COD OTP persistence failure during checkout',
                  },
                },
              },
              ...passOptions,
            );
          }

          // 5. Atomically transition unconfirmed ledger entries to CANCELLED
          await this.cancelOrderLedgerEntriesAtomic(
            mainOrder,
            entityOrders,
            ...passOptions,
          );
        },
        this.logger,
      );
    } catch (compErr: any) {
      this.logger.error(
        `Critical: Failed to compensate COD issuance failure for order ${orderIdStr}: ${compErr.message}`,
      );

      // Persist durable recovery record in PaymentOutbox so operator/worker can reconcile
      try {
        if (this.paymentOutboxRepo) {
          await this.paymentOutboxRepo.create({
            eventId: crypto.randomUUID(),
            eventType: 'order.cod_compensation_failed',
            aggregateId: orderIdStr,
            payload: {
              orderId: orderIdStr,
              orderNumber: mainOrder.orderNumber,
              customerId: mainOrder.customerId?.toString(),
              error: compErr.message,
              failedAt: new Date().toISOString(),
            },
            status: OutboxStatusEnum.PENDING,
            retryCount: 0,
            lastError: compErr.message,
          });
        }
      } catch (outboxErr: any) {
        this.logger.error(
          `Failed to persist compensation outbox recovery record for order ${orderIdStr}: ${outboxErr.message}`,
        );
      }

      throw compErr;
    }
  }

  /**
   * Consume OTP data upon successful verification or final cancellation.
   * If expectedOtp is provided, performs an atomic compare-and-delete to protect newer OTPs.
   */
  public async consumeOtp(orderIdStr: string, expectedOtp?: string): Promise<void> {
    const otpKey = `cod_otp:orderId:${orderIdStr}`;
    const resendLockKey = `cod_otp_resend_lock:${orderIdStr}`;
    await this.cacheManager.del(otpKey);
    await this.cacheManager.del(resendLockKey);
    if (this.redisClient && (this.redisClient.isOpen || typeof this.redisClient.connect === 'function')) {
      try {
        if (!this.redisClient.isOpen && typeof this.redisClient.connect === 'function') {
          await this.redisClient.connect();
        }
        if (expectedOtp) {
          const LUA_SAFE_CONSUME = `
            local raw = redis.call('get', KEYS[1])
            if raw then
              local data = cjson.decode(raw)
              if tostring(data.otp) == tostring(ARGV[1]) then
                redis.call('del', KEYS[1])
                redis.call('del', KEYS[2])
                return 1
              end
            end
            return 0
          `;
          await this.redisClient.eval(LUA_SAFE_CONSUME, {
            keys: [otpKey, resendLockKey],
            arguments: [expectedOtp.trim()],
          });
        } else {
          await this.redisClient.del(otpKey);
          await this.redisClient.del(resendLockKey);
        }
      } catch (_) {}
    }
  }

  /**
   * Atomically cancels order and releases stock reservations when max OTP attempts are exceeded.
   */
  private async cancelOrderDueToMaxOtpAttempts(mainOrder: any): Promise<void> {
    const orderIdStr = mainOrder._id.toString();

    await runSafeTransaction(
      this.connection,
      async (session) => {
        const passOptions = session ? [{ session }] : [];

        // Assert and atomically transition MainOrder status to CANCELLED only if still PENDING_COD_VERIFICATION
        const cancelledMain = await this.mainOrderRepo.updateOne(
          {
            _id: mainOrder._id,
            status: MainOrderStatusEnum.PENDING_COD_VERIFICATION,
          },
          { status: MainOrderStatusEnum.CANCELLED },
          ...passOptions,
        );

        if (!cancelledMain) {
          throw new ConflictException(
            `Failed to cancel main order ${orderIdStr}: status is not PENDING_COD_VERIFICATION or order not found`,
          );
        }

        const entityOrders = await this.entityOrderRepo.getAll(
          { mainOrderId: mainOrder._id },
          undefined,
          ...passOptions,
        );

        // Strict stock reservation release - fail closed, NO fallback to inventoryRepo alone
        if (!this.stockReservationRepo || !this.inventoryRepo) {
          throw new ConflictException(
            `Stock reservation and inventory repositories are required to cancel order ${orderIdStr}`,
          );
        }

        const reservations =
          await this.stockReservationRepo.findActiveByOrderId(
            mainOrder._id,
            ...passOptions,
          );

        // Build expected item map from entity orders
        const expectedItemMap = new Map<string, number>();
        for (const eo of entityOrders) {
          for (const item of eo.items || []) {
            const sku = (item.sku || '').trim();
            expectedItemMap.set(sku, (expectedItemMap.get(sku) || 0) + Number(item.quantity || 0));
          }
        }

        if (reservations.length === 0 && expectedItemMap.size > 0) {
          throw new ConflictException(
            `Cannot cancel order: no active stock reservations found for order ${orderIdStr}`,
          );
        }

        const reservedItemMap = new Map<string, number>();
        for (const res of reservations) {
          const sku = res.sku.trim();
          reservedItemMap.set(sku, (reservedItemMap.get(sku) || 0) + Number(res.quantity || 0));
        }

        if (reservedItemMap.size !== expectedItemMap.size) {
          throw new ConflictException(
            `Stock reservation SKU count mismatch for order ${orderIdStr}: expected ${expectedItemMap.size}, found ${reservedItemMap.size}`,
          );
        }

        for (const [sku, expectedQty] of expectedItemMap.entries()) {
          const reservedQty = reservedItemMap.get(sku);
          if (reservedQty !== expectedQty) {
            throw new ConflictException(
              `Stock reservation quantity mismatch for SKU ${sku}: expected ${expectedQty}, reserved ${reservedQty}`,
            );
          }
        }

        for (const res of reservations) {
          const rel = await this.stockReservationRepo.releaseReservationAtomic(
            mainOrder._id,
            res.sku,
            ...passOptions,
          );
          if (!rel) {
            throw new ConflictException(
              `Failed to release reservation for SKU ${res.sku}`,
            );
          }
          const relStock = await this.inventoryRepo.releaseStockAtomic(
            res.sku,
            res.quantity,
            ...passOptions,
          );
          if (!relStock) {
            throw new ConflictException(
              `Failed to release stock for SKU ${res.sku}`,
            );
          }
        }

        for (const eo of entityOrders) {
          await this.entityOrderRepo.updateOne(
            { _id: eo._id },
            {
              status: EntityOrderStatusEnum.CANCELLED,
              $push: {
                statusHistory: {
                  status: EntityOrderStatusEnum.CANCELLED,
                  updatedAt: new Date(),
                  note: 'تم إلغاء الطلب آلياً لاستنفاذ محاولات إدخال رمز التحقق OTP (5 محاولات)',
                },
              },
            },
            ...passOptions,
          );
        }

        // Atomically transition unconfirmed ledger entries to CANCELLED
        await this.cancelOrderLedgerEntriesAtomic(
          mainOrder,
          entityOrders,
          ...passOptions,
        );
      },
      this.logger,
    );

    // Consume OTP only AFTER transaction commits successfully
    await this.consumeOtp(orderIdStr);
  }

  private get cacheManager(): any {
    if (this.cacheService) {
      return {
        get: (k: string) => this.cacheService!.get(k),
        set: (k: string, v: any, ttl?: number) => {
          const ttlSec =
            ttl !== undefined
              ? ttl >= 1000
                ? Math.round(ttl / 1000)
                : ttl
              : undefined;
          return this.cacheService!.set(k, v, ttlSec);
        },
        del: (k: string) => this.cacheService!.del(k),
      };
    }
    return (
      this.cacheManagerInstance || {
        get: async () => null,
        set: async () => {},
        del: async () => {},
      }
    );
  }

  private get mailService(): any {
    return (
      this.mailerService ||
      this.mailServiceInstance || {
        send: async () => {},
      }
    );
  }

  private async sendCodOtpEmailAsync(
    to: string,
    name: string,
    otp: string,
    orderNumber: string,
  ) {
    if (!to) {
      this.logger.warn('[COD Email] No customer email available to send OTP');
      return;
    }

    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
      this.mailService.send({
        to,
        subject: `رمز تأكيد طلب الدفع عند الاستلام #${orderNumber}`,
        html: `
          <div dir="rtl" style="font-family: Arial, sans-serif; line-height: 1.6; color: #1e293b; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #e2e8f0; border-radius: 12px;">
            <h2 style="color: #2563eb; margin-bottom: 8px;">مرحباً ${name || 'عميلنا العزيز'}،</h2>
            <p style="font-size: 14px; margin-bottom: 16px;">
              شكراً لطلبك من منصتنا! تم استلام طلبك رقم <strong>#${orderNumber}</strong> بنجاح بنظام <strong>الدفع عند الاستلام (COD)</strong>.
            </p>
            <p style="font-size: 14px; margin-bottom: 12px;">
              لتأكيد الطلب وحجز المنتجات من المتاجر فورياً، يرجى إدخال رمز التحقق (OTP) التالي:
            </p>
            <div style="background-color: #f8fafc; border: 2px dashed #cbd5e1; padding: 16px; border-radius: 12px; font-size: 28px; font-weight: bold; text-align: center; letter-spacing: 6px; color: #1e40af; margin: 20px 0;">
              ${otp}
            </div>
            <p style="color: #64748b; font-size: 12px; margin-top: 16px;">
              ⏱️ صلاحية هذا الرمز هي 5 دقائق فقط. لن يتم تجهيز الشحنة حتى يتم تأكيد الرمز.
            </p>
            <hr style="border: 0; border-top: 1px solid #e2e8f0; margin: 20px 0;" />
            <p style="color: #94a3b8; font-size: 11px; text-align: center;">
              إذا لم تكن أنت من قام بهذا الطلب، يرجى تجاهل هذا البريد الإلكتروني.
            </p>
          </div>
        `,
      }),
        new Promise((_, reject) => {
          timeout = setTimeout(
            () => reject(new Error('Email sending timed out (15s limit)')),
            15000,
          );
        }),
      ]);
    } catch (err: any) {
      this.logger.warn(`[COD Mail] Error sending email to ${to}: ${err.message}`);
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  }

  async checkout(customerIdStr: string, checkoutDto: CheckoutDto) {
    if (!customerIdStr || !Types.ObjectId.isValid(customerIdStr)) {
      throw new BadRequestException('Invalid customer ID format');
    }
    const customerId = new Types.ObjectId(customerIdStr);

    const rawIdempotencyKey = (checkoutDto.idempotencyKey || '').trim();
    if (!rawIdempotencyKey) {
      throw new BadRequestException('idempotencyKey is required');
    }

    // Stage A: Durable Pre-Transaction Idempotency Claim & Fingerprint Validation
    let activeClaim: {
      recordId: Types.ObjectId;
      fencingToken: number;
      leaseOwnerToken: string;
    } | null = null;

    if (this.checkoutIdempotencyService && this.idempotencyRecordRepo) {
      const fingerprint = this.checkoutIdempotencyService.computeCanonicalFingerprint({
        customerId: customerIdStr,
        operationType: 'CHECKOUT',
        items: checkoutDto.items || [],
        shippingAddress: checkoutDto.shippingAddress || '',
        couponCode: (checkoutDto as any).couponCode || null,
        paymentMethod: (checkoutDto as any).paymentMethod || null,
        currency: 'EGP',
      });

      const claimResolution = await this.checkoutIdempotencyService.acquireOrResolveClaim(
        customerId,
        rawIdempotencyKey,
        fingerprint,
        'CHECKOUT',
      );

      if (claimResolution.action === 'REPLAY') {
        if (claimResolution.record.responsePayload) {
          return {
            ...claimResolution.record.responsePayload,
            isReplay: true,
          };
        }
        const existingOrder = await this.mainOrderRepo.getOne({
          customerId,
          idempotencyKey: rawIdempotencyKey,
        });
        if (existingOrder) {
          const entityOrders = await this.entityOrderRepo.getAll({
            mainOrderId: existingOrder._id,
          });
          return {
            success: true,
            message: 'Order already processed (Idempotency matched)',
            mainOrder: existingOrder,
            masterOrder: existingOrder,
            entityOrders,
            isReplay: true,
          };
        }
      } else if (claimResolution.action === 'IN_PROGRESS') {
        throw new ConflictException({
          errorCode: 'IDEMPOTENT_OPERATION_IN_PROGRESS',
          message: 'Checkout is currently being processed. Please wait.',
          retryAfterSeconds: 3,
        });
      } else if (claimResolution.action === 'UNKNOWN_COMMIT') {
        const existingOrder = await this.mainOrderRepo.getOne({
          customerId,
          idempotencyKey: rawIdempotencyKey,
        });
        if (existingOrder) {
          const entityOrders = await this.entityOrderRepo.getAll({
            mainOrderId: existingOrder._id,
          });
          const replayBody = {
            success: true,
            message: 'Order recovered from committed transaction',
            mainOrder: existingOrder,
            masterOrder: existingOrder,
            entityOrders,
          };
          await this.idempotencyRecordRepo.markCompleted(
            claimResolution.record._id,
            claimResolution.record.fencingToken,
            claimResolution.record.leaseOwnerToken,
            existingOrder._id,
            201,
            replayBody,
          );
          return { ...replayBody, isReplay: true };
        }
        throw new ConflictException({
          errorCode: 'IDEMPOTENCY_COMMIT_UNKNOWN',
          message: 'Previous checkout commit outcome is being reconciled. Please retry shortly.',
        });
      } else if (claimResolution.action === 'EXECUTE') {
        activeClaim = {
          recordId: claimResolution.record._id,
          fencingToken: claimResolution.fencingToken!,
          leaseOwnerToken: claimResolution.leaseOwnerToken!,
        };
      }
    }

    const existingOrder = await this.mainOrderRepo.getOne({
      customerId,
      idempotencyKey: rawIdempotencyKey,
    });
    if (existingOrder) {
      const entityOrders = await this.entityOrderRepo.getAll({
        mainOrderId: existingOrder._id,
      });
      return {
        success: true,
        message: 'Order already processed (Idempotency matched)',
        mainOrder: existingOrder,
        masterOrder: existingOrder,
        entityOrders,
      };
    }

    if (!checkoutDto.items || !Array.isArray(checkoutDto.items) || checkoutDto.items.length === 0) {
      throw new BadRequestException('Checkout items cannot be empty');
    }

    // 1. Cart Items Aggregation & Normalization by trimmed SKU (eliminates duplicate key collisions)
    const aggregatedItemsMap = new Map<string, { quantity: number; productId?: any }>();
    for (const itemDto of checkoutDto.items) {
      const sku = (itemDto?.sku || '').trim();
      if (!sku) {
        throw new BadRequestException('SKU must be provided');
      }
      const quantity = itemDto.quantity;
      if (!Number.isSafeInteger(quantity) || quantity <= 0) {
        throw new BadRequestException(`Quantity for SKU "${sku}" must be a positive integer`);
      }

      const existing = aggregatedItemsMap.get(sku);
      if (existing) {
        if (itemDto.productId && existing.productId && itemDto.productId.toString() !== existing.productId.toString()) {
          throw new BadRequestException(`Duplicate SKU "${sku}" has conflicting product IDs`);
        }
        const totalQuantity = existing.quantity + quantity;
        if (!Number.isSafeInteger(totalQuantity) || totalQuantity <= 0) {
          throw new BadRequestException(`Aggregated quantity for SKU "${sku}" exceeds safe integer limits`);
        }
        existing.quantity = totalQuantity;
      } else {
        aggregatedItemsMap.set(sku, {
          quantity,
          productId: itemDto.productId,
        });
      }
    }

    const aggregatedItems = Array.from(aggregatedItemsMap.entries()).map(([sku, data]) => ({
      sku,
      quantity: data.quantity,
      productId: data.productId,
    }));

    const resolvedItems: (ResolvedCartItem & { productId: Types.ObjectId })[] = [];
    for (const itemDto of aggregatedItems) {
      const sku = itemDto.sku;
      const quantity = itemDto.quantity;

      // 1. Check Inventory record strictly by SKU
      const inventory = await this.inventoryRepo.getOne({ sku });
      if (!inventory) {
        throw new NotFoundException(`Inventory record not found for SKU: ${sku}`);
      }
      if (inventory.availableStock < quantity) {
        throw new BadRequestException(
          `الكمية المطلوبة غير متوفرة في المخزون للمنتج "${sku}"`,
        );
      }

      // 2. Query Product authoritatively by productId from inventory, or by variant SKU
      let product: any = null;
      if (inventory.productId) {
        product = await this.productRepo.getOne({ _id: inventory.productId });
      }
      if (!product) {
        product = await this.productRepo.getOne({ 'variants.sku': sku });
      }

      if (!product) {
        throw new NotFoundException(`Product not found for SKU: ${sku}`);
      }

      // 3. Strict product approval and active check
      if (
        product.approvalStatus !== ProductApprovalStatusEnum.APPROVED &&
        (product.approvalStatus as any) !== 'approved'
      ) {
        throw new BadRequestException(
          `Product "${product.title}" is not approved for purchase`,
        );
      }

      if ((product as any).isActive === false) {
        throw new BadRequestException(
          `Product "${product.title}" is currently inactive`,
        );
      }

      // 4. Strict variant match and active check
      const variant = product.variants?.find((v: any) => v.sku === sku);
      if (!variant) {
        throw new NotFoundException(`Variant not found for SKU: ${sku}`);
      }

      if (variant.isActive === false) {
        throw new BadRequestException(`Variant "${sku}" is currently inactive`);
      }

      // 5. Validate productId if provided in itemDto
      if (
        itemDto.productId &&
        itemDto.productId.toString() !== product._id.toString()
      ) {
        throw new BadRequestException(
          `Product ID mismatch for SKU "${sku}". Expected ${product._id}, got ${itemDto.productId}`,
        );
      }

      if (inventory.productId && inventory.productId.toString() !== product._id.toString()) {
        throw new BadRequestException(
          `Inventory integrity mismatch: SKU "${sku}" belongs to product ${inventory.productId}, expected ${product._id}`,
        );
      }

      // 6. Derive pricing authoritatively from variant
      const unitPrice = variant.price;
      if (typeof unitPrice !== 'number' || unitPrice < 0) {
        throw new BadRequestException(`Invalid unit price for SKU "${sku}"`);
      }
      const totalPrice = unitPrice * quantity;

      resolvedItems.push({
        sellingEntityId: product.sellingEntityId,
        productId: product._id,
        variantId: variant._id ? variant._id.toString() : sku,
        sku,
        titleSnapshot: `${product.title} - (${sku})`,
        quantity,
        unitPrice,
        totalPrice,
      });
    }

    const mainOrderId = new Types.ObjectId();
    const reservationExpiryDate = new Date(Date.now() + 15 * 60 * 1000); // 15-minute reservation TTL

    const itemsSubtotal = resolvedItems.reduce(
      (sum, item) => sum + item.totalPrice,
      0,
    );

    // Validate and Apply Coupon if provided
    let appliedCoupon: any = null;
    let totalDiscountAmount = 0;
    let appliedCouponScope: CouponScopeEnum | null = null;
    let targetSellingEntityId: string | null = null;

    if (checkoutDto.couponCode && checkoutDto.couponCode.trim()) {
      try {
        const couponResult = await this.couponService.validateAndApplyCoupon(
          checkoutDto.couponCode.trim(),
          customerIdStr,
          checkoutDto.items,
        );
        appliedCoupon = couponResult.coupon;
        totalDiscountAmount = couponResult.discountAmount;
        appliedCouponScope = couponResult.scope;
        targetSellingEntityId = couponResult.sellingEntityId;
      } catch (couponError: any) {
        this.logger.warn(`Coupon validation failed or skipped: ${couponError.message}`);
      }
    }

    // Authoritative Server-side Rules for shipping and tax (client values strictly disregarded)
    const shippingFee = itemsSubtotal >= 500 ? 0 : 50;
    const tax = 0;
    const grandTotal = Math.max(
      0,
      itemsSubtotal + shippingFee + tax - totalDiscountAmount,
    );

    const rawMethod = (checkoutDto.paymentMethod || 'COD').trim().toUpperCase();
    const isCOD = rawMethod === 'COD' || rawMethod === 'CASH_ON_DELIVERY';

    let dbPaymentMethod: PaymentMethodEnum;
    if (isCOD) {
      dbPaymentMethod = PaymentMethodEnum.COD;
    } else if (rawMethod === 'WALLET' || rawMethod === 'VODAFONE_CASH') {
      dbPaymentMethod = PaymentMethodEnum.WALLET;
    } else if (rawMethod === 'INSTAPAY') {
      dbPaymentMethod = PaymentMethodEnum.INSTAPAY;
    } else {
      dbPaymentMethod = PaymentMethodEnum.CARD;
    }

    const initialMainStatus = isCOD
      ? MainOrderStatusEnum.PENDING_COD_VERIFICATION
      : MainOrderStatusEnum.PENDING_PAYMENT;
    const initialEntityStatus = isCOD
      ? EntityOrderStatusEnum.PENDING_COD_VERIFICATION
      : EntityOrderStatusEnum.PENDING;

    // C1 & C2: Persist MainOrder, EntityOrders, initial PaymentAttempt, Escrow, Ledger, and atomic Stock Reservations INSIDE the transaction
    let createdResult: {
      createdMainOrder: any;
      createdEntityOrders: any[];
      createdPayment: any;
      createdPaymentAttempt?: any;
    };

    try {
      createdResult = await runSafeTransaction(this.connection, async (session) => {
        const options = session ? { session } : undefined;
        const passOptions = session ? [{ session }] : [];

        // Step 0: [Group 3D-B3] Authoritative MongoDB Merchant Eligibility Validation
        if (activeClaim && this.idempotencyRecordRepo) {
          const fencedOk = await this.idempotencyRecordRepo.touchFencedClaimInTransaction(
            activeClaim.recordId,
            activeClaim.fencingToken,
            activeClaim.leaseOwnerToken,
            mainOrderId,
            session,
          );
          if (!fencedOk) {
            throw new ConflictException({
              errorCode: 'FENCING_VIOLATION',
              message: 'Stale worker: idempotency lease was superseded.',
            });
          }
        }
        const merchantIds: (string | Types.ObjectId)[] = [];
        for (const item of resolvedItems) {
          if (
            !item.sellingEntityId ||
            !Types.ObjectId.isValid(item.sellingEntityId.toString())
          ) {
            throw new BadRequestException('معرف متجر البائع غير صالح أو مفقود');
          }
          merchantIds.push(item.sellingEntityId);
        }

        const eligibilityService = this.getEligibilityService();
        if (eligibilityService) {
          await eligibilityService.assertEntitiesEligible(merchantIds, session);
        }

        // 1. [C1] Atomic Stock Reservations inside transaction session
        for (const item of resolvedItems) {
          const reserved = await this.inventoryRepo.reserveStockAtomic(
            item.sku,
            item.quantity,
            ...passOptions,
          );
          if (!reserved) {
            throw new ConflictException(
              `الكمية المطلوبة غير متوفرة في المخزون للمنتج "${item.titleSnapshot}". تم إلغاء الطلب.`,
            );
          }
        }

        // 2. Persist StockReservation documents inside transaction
        if (this.stockReservationRepo) {
          for (const item of resolvedItems) {
            const reservationId = `res_${mainOrderId.toString()}_${item.sku}`;
            await this.stockReservationRepo.create(
              {
                reservationId,
                orderId: mainOrderId,
                sku: item.sku,
                productId: item.productId,
                quantity: item.quantity,
                status: StockReservationStatusEnum.RESERVED,
                expiresAt: reservationExpiryDate,
              },
              options,
            );
          }
        }

        // 3. Persist MainOrder
        const mainOrderData = this.orderFactory.createMainOrderEntity(
          customerId,
          grandTotal,
          rawIdempotencyKey,
          checkoutDto.shippingAddress,
          totalDiscountAmount,
          appliedCoupon ? appliedCoupon._id : null,
          appliedCoupon ? appliedCoupon.code : null,
          itemsSubtotal,
          shippingFee,
          tax,
        );
        mainOrderData._id = mainOrderId;
        mainOrderData.status = initialMainStatus;

        const createdMainOrder = await this.mainOrderRepo.create(mainOrderData, options);

        // 4. Persist EntityOrders
        const entityOrdersData = this.orderFactory.createEntityOrderEntities(
          createdMainOrder._id,
          resolvedItems,
        );

        const createdEntityOrders: any[] = [];
        for (const eoData of entityOrdersData) {
          eoData.status = initialEntityStatus;
          if (
            appliedCouponScope === CouponScopeEnum.VENDOR &&
            targetSellingEntityId &&
            eoData.sellingEntityId.toString() === targetSellingEntityId
          ) {
            eoData.discountAmount = totalDiscountAmount;
            eoData.couponId = appliedCoupon._id;
            eoData.couponCode = appliedCoupon.code;
          } else if (appliedCouponScope === CouponScopeEnum.PLATFORM) {
            eoData.couponId = appliedCoupon._id;
            eoData.couponCode = appliedCoupon.code;
          }

          const eo = await this.entityOrderRepo.create(eoData, options);
          createdEntityOrders.push(eo);

          const sellingEntity = await this.sellingEntityRepo.getOne(
            { _id: eo.sellingEntityId },
            undefined,
            options,
          );

          const commPct = sellingEntity?.commissionPercentage ?? 10;
          const commFixed = sellingEntity?.commissionFixedFee ?? 0;
          const subtotal = eo.subtotal || (eo as any).totalAmount || 0;

          let effectiveSubtotal = subtotal;
          if (
            appliedCouponScope === CouponScopeEnum.VENDOR &&
            eo.discountAmount &&
            eo.discountAmount > 0
          ) {
            effectiveSubtotal = Math.max(0, subtotal - eo.discountAmount);
          }

          const commissionAmount = (effectiveSubtotal * (commPct / 100)) + commFixed;
          const netAmount = Math.max(0, effectiveSubtotal - commissionAmount);

          if (isCOD) {
            await this.escrowRepo.create(
              {
                mainOrderId: createdMainOrder._id,
                entityOrderId: eo._id,
                sellingEntityId: eo.sellingEntityId,
                grossAmount: effectiveSubtotal,
                subtotal: effectiveSubtotal,
                commissionPercentage: commPct,
                commissionFixedFee: commFixed,
                platformFee: commissionAmount,
                commissionAmount,
                netAmount: 0,
                status: EscrowStatusEnum.HELD,
              },
              options,
            );

            await this.ledgerRepo.create(
              {
                sellingEntityId: eo.sellingEntityId,
                orderId: createdMainOrder._id,
                entityOrderId: eo._id,
                entryType: LedgerMovementTypeEnum.ORDER_CREDIT,
                account: LedgerAccountEnum.VENDOR_PAYABLE,
                type: LedgerEntryTypeEnum.CREDIT,
                amount: 0,
                currency: 'EGP',
                status: LedgerEntryStatusEnum.SETTLED,
                balanceAfter: 0,
                paymentMethod: PaymentMethodEnum.COD,
                reference: `COD-${eo._id}`,
                description: `طلب دفع عند الاستلام (COD) #${createdMainOrder.orderNumber || eo._id} - إجمالي ${effectiveSubtotal} ج.م يُحصّل كاش مباشرة من العميل`,
              },
              options,
            );

            await this.ledgerRepo.create(
              {
                sellingEntityId: eo.sellingEntityId,
                orderId: createdMainOrder._id,
                entityOrderId: eo._id,
                entryType: LedgerMovementTypeEnum.PLATFORM_FEE_DEBIT,
                account: LedgerAccountEnum.PLATFORM_COMMISSION,
                type: LedgerEntryTypeEnum.DEBIT,
                amount: -Math.abs(commissionAmount),
                currency: 'EGP',
                status: LedgerEntryStatusEnum.HELD_ESCROW,
                balanceAfter: 0,
                paymentMethod: PaymentMethodEnum.COD,
                reference: `COD-COMMISSION-${eo._id}`,
                description: `عمولة المنصة المستحقة عن طلب كاش (COD) #${createdMainOrder.orderNumber || eo._id} (تُسوّى عند التسليم)`,
              },
              options,
            );
          } else {
            await this.escrowRepo.create(
              {
                mainOrderId: createdMainOrder._id,
                entityOrderId: eo._id,
                sellingEntityId: eo.sellingEntityId,
                grossAmount: effectiveSubtotal,
                subtotal: effectiveSubtotal,
                commissionPercentage: commPct,
                commissionFixedFee: commFixed,
                platformFee: commissionAmount,
                commissionAmount,
                netAmount,
                status: EscrowStatusEnum.HELD,
              },
              options,
            );

            await this.ledgerRepo.create(
              {
                sellingEntityId: eo.sellingEntityId,
                orderId: createdMainOrder._id,
                entityOrderId: eo._id,
                entryType: LedgerMovementTypeEnum.ORDER_CREDIT,
                account: LedgerAccountEnum.ESCROW_HOLDING,
                type: LedgerEntryTypeEnum.CREDIT,
                amount: netAmount,
                currency: 'EGP',
                status: LedgerEntryStatusEnum.HELD_ESCROW,
                balanceAfter: 0,
                paymentMethod: dbPaymentMethod,
                reference: `ORDER-${eo._id}`,
                description: `إيداع معلق في الضمان لصافي أرباح الطلب #${createdMainOrder.orderNumber || eo._id}`,
              },
              options,
            );

            await this.ledgerRepo.create(
              {
                sellingEntityId: eo.sellingEntityId,
                orderId: createdMainOrder._id,
                entityOrderId: eo._id,
                entryType: LedgerMovementTypeEnum.PLATFORM_FEE_DEBIT,
                account: LedgerAccountEnum.PLATFORM_COMMISSION,
                type: LedgerEntryTypeEnum.DEBIT,
                amount: -Math.abs(commissionAmount),
                currency: 'EGP',
                status: LedgerEntryStatusEnum.SETTLED,
                balanceAfter: 0,
                paymentMethod: dbPaymentMethod,
                reference: `COMMISSION-${eo._id}`,
                description: `عمولة المنصة المستقطعة عن الطلب #${createdMainOrder.orderNumber || eo._id}`,
              },
              options,
            );
          }

          if (
            appliedCouponScope === CouponScopeEnum.PLATFORM &&
            totalDiscountAmount > 0
          ) {
            await this.ledgerRepo.create(
              {
                sellingEntityId: eo.sellingEntityId,
                entityOrderId: eo._id,
                account: LedgerAccountEnum.PLATFORM_PROMOTION,
                type: LedgerEntryTypeEnum.DEBIT,
                amount: totalDiscountAmount,
                reference: `PROMO-${appliedCoupon.code}-${eo._id}`,
                description: `Platform absorbed promotional discount for coupon ${appliedCoupon.code}`,
              },
              options,
            );
          }
        }

        // 5. Record Initial Payment document with PENDING status
        const initialPaymentTxId = `TXN-PENDING-${createdMainOrder.orderNumber || mainOrderId}`;
        const createdPayment = await this.paymentRepo.create(
          {
            mainOrderId: createdMainOrder._id,
            customerId,
            amount: grandTotal,
            currency: 'EGP',
            paymentMethod: dbPaymentMethod,
            status: PaymentStatusEnum.PENDING,
            transactionId: initialPaymentTxId,
            idempotencyKey: rawIdempotencyKey,
          },
          options,
        );

        // 6. Record Initial PaymentAttempt document with PENDING status
        let createdPaymentAttempt: any = null;
        if (this.paymentAttemptRepo && createdPayment) {
          const attemptId = `att_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
          const merchantOrderRef = `MO-${createdMainOrder._id}-${attemptId}`;

          createdPaymentAttempt = await this.paymentAttemptRepo.create(
            {
              paymentId: createdPayment._id,
              orderId: createdMainOrder._id,
              attemptId,
              provider: 'PAYMOB',
              merchantOrderReference: merchantOrderRef,
              amountCents: Math.round(grandTotal * 100),
              currency: 'EGP',
              paymentMethod: String(dbPaymentMethod),
              status: PaymentAttemptStatusEnum.PENDING,
              providerMetadata: {},
            },
            options,
          );
        }

        // 7. Atomic Coupon Usage Record inside transaction session
        if (appliedCoupon && totalDiscountAmount > 0 && this.couponService) {
          await this.couponService.recordCouponUsage(
            appliedCoupon._id,
            customerId,
            createdMainOrder._id,
            totalDiscountAmount,
            options,
          );
        }

        return {
          createdMainOrder,
          createdEntityOrders,
          createdPayment,
          createdPaymentAttempt,
        };
      }, this.logger);

      // Stage C: Durable Completion Recording
      if (activeClaim && this.idempotencyRecordRepo) {
        await this.idempotencyRecordRepo.markCompleted(
          activeClaim.recordId,
          activeClaim.fencingToken,
          activeClaim.leaseOwnerToken,
          createdResult.createdMainOrder._id,
          201,
          {
            success: true,
            message: 'Order placed successfully',
            mainOrder: createdResult.createdMainOrder,
            masterOrder: createdResult.createdMainOrder,
            entityOrders: createdResult.createdEntityOrders,
          },
        );
      }
    } catch (txError: any) {
      if (activeClaim && this.idempotencyRecordRepo) {
        const isUnknownCommit =
          typeof txError?.hasErrorLabel === 'function' &&
          txError.hasErrorLabel('UnknownTransactionCommitResult');
        if (isUnknownCommit) {
          await this.idempotencyRecordRepo.markUnknownCommit(
            activeClaim.recordId,
            activeClaim.fencingToken,
            activeClaim.leaseOwnerToken,
          );
        } else if (txError?.response?.errorCode !== 'FENCING_VIOLATION') {
          await this.idempotencyRecordRepo.markFailedRetryable(
            activeClaim.recordId,
            activeClaim.fencingToken,
            activeClaim.leaseOwnerToken,
          );
        }
      }
      // Handle race condition duplicate key error (E11000) for idempotencyKey
      if (txError?.code === 11000 || txError?.message?.includes('E11000')) {
        const matchedOrder = await this.mainOrderRepo.getOne({
          customerId,
          idempotencyKey: rawIdempotencyKey,
        });
        if (matchedOrder) {
          const entityOrders = await this.entityOrderRepo.getAll({
            mainOrderId: matchedOrder._id,
          });
          return {
            success: true,
            message: 'Order already processed (Idempotency matched)',
            mainOrder: matchedOrder,
            masterOrder: matchedOrder,
            entityOrders,
          };
        }
      }

      // Handle transient concurrency write conflicts exhausted retries
      const isTransientConflict =
        (typeof txError?.hasErrorLabel === 'function' &&
          txError.hasErrorLabel('TransientTransactionError')) ||
        txError?.code === 112 ||
        txError?.codeName === 'WriteConflict';

      if (isTransientConflict) {
        throw new ServiceUnavailableException(
          'النظام مشغول حالياً بسبب ضغط الطلبات المتزامنة. يرجى إعادة المحاولة.',
        );
      }

      throw txError;
    }

    const sellerEntityIds = createdResult.createdEntityOrders.map((eo) =>
      eo.sellingEntityId.toString(),
    );

    // If COD, emit audit event immediately after commit, then initiate OTP verification gate
    if (isCOD) {
      const sortedSellers = Array.from(
        new Set(
          (sellerEntityIds || [])
            .filter((id) => Boolean(id) && Types.ObjectId.isValid(id.toString()))
            .map((id) => new Types.ObjectId(id.toString()).toHexString().toLowerCase()),
        ),
      ).sort();

      this.eventEmitter.emit(
        ORDER_AUDIT_EVENTS.ORDER_CREATED,
        new OrderAuditEvent({
          eventId: `order_created_${createdResult.createdMainOrder._id.toString()}`,
          eventName: ORDER_AUDIT_EVENTS.ORDER_CREATED,
          action: AuditActionEnum.STATUS_CHANGE,
          mainOrderId: createdResult.createdMainOrder._id.toString(),
          entityOrderIds: (createdResult.createdEntityOrders || []).map((eo: any) =>
            eo._id.toString(),
          ),
          committedStatus: MainOrderStatusEnum.PENDING_COD_VERIFICATION,
          actorId: customerIdStr,
          actorType: 'USER',
          sellerIds: sortedSellers,
          idempotencyKey: `order_created_${createdResult.createdMainOrder._id.toString()}`,
          timestamp: new Date().toISOString(),
          metadata: {
            note: 'COD order placed, waiting for OTP verification',
          },
        }),
      );

      const otp = crypto.randomInt(100000, 1000000).toString();
      try {
        await this.storeCodOtpStrict(
          createdResult.createdMainOrder._id.toString(),
          {
            otp,
            attempts: 0,
            customerId: customerIdStr,
            orderId: createdResult.createdMainOrder._id.toString(),
            issuedAt: Date.now(),
          },
          300,
        );
      } catch (otpErr: any) {
        this.logger.error(
          `Failed to store COD OTP for order ${createdResult.createdMainOrder._id.toString()}: ${otpErr.message}. Executing compensation transaction.`,
        );
        await this.compensateFailedCodIssuance(
          createdResult.createdMainOrder,
          createdResult.createdEntityOrders,
        );
        throw otpErr;
      }

      // Fetch customer details for notifications
      let customerEmail = '';
      let customerName = '';
      let customerPhone = '';
      try {
        const user = await this.userRepo.getOne({ _id: customerId });
        customerEmail = user?.email || '';
        customerName = user?.userName || '';
        customerPhone = user?.phoneNumber || '';
      } catch {}

      if (!customerPhone && checkoutDto.shippingAddress) {
        const match = checkoutDto.shippingAddress.match(/هاتف:\s*([0-9+]+)/);
        if (match) customerPhone = match[1];
      }
      const phoneMasked = customerPhone
        ? customerPhone.replace(/(\d{3})\d{4,}(\d{3,4})/, '$1****$2')
        : '010****1234';

      // 2. Send email asynchronously (Fire-and-forget with timeout safeguard)
      await this.sendCodOtpEmailAsync(
        customerEmail,
        customerName,
        otp,
        createdResult.createdMainOrder.orderNumber,
      );

      // 3. Send in-app notification
      try {
        await this.notificationService.sendNotification(
          customerIdStr,
          'رمز تأكيد طلب الدفع عند الاستلام (COD)',
          `رمز التحقق الخاص بطلبك #${createdResult.createdMainOrder.orderNumber} هو: ${otp} (صالح لمدة 5 دقائق)`,
          NotificationTypeEnum.ORDER_PLACED,
          NotificationChannelEnum.IN_APP,
          {
            orderId: createdResult.createdMainOrder._id.toString(),
            otp,
            expiresIn: 300,
          },
        );
      } catch (notifErr: any) {
        this.logger.warn(`Failed to send in-app notification: ${notifErr.message}`);
      }

      this.logger.log(
        `[COD OTP GATE] Generated OTP for order #${createdResult.createdMainOrder.orderNumber} (Email: ${customerEmail})`,
      );

      return {
        success: true,
        requiresCodVerification: true,
        orderId: createdResult.createdMainOrder._id.toString(),
        orderNumber: createdResult.createdMainOrder.orderNumber,
        phoneMasked,
        expiresInSeconds: 300,
        message: 'تم إرسال رمز التحقق إلى بريدك الإلكتروني',
        mainOrder: createdResult.createdMainOrder,
        masterOrder: createdResult.createdMainOrder,
        entityOrders: createdResult.createdEntityOrders,
        payment: {
          transactionId: '',
          status: PaymentStatusEnum.PENDING,
          method: rawMethod,
        },
      };
    }

    // Online Payments (CARD, WALLET, INSTAPAY): Call payment strategy with authoritative orderNumber (C2 & C3)
    const strategy = this.paymentContext.getStrategy(rawMethod);
    let paymentResult: any;
    try {
      paymentResult = await strategy.processPayment({
        amount: grandTotal,
        currency: 'EGP',
        customerId: customerIdStr,
        orderId: createdResult.createdMainOrder.orderNumber || createdResult.createdMainOrder._id.toString(),
        paymentId: createdResult.createdPayment?._id?.toString(),
        attemptId: createdResult.createdPaymentAttempt?.attemptId,
        merchantOrderReference: createdResult.createdPaymentAttempt?.merchantOrderReference,
        idempotencyKey: rawIdempotencyKey,
        walletNumber: checkoutDto.walletNumber,
        transferReference: checkoutDto.transferReference,
        metadata: {
          shippingAddress: checkoutDto.shippingAddress,
          customerMethod: rawMethod,
          itemsSubtotal,
          shippingFee,
          tax,
          discountAmount: totalDiscountAmount,
          grandTotal,
          mainOrderId: createdResult.createdMainOrder._id.toString(),
          paymentId: createdResult.createdPayment?._id?.toString(),
          attemptId: createdResult.createdPaymentAttempt?.attemptId,
          merchantOrderReference: createdResult.createdPaymentAttempt?.merchantOrderReference,
        },
      });
    } catch (payError: any) {
      if (
        payError?.isNetworkTimeout ||
        payError?.code === 'ECONNRESET' ||
        payError?.code === 'ETIMEDOUT' ||
        payError?.name === 'TimeoutError'
      ) {
        if (this.paymentAttemptRepo && createdResult.createdPaymentAttempt) {
          try {
            await this.paymentAttemptRepo.updateOne(
              { _id: createdResult.createdPaymentAttempt._id },
              {
                $set: {
                  'providerMetadata.gatewayTimeout': true,
                  'providerMetadata.lastError': payError.message,
                },
              },
            );
          } catch (_) {}
        }
        throw new BadGatewayException('انتهت مهلة الاتصال ببوابة الدفع. الطلب مسجل وقيد المعالجة.');
      }
      throw payError instanceof BadRequestException
        ? payError
        : new BadRequestException(payError.message || 'فشلت عملية الدفع مع المزود المحدد');
    }

    if (!paymentResult || !paymentResult.success || paymentResult.status === 'FAILED') {
      if (paymentResult?.isNetworkTimeout) {
        if (this.paymentAttemptRepo && createdResult.createdPaymentAttempt) {
          try {
            await this.paymentAttemptRepo.updateOne(
              { _id: createdResult.createdPaymentAttempt._id },
              {
                $set: {
                  'providerMetadata.gatewayTimeout': true,
                  'providerMetadata.lastError': paymentResult.errorMessage,
                },
              },
            );
          } catch (_) {}
        }
        throw new BadGatewayException(paymentResult.errorMessage || 'انتهت مهلة الاتصال ببوابة الدفع.');
      }
      throw new BadRequestException(
        paymentResult?.errorMessage || 'فشلت عملية الدفع مع مزود الخدمة',
      );
    }

    let finalPaymentStatus = PaymentStatusEnum.PENDING;
    const paymentTransactionId = paymentResult.transactionId || '';

    // Current non-Paymob strategies return local/simulated CAPTURED results.
    // They may support local development, but cannot authorize financial capture in production.
    if (
      paymentResult.status === 'CAPTURED' &&
      process.env.NODE_ENV === 'production'
    ) {
      throw new ServiceUnavailableException(
        'Synchronous payment confirmation is unavailable for this provider.',
      );
    }

    // If strategy captured payment immediately (e.g., synchronous gateway, instant capture in tests):
    if (paymentResult.status === 'CAPTURED') {
      finalPaymentStatus = PaymentStatusEnum.CAPTURED;

      await runSafeTransaction(this.connection, async (session) => {
        const passOptions = session ? [{ session }] : [];

        if (this.paymentRepo && typeof this.paymentRepo.updateOne === 'function') {
          await this.paymentRepo.updateOne(
            { _id: createdResult.createdPayment._id },
            {
              $set: {
                status: PaymentStatusEnum.CAPTURED,
                transactionId: paymentTransactionId,
                providerTransactionId: paymentResult.providerTransactionId,
                providerOrderId: paymentResult.providerOrderId,
              },
            },
            ...passOptions,
          );
        }

        if (this.paymentAttemptRepo && createdResult.createdPaymentAttempt) {
          await this.paymentAttemptRepo.updateOne(
            { _id: createdResult.createdPaymentAttempt._id },
            {
              $set: {
                status: PaymentAttemptStatusEnum.SUCCESS,
                providerTransactionId: paymentResult.providerTransactionId,
                providerOrderId: paymentResult.providerOrderId,
                'providerMetadata.capturedAt': new Date(),
              },
            },
            ...passOptions,
          );
        }

        await this.mainOrderRepo.updateOne(
          {
            _id: createdResult.createdMainOrder._id,
            status: MainOrderStatusEnum.PENDING_PAYMENT,
          },
          { $set: { status: MainOrderStatusEnum.PAID } },
          ...passOptions,
        );

        for (const eo of createdResult.createdEntityOrders) {
          await this.entityOrderRepo.updateOne(
            { _id: eo._id },
            {
              $set: { status: EntityOrderStatusEnum.CONFIRMED },
              $push: {
                statusHistory: {
                  status: EntityOrderStatusEnum.CONFIRMED,
                  updatedAt: new Date(),
                  note: 'Payment captured immediately during checkout',
                },
              },
            },
            ...passOptions,
          );
        }

        if (this.stockReservationRepo && this.inventoryRepo) {
          for (const item of resolvedItems) {
            const commRes = await this.stockReservationRepo.commitReservationAtomic(
              createdResult.createdMainOrder._id,
              item.sku,
              ...passOptions,
            );
            if (!commRes) {
              throw new ConflictException(`Failed to commit reservation for SKU ${item.sku}`);
            }
            const commStock = await this.inventoryRepo.commitStockAtomic(
              item.sku,
              item.quantity,
              ...passOptions,
            );
            if (!commStock) {
              throw new ConflictException(`Failed to commit stock for SKU ${item.sku}`);
            }
          }
        }
      }, this.logger);

      createdResult.createdMainOrder.status = MainOrderStatusEnum.PAID;
    } else {
      // If pending, update payment with transactionId/provider details
      if (this.paymentRepo && typeof this.paymentRepo.updateOne === 'function') {
        await this.paymentRepo.updateOne(
          { _id: createdResult.createdPayment._id },
          {
            $set: {
              transactionId: paymentTransactionId,
              providerTransactionId: paymentResult.providerTransactionId,
              providerOrderId: paymentResult.providerOrderId,
            },
          },
        );
      }

      if (this.paymentAttemptRepo && createdResult.createdPaymentAttempt) {
        await this.paymentAttemptRepo.updateOne(
          { _id: createdResult.createdPaymentAttempt._id },
          {
            $set: {
              providerTransactionId: paymentResult.providerTransactionId,
              providerOrderId: paymentResult.providerOrderId,
            },
          },
        );
      }
    }

    // Online Payments (Card, Wallet, InstaPay) - Immediate notification to sellers
    this.eventEmitter.emit(
      'order.placed',
      new OrderPlacedEvent(
        createdResult.createdMainOrder._id.toString(),
        createdResult.createdMainOrder.orderNumber,
        customerIdStr,
        createdResult.createdMainOrder.totalAmount,
        sellerEntityIds,
      ),
    );

    this.eventEmitter.emit(
      'order.created',
      new OrderCreatedEvent(
        createdResult.createdMainOrder._id.toString(),
        customerIdStr,
        createdResult.createdMainOrder.orderNumber,
        createdResult.createdMainOrder.totalAmount,
        sellerEntityIds,
      ),
    );

    const sortedConfirmedSellers = Array.from(
      new Set(
        (sellerEntityIds || [])
          .filter((id) => Boolean(id) && Types.ObjectId.isValid(id.toString()))
          .map((id) => new Types.ObjectId(id.toString()).toHexString().toLowerCase()),
      ),
    ).sort();

    this.eventEmitter.emit(
      ORDER_AUDIT_EVENTS.ORDER_CONFIRMED,
      new OrderAuditEvent({
        eventId: `order_confirmed_${createdResult.createdMainOrder._id.toString()}`,
        eventName: ORDER_AUDIT_EVENTS.ORDER_CONFIRMED,
        action: AuditActionEnum.STATUS_CHANGE,
        mainOrderId: createdResult.createdMainOrder._id.toString(),
        entityOrderIds: (createdResult.createdEntityOrders || []).map((eo: any) =>
          eo._id.toString(),
        ),
        committedStatus: createdResult.createdMainOrder.status,
        actorId: customerIdStr,
        actorType: 'USER',
        sellerIds: sortedConfirmedSellers,
        idempotencyKey: `order_confirmed_${createdResult.createdMainOrder._id.toString()}`,
        timestamp: new Date().toISOString(),
        metadata: {
          totalAmount: createdResult.createdMainOrder.totalAmount,
          discountAmount: createdResult.createdMainOrder.discountAmount,
          couponCode: createdResult.createdMainOrder.couponCode,
        },
      }),
    );

    return {
      success: true,
      message: 'تم إتمام الطلب بنجاح وتأكيده',
      mainOrder: createdResult.createdMainOrder,
      masterOrder: createdResult.createdMainOrder,
      entityOrders: createdResult.createdEntityOrders,
      payment: {
        transactionId: paymentTransactionId,
        status: finalPaymentStatus,
        method: rawMethod,
      },
    };
  }

  async updateEntityOrderStatus(
    ownerIdStr: string,
    entityOrderIdStr: string,
    updateDto: UpdateEntityOrderStatusDto,
    currentUser?: any,
  ) {
    if (!Types.ObjectId.isValid(entityOrderIdStr)) {
      throw new BadRequestException('Invalid entity order ID format');
    }
    const entityOrderId = new Types.ObjectId(entityOrderIdStr);

    const entityOrder = await this.entityOrderRepo.getOne({
      _id: entityOrderId,
    });
    if (!entityOrder) {
      throw new NotFoundException('Entity order not found');
    }

    const sellingEntity = await this.sellingEntityRepo.getOne({
      _id: entityOrder.sellingEntityId,
    });
    if (!sellingEntity) {
      throw new NotFoundException('Selling entity not found');
    }

    const roleUpper = (currentUser?.role || '').toUpperCase().trim();
    const roleLower = (currentUser?.role || '').toLowerCase().trim();
    const isSuperAdmin =
      roleUpper === 'SUPER_ADMIN' ||
      roleLower === 'super_admin' ||
      roleLower === 'superadmin';

    const isAdminWithUpdate =
      (roleUpper === 'ADMIN' || roleLower === 'admin') &&
      (currentUser?.permissions?.includes(Permission.ORDER_UPDATE_STATUS) ||
        currentUser?.permissions?.includes('orders.status_update'));

    const userOwnerId = (currentUser?.id || currentUser?.sub || currentUser?._id || ownerIdStr)?.toString();
    const userSellingEntityId = currentUser?.sellingEntityId?.toString();

    const isOwner =
      Boolean(
        sellingEntity.primaryOwnerId &&
          userOwnerId &&
          sellingEntity.primaryOwnerId.toString() === userOwnerId,
      ) ||
      Boolean(
        userSellingEntityId &&
          sellingEntity._id.toString() === userSellingEntityId,
      );

    if (!isSuperAdmin && !isAdminWithUpdate && !isOwner) {
      throw new ForbiddenException(
        'Access denied: You cannot modify orders of another selling entity',
      );
    }

    const newHistoryEntry = {
      status: updateDto.status,
      updatedAt: new Date(),
      note: updateDto.note || `Status updated to ${updateDto.status}`,
    };

    const updatedHistory = [
      ...(entityOrder.statusHistory || []),
      newHistoryEntry,
    ];

    const updatedEntityOrder = await this.entityOrderRepo.updateOne(
      { _id: entityOrderId },
      {
        status: updateDto.status,
        statusHistory: updatedHistory,
      },
    );

    if (updateDto.status === EntityOrderStatusEnum.DELIVERED) {
      const escrow = await this.escrowRepo.getOne({
        entityOrderId: entityOrder._id,
      });

      const payment = await this.paymentRepo.getOne({
        mainOrderId: entityOrder.mainOrderId,
      });
      const isCOD = payment?.paymentMethod === PaymentMethodEnum.COD;

      // Fail-closed merchant eligibility guard at the financial release boundary (BUG-3DB-B4-P2)
      let isMerchantEligible = false;
      const eligibilityService = this.getEligibilityService();
      if (eligibilityService && entityOrder.sellingEntityId) {
        try {
          await eligibilityService.assertEntityEligible(entityOrder.sellingEntityId);
          isMerchantEligible = true;
        } catch (eligibilityErr: any) {
          isMerchantEligible = false;
          this.logger.warn(
            `[FINANCIAL SAFETY] Merchant ${entityOrder.sellingEntityId} is not operationally eligible during delivery of EntityOrder ${entityOrder._id}: ${eligibilityErr.message}. Escrow remains HELD; funds blocked from becoming AVAILABLE.`,
          );
        }
      }

      if (!isMerchantEligible) {
        // Legitimate delivery status is PRESERVED on EntityOrder, but financial release is blocked.
        await this.entityOrderRepo.updateOne(
          { _id: entityOrderId },
          {
            $push: {
              statusHistory: {
                status: EntityOrderStatusEnum.DELIVERED,
                updatedAt: new Date(),
                note: 'تم تسليم الطلب للعميل، ولكن تم تجميد تحرير أموال الضمان لعدم أهلية المتجر (قيد الإيقاف أو المراجعة من الإدارة)',
              },
            },
          },
        );
        return updatedEntityOrder;
      }

      if (isCOD) {
        // COD Delivery Flow:
        // Customer paid seller/courier in cash upon receipt.
        // Platform owes 0 withdrawable balance for product price.
        if (escrow && escrow.status === EscrowStatusEnum.HELD) {
          await this.escrowRepo.updateOne(
            { _id: escrow._id },
            {
              status: EscrowStatusEnum.RELEASED,
              releasedAt: new Date(),
            },
          );
        }

        // Settle the platform fee debit for this delivered COD order
        await this.ledgerRepo.model.updateMany(
          {
            entityOrderId: entityOrder._id,
            entryType: LedgerMovementTypeEnum.PLATFORM_FEE_DEBIT,
          },
          {
            $set: {
              status: LedgerEntryStatusEnum.SETTLED,
              paymentMethod: PaymentMethodEnum.COD,
              description: `عمولة المنصة المستحقة عن طلب كاش (COD) #${entityOrder._id} - تم تحصيل الكاش من العميل بنجاح`,
            },
          },
        );

        // Ensure NO order credit is converted to AVAILABLE for COD!
        await this.ledgerRepo.model.updateMany(
          {
            entityOrderId: entityOrder._id,
            entryType: LedgerMovementTypeEnum.ORDER_CREDIT,
            status: LedgerEntryStatusEnum.HELD_ESCROW,
          },
          {
            $set: {
              status: LedgerEntryStatusEnum.SETTLED,
              amount: 0,
              paymentMethod: PaymentMethodEnum.COD,
              description: `طلب دفع عند الاستلام (COD) #${entityOrder._id} - تم تحصيل المبلغ نقداً من العميل مباشرة (لا يُضاف لرصيد السحب)`,
            },
          },
        );
      } else {
        // Online Payment Flow (Card, Wallet, InstaPay):
        if (escrow && escrow.status === EscrowStatusEnum.HELD) {
          await this.escrowRepo.updateOne(
            { _id: escrow._id },
            {
              status: EscrowStatusEnum.RELEASED,
              releasedAt: new Date(),
            },
          );

          // Update the original HELD_ESCROW order credit entry directly to AVAILABLE (no duplicate credit!)
          const updateResult = await this.ledgerRepo.model.updateMany(
            {
              entityOrderId: entityOrder._id,
              entryType: LedgerMovementTypeEnum.ORDER_CREDIT,
              status: LedgerEntryStatusEnum.HELD_ESCROW,
            },
            {
              $set: {
                status: LedgerEntryStatusEnum.AVAILABLE,
                account: LedgerAccountEnum.VENDOR_PAYABLE,
                description: `تحرير الضمان: إيداع الرصيد المتاح للسحب للطلب #${entityOrder._id} بعد اكتمال التسليم`,
              },
            },
          );

          // Fallback: If no previous HELD_ESCROW entry existed, create an AVAILABLE entry
          if (updateResult.matchedCount === 0) {
            await this.ledgerRepo.create({
              sellingEntityId: entityOrder.sellingEntityId,
              orderId: entityOrder.mainOrderId,
              entityOrderId: entityOrder._id,
              entryType: LedgerMovementTypeEnum.ORDER_CREDIT,
              account: LedgerAccountEnum.VENDOR_PAYABLE,
              type: LedgerEntryTypeEnum.CREDIT,
              amount: escrow.netAmount,
              currency: 'EGP',
              status: LedgerEntryStatusEnum.AVAILABLE,
              paymentMethod: payment?.paymentMethod || PaymentMethodEnum.CARD,
              reference: `DELIVERY-AVAILABLE-${entityOrder._id}`,
              description: `إيداع الرصيد المتاح للسحب للطلب #${entityOrder._id} بعد اكتمال التسليم`,
            });
          }

          // Ensure any related commission debit entries are marked SETTLED
          await this.ledgerRepo.model.updateMany(
            {
              entityOrderId: entityOrder._id,
              entryType: LedgerMovementTypeEnum.PLATFORM_FEE_DEBIT,
              status: LedgerEntryStatusEnum.HELD_ESCROW,
            },
            {
              $set: {
                status: LedgerEntryStatusEnum.SETTLED,
              },
            },
          );
        }
      }
    }

    const allEntityOrders = await this.entityOrderRepo.getAll({
      mainOrderId: entityOrder.mainOrderId,
    });

    const allDelivered = allEntityOrders.every(
      (eo) => eo.status === EntityOrderStatusEnum.DELIVERED,
    );
    const anyShippedOrDelivered = allEntityOrders.some(
      (eo) =>
        eo.status === EntityOrderStatusEnum.SHIPPED ||
        eo.status === EntityOrderStatusEnum.DELIVERED,
    );

    if (allDelivered) {
      await this.mainOrderRepo.updateOne(
        { _id: entityOrder.mainOrderId },
        { status: MainOrderStatusEnum.COMPLETED },
      );
    } else if (anyShippedOrDelivered) {
      await this.mainOrderRepo.updateOne(
        { _id: entityOrder.mainOrderId },
        { status: MainOrderStatusEnum.PARTIALLY_FULFILLED },
      );
    }

    const mainOrder = await this.mainOrderRepo.getOne({
      _id: entityOrder.mainOrderId,
    });
    if (mainOrder) {
      this.eventEmitter.emit(
        'order.status_updated',
        new OrderStatusUpdatedEvent(
          entityOrderIdStr,
          mainOrder.customerId.toString(),
          updateDto.status,
          updateDto.note,
        ),
      );
    }

    return {
      message: `Entity order status updated to ${updateDto.status}`,
      entityOrder: updatedEntityOrder,
    };
  }

  async getMyOrders(authenticatedUserId: string, queryCustomerId?: string, currentUser?: any) {
    if (!Types.ObjectId.isValid(authenticatedUserId)) {
      throw new BadRequestException('Invalid user ID format');
    }

    const roleUpper = (currentUser?.role || '').toUpperCase().trim();
    const roleLower = (currentUser?.role || '').toLowerCase().trim();
    const isSuperAdmin =
      roleUpper === 'SUPER_ADMIN' ||
      roleLower === 'super_admin' ||
      roleLower === 'superadmin' ||
      roleLower === RolesEnum.SUPER_ADMIN.toLowerCase();

    const hasOrderReadAll =
      currentUser?.permissions?.includes(Permission.ORDER_READ_ALL) ||
      currentUser?.permissions?.includes('order.read_all');

    let targetCustomerId: Types.ObjectId;
    // Strictly bind customerId to authenticatedUserId unless caller holds ORDER_READ_ALL or is Super Admin
    if ((isSuperAdmin || hasOrderReadAll) && queryCustomerId && Types.ObjectId.isValid(queryCustomerId)) {
      targetCustomerId = new Types.ObjectId(queryCustomerId);
    } else {
      targetCustomerId = new Types.ObjectId(authenticatedUserId);
    }

    const mainOrders = await this.mainOrderRepo.getAll({ customerId: targetCustomerId });
    const ordersWithDetails = [];

    for (const mainOrder of mainOrders) {
      const entityOrders = await this.entityOrderRepo.getAll({
        mainOrderId: mainOrder._id,
      });
      ordersWithDetails.push({
        ...(mainOrder.toObject ? mainOrder.toObject() : mainOrder),
        entityOrders,
      });
    }

    return {
      success: true,
      count: ordersWithDetails.length,
      data: ordersWithDetails,
      orders: ordersWithDetails,
    };
  }

  async getOrderById(orderIdStr: string, authenticatedUserId: string, currentUser?: any) {
    if (!Types.ObjectId.isValid(orderIdStr)) {
      throw new BadRequestException('Invalid order ID format');
    }
    const roleUpper = (currentUser?.role || '').toUpperCase().trim();
    const roleLower = (currentUser?.role || '').toLowerCase().trim();
    const isSuperAdmin =
      roleUpper === 'SUPER_ADMIN' ||
      roleLower === 'super_admin' ||
      roleLower === 'superadmin' ||
      roleLower === RolesEnum.SUPER_ADMIN.toLowerCase();

    const hasOrderReadAll =
      currentUser?.permissions?.includes(Permission.ORDER_READ_ALL) ||
      currentUser?.permissions?.includes('order.read_all');

    const query: any = { _id: new Types.ObjectId(orderIdStr) };
    if (!isSuperAdmin && !hasOrderReadAll) {
      if (!Types.ObjectId.isValid(authenticatedUserId)) {
        throw new BadRequestException('Invalid user ID format');
      }
      query.customerId = new Types.ObjectId(authenticatedUserId);
    }

    const mainOrder = await this.mainOrderRepo.getOne(query);
    if (!mainOrder) {
      throw new NotFoundException('Order not found');
    }

    const entityOrders = await this.entityOrderRepo.getAll({
      mainOrderId: mainOrder._id,
    });
    const mainOrderData = {
      ...(mainOrder.toObject ? mainOrder.toObject() : mainOrder),
      entityOrders,
    };

    return {
      success: true,
      mainOrder: mainOrderData,
      entityOrders,
      data: {
        ...mainOrderData,
      },
    };
  }

  async getCustomerOrders(customerIdStr: string, currentUser?: any) {
    if (!Types.ObjectId.isValid(customerIdStr)) {
      throw new BadRequestException('Invalid customer ID format');
    }

    const currentUserId = (
      currentUser?.id ||
      currentUser?.sub ||
      currentUser?._id
    )?.toString();

    const roleUpper = (currentUser?.role || '').toUpperCase().trim();
    const roleLower = (currentUser?.role || '').toLowerCase().trim();
    const isSuperAdmin =
      roleUpper === 'SUPER_ADMIN' ||
      roleLower === 'super_admin' ||
      roleLower === 'superadmin' ||
      roleLower === RolesEnum.SUPER_ADMIN.toLowerCase();

    const isAdminWithOrderRead =
      (roleUpper === 'ADMIN' || roleLower === 'admin') &&
      (currentUser?.permissions?.includes(Permission.ORDER_READ_ALL) ||
        currentUser?.permissions?.includes('order.read_all'));

    if (!isSuperAdmin && !isAdminWithOrderRead) {
      if (!currentUserId || currentUserId !== customerIdStr) {
        throw new ForbiddenException(
          'Access denied: You are restricted to querying your own customer orders',
        );
      }
    }

    if (!currentUserId) {
      throw new ForbiddenException('Access denied: Authenticated user required');
    }

    return this.getMyOrders(currentUserId, customerIdStr, currentUser);
  }

  async getMerchantOrders(
    ownerIdStr: string,
    currentUser?: any,
    query?: any,
  ) {
    if (!ownerIdStr || !Types.ObjectId.isValid(ownerIdStr)) {
      throw new BadRequestException('Invalid owner ID');
    }
    let sellingEntityId = currentUser?.sellingEntityId?.toString();
    if (!sellingEntityId) {
      const entity = await this.sellingEntityRepo.getOne({
        primaryOwnerId: new Types.ObjectId(ownerIdStr),
      });
      if (!entity) {
        throw new NotFoundException('No selling entity found for this merchant');
      }
      sellingEntityId = entity._id.toString();
    }
    return this.getEntityOrders(ownerIdStr, sellingEntityId, currentUser, query);
  }

  async getEntityOrders(
    ownerIdStr: string,
    sellingEntityIdStr: string,
    currentUser?: any,
    query?: {
      page?: number | string;
      limit?: number | string;
      status?: string;
      sortBy?: string;
      sortOrder?: string;
    },
  ) {
    if (!Types.ObjectId.isValid(sellingEntityIdStr)) {
      throw new BadRequestException('Invalid selling entity ID format');
    }
    const sellingEntityId = new Types.ObjectId(sellingEntityIdStr);

    const roleUpper = (currentUser?.role || '').toUpperCase().trim();
    const roleLower = (currentUser?.role || '').toLowerCase().trim();
    const isSuperAdmin =
      roleUpper === 'SUPER_ADMIN' ||
      roleLower === 'super_admin' ||
      roleLower === 'superadmin';

    const isAdminWithOrderRead =
      (roleUpper === 'ADMIN' || roleLower === 'admin') &&
      (currentUser?.permissions?.includes(Permission.ORDER_READ) ||
        currentUser?.permissions?.includes('orders.read') ||
        currentUser?.permissions?.includes('orders.seller_read'));

    if (!isSuperAdmin && !isAdminWithOrderRead) {
      const sellingEntity = await this.sellingEntityRepo.getOne({
        _id: sellingEntityId,
      });
      if (!sellingEntity) {
        throw new NotFoundException('Selling entity not found');
      }

      const userOwnerId = (
        currentUser?.id ||
        currentUser?.sub ||
        currentUser?._id ||
        ownerIdStr
      )?.toString();
      const userSellingEntityId = currentUser?.sellingEntityId?.toString();

      const isOwner =
        (sellingEntity.primaryOwnerId &&
          userOwnerId &&
          sellingEntity.primaryOwnerId.toString() === userOwnerId) ||
        (userSellingEntityId && userSellingEntityId === sellingEntityIdStr);

      if (!isOwner) {
        throw new ForbiddenException(
          'Access denied: You can only query orders belonging to your own selling entity',
        );
      }
    }

    const page = Math.max(1, Number(query?.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query?.limit) || 20));
    const skip = (page - 1) * limit;

    const filter: any = { sellingEntityId };
    if (query?.status) {
      const normalizedStatus = query.status.toUpperCase().trim();
      if (!Object.values(EntityOrderStatusEnum).includes(normalizedStatus as EntityOrderStatusEnum)) {
        throw new BadRequestException('Invalid entity order status filter');
      }
      filter.status = normalizedStatus;
    }

    const allowedSortFields = ['createdAt', 'subtotal', 'status'];
    const sortBy =
      query?.sortBy && allowedSortFields.includes(query.sortBy)
        ? query.sortBy
        : 'createdAt';
    const sortDir = query?.sortOrder === 'asc' ? 1 : -1;

    const [entityOrders, total] = await Promise.all([
      this.entityOrderRepo.model
        .find(filter)
        .sort({ [sortBy]: sortDir })
        .skip(skip)
        .limit(limit)
        .lean()
        .exec(),
      this.entityOrderRepo.model.countDocuments(filter).exec(),
    ]);

    return {
      success: true,
      data: entityOrders,
      pagination: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit) || 1,
      },
    };
  }

  async getAllOrdersForAdmin(currentUser: any, query: any = {}) {
    const roleUpper = (currentUser?.role || '').toUpperCase().trim();
    const roleLower = (currentUser?.role || '').toLowerCase().trim();
    const isSuperAdmin =
      roleUpper === 'SUPER_ADMIN' ||
      roleLower === 'super_admin' ||
      roleLower === 'superadmin';

    const isAdminWithOrderRead =
      (roleUpper === 'ADMIN' || roleLower === 'admin') &&
      (currentUser?.permissions?.includes(Permission.ORDER_READ) ||
        currentUser?.permissions?.includes('orders.read'));

    if (!isSuperAdmin && !isAdminWithOrderRead) {
      if (currentUser?.sellingEntityId) {
        const entityOrders = await this.entityOrderRepo.getAll({
          sellingEntityId: new Types.ObjectId(currentUser.sellingEntityId),
        });
        return { success: true, data: entityOrders };
      }
      const customerId = currentUser?.id || currentUser?.sub;
      return this.getCustomerOrders(customerId, currentUser);
    }

    const filter: any = {};
    if (query.customerId && Types.ObjectId.isValid(query.customerId)) {
      filter.customerId = new Types.ObjectId(query.customerId);
    }
    if (query.status) {
      filter.status = query.status;
    }

    const mainOrders = await this.mainOrderRepo.getAll(filter, undefined, {
      sort: { createdAt: -1 },
    });
    return {
      success: true,
      data: mainOrders,
    };
  }

  async verifyCodOtp(
    customerIdStr: string,
    orderIdStr: string,
    otpInput: string,
    currentUser?: any,
  ) {
    if (!orderIdStr || !Types.ObjectId.isValid(orderIdStr)) {
      throw new BadRequestException('معرف الطلب غير صالح');
    }
    const orderId = new Types.ObjectId(orderIdStr);

    const userRole = (currentUser?.role || '').toLowerCase();
    const isAdmin =
      userRole === 'admin' ||
      userRole === 'super_admin' ||
      userRole === RolesEnum.SUPER_ADMIN.toLowerCase();

    const orderQuery: any = isAdmin
      ? { _id: orderId }
      : { _id: orderId, customerId: new Types.ObjectId(customerIdStr) };

    const mainOrder = await this.mainOrderRepo.getOne(orderQuery);
    if (!mainOrder) {
      throw new NotFoundException('الطلب غير موجود');
    }

    // Idempotent early exit if order is already confirmed or paid
    if (mainOrder.status !== MainOrderStatusEnum.PENDING_COD_VERIFICATION) {
      if (
        mainOrder.status === MainOrderStatusEnum.CONFIRMED ||
        mainOrder.status === MainOrderStatusEnum.PAID ||
        mainOrder.status === MainOrderStatusEnum.COMPLETED
      ) {
        const entityOrders = await this.entityOrderRepo.getAll({ mainOrderId: mainOrder._id });
        const mainOrderData = {
          ...(mainOrder.toObject ? mainOrder.toObject() : mainOrder),
          entityOrders,
        };
        return {
          success: true,
          message: 'تم تأكيد الطلب مسبقاً بنجاح',
          orderId: mainOrder._id.toString(),
          orderNumber: mainOrder.orderNumber,
          status: mainOrder.status,
          mainOrder: mainOrderData,
          entityOrders,
        };
      }
      throw new BadRequestException('الطلب ليس في حالة انتظار التحقق من الدفع عند الاستلام');
    }

    // 1. Acquire Distributed Processing Lock with unique random token (NX PX)
    const lockToken = crypto.randomUUID();
    const lockAcquired = await this.acquireOtpLock(orderIdStr, lockToken, 10000);
    if (!lockAcquired) {
      throw new ConflictException(
        'عملية التحقق من الرمز قيد المعالجة بالفعل. يرجى الانتظار قليلاً.',
      );
    }

    try {
      // 2. Concurrency-safe atomic OTP evaluation & attempt tracking (Redis Lua Script)
      const submittedOtp = (otpInput || '').trim();
      const evalResult = await this.evaluateOtpAttempt(orderIdStr, submittedOtp, 5, 300);

      if (evalResult.status === -1) {
        throw new BadRequestException('انتهت صلاحية الرمز، يرجى طلب رمز جديد');
      }

      if (evalResult.status === -2 || evalResult.attempts > 5) {
        await this.cancelOrderDueToMaxOtpAttempts(mainOrder);
        throw new BadRequestException(
          'تم تجاوز الحد الأقصى للمحاولات (5 محاولات). تم إلغاء الطلب وتحرير المخزون المحجوز',
        );
      }

      if (evalResult.status === 0) {
        if (evalResult.attempts >= 5) {
          await this.cancelOrderDueToMaxOtpAttempts(mainOrder);
          throw new BadRequestException(
            'تم تجاوز الحد الأقصى للمحاولات (5 محاولات). تم إلغاء الطلب وتحرير المخزون المحجوز',
          );
        }
        throw new BadRequestException(
          `رمز التحقق غير صحيح، تبقى لك ${5 - evalResult.attempts} محاولات`,
        );
      }

      // 3. OTP verified successfully (status === 1) -> Execute Database Transaction
      const txResult = await runSafeTransaction(
        this.connection,
        async (session) => {
          const passOptions = session ? [{ session }] : [];

          // Re-verify current order status inside transaction session
          const currentOrder = await this.mainOrderRepo.getOne(
            { _id: mainOrder._id },
            undefined,
            ...passOptions,
          );
          if (
            !currentOrder ||
            currentOrder.status !== MainOrderStatusEnum.PENDING_COD_VERIFICATION
          ) {
            throw new ConflictException(
              `Order status is no longer pending verification (current: ${currentOrder?.status})`,
            );
          }

          // Fetch all vendor sub-orders
          const entityOrders = await this.entityOrderRepo.getAll(
            { mainOrderId: mainOrder._id },
            undefined,
            ...passOptions,
          );
          if (!entityOrders || entityOrders.length === 0) {
            throw new ConflictException(
              `No entity orders found for order ${mainOrder.orderNumber}`,
            );
          }

          // Step 1: [Group 3D-B3] Authoritative MongoDB Merchant Eligibility Revalidation
          const vendorEntityIds: any[] = [];
          let hasInvalidMerchantRef = false;
          for (const eo of entityOrders) {
            if (
              !eo.sellingEntityId ||
              !Types.ObjectId.isValid(eo.sellingEntityId.toString())
            ) {
              hasInvalidMerchantRef = true;
              break;
            }
            vendorEntityIds.push(eo.sellingEntityId);
          }

          const eligibilityService = this.getEligibilityService();
          let allMerchantsEligible = !hasInvalidMerchantRef;
          let ineligibilityReason = 'معرف متجر البائع غير صالح أو مفقود';

          if (allMerchantsEligible && eligibilityService) {
            try {
              await eligibilityService.assertEntitiesEligible(
                vendorEntityIds,
                session,
              );
            } catch (merchantErr: any) {
              allMerchantsEligible = false;
              ineligibilityReason =
                merchantErr.message || 'متجر البائع غير متاح للشراء';
            }
          }

          if (!allMerchantsEligible) {
            // Cancel the entire affected order and release reserved stock inside the transaction
            const cancelledMain = await this.mainOrderRepo.updateOne(
              {
                _id: mainOrder._id,
                status: MainOrderStatusEnum.PENDING_COD_VERIFICATION,
              },
              { status: MainOrderStatusEnum.CANCELLED },
              ...passOptions,
            );

            if (!cancelledMain) {
              throw new ConflictException(
                `Failed to cancel main order ${mainOrder.orderNumber}: status is not PENDING_COD_VERIFICATION`,
              );
            }

            if (!this.stockReservationRepo || !this.inventoryRepo) {
              throw new ConflictException(
                `Stock reservation and inventory repositories are required to cancel order ${mainOrder.orderNumber}`,
              );
            }

            const reservations =
              await this.stockReservationRepo.findActiveByOrderId(
                mainOrder._id,
                ...passOptions,
              );

            for (const res of reservations) {
              const rel =
                await this.stockReservationRepo.releaseReservationAtomic(
                  mainOrder._id,
                  res.sku,
                  ...passOptions,
                );
              if (!rel) {
                throw new ConflictException(
                  `Failed to release reservation for SKU ${res.sku}`,
                );
              }
              const relStock = await this.inventoryRepo.releaseStockAtomic(
                res.sku,
                res.quantity,
                ...passOptions,
              );
              if (!relStock) {
                throw new ConflictException(
                  `Failed to release stock for SKU ${res.sku}`,
                );
              }
            }

            for (const eo of entityOrders) {
              await this.entityOrderRepo.updateOne(
                { _id: eo._id },
                {
                  status: EntityOrderStatusEnum.CANCELLED,
                  $push: {
                    statusHistory: {
                      status: EntityOrderStatusEnum.CANCELLED,
                      updatedAt: new Date(),
                      note: `تم إلغاء الطلب آلياً لعدم توفر متجر البائع أو إيقافه من قبل الإدارة (${ineligibilityReason})`,
                    },
                  },
                },
                ...passOptions,
              );
            }

            // CRITICAL: DO NOT THROW HERE.
            // Return result indicating cancellation committed so transaction completes and commits.
            return {
              cancelledDueToIneligibleMerchant: true,
              ineligibilityReason,
            };
          }

          // Build expected item requirements from entity orders
          const expectedItemMap = new Map<string, number>();
          for (const eo of entityOrders) {
            for (const item of eo.items || []) {
              const current = expectedItemMap.get(item.sku) || 0;
              expectedItemMap.set(item.sku, current + item.quantity);
            }
          }

          // Dual-Key Atomic Stock Commit: Condition 1 (StockReservation) + Condition 2 (Inventory)
          if (!this.stockReservationRepo || !this.inventoryRepo) {
            throw new ConflictException(
              `Stock reservation and inventory repositories are required to verify order ${mainOrder.orderNumber}`,
            );
          }

          const reservations =
            await this.stockReservationRepo.findActiveByOrderId(
              mainOrder._id,
              ...passOptions,
            );

          if (!reservations || reservations.length === 0) {
            throw new ConflictException(
              `No active stock reservations found for order ${mainOrder.orderNumber}`,
            );
          }

          // Verify exact 1:1 match between active reservations and order items
          const reservedItemMap = new Map<string, number>();
          for (const res of reservations) {
            const current = reservedItemMap.get(res.sku) || 0;
            reservedItemMap.set(res.sku, current + res.quantity);
          }

          if (reservedItemMap.size !== expectedItemMap.size) {
            throw new ConflictException(
              `Reservation mismatch for order ${mainOrder.orderNumber}: expected ${expectedItemMap.size} distinct SKUs, found ${reservedItemMap.size}`,
            );
          }

          for (const [sku, expectedQty] of expectedItemMap.entries()) {
            const reservedQty = reservedItemMap.get(sku);
            if (reservedQty !== expectedQty) {
              throw new ConflictException(
                `Reservation quantity mismatch for SKU ${sku}: expected ${expectedQty}, reserved ${reservedQty}`,
              );
            }
          }

          for (const res of reservations) {
            const commRes =
              await this.stockReservationRepo.commitReservationAtomic(
                mainOrder._id,
                res.sku,
                ...passOptions,
              );
            if (!commRes) {
              throw new ConflictException(
                `Failed to commit reservation for SKU ${res.sku}: reservation not in RESERVED state`,
              );
            }

            const commStock = await this.inventoryRepo.commitStockAtomic(
              res.sku,
              res.quantity,
              ...passOptions,
            );
            if (!commStock) {
              throw new ConflictException(
                `Failed to commit stock for SKU ${res.sku}: insufficient reservedStock`,
              );
            }
          }

          // Transition vendor sub-orders to CONFIRMED
          for (const eo of entityOrders) {
            await this.entityOrderRepo.updateOne(
              { _id: eo._id },
              {
                status: EntityOrderStatusEnum.CONFIRMED,
                $push: {
                  statusHistory: {
                    status: EntityOrderStatusEnum.CONFIRMED,
                    updatedAt: new Date(),
                    note: 'تم تأكيد طلب الدفع عند الاستلام عبر رمز التحقق (OTP) بنجاح',
                  },
                },
              },
              ...passOptions,
            );
          }

          // Transition main order to CONFIRMED conditionally
          const updatedMain = await this.mainOrderRepo.updateOne(
            {
              _id: mainOrder._id,
              status: MainOrderStatusEnum.PENDING_COD_VERIFICATION,
            },
            { status: MainOrderStatusEnum.CONFIRMED },
            ...passOptions,
          );

          if (!updatedMain) {
            throw new ConflictException(
              `Failed to transition main order ${mainOrder.orderNumber} to CONFIRMED: status was modified concurrently`,
            );
          }

          return {
            cancelledDueToIneligibleMerchant: false,
          };
        },
        this.logger,
      );

      if (txResult?.cancelledDueToIneligibleMerchant) {
        // Cancellation and stock release have COMMITTED in MongoDB.
        // Emit audit event immediately before post-commit OTP consumption.
        const cancelSellers = Array.from(
          new Set(
            ((mainOrder as any).entityOrders?.map((eo: any) => eo.sellingEntityId) || [])
              .filter((id: any) => Boolean(id) && Types.ObjectId.isValid(id.toString()))
              .map((id: any) => new Types.ObjectId(id.toString()).toHexString().toLowerCase()),
          ),
        ).sort() as string[];

        this.eventEmitter.emit(
          ORDER_AUDIT_EVENTS.ORDER_CANCELLED,
          new OrderAuditEvent({
            eventId: `order_cancelled_${mainOrder._id.toString()}`,
            eventName: ORDER_AUDIT_EVENTS.ORDER_CANCELLED,
            action: AuditActionEnum.STATUS_CHANGE,
            mainOrderId: mainOrder._id.toString(),
            entityOrderIds: ((mainOrder as any).entityOrders || []).map((eo: any) =>
              eo._id.toString(),
            ),
            committedStatus: MainOrderStatusEnum.CANCELLED,
            actorId: customerIdStr,
            actorType: 'USER',
            sellerIds: cancelSellers,
            idempotencyKey: `order_cancelled_${mainOrder._id.toString()}`,
            timestamp: new Date().toISOString(),
            metadata: {
              note: `COD order cancelled due to ineligible merchant during OTP verification (${txResult.ineligibilityReason})`,
            },
          }),
        );

        // Consume OTP data to prevent reuse
        await this.consumeOtp(orderIdStr, otpInput.trim());

        throw new BadRequestException(
          'تعذر تأكيد طلب الدفع عند الاستلام لأن أحد المتاجر المشاركة غير متاح حالياً. تم إلغاء الطلب وتحرير المنتجات المحجوزة.',
        );
      }

      // 4. On DB Transaction Success: Atomically consume OTP data with ownership verification
      await this.consumeOtp(orderIdStr, otpInput.trim());

      const entityOrders = await this.entityOrderRepo.getAll({
        mainOrderId: mainOrder._id,
      });
      const confirmedMainOrder = await this.mainOrderRepo.getOne({ _id: mainOrder._id });
      const confirmedMainOrderData = {
        ...(confirmedMainOrder?.toObject
          ? confirmedMainOrder.toObject()
          : confirmedMainOrder || mainOrder),
        entityOrders,
      };

      // Emit events to notify sellers and platform
      const sellerEntityIds = entityOrders.map((eo) =>
        eo.sellingEntityId.toString(),
      );

      this.eventEmitter.emit(
        'order.placed',
        new OrderPlacedEvent(
          mainOrder._id.toString(),
          mainOrder.orderNumber,
          customerIdStr,
          mainOrder.totalAmount,
          sellerEntityIds,
        ),
      );

      this.eventEmitter.emit(
        'order.created',
        new OrderCreatedEvent(
          mainOrder._id.toString(),
          customerIdStr,
          mainOrder.orderNumber,
          mainOrder.totalAmount,
          sellerEntityIds,
        ),
      );

      this.eventEmitter.emit(
        'audit.log',
        new AuditLogEvent(
          customerIdStr,
          AuditActionEnum.STATUS_CHANGE,
          'MainOrder',
          mainOrder._id.toString(),
          undefined,
          {
            status: MainOrderStatusEnum.CONFIRMED,
            note: 'COD order verified via OTP',
          },
        ),
      );

      return {
        success: true,
        message: 'تم تأكيد طلب الدفع عند الاستلام بنجاح',
        orderId: mainOrder._id.toString(),
        orderNumber: mainOrder.orderNumber,
        status: MainOrderStatusEnum.CONFIRMED,
        mainOrder: confirmedMainOrderData,
        entityOrders,
      };
    } finally {
      // 5. Release Lock strictly via token verification Lua script (never deletes another worker's lock)
      // Note: If DB transaction failed, OTP data is NOT cleared, allowing customer to retry with attempts intact.
      await this.releaseOtpLock(orderIdStr, lockToken);
    }
  }

  async resendCodOtp(
    customerIdStr: string,
    orderIdStr: string,
    currentUser?: any,
  ) {
    if (!orderIdStr || !Types.ObjectId.isValid(orderIdStr)) {
      throw new BadRequestException('معرف الطلب غير صالح');
    }
    const orderId = new Types.ObjectId(orderIdStr);

    const userRole = (currentUser?.role || '').toLowerCase();
    const isAdmin =
      userRole === 'admin' ||
      userRole === 'super_admin' ||
      userRole === RolesEnum.SUPER_ADMIN.toLowerCase();

    const resendOrderQuery: any = isAdmin
      ? { _id: orderId }
      : { _id: orderId, customerId: new Types.ObjectId(customerIdStr) };

    const mainOrder = await this.mainOrderRepo.getOne(resendOrderQuery);
    if (!mainOrder) {
      throw new NotFoundException('الطلب غير موجود');
    }

    if (mainOrder.status !== MainOrderStatusEnum.PENDING_COD_VERIFICATION) {
      throw new BadRequestException('الطلب ليس في حالة انتظار التحقق');
    }

    const resendLockKey = `cod_otp_resend_lock:${mainOrder._id.toString()}`;
    let isLocked = false;
    if (this.redisClient && (this.redisClient.isOpen || typeof this.redisClient.connect === 'function')) {
      try {
        if (!this.redisClient.isOpen && typeof this.redisClient.connect === 'function') {
          await this.redisClient.connect();
        }
        const val = await this.redisClient.get(resendLockKey);
        isLocked = !!val;
      } catch (err: any) {
        throw new ServiceUnavailableException(
          'Distributed cache service (Redis) is unavailable for resend lock check',
        );
      }
    } else if (process.env.NODE_ENV === 'test' && !process.env.REQUIRE_REDIS_FOR_TESTS) {
      isLocked = !!(await this.cacheManager.get(resendLockKey));
    } else {
      throw new ServiceUnavailableException(
        'Distributed cache service (Redis) is unavailable for resend lock check',
      );
    }

    if (isLocked) {
      throw new BadRequestException(
        'يرجى الانتظار 60 ثانية قبل طلب إعادة إرسال الرمز مرة أخرى',
      );
    }

    const newOtp = crypto.randomInt(100000, 1000000).toString();

    // Overwrite the old OTP in Redis directly with a fresh 5-minute validity
    await this.storeCodOtpStrict(
      mainOrder._id.toString(),
      {
        otp: newOtp,
        attempts: 0,
        customerId: customerIdStr,
        orderId: mainOrder._id.toString(),
        issuedAt: Date.now(),
      },
      300,
    );

    let customerEmail = '';
    let customerName = '';
    let customerPhone = '';
    try {
      const user = await this.userRepo.getOne({ _id: mainOrder.customerId });
      customerEmail = user?.email || '';
      customerName = user?.userName || '';
      customerPhone = user?.phoneNumber || '';
    } catch {}

    if (!customerPhone && mainOrder.shippingAddress) {
      const match = mainOrder.shippingAddress.match(/هاتف:\s*([0-9+]+)/);
      if (match) customerPhone = match[1];
    }
    const phoneMasked = customerPhone
      ? customerPhone.replace(/(\d{3})\d{4,}(\d{3,4})/, '$1****$2')
      : '010****1234';

    // Send new email immediately & non-blocking
    await this.sendCodOtpEmailAsync(
      customerEmail,
      customerName,
      newOtp,
      mainOrder.orderNumber,
    );

    // Send in-app notification
    try {
      await this.notificationService.sendNotification(
        customerIdStr,
        'رمز التحقق الجديد لطلب الدفع عند الاستلام',
        `رمز التحقق الجديد لطلبك #${mainOrder.orderNumber} هو: ${newOtp} (صالح لمدة 5 دقائق)`,
        NotificationTypeEnum.ORDER_PLACED,
        NotificationChannelEnum.IN_APP,
        {
          orderId: mainOrder._id.toString(),
          otp: newOtp,
          expiresIn: 300,
        },
      );
    } catch (notifErr: any) {
      this.logger.warn(`Failed to send in-app notification: ${notifErr.message}`);
    }

    this.logger.log(
      `[COD OTP GATE] Resent new OTP for order #${mainOrder.orderNumber} (Email: ${customerEmail})`,
    );

    return {
      success: true,
      message: 'تم إرسال رمز التحقق إلى بريدك الإلكتروني',
      phoneMasked,
      expiresInSeconds: 300,
    };
  }

  async cancelMyOrder(orderIdStr: string, authenticatedUserId: string, currentUser?: any) {
    if (!Types.ObjectId.isValid(orderIdStr)) {
      throw new BadRequestException('Invalid order ID format');
    }
    if (!Types.ObjectId.isValid(authenticatedUserId)) {
      throw new BadRequestException('Invalid user ID format');
    }

    const roleUpper = (currentUser?.role || '').toUpperCase().trim();
    const roleLower = (currentUser?.role || '').toLowerCase().trim();
    const isSuperAdmin =
      roleUpper === 'SUPER_ADMIN' ||
      roleLower === 'super_admin' ||
      roleLower === 'superadmin' ||
      roleLower === RolesEnum.SUPER_ADMIN.toLowerCase();

    const hasOrderCancelAll =
      currentUser?.permissions?.includes(Permission.ORDER_CANCEL) ||
      currentUser?.permissions?.includes('order.cancel');

    // Query must combine { _id: orderId, customerId: authenticatedUserId }
    // Return 404 NotFoundException if no match is found (avoids leaking resource existence)
    const query: any = { _id: new Types.ObjectId(orderIdStr) };
    if (!isSuperAdmin && !hasOrderCancelAll) {
      query.customerId = new Types.ObjectId(authenticatedUserId);
    }

    const cancellableStatuses = [
      MainOrderStatusEnum.PENDING_PAYMENT,
      MainOrderStatusEnum.PENDING_COD_VERIFICATION,
    ];

    return await runSafeTransaction(
      this.connection,
      async (session) => {
        const passOptions = session ? [{ session }] : [];
        const mainOrder = await this.mainOrderRepo.getOne(query, undefined, ...passOptions);
        if (!mainOrder) {
          throw new NotFoundException('Order not found');
        }

        if (!cancellableStatuses.includes(mainOrder.status)) {
          throw new BadRequestException(
            `Cannot cancel order ${mainOrder._id.toString()}: status is not eligible for cancellation or already processed`,
          );
        }

        // 1. Conditionally transition MainOrder to CANCELLED first to claim cancellation ownership
        const cancelledMain = await this.mainOrderRepo.updateOne(
          {
            _id: mainOrder._id,
            status: { $in: cancellableStatuses },
          },
          { status: MainOrderStatusEnum.CANCELLED },
          ...passOptions,
        );

        if (!cancelledMain) {
          throw new BadRequestException(
            `Cannot cancel order ${mainOrder._id.toString()}: status is not eligible for cancellation or already processed`,
          );
        }

        const entityOrders = await this.entityOrderRepo.getAll(
          { mainOrderId: mainOrder._id },
          undefined,
          ...passOptions,
        );

        // 2. Dual-Key Atomic Stock Release - fail closed, require active stock reservations
        const reservations = await this.stockReservationRepo.findActiveByOrderId(
          mainOrder._id,
          ...passOptions,
        );

        // Build expected item map from entity orders
        const expectedItemMap = new Map<string, number>();
        for (const eo of entityOrders) {
          for (const item of eo.items || []) {
            const sku = (item.sku || '').trim();
            expectedItemMap.set(sku, (expectedItemMap.get(sku) || 0) + Number(item.quantity || 0));
          }
        }

        if (reservations.length === 0 && expectedItemMap.size > 0) {
          throw new ConflictException(
            `Cannot cancel order: no active stock reservations found for order ${mainOrder._id.toString()}`,
          );
        }

        const reservedItemMap = new Map<string, number>();
        for (const res of reservations) {
          const sku = res.sku.trim();
          reservedItemMap.set(sku, (reservedItemMap.get(sku) || 0) + Number(res.quantity || 0));
        }

        if (reservedItemMap.size !== expectedItemMap.size) {
          throw new ConflictException(
            `Stock reservation SKU count mismatch for order ${mainOrder._id.toString()}: expected ${expectedItemMap.size}, found ${reservedItemMap.size}`,
          );
        }

        for (const [sku, expectedQty] of expectedItemMap.entries()) {
          const reservedQty = reservedItemMap.get(sku);
          if (reservedQty !== expectedQty) {
            throw new ConflictException(
              `Stock reservation quantity mismatch for SKU ${sku}: expected ${expectedQty}, reserved ${reservedQty}`,
            );
          }
        }

        for (const res of reservations) {
          const rel = await this.stockReservationRepo.releaseReservationAtomic(
            mainOrder._id,
            res.sku,
            ...passOptions,
          );
          if (!rel) {
            throw new ConflictException(
              `Failed to release reservation for SKU ${res.sku}`,
            );
          }
          const relStock = await this.inventoryRepo.releaseStockAtomic(
            res.sku,
            res.quantity,
            ...passOptions,
          );
          if (!relStock) {
            throw new ConflictException(
              `Failed to release stock for SKU ${res.sku}`,
            );
          }
        }

        for (const eo of entityOrders) {
          await this.entityOrderRepo.updateOne(
            { _id: eo._id },
            {
              status: EntityOrderStatusEnum.CANCELLED,
              $push: {
                statusHistory: {
                  status: EntityOrderStatusEnum.CANCELLED,
                  updatedAt: new Date(),
                  note: 'Order cancelled by customer',
                },
              },
            },
            ...passOptions,
          );
        }

        // Atomically transition unconfirmed ledger entries to CANCELLED
        await this.cancelOrderLedgerEntriesAtomic(
          mainOrder,
          entityOrders,
          ...passOptions,
        );

        return {
          success: true,
          message: 'Order cancelled successfully',
          orderId: mainOrder._id,
        };
      },
      this.logger,
    );
  }

  async cancelOrder(customerIdStr: string, orderIdStr: string, currentUser?: any) {
    const currentUserId = (
      currentUser?.id ||
      currentUser?.sub ||
      currentUser?._id ||
      customerIdStr
    )?.toString();
    return this.cancelMyOrder(orderIdStr, currentUserId, currentUser);
  }

  /**
   * Background job worker: Releases expired unconfirmed reservations and cancels stale pending orders.
   * Grouped per order inside atomic transactions to eliminate split-brain states.
   */
  async cleanupExpiredReservations(
    batchLimit: number = 100,
  ): Promise<{ releasedCount: number; ordersCancelled: number }> {
    if (!this.stockReservationRepo) return { releasedCount: 0, ordersCancelled: 0 };
    const expiredReservations =
      await this.stockReservationRepo.findExpiredReservations(
        new Date(),
        batchLimit,
      );
    if (!expiredReservations || expiredReservations.length === 0) {
      return { releasedCount: 0, ordersCancelled: 0 };
    }

    // Group expired reservations by orderId to process each order as an atomic transactional unit
    const reservationsByOrder = new Map<string, typeof expiredReservations>();
    for (const res of expiredReservations) {
      const oIdStr = res.orderId.toString();
      if (!reservationsByOrder.has(oIdStr)) {
        reservationsByOrder.set(oIdStr, []);
      }
      reservationsByOrder.get(oIdStr)!.push(res);
    }

    let totalReleasedCount = 0;
    let ordersCancelled = 0;

    const safeStatuses = [
      MainOrderStatusEnum.CONFIRMED,
      MainOrderStatusEnum.PAID,
      'PROCESSING',
      'COMPLETED',
    ];

    for (const [orderIdStr] of reservationsByOrder.entries()) {
      try {
        const orderResult = await runSafeTransaction(
          this.connection,
          async (session) => {
            const passOptions = session ? [{ session }] : [];
            const orderId = new Types.ObjectId(orderIdStr);

            const mainOrder = await this.mainOrderRepo.getOne(
              { _id: orderId },
              undefined,
              ...passOptions,
            );
            if (!mainOrder) {
              return { released: 0, cancelled: false };
            }

            // 1. If order is already CONFIRMED, PAID, PROCESSING, COMPLETED, or CANCELLED: do NOT cancel or release!
            if (safeStatuses.includes(mainOrder.status as any) || mainOrder.status === MainOrderStatusEnum.CANCELLED) {
              this.logger.log(
                `[Expiration Sweep] Skipping order ${orderIdStr}: status is already ${mainOrder.status}`,
              );
              return { released: 0, cancelled: false };
            }

            // 2. Conditionally transition MainOrder to CANCELLED first to claim cancellation ownership
            const cancelledMain = await this.mainOrderRepo.updateOne(
              {
                _id: orderId,
                status: {
                  $in: [
                    MainOrderStatusEnum.PENDING_PAYMENT,
                    MainOrderStatusEnum.PENDING_COD_VERIFICATION,
                  ],
                },
              },
              { status: MainOrderStatusEnum.CANCELLED },
              ...passOptions,
            );

            if (!cancelledMain) {
              this.logger.warn(
                `[Expiration Sweep] Order ${orderIdStr} was not in an allowable pending state during cancellation update`,
              );
              throw new ConflictException(
                `[Expiration Sweep] Conditional cancellation update failed for order ${orderIdStr}: status is not pending`,
              );
            }

            // 3. Fetch entity orders and validate reservation set completeness
            const entityOrders = await this.entityOrderRepo.getAll(
              { mainOrderId: orderId },
              undefined,
              ...passOptions,
            );

            const allActiveReservations =
              await this.stockReservationRepo.findActiveByOrderId(
                orderId,
                ...passOptions,
              );

            const expectedItemMap = new Map<string, number>();
            for (const eo of entityOrders) {
              for (const item of eo.items || []) {
                const sku = (item.sku || '').trim();
                expectedItemMap.set(sku, (expectedItemMap.get(sku) || 0) + Number(item.quantity || 0));
              }
            }

            if (allActiveReservations.length === 0 && expectedItemMap.size > 0) {
              throw new ConflictException(
                `[Expiration Sweep] Incomplete reservation data: no active stock reservations found for order ${orderIdStr}`,
              );
            }

            const reservedItemMap = new Map<string, number>();
            for (const res of allActiveReservations) {
              const sku = res.sku.trim();
              reservedItemMap.set(sku, (reservedItemMap.get(sku) || 0) + Number(res.quantity || 0));
            }

            if (reservedItemMap.size !== expectedItemMap.size) {
              throw new ConflictException(
                `[Expiration Sweep] Inconsistent reservation data: SKU count mismatch for order ${orderIdStr}: expected ${expectedItemMap.size}, found ${reservedItemMap.size}`,
              );
            }

            for (const [sku, expectedQty] of expectedItemMap.entries()) {
              const reservedQty = reservedItemMap.get(sku);
              if (reservedQty !== expectedQty) {
                throw new ConflictException(
                  `[Expiration Sweep] Inconsistent reservation data: quantity mismatch for SKU ${sku}: expected ${expectedQty}, reserved ${reservedQty}`,
                );
              }
            }

            // 4. Release all active reservations and corresponding inventory atomically
            let releasedForOrder = 0;
            for (const res of allActiveReservations) {
              const relRes =
                await this.stockReservationRepo.releaseReservationAtomic(
                  orderId,
                  res.sku,
                  ...passOptions,
                );
              if (!relRes) {
                throw new ConflictException(
                  `Failed to release reservation for SKU ${res.sku} during expiration cleanup`,
                );
              }

              const relStock = await this.inventoryRepo.releaseStockAtomic(
                res.sku,
                res.quantity,
                ...passOptions,
              );
              if (!relStock) {
                throw new ConflictException(
                  `Failed to release stock for SKU ${res.sku} during expiration cleanup`,
                );
              }
              releasedForOrder++;
            }

            // 5. Atomically transition entity orders to CANCELLED
            for (const eo of entityOrders) {
              await this.entityOrderRepo.updateOne(
                { _id: eo._id },
                {
                  status: EntityOrderStatusEnum.CANCELLED,
                  $push: {
                    statusHistory: {
                      status: EntityOrderStatusEnum.CANCELLED,
                      updatedAt: new Date(),
                      note: 'Order cancelled due to stock reservation expiration (sweep)',
                    },
                  },
                },
                ...passOptions,
              );
            }

            // 6. Atomically transition unconfirmed ledger entries to CANCELLED
            await this.cancelOrderLedgerEntriesAtomic(
              mainOrder,
              entityOrders,
              ...passOptions,
            );

            return { released: releasedForOrder, cancelled: true };
          },
          this.logger,
        );

        totalReleasedCount += orderResult.released;
        if (orderResult.cancelled) {
          ordersCancelled++;
        }
      } catch (err: any) {
        this.logger.error(
          `[Expiration Sweep] Failed to process order ${orderIdStr}: ${err.message}`,
        );
      }
    }

    return { releasedCount: totalReleasedCount, ordersCancelled };
  }
}
