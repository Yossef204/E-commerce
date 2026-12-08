import { Global, Module } from '@nestjs/common';
import { CacheModule } from '@nestjs/cache-manager';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';
import { SellerPayoutModule } from '../seller-payout.module';
import { SellerPayoutService } from '../seller-payout.service';
import { PaymobPayoutAdapter } from '../adapters/paymob-payout.adapter';
import { PAYOUT_PROVIDER } from '../interfaces/payout-provider.interface';
import { IdempotencyService } from '../../../shared/payment/services/idempotency.service';
import { MerchantEligibilityService } from '../../selling-entity/merchant-eligibility.service';
import { SellerPayoutMethod } from '../../../models/payout/seller-payout-method.schema';
import { PayoutRequest } from '../../../models/payout/payout-request.schema';
import { LedgerEntry } from '../../../models/ledger/ledger-entry.schema';
import { SellingEntity } from '../../../models/selling-entity/selling-entity.schema';
import { EscrowLedger } from '../../../models/escrow/escrow.schema';
import { MainOrder } from '../../../models/order/main-order.schema';
import { EntityOrder } from '../../../models/order/entity-order.schema';
import { User } from '../../../models/user/user.schema';
import { ReturnRequest } from '../../../models/return/return-request.schema';
import { PaymentAttempt } from '../../../models/payment/payment-attempt.schema';
import { PaymentWebhookReceipt } from '../../../models/payment/payment-webhook-receipt.schema';
import { PaymentOutbox } from '../../../models/payment/payment-outbox.schema';
import { AuditService } from '../../audit/audit.service';
import { PermissionsService } from '../../permissions/permissions.service';
import { REDIS_CLIENT } from '../../../shared/cache/custom-cache.module';
import { CACHE_SERVICE } from '../../../shared/cache/interfaces/cache-service.interface';

