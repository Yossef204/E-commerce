import { Module, OnModuleInit, OnModuleDestroy, Inject, Logger } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection } from 'mongoose';
import { IdempotencyService } from '../../shared/payment/services/idempotency.service';
import { PAYOUT_PROVIDER, IPayoutProvider } from './interfaces/payout-provider.interface';
import { ConfigModule } from '@nestjs/config';
import { SellerPayoutController } from './seller-payout.controller';
import { SellerPayoutService } from './seller-payout.service';
import { AdminReportController } from './admin-report.controller';
import { AdminPayoutService } from './admin-payout.service';
import { SellerPayoutMongoModule } from '../../shared/modules/seller-payout.mongo.module';
import { LedgerMongoModule } from '../../shared/modules/ledger.mongo.module';
import { SellingEntityMongoModule } from '../../shared/modules/selling-entity.mongo.module';
import { EscrowMongoModule } from '../../shared/modules/escrow.mongo.module';
import { OrderMongoModule } from '../../shared/modules/order.mongo.module';
import { UserMongoModule } from '../../shared/modules/user.mongo.module';
import { ReturnMongoModule } from '../../shared/modules/return.mongo.module';
import { SharedPaymentModule } from '../../shared/payment/shared-payment.module';
import { JwtModule } from '@nestjs/jwt';
import { PaymobPayoutAdapter } from './adapters/paymob-payout.adapter';

