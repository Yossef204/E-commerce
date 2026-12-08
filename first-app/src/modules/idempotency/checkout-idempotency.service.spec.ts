import { ConflictException } from '@nestjs/common';
import { Types } from 'mongoose';
import { CheckoutIdempotencyService } from './checkout-idempotency.service';
import { IdempotencyStatusEnum } from '../../models/idempotency/idempotency-record.schema';

describe('CheckoutIdempotencyService', () => {
  let service: CheckoutIdempotencyService;
  let mockRepo: any;

  beforeEach(() => {
    mockRepo = {
      acquireInitialClaim: jest.fn(),
      takeoverExpiredLease: jest.fn(),
    };
    service = new CheckoutIdempotencyService(mockRepo);
  });

  describe('computeCanonicalFingerprint', () => {
    it('produces identical versioned SHA-256 regardless of item order or duplicate SKUs', () => {
      const fp1 = service.computeCanonicalFingerprint({
        customerId: 'user-1',
        items: [
          { sku: 'SKU-B', quantity: 1 },
          { sku: 'SKU-A', quantity: 2 },
          { sku: 'SKU-A', quantity: 1 },
        ],
        shippingAddress: '123 Nile St, Cairo',
        couponCode: 'save10',
      });

      const fp2 = service.computeCanonicalFingerprint({
        customerId: 'user-1',
        items: [
          { sku: 'SKU-A', quantity: 3 },
          { sku: 'SKU-B', quantity: 1 },
        ],
        shippingAddress: '123 Nile St, Cairo',
        couponCode: 'SAVE10',
      });

      expect(fp1).toMatch(/^v1:[a-f0-9]{64}$/);
      expect(fp1).toBe(fp2);
    });

    it('produces different fingerprints for different customers, addresses, or quantities', () => {
      const base = {
        customerId: 'user-1',
        items: [{ sku: 'SKU-A', quantity: 2 }],
        shippingAddress: '123 Nile St',
      };
      const fpBase = service.computeCanonicalFingerprint(base);
      const fpDiffCustomer = service.computeCanonicalFingerprint({
        ...base,
        customerId: 'user-2',
      });
      const fpDiffQty = service.computeCanonicalFingerprint({
        ...base,
        items: [{ sku: 'SKU-A', quantity: 3 }],
      });

      expect(fpBase).not.toBe(fpDiffCustomer);
      expect(fpBase).not.toBe(fpDiffQty);
    });
  });

  describe('acquireOrResolveClaim', () => {
    const customerId = new Types.ObjectId();

    it('returns EXECUTE when initial claim is acquired', async () => {
      const recordId = new Types.ObjectId();
      mockRepo.acquireInitialClaim.mockResolvedValue({
        acquired: true,
        isNew: true,
        record: {
          _id: recordId,
          fencingToken: 1,
          status: IdempotencyStatusEnum.CLAIMED,
        },
      });

      const res = await service.acquireOrResolveClaim(
        customerId,
        'key-1',
        'v1:abc',
      );
      expect(res.action).toBe('EXECUTE');
      expect(res.fencingToken).toBe(1);
      expect(res.leaseOwnerToken).toBeDefined();
    });

    it('throws ConflictException on payload mismatch', async () => {
      mockRepo.acquireInitialClaim.mockResolvedValue({
        acquired: false,
        isNew: false,
        record: {
          _id: new Types.ObjectId(),
          requestFingerprint: 'v1:original',
          status: IdempotencyStatusEnum.COMPLETED,
        },
      });

      await expect(
        service.acquireOrResolveClaim(customerId, 'key-1', 'v1:different'),
      ).rejects.toThrow(ConflictException);
    });

    it('returns REPLAY when existing claim is COMPLETED', async () => {
      mockRepo.acquireInitialClaim.mockResolvedValue({
        acquired: false,
        isNew: false,
        record: {
          _id: new Types.ObjectId(),
          requestFingerprint: 'v1:abc',
          status: IdempotencyStatusEnum.COMPLETED,
          responsePayload: { success: true },
        },
      });

      const res = await service.acquireOrResolveClaim(
        customerId,
        'key-1',
        'v1:abc',
      );
      expect(res.action).toBe('REPLAY');
    });

    it('returns IN_PROGRESS when existing lease is active', async () => {
      mockRepo.acquireInitialClaim.mockResolvedValue({
        acquired: false,
        isNew: false,
        record: {
          _id: new Types.ObjectId(),
          requestFingerprint: 'v1:abc',
          status: IdempotencyStatusEnum.CLAIMED,
          leaseExpiresAt: new Date(Date.now() + 10000),
        },
      });

      const res = await service.acquireOrResolveClaim(
        customerId,
        'key-1',
        'v1:abc',
      );
      expect(res.action).toBe('IN_PROGRESS');
    });

    it('performs atomic CAS takeover when lease is expired', async () => {
      const recordId = new Types.ObjectId();
      mockRepo.acquireInitialClaim.mockResolvedValue({
        acquired: false,
        isNew: false,
        record: {
          _id: recordId,
          requestFingerprint: 'v1:abc',
          status: IdempotencyStatusEnum.CLAIMED,
          fencingToken: 1,
          leaseExpiresAt: new Date(Date.now() - 5000),
        },
      });
      mockRepo.takeoverExpiredLease.mockResolvedValue({
        _id: recordId,
        fencingToken: 2,
        status: IdempotencyStatusEnum.CLAIMED,
      });

      const res = await service.acquireOrResolveClaim(
        customerId,
        'key-1',
        'v1:abc',
      );
      expect(res.action).toBe('EXECUTE');
      expect(res.fencingToken).toBe(2);
      expect(mockRepo.takeoverExpiredLease).toHaveBeenCalledTimes(1);
    });

    it('returns UNKNOWN_COMMIT when existing claim is in UNKNOWN_COMMIT', async () => {
      mockRepo.acquireInitialClaim.mockResolvedValue({
        acquired: false,
        isNew: false,
        record: {
          _id: new Types.ObjectId(),
          requestFingerprint: 'v1:abc',
          status: IdempotencyStatusEnum.UNKNOWN_COMMIT,
        },
      });

      const res = await service.acquireOrResolveClaim(
        customerId,
        'key-1',
        'v1:abc',
      );
      expect(res.action).toBe('UNKNOWN_COMMIT');
    });
  });
});
