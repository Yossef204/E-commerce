import {
  Injectable,
  ConflictException,
  Logger,
} from '@nestjs/common';
import * as crypto from 'crypto';
import { Types } from 'mongoose';
import {
  IdempotencyRecordRepo,
} from '../../models/idempotency/idempotency-record.repository';
import {
  IdempotencyStatusEnum,
  TIdempotencyRecord,
} from '../../models/idempotency/idempotency-record.schema';

export interface CanonicalCheckoutInput {
  customerId: string;
  operationType?: string;
  items: Array<{ sku: string; quantity: number; productId?: string }>;
  shippingAddress: string;
  couponCode?: string | null;
  paymentMethod?: string | null;
  currency?: string | null;
}

export interface ClaimResolution {
  action: 'EXECUTE' | 'REPLAY' | 'IN_PROGRESS' | 'UNKNOWN_COMMIT';
  record: TIdempotencyRecord;
  fencingToken?: number;
  leaseOwnerToken?: string;
}

@Injectable()
export class CheckoutIdempotencyService {
  private readonly logger = new Logger(CheckoutIdempotencyService.name);
  private readonly FINGERPRINT_VERSION = 'v1';

  constructor(private readonly idempotencyRepo: IdempotencyRecordRepo) {}

  /**
   * Computes a deterministic, versioned SHA-256 fingerprint of the canonical
   * checkout intent. Excludes client-supplied prices, taxes, shipping fees, and discounts.
   */
  computeCanonicalFingerprint(input: CanonicalCheckoutInput): string {
    const mergedMap = new Map<string, number>();
    for (const item of input.items || []) {
      const sku = (item.sku || '').trim();
      if (!sku) continue;
      mergedMap.set(sku, (mergedMap.get(sku) || 0) + Number(item.quantity || 0));
    }

    const sortedItems = Array.from(mergedMap.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([sku, quantity]) => ({ sku, quantity }));

    const canonicalPayload = {
      v: this.FINGERPRINT_VERSION,
      customerId: String(input.customerId || '').trim(),
      operationType: (input.operationType || 'CHECKOUT').trim().toUpperCase(),
      items: sortedItems,
      shippingAddress: (input.shippingAddress || '').trim().normalize('NFC'),
      couponCode: input.couponCode ? String(input.couponCode).trim().toUpperCase() : null,
      paymentMethod: input.paymentMethod ? String(input.paymentMethod).trim().toUpperCase() : null,
      currency: input.currency ? String(input.currency).trim().toUpperCase() : 'EGP',
    };

    const hash = crypto
      .createHash('sha256')
      .update(JSON.stringify(canonicalPayload))
      .digest('hex');

    return `${this.FINGERPRINT_VERSION}:${hash}`;
  }

  /**
   * Stage A: Acquire durable idempotency claim or resolve existing claim state.
   */
  async acquireOrResolveClaim(
    customerId: Types.ObjectId,
    idempotencyKey: string,
    requestFingerprint: string,
    operationType = 'CHECKOUT',
    leaseTtlMs = 15000,
  ): Promise<ClaimResolution> {
    const leaseOwnerToken = crypto.randomUUID();

    const initial = await this.idempotencyRepo.acquireInitialClaim({
      customerId,
      operationType,
      idempotencyKey,
      requestFingerprint,
      leaseOwnerToken,
      leaseTtlMs,
    });

    if (initial.acquired) {
      return {
        action: 'EXECUTE',
        record: initial.record,
        fencingToken: initial.record.fencingToken,
        leaseOwnerToken,
      };
    }

    const existing = initial.record;

    // 1. Fingerprint mismatch check (never silently reuse a key for a different payload)
    if (existing.requestFingerprint !== requestFingerprint) {
      throw new ConflictException({
        errorCode: 'IDEMPOTENCY_PAYLOAD_MISMATCH',
        message:
          'Idempotency key has already been used with a different request payload.',
      });
    }

    // 2. Completed or Committed -> Replay
    if (
      existing.status === IdempotencyStatusEnum.COMPLETED ||
      existing.status === IdempotencyStatusEnum.COMMITTED
    ) {
      return {
        action: 'REPLAY',
        record: existing,
      };
    }

    // 3. Unknown commit -> needs authoritative MainOrder majority read
    if (existing.status === IdempotencyStatusEnum.UNKNOWN_COMMIT) {
      return {
        action: 'UNKNOWN_COMMIT',
        record: existing,
      };
    }

    // 4. Active lease check
    const now = new Date();
    if (
      existing.status === IdempotencyStatusEnum.CLAIMED &&
      existing.leaseExpiresAt &&
      new Date(existing.leaseExpiresAt).getTime() > now.getTime()
    ) {
      return {
        action: 'IN_PROGRESS',
        record: existing,
      };
    }

    // 5. Expired lease or FAILED_RETRYABLE -> Attempt atomic CAS takeover
    const takenOver = await this.idempotencyRepo.takeoverExpiredLease(
      existing._id,
      existing.fencingToken,
      leaseOwnerToken,
      leaseTtlMs,
    );

    if (takenOver) {
      return {
        action: 'EXECUTE',
        record: takenOver,
        fencingToken: takenOver.fencingToken,
        leaseOwnerToken,
      };
    }

    // Another worker won the takeover race
    return {
      action: 'IN_PROGRESS',
      record: existing,
    };
  }
}
