import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';
import { AbstractRepo } from '../abstract.repository';
import {
  IdempotencyRecord,
  IdempotencyStatusEnum,
  TIdempotencyRecord,
} from './idempotency-record.schema';

export interface AcquireClaimParams {
  customerId: Types.ObjectId;
  operationType: string;
  idempotencyKey: string;
  requestFingerprint: string;
  leaseOwnerToken: string;
  leaseTtlMs?: number;
}

export interface AcquireClaimResult {
  acquired: boolean;
  isNew: boolean;
  record: TIdempotencyRecord;
}

@Injectable()
export class IdempotencyRecordRepo extends AbstractRepo<TIdempotencyRecord> {
  private readonly repoLogger = new Logger(IdempotencyRecordRepo.name);

  constructor(
    @InjectModel(IdempotencyRecord.name)
    recordModel: Model<TIdempotencyRecord>,
  ) {
    super(recordModel);
  }

  /**
   * Stage A: Atomic initial claim acquisition outside any business transaction.
   * Uses create() + E11000 catch + authoritative reread so $setOnInsert is never
   * confused with lease takeover.
   */
  async acquireInitialClaim(
    params: AcquireClaimParams,
  ): Promise<AcquireClaimResult> {
    const leaseTtlMs = params.leaseTtlMs ?? 15000;
    const now = new Date();
    const leaseExpiresAt = new Date(now.getTime() + leaseTtlMs);

    try {
      const created = await this.model.create({
        customerId: params.customerId,
        operationType: params.operationType,
        idempotencyKey: params.idempotencyKey,
        requestFingerprint: params.requestFingerprint,
        status: IdempotencyStatusEnum.CLAIMED,
        fencingToken: 1,
        leaseOwnerToken: params.leaseOwnerToken,
        leaseExpiresAt,
        expireAt: null, // Unresolved claims must NEVER be deleted by TTL
      });

      return {
        acquired: true,
        isNew: true,
        record: created,
      };
    } catch (err: any) {
      const isDuplicateKey =
        err?.code === 11000 ||
        (err?.name === 'MongoServerError' && err?.message?.includes('E11000'));

      if (isDuplicateKey) {
        const existing = await this.model.findOne({
          customerId: params.customerId,
          operationType: params.operationType,
          idempotencyKey: params.idempotencyKey,
        });

        if (existing) {
          return {
            acquired: false,
            isNew: false,
            record: existing,
          };
        }
      }

      throw err;
    }
  }

  /**
   * Conditional atomic CAS lease takeover for expired or retryable claims.
   * Validates expected fencingToken, eligible status, and leaseExpiresAt <= now.
   * Atomically increments fencingToken and assigns new leaseOwnerToken.
   */
  async takeoverExpiredLease(
    recordId: Types.ObjectId,
    expectedFencingToken: number,
    newLeaseOwnerToken: string,
    leaseTtlMs = 15000,
  ): Promise<TIdempotencyRecord | null> {
    const now = new Date();
    const newLeaseExpiresAt = new Date(now.getTime() + leaseTtlMs);

    const updated = await this.model.findOneAndUpdate(
      {
        _id: recordId,
        fencingToken: expectedFencingToken,
        status: {
          $in: [
            IdempotencyStatusEnum.CLAIMED,
            IdempotencyStatusEnum.FAILED_RETRYABLE,
          ],
        },
        $or: [
          { leaseExpiresAt: { $lte: now } },
          { status: IdempotencyStatusEnum.FAILED_RETRYABLE },
        ],
      },
      {
        $set: {
          status: IdempotencyStatusEnum.CLAIMED,
          leaseOwnerToken: newLeaseOwnerToken,
          leaseExpiresAt: newLeaseExpiresAt,
          expireAt: null,
        },
        $inc: {
          fencingToken: 1,
        },
      },
      { new: true },
    );

    if (updated) {
      this.repoLogger.warn(
        `[LEASE TAKEOVER] Claim ${recordId} acquired by new owner. fencingToken=${updated.fencingToken}`,
      );
    }

    return updated;
  }

  /**
   * Stage B: Transactional fencing write (WiredTiger OCC gate).
   * Must be executed inside the business MongoDB transaction session.
   * If a newer worker took over the lease, this either triggers WriteConflict (112)
   * or returns false (matchedCount === 0), forcing immediate transaction abort.
   */
  async touchFencedClaimInTransaction(
    recordId: Types.ObjectId,
    fencingToken: number,
    leaseOwnerToken: string,
    mainOrderId: Types.ObjectId,
    session?: ClientSession,
  ): Promise<boolean> {
    const res = await this.model.updateOne(
      {
        _id: recordId,
        fencingToken,
        leaseOwnerToken,
        status: IdempotencyStatusEnum.CLAIMED,
      },
      {
        $set: {
          status: IdempotencyStatusEnum.COMMITTED,
          mainOrderId,
          updatedAt: new Date(),
        },
      },
      { session },
    );

    return res.matchedCount > 0;
  }

  /**
   * Stage C: Durable completion outside the business transaction.
   * Conditionally updates only if fencingToken and leaseOwnerToken still match.
   */
  async markCompleted(
    recordId: Types.ObjectId,
    fencingToken: number,
    leaseOwnerToken: string,
    mainOrderId: Types.ObjectId,
    statusCode: number,
    responsePayload: Record<string, any>,
    retentionMs = 24 * 60 * 60 * 1000,
  ): Promise<boolean> {
    const now = new Date();
    const expireAt = new Date(now.getTime() + retentionMs);

    const res = await this.model.updateOne(
      {
        _id: recordId,
        fencingToken,
        leaseOwnerToken,
        status: {
          $in: [IdempotencyStatusEnum.CLAIMED, IdempotencyStatusEnum.COMMITTED],
        },
      },
      {
        $set: {
          status: IdempotencyStatusEnum.COMPLETED,
          mainOrderId,
          statusCode,
          responsePayload,
          completedAt: now,
          expireAt,
        },
      },
    );

    return res.modifiedCount > 0;
  }

  /**
   * Mark claim as FAILED_RETRYABLE when business transaction aborts cleanly.
   */
  async markFailedRetryable(
    recordId: Types.ObjectId,
    fencingToken: number,
    leaseOwnerToken: string,
    retentionMs = 24 * 60 * 60 * 1000,
  ): Promise<boolean> {
    const now = new Date();
    const res = await this.model.updateOne(
      {
        _id: recordId,
        fencingToken,
        leaseOwnerToken,
        status: IdempotencyStatusEnum.CLAIMED,
      },
      {
        $set: {
          status: IdempotencyStatusEnum.FAILED_RETRYABLE,
          expireAt: new Date(now.getTime() + retentionMs),
        },
      },
    );

    return res.modifiedCount > 0;
  }

  /**
   * Mark claim as UNKNOWN_COMMIT when commit acknowledgement is lost.
   * Sets expireAt = null so TTL never purges unresolved state.
   */
  async markUnknownCommit(
    recordId: Types.ObjectId,
    fencingToken: number,
    leaseOwnerToken: string,
  ): Promise<boolean> {
    const res = await this.model.updateOne(
      {
        _id: recordId,
        fencingToken,
        leaseOwnerToken,
      },
      {
        $set: {
          status: IdempotencyStatusEnum.UNKNOWN_COMMIT,
          expireAt: null,
        },
      },
    );

    return res.modifiedCount > 0;
  }
}
