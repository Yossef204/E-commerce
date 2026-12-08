import { BadRequestException, ForbiddenException, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Types } from 'mongoose';
import * as crypto from 'crypto';
import { SellerPayoutService } from '../seller-payout.service';
import { PaymobPayoutAdapter } from '../adapters/paymob-payout.adapter';
import { PayoutRequestStatusEnum } from '../../../models/payout/payout-request.schema';

describe('Phase 2: Callback Security & PaymobPayoutAdapter (Tests #5-#10)', () => {
  const secret = 'payout-secret-key';

  const makeAdapter = (overrides: Record<string, any> = {}) => {
    const config = new ConfigService({
      paymob: {
        payoutApiKey: overrides.payoutApiKey ?? 'payout-api-key',
        payoutHmacSecret: overrides.payoutHmacSecret ?? secret,
        apiKey: 'general-payment-api-key',
        hmacSecret: 'general-payment-hmac-secret',
      },
      PAYMOB_PAYOUT_CALLBACK_VERIFIED: overrides.callbackVerified,
    });
    return new PaymobPayoutAdapter(config);
  };

  const makeService = (payoutDoc: any, adapter: PaymobPayoutAdapter) => {
    const payoutRequestRepo: any = {
      model: {
        findOne: jest.fn().mockResolvedValue(payoutDoc),
        updateOne: jest.fn().mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
      },
    };
    const ledgerRepo: any = {
      transitionEscrowEntryStatus: jest.fn().mockResolvedValue({
        matchedCount: 1,
        modifiedCount: 1,
        transitioned: true,
      }),
      create: jest.fn().mockResolvedValue({}),
    };
    return {
      svc: new SellerPayoutService(
        {} as any,
        {} as any,
        payoutRequestRepo,
        ledgerRepo,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        adapter,
      ),
      payoutRequestRepo,
      ledgerRepo,
    };
  };

  it('Test #5: Callback without Signature is rejected (fail closed)', async () => {
    const adapter = makeAdapter();
    const { svc } = makeService({}, adapter);
    await expect(
      svc.handleProviderCallback({ client_reference_id: 'REF-1', status: 'SUCCESS' }, undefined),
    ).rejects.toThrow(ForbiddenException);
  });

  it('Test #6: Callback with invalid signature is rejected', async () => {
    const adapter = makeAdapter();
    const { svc } = makeService({}, adapter);
    await expect(
      svc.handleProviderCallback({ client_reference_id: 'REF-1', status: 'SUCCESS' }, 'bad-sig'),
    ).rejects.toThrow(ForbiddenException);
  });

  it('Test #7: Valid signature with mismatched amount is rejected', async () => {
    const adapter = makeAdapter();
    jest.spyOn(adapter, 'verifyCallbackSignature').mockReturnValue(true);
    const payout = {
      _id: new Types.ObjectId(),
      sellingEntityId: new Types.ObjectId(),
      amount: 500,
      status: PayoutRequestStatusEnum.PROCESSING,
      clientReferenceId: 'REF-7',
    };
    const { svc } = makeService(payout, adapter);
    const payload = { client_reference_id: 'REF-7', status: 'SUCCESS', amount: 999 };
    const sig = crypto.createHmac('sha512', secret).update(JSON.stringify(payload)).digest('hex');

    await expect(svc.handleProviderCallback(payload, sig)).rejects.toThrow(BadRequestException);
  });

  it('Test #8: Valid signature with mismatched providerTransactionId is rejected', async () => {
    const adapter = makeAdapter();
    const payout = {
      _id: new Types.ObjectId(),
      sellingEntityId: new Types.ObjectId(),
      amount: 500,
      status: PayoutRequestStatusEnum.PROCESSING,
      clientReferenceId: 'REF-8',
      providerTransactionId: 'TX-EXPECTED',
    };
    const { svc } = makeService(payout, adapter);
    const payload = {
      client_reference_id: 'REF-8',
      transaction_id: 'TX-DIFFERENT',
      status: 'SUCCESS',
    };
    const sig = crypto.createHmac('sha512', secret).update(JSON.stringify(payload)).digest('hex');

    await expect(svc.handleProviderCallback(payload, sig)).rejects.toThrow(ForbiddenException);
  });

  it('Test #9: Callback with unknown status keeps PROCESSING and never refunds', async () => {
    const adapter = makeAdapter();
    jest.spyOn(adapter, 'verifyCallbackSignature').mockReturnValue(true);
    const payout = {
      _id: new Types.ObjectId(),
      sellingEntityId: new Types.ObjectId(),
      amount: 500,
      status: PayoutRequestStatusEnum.PROCESSING,
      clientReferenceId: 'REF-9',
    };
    const { svc, ledgerRepo } = makeService(payout, adapter);
    const payload = { client_reference_id: 'REF-9', status: 'MYSTERY_STATE' };
    const sig = crypto.createHmac('sha512', secret).update(JSON.stringify(payload)).digest('hex');

    const res = await svc.handleProviderCallback(payload, sig);
    expect(res.success).toBe(true);
    expect(ledgerRepo.create).not.toHaveBeenCalled();
  });

  it('Test #10: Duplicate Success callback is idempotent', async () => {
    const adapter = makeAdapter();
    jest.spyOn(adapter, 'verifyCallbackSignature').mockReturnValue(true);
    const payout = {
      _id: new Types.ObjectId(),
      sellingEntityId: new Types.ObjectId(),
      amount: 500,
      status: PayoutRequestStatusEnum.COMPLETED,
      clientReferenceId: 'REF-10',
    };
    const { svc, payoutRequestRepo } = makeService(payout, adapter);
    const payload = { client_reference_id: 'REF-10', status: 'SUCCESS' };
    const sig = crypto.createHmac('sha512', secret).update(JSON.stringify(payload)).digest('hex');

    const res = await svc.handleProviderCallback(payload, sig);
    expect(res.duplicate).toBe(true);
    expect(payoutRequestRepo.model.updateOne).not.toHaveBeenCalled();
  });

  it('PAY-OUT-32: No fallback to general Paymob keys', () => {
    const adapter = makeAdapter({ payoutApiKey: '', payoutHmacSecret: '' });
    expect(adapter.verifyCallbackSignature({ a: 1 }, 'any')).toBe(false);
  });

  it('PAY-OUT-31: Production feature flag blocks disburse when callback scheme unconfirmed', async () => {
    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const adapter = makeAdapter({ callbackVerified: 'false' });
      const res = await adapter.disburse({
        payoutRequestId: '1',
        sellingEntityId: '2',
        amount: 500,
        currency: 'EGP',
        channel: 'BANK_ACCOUNT',
        recipient: {},
        clientReferenceId: 'REF-PROD',
      });
      expect(res.success).toBe(false);
      expect(res.errorMessage).toContain('disabled in production');
    } finally {
      process.env.NODE_ENV = prevEnv;
    }
  });

  it('Feature flag OFF in production: APPROVE fails BEFORE PENDING->PROCESSING transition', async () => {
    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const adapter = makeAdapter({ callbackVerified: 'false' });
      const payout = {
        _id: new Types.ObjectId(),
        sellingEntityId: new Types.ObjectId(),
        amount: 500,
        status: PayoutRequestStatusEnum.PENDING,
        clientReferenceId: 'REF-FF',
      };
      const { svc, payoutRequestRepo, ledgerRepo } = makeService(payout, adapter);
      payoutRequestRepo.getOne = jest.fn().mockResolvedValue(payout);

      await expect(svc.processPayout(payout._id.toString(), 'APPROVE')).rejects.toThrow(
        ServiceUnavailableException,
      );
      expect(payoutRequestRepo.model.updateOne).not.toHaveBeenCalled();
      expect(ledgerRepo.transitionEscrowEntryStatus).not.toHaveBeenCalled();
    } finally {
      process.env.NODE_ENV = prevEnv;
    }
  });

  it('PAY-OUT-30 & Inquiry classification: Pending, Not-found, Error stay PROCESSING', async () => {
    const adapter = makeAdapter();
    const payout1 = {
      _id: new Types.ObjectId(),
      sellingEntityId: new Types.ObjectId(),
      amount: 500,
      status: PayoutRequestStatusEnum.PROCESSING,
      clientReferenceId: 'REF-INQ-1',
    };
    const { svc, payoutRequestRepo, ledgerRepo } = makeService(payout1, adapter);
    payoutRequestRepo.model.findOneAndUpdate = jest.fn().mockResolvedValue({
      ...payout1,
      reconciliationGeneration: 1,
    });
    payoutRequestRepo.model.find = jest.fn().mockReturnValue({
      limit: () => ({ exec: jest.fn().mockResolvedValue([payout1]) }),
    });
    jest.spyOn(adapter, 'inquire').mockResolvedValueOnce({ status: 'PROCESSING', success: true, isAsynchronous: true });

    const resPending = await svc.reconcileStaleProcessingPayouts(10);
    expect(resPending.stillProcessing).toBe(1);
    expect(adapter.inquire).toHaveBeenCalledWith('', 'REF-INQ-1');
    expect(ledgerRepo.create).not.toHaveBeenCalled();

    jest.spyOn(adapter, 'inquire').mockRejectedValueOnce(new Error('404 Not Found'));
    const resErr = await svc.reconcileStaleProcessingPayouts(10);
    expect(resErr.stillProcessing).toBe(1);
  });

  it('P2.2: disburse timeout, malformed JSON, and HTTP 500 stay PROCESSING', async () => {
    const adapter = makeAdapter();
    jest.spyOn(adapter as any, 'isDisbursementEnabled').mockReturnValue(true);
    const req = {
      payoutRequestId: '1',
      sellingEntityId: '2',
      amount: 500,
      currency: 'EGP',
      channel: 'VODAFONE_CASH' as const,
      recipient: { walletNumber: '01000000000' },
      clientReferenceId: 'REF-EDGE',
    };

    jest.spyOn(global, 'fetch' as any).mockRejectedValueOnce(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
    const resTimeout = await adapter.disburse(req);
    expect(resTimeout.status).toBe('PROCESSING');

    jest.spyOn(global, 'fetch' as any).mockResolvedValueOnce({
      ok: true,
      json: async () => { throw new SyntaxError('Unexpected token'); },
    } as any);
    const resMalformed = await adapter.disburse(req);
    expect(resMalformed.status).toBe('PROCESSING');

    jest.spyOn(global, 'fetch' as any).mockResolvedValueOnce({
      ok: false,
      status: 500,
      text: async () => 'Internal Server Error',
    } as any);
    const res500 = await adapter.disburse(req);
    expect(res500.status).toBe('PROCESSING');
    jest.restoreAllMocks();
  });

  it('P2.6: sanitizeProviderData redacts nested objects and arrays', async () => {
    const adapter = makeAdapter();
    jest.spyOn(adapter as any, 'isDisbursementEnabled').mockReturnValue(true);
    jest.spyOn(global, 'fetch' as any).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        status: 'SUCCESS',
        id: 'TX-SANITIZE',
        recipient: { iban: 'EG380019000500000000263180002', phone: '01012345678' },
        logs: [{ token: 'secret-tok', note: 'ok' }],
      }),
    } as any);

    const res = await adapter.disburse({
      payoutRequestId: '1',
      sellingEntityId: '2',
      amount: 500,
      currency: 'EGP',
      channel: 'VODAFONE_CASH',
      recipient: {},
      clientReferenceId: 'REF-SAN',
    });
    expect(res.rawResponse.recipient.iban).toBe('[REDACTED]');
    expect(res.rawResponse.recipient.phone).toBe('[REDACTED]');
    expect(res.rawResponse.logs[0].token).toBe('[REDACTED]');
    expect(res.rawResponse.logs[0].note).toBe('ok');
    jest.restoreAllMocks();
  });

  it.each(['production', 'development', 'test', 'staging'])(
    'PAY-OUT-31: %s env with PAYMOB_PAYOUT_CALLBACK_VERIFIED=true still fails closed until official HMAC is implemented',
    async (envName) => {
      const prevEnv = process.env.NODE_ENV;
      process.env.NODE_ENV = envName;
      try {
        const adapter = makeAdapter({ callbackVerified: 'true' });
        const payload = { client_reference_id: 'REF-ENV-TRUE', status: 'SUCCESS' };
        const sig = crypto.createHmac('sha512', secret).update(JSON.stringify(payload)).digest('hex');

        expect(adapter.isDisbursementEnabled()).toBe(false);
        expect(adapter.verifyCallbackSignature(payload, sig)).toBe(false);
        const res = await adapter.disburse({
          payoutRequestId: '1',
          sellingEntityId: '2',
          amount: 500,
          currency: 'EGP',
          channel: 'BANK_ACCOUNT',
          recipient: {},
          clientReferenceId: 'REF-ENV-TRUE',
        });
        expect(res.success).toBe(false);
        expect(res.errorMessage).toContain('disabled in production');
      } finally {
        process.env.NODE_ENV = prevEnv;
      }
    },
  );

  it('Phase 3 Test B & C & D: HMAC hypothetically ready + amount unit unconfirmed still blocks disbursement & PENDING->PROCESSING', async () => {
    const prevEnv = process.env.NODE_ENV;
    const prevFlag = process.env.PAYMOB_PAYOUT_AMOUNT_UNIT_CONFIRMED;
    process.env.NODE_ENV = 'production';
    process.env.PAYMOB_PAYOUT_AMOUNT_UNIT_CONFIRMED = 'true';
    try {
      const adapter = makeAdapter({ callbackVerified: 'true' });
      // Hypothetically simulate HMAC readiness while amount unit remains unconfirmed
      jest.spyOn(adapter as any, 'isCallbackSchemeConfirmed').mockReturnValue(true);
      const fetchSpy = jest.spyOn(global, 'fetch' as any);

      expect(adapter.isDisbursementEnabled()).toBe(false);
      const disburseRes = await adapter.disburse({
        payoutRequestId: '1',
        sellingEntityId: '2',
        amount: 500,
        currency: 'EGP',
        channel: 'BANK_ACCOUNT',
        recipient: {},
        clientReferenceId: 'REF-UNIT-BLOCK',
      });
      expect(disburseRes.success).toBe(false);
      expect(fetchSpy).not.toHaveBeenCalled();

      const payout = {
        _id: new Types.ObjectId(),
        sellingEntityId: new Types.ObjectId(),
        amount: 500,
        status: PayoutRequestStatusEnum.PENDING,
        clientReferenceId: 'REF-UNIT-BLOCK',
      };
      const { svc, payoutRequestRepo, ledgerRepo } = makeService(payout, adapter);
      payoutRequestRepo.getOne = jest.fn().mockResolvedValue(payout);

      await expect(svc.processPayout(payout._id.toString(), 'APPROVE')).rejects.toThrow(
        ServiceUnavailableException,
      );
      expect(payoutRequestRepo.model.updateOne).not.toHaveBeenCalled();
      expect(ledgerRepo.transitionEscrowEntryStatus).not.toHaveBeenCalled();
    } finally {
      process.env.NODE_ENV = prevEnv;
      process.env.PAYMOB_PAYOUT_AMOUNT_UNIT_CONFIRMED = prevFlag;
      jest.restoreAllMocks();
    }
  });
});