@Module({
  imports: [
    SellerPayoutMongoModule,
    LedgerMongoModule,
    SellingEntityMongoModule,
    EscrowMongoModule,
    OrderMongoModule,
    UserMongoModule,
    ReturnMongoModule,
    SharedPaymentModule,
    JwtModule,
    ConfigModule,
  ],
  controllers: [SellerPayoutController, AdminReportController],
  providers: [
    SellerPayoutService,
    AdminPayoutService,
    PaymobPayoutAdapter,
    {
      provide: PAYOUT_PROVIDER,
      useExisting: PaymobPayoutAdapter,
    },
  ],
  exports: [SellerPayoutService, AdminPayoutService, PAYOUT_PROVIDER],
})
export class SellerPayoutModule implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SellerPayoutModule.name);
  private reconcileTimer?: NodeJS.Timeout;
  private isReconciling = false;
  private isShuttingDown = false;

  constructor(
    private readonly sellerPayoutService: SellerPayoutService,
    private readonly idempotencyService?: IdempotencyService,
    @Inject(PAYOUT_PROVIDER) private readonly payoutProvider?: IPayoutProvider,
    @InjectConnection() private readonly connection?: Connection,
  ) {}

  onModuleInit(): void {
    const enabled = process.env.PAYOUT_RECONCILIATION_ENABLED === 'true';
    const providerEnabled = this.payoutProvider?.isDisbursementEnabled
      ? this.payoutProvider.isDisbursementEnabled()
      : true;
    if (!enabled || !providerEnabled) {
      return;
    }
    const intervalMs = Number(process.env.PAYOUT_RECONCILIATION_INTERVAL_MS || 300000);

    this.reconcileTimer = setInterval(() => {
      void this.runReconciliationOnce();
    }, intervalMs);
    this.reconcileTimer.unref?.();
  }

  async runReconciliationOnce(): Promise<void> {
    if (this.isReconciling || this.isShuttingDown) {
      return;
    }
    this.isReconciling = true;

    const lockKey = 'lock:payout:reconcile-stale';
    const ttlSeconds = Math.max(10, Number(process.env.PAYOUT_RECONCILIATION_LOCK_TTL_SECONDS || 120));
    const ttlMs = ttlSeconds * 1000;
    const configuredRenewMs = Number(process.env.PAYOUT_RECONCILIATION_RENEW_INTERVAL_MS || Math.floor(ttlMs / 3));
    const renewIntervalMs = Math.min(configuredRenewMs, Math.max(1000, ttlMs - 1000));
    const olderThanMinutes = Number(process.env.PAYOUT_RECONCILIATION_OLDER_THAN_MINUTES || 10);
    const batchSize = Number(process.env.PAYOUT_RECONCILIATION_BATCH_SIZE || 50);

    let ownerToken: string | undefined;
    let renewTimer: NodeJS.Timeout | undefined;
    let leaseLost = false;

    try {
      if (this.idempotencyService) {
        let lock: { acquired: boolean; ownerToken?: string };
        try {
          lock = await this.idempotencyService.acquireLock(lockKey, ttlSeconds);
        } catch (err: any) {
          this.logger.error(`[PayoutReconcileJob] Distributed lock unavailable; skipping run: ${err?.message}`);
          return;
        }
        if (!lock.acquired) {
          return;
        }
        ownerToken = lock.ownerToken;
      }

      let fencingContext: { generation: number; ownerToken: string } | undefined;
      if (this.connection && ownerToken) {
        const nowDate = new Date();
        try {
          const leaseDoc = await this.connection
            .collection('reconciliation_leases')
            .findOneAndUpdate(
              {
                _id: 'payout-reconciliation' as any,
                $or: [
                  { leaseExpiresAt: { $lte: nowDate } },
                  { leaseExpiresAt: null },
                  { ownerToken },
                ],
              },
              {
                $inc: { generation: 1 },
                $set: {
                  ownerToken,
                  leaseExpiresAt: new Date(nowDate.getTime() + ttlMs),
                  updatedAt: nowDate,
                },
              },
              { upsert: true, returnDocument: 'after' },
            );
          const generation = (leaseDoc as any)?.generation ?? (leaseDoc as any)?.value?.generation ?? 1;
          fencingContext = { generation, ownerToken };
        } catch (err: any) {
          if (err?.code === 11000) {
            this.logger.warn('[PayoutReconcileJob] Durable Mongo lease held by another worker; skipping run.');
            return;
          }
          throw err;
        }
      }

      if (ownerToken && this.idempotencyService) {
        renewTimer = setInterval(async () => {
          if (!ownerToken || !this.idempotencyService || this.isShuttingDown) return;
          try {
            const renewed = await this.idempotencyService.renewLock(lockKey, ownerToken, ttlSeconds);
            if (!renewed) {
              leaseLost = true;
              this.logger.warn('[PayoutReconcileJob] Redis lease renewal returned false; aborting batch');
              return;
            }
            if (this.connection && fencingContext) {
              const now = new Date();
              const mongoRenew = await this.connection
                .collection('reconciliation_leases')
                .updateOne(
                  {
                    _id: 'payout-reconciliation' as any,
                    ownerToken,
                    generation: fencingContext.generation,
                    leaseExpiresAt: { $gt: now },
                  },
                  {
                    $set: {
                      leaseExpiresAt: new Date(now.getTime() + ttlMs),
                      updatedAt: now,
                    },
                  },
                );
              if ((mongoRenew?.matchedCount ?? 0) !== 1) {
                leaseLost = true;
                this.logger.warn('[PayoutReconcileJob] Durable Mongo lease renewal failed; aborting batch');
              }
            }
          } catch {
            leaseLost = true;
          }
        }, renewIntervalMs);
        renewTimer.unref?.();
      }

      await this.sellerPayoutService.reconcileStaleProcessingPayouts(
        olderThanMinutes,
        batchSize,
        () => leaseLost || this.isShuttingDown,
        fencingContext,
      );
    } catch (err: any) {
      this.logger.warn(`[PayoutReconcileJob] Error: ${err?.message}`);
    } finally {
      if (renewTimer) clearInterval(renewTimer);
      if (this.idempotencyService && ownerToken) {
        await this.idempotencyService.releaseLock(lockKey, ownerToken).catch(() => {});
      }
      this.isReconciling = false;
    }
  }

  onModuleDestroy(): void {
    this.isShuttingDown = true;
    if (this.reconcileTimer) {
      clearInterval(this.reconcileTimer);
    }
  }
}

