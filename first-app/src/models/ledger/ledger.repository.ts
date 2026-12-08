import { ConflictException, Injectable, MethodNotAllowedException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';
import { AbstractRepo } from '../abstract.repository';
import {
  LedgerEntry,
  LedgerEntryStatusEnum,
  LedgerMovementTypeEnum,
  TLedgerEntry,
} from './ledger-entry.schema';
import { LedgerEntryTypeEnum } from '../../common/enums/ledger-entry-type.enum';
import { conditionalTransition, TransitionResult } from '../../common/utils/conditional-transition.util';

@Injectable()
export class LedgerRepo extends AbstractRepo<TLedgerEntry> {
  constructor(
    @InjectModel(LedgerEntry.name) ledgerModel: Model<TLedgerEntry>,
  ) {
    super(ledgerModel);
  }

  public get model(): Model<TLedgerEntry> {
    return this._model;
  }

  public async updateOne(): Promise<never> {
    throw new MethodNotAllowedException(
      'Ledger entries are immutable append-only records and cannot be updated.',
    );
  }

  public async updateMany(): Promise<never> {
    throw new MethodNotAllowedException(
      'Ledger entries are immutable append-only records and cannot be updated.',
    );
  }

  public async deleteOne(): Promise<never> {
    throw new MethodNotAllowedException(
      'Ledger entries are immutable append-only records and cannot be deleted.',
    );
  }

  /**
   * Controlled status-only transition for HELD_ESCROW ledger entries (e.g. payout settlement/cancellation).
   * Both single-string and string-array reference paths enforce `.limit(2)` ambiguity detection,
   * optional `sellingEntityId` tenant scoping, and exact-`_id` conditional updates.
   */
  public async transitionEscrowEntryStatus(
    reference: string | string[],
    entryType: LedgerMovementTypeEnum,
    fromStatus: LedgerEntryStatusEnum,
    toStatus: LedgerEntryStatusEnum,
    extraSet: Record<string, unknown> = {},
    session?: ClientSession,
    sellingEntityId?: Types.ObjectId | string,
  ): Promise<TransitionResult> {
    const rawRefs = Array.isArray(reference) ? reference : [reference];
    const refs = Array.from(
      new Set(
        rawRefs
          .filter((r): r is string => typeof r === 'string')
          .map((r) => r.trim())
          .filter(Boolean),
      ),
    );
    if (refs.length === 0) {
      return { matchedCount: 0, modifiedCount: 0, transitioned: false };
    }

    const scopedEntityId =
      sellingEntityId &&
      typeof sellingEntityId === 'string' &&
      Types.ObjectId.isValid(sellingEntityId)
        ? new Types.ObjectId(sellingEntityId)
        : sellingEntityId;

    const findQuery: Record<string, unknown> = {
      reference: refs.length === 1 ? refs[0] : { $in: refs },
      entryType,
      status: fromStatus,
    };
    if (scopedEntityId) {
      findQuery.sellingEntityId = scopedEntityId;
    }

    const findOptions = session ? { session } : undefined;
    const matches = await this._model
      .find(findQuery, { _id: 1 }, findOptions)
      .limit(2)
      .exec();

    if (matches.length === 0) {
      return { matchedCount: 0, modifiedCount: 0, transitioned: false };
    }
    if (matches.length > 1) {
      throw new ConflictException(
        'Multiple HELD_ESCROW ledger reservations matched payout references; aborting ambiguous transition',
      );
    }

    const updateFilter: Record<string, unknown> = {
      _id: matches[0]._id,
      entryType,
      status: fromStatus,
    };
    if (scopedEntityId) {
      updateFilter.sellingEntityId = scopedEntityId;
    }

    return conditionalTransition(
      this._model,
      updateFilter,
      { $set: { status: toStatus, ...extraSet } },
      session,
    );
  }
}