describe('Phase 1 Final Closure: Inquiry Reference & Distributed Lock Lifecycle', () => {
  describe('PaymobPayoutAdapter.inquire URL construction', () => {
    const makeAdapter = () =>
      new PaymobPayoutAdapter(
        new ConfigService({
          paymob: {
            payoutApiKey: 'test-key',
            payoutBaseUrl: 'https://payouts.paymob.com/api/v1',
          },
        }),
      );

    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('uses providerTransactionId in path and clientReferenceId in query when both exist', async () => {
      const adapter = makeAdapter();
      const fetchSpy = jest.spyOn(global, 'fetch' as any).mockResolvedValue({
        ok: true,
        json: async () => ({ status: 'SUCCESS', id: 'TX-1' }),
      } as any);

      const res = await adapter.inquire('TX-1', 'REF-1');
      expect(res.status).toBe('COMPLETED');
      expect(fetchSpy).toHaveBeenCalledWith(
        'https://payouts.paymob.com/api/v1/disbursement/TX-1?client_reference_id=REF-1',
        expect.any(Object),
      );
    });

    it('uses client_reference_id query when providerTransactionId is empty', async () => {
      const adapter = makeAdapter();
      const fetchSpy = jest.spyOn(global, 'fetch' as any).mockResolvedValue({
        ok: true,
        json: async () => ({ status: 'PENDING' }),
      } as any);

      const res = await adapter.inquire('', 'REF-ONLY');
      expect(res.status).toBe('PROCESSING');
      expect(fetchSpy).toHaveBeenCalledWith(
        'https://payouts.paymob.com/api/v1/disbursement?client_reference_id=REF-ONLY',
        expect.any(Object),
      );
    });
  });

  describe('IdempotencyService.renewLock', () => {
    it('renews only for matching ownerToken and rejects wrong owner', async () => {
      const svc = new IdempotencyService({} as any);
      const { acquired, ownerToken } = await svc.acquireLock('lock:test:renew', 10);
      expect(acquired).toBe(true);

      expect(await svc.renewLock('lock:test:renew', 'wrong-token', 30)).toBe(false);
      expect(await svc.renewLock('lock:test:renew', ownerToken, 30)).toBe(true);
      await svc.releaseLock('lock:test:renew', ownerToken);
    });
  });

  describe('SellerPayoutModule.runReconciliationOnce lock & overlap', () => {
    it('skips when lock acquisition fails or Redis is unavailable', async () => {
      const payoutSvc = { reconcileStaleProcessingPayouts: jest.fn() };
      const idempotency = {
        acquireLock: jest.fn().mockResolvedValueOnce({ acquired: false }),
        releaseLock: jest.fn(),
      };
      const mod = new SellerPayoutModule(payoutSvc as any, idempotency as any);

      await mod.runReconciliationOnce();
      expect(payoutSvc.reconcileStaleProcessingPayouts).not.toHaveBeenCalled();

      idempotency.acquireLock.mockRejectedValueOnce(new Error('Redis down'));
      await mod.runReconciliationOnce();
      expect(payoutSvc.reconcileStaleProcessingPayouts).not.toHaveBeenCalled();
    });

    it('prevents same-process overlapping executions and resets guard after completion', async () => {
      let resolveRun!: () => void;
      const runPromise = new Promise<void>((r) => {
        resolveRun = r;
      });
      const payoutSvc = {
        reconcileStaleProcessingPayouts: jest.fn().mockImplementation(async () => {
          await runPromise;
          return { checked: 0, completed: 0, failed: 0, stillProcessing: 0 };
        }),
      };
      const idempotency = {
        acquireLock: jest.fn().mockResolvedValue({ acquired: true, ownerToken: 'tok-1' }),
        renewLock: jest.fn().mockResolvedValue(true),
        releaseLock: jest.fn().mockResolvedValue(true),
      };
      const mod = new SellerPayoutModule(payoutSvc as any, idempotency as any);

      const p1 = mod.runReconciliationOnce();
      const p2 = mod.runReconciliationOnce(); // overlapping call in same process
      await p2;
      expect(payoutSvc.reconcileStaleProcessingPayouts).toHaveBeenCalledTimes(1);

      resolveRun();
      await p1;
      expect(idempotency.releaseLock).toHaveBeenCalledWith('lock:payout:reconcile-stale', 'tok-1');

      // Subsequent run after completion succeeds
      await mod.runReconciliationOnce();
      expect(payoutSvc.reconcileStaleProcessingPayouts).toHaveBeenCalledTimes(2);
    });
  });

  describe('WP1.1-04 & WP1.1-05: SellerPayoutModule DI instance identity & MerchantEligibilityService resolution', () => {
    it('shares a single PaymobPayoutAdapter instance for PAYOUT_PROVIDER and resolves MerchantEligibilityService', async () => {
      const dummyModel: any = { discriminator: jest.fn(() => dummyModel) };
      @Global()
      @Module({
        providers: [{ provide: getConnectionToken(), useValue: {} }],
        exports: [getConnectionToken()],
      })
      class MockDbModule {}

      const moduleRef = await Test.createTestingModule({
        imports: [
          MockDbModule,
          ConfigModule.forRoot({ isGlobal: true }),
          EventEmitterModule.forRoot(),
          CacheModule.register({ isGlobal: true }),
          SellerPayoutModule,
        ],
      })
        .overrideProvider(getConnectionToken())
        .useValue({})
        .overrideProvider(getModelToken(SellerPayoutMethod.name))
        .useValue(dummyModel)
        .overrideProvider(getModelToken(PayoutRequest.name))
        .useValue(dummyModel)
        .overrideProvider(getModelToken(LedgerEntry.name))
        .useValue(dummyModel)
        .overrideProvider(getModelToken(SellingEntity.name))
        .useValue(dummyModel)
        .overrideProvider(getModelToken(EscrowLedger.name))
        .useValue(dummyModel)
        .overrideProvider(getModelToken(MainOrder.name))
        .useValue(dummyModel)
        .overrideProvider(getModelToken(EntityOrder.name))
        .useValue(dummyModel)
        .overrideProvider(getModelToken(User.name))
        .useValue(dummyModel)
        .overrideProvider(getModelToken(ReturnRequest.name))
        .useValue(dummyModel)
        .overrideProvider(getModelToken(PaymentAttempt.name))
        .useValue(dummyModel)
        .overrideProvider(getModelToken(PaymentWebhookReceipt.name))
        .useValue(dummyModel)
        .overrideProvider(getModelToken(PaymentOutbox.name))
        .useValue(dummyModel)
        .overrideProvider(getModelToken('Inventory'))
        .useValue(dummyModel)
        .overrideProvider(getModelToken('StockReservation'))
        .useValue(dummyModel)
        .overrideProvider(getModelToken('Payment'))
        .useValue(dummyModel)
        .overrideProvider(REDIS_CLIENT)
        .useValue(null)
        .overrideProvider(CACHE_SERVICE)
        .useValue({ get: jest.fn(), set: jest.fn(), del: jest.fn() })
        .overrideProvider(AuditService)
        .useValue({ logAction: jest.fn() })
        .overrideProvider(PermissionsService)
        .useValue({ getPermissionsForRole: jest.fn().mockResolvedValue([]) })
        .compile();

      const adapter = moduleRef.get(PaymobPayoutAdapter);
      const tokenProvider = moduleRef.get(PAYOUT_PROVIDER);
      const eligibility = moduleRef.get(MerchantEligibilityService);
      const payoutService = moduleRef.get(SellerPayoutService);

      expect(adapter).toBeInstanceOf(PaymobPayoutAdapter);
      expect(tokenProvider).toBe(adapter);
      expect(eligibility).toBeInstanceOf(MerchantEligibilityService);
      expect((payoutService as any).merchantEligibilityService).toBe(eligibility);
    });
  });
});
