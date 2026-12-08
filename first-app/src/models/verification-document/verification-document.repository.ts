import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types, ClientSession } from 'mongoose';
import { AbstractRepo } from '../abstract.repository';
import {
  VerificationDocument,
  TVerificationDocument,
  VerificationOwnerTypeEnum,
  VerificationDocumentTypeEnum,
  VerificationDocumentStatusEnum,
} from './verification-document.schema';

export interface PendingQueueFilter {
  ownerType?: VerificationOwnerTypeEnum;
  documentType?: VerificationDocumentTypeEnum;
  status?: VerificationDocumentStatusEnum | string;
  page?: number;
  limit?: number;
}

@Injectable()
export class VerificationDocumentRepo extends AbstractRepo<TVerificationDocument> {
  private readonly logger = new Logger(VerificationDocumentRepo.name);

  constructor(
    @InjectModel(VerificationDocument.name)
    verificationDocumentModel: Model<TVerificationDocument>,
  ) {
    super(verificationDocumentModel);
  }

  /**
   * Finds the currently active (latest) document for a given owner and document type.
   */
  async findActiveByOwnerAndType(
    ownerType: VerificationOwnerTypeEnum,
    ownerId: string | Types.ObjectId,
    documentType: VerificationDocumentTypeEnum,
  ): Promise<TVerificationDocument | null> {
    const ownerObjectId =
      typeof ownerId === 'string' ? new Types.ObjectId(ownerId) : ownerId;

    return this.getOne({
      ownerType,
      ownerId: ownerObjectId,
      documentType,
      isLatest: true,
    } as any);
  }

  /**
   * Finds all active (latest) documents for an owner.
   */
  async findAllActiveByOwner(
    ownerType: VerificationOwnerTypeEnum,
    ownerId: string | Types.ObjectId,
  ): Promise<TVerificationDocument[]> {
    const ownerObjectId =
      typeof ownerId === 'string' ? new Types.ObjectId(ownerId) : ownerId;

    return this.getAll(
      {
        ownerType,
        ownerId: ownerObjectId,
        isLatest: true,
      } as any,
      undefined,
      { sort: { createdAt: -1 } },
    );
  }

  /**
   * Finds full document submission history for an owner.
   */
  async findAllHistoryByOwner(
    ownerType: VerificationOwnerTypeEnum,
    ownerId: string | Types.ObjectId,
  ): Promise<TVerificationDocument[]> {
    const ownerObjectId =
      typeof ownerId === 'string' ? new Types.ObjectId(ownerId) : ownerId;

    return this.getAll(
      {
        ownerType,
        ownerId: ownerObjectId,
      } as any,
      undefined,
      { sort: { documentType: 1, version: -1, createdAt: -1 } },
    );
  }

  /**
   * Atomically demotes previous active versions for an owner and document type.
   */
  async demotePreviousVersions(
    ownerType: VerificationOwnerTypeEnum,
    ownerId: string | Types.ObjectId,
    documentType: VerificationDocumentTypeEnum,
    session?: ClientSession,
  ): Promise<number> {
    const ownerObjectId =
      typeof ownerId === 'string' ? new Types.ObjectId(ownerId) : ownerId;

    const options = session ? { session } : undefined;
    const result = await this.updateMany(
      {
        ownerType,
        ownerId: ownerObjectId,
        documentType,
        isLatest: true,
      } as any,
      {
        $set: { isLatest: false },
      },
      options,
    );

    return result?.modifiedCount || 0;
  }

  /**
   * Retrieves the highest version number recorded for this owner and document type.
   */
  async getLatestVersionNumber(
    ownerType: VerificationOwnerTypeEnum,
    ownerId: string | Types.ObjectId,
    documentType: VerificationDocumentTypeEnum,
    session?: ClientSession | null,
  ): Promise<number> {
    const ownerObjectId =
      typeof ownerId === 'string' ? new Types.ObjectId(ownerId) : ownerId;

    const query = this.model
      .findOne({
        ownerType,
        ownerId: ownerObjectId,
        documentType,
      })
      .sort({ version: -1 });

    if (session) {
      query.session(session);
    }

    const latestDoc = await query.exec();

    return latestDoc ? latestDoc.version : 0;
  }

  /**
   * Retrieves paginated pending review queue for compliance staff.
   */
  async findPendingReviewQueue(filter: PendingQueueFilter = {}): Promise<{
    items: TVerificationDocument[];
    total: number;
    page: number;
    limit: number;
  }> {
    const page = Math.max(1, Number(filter.page) || 1);
    const limit = Math.max(1, Math.min(100, Number(filter.limit) || 20));
    const skip = (page - 1) * limit;

    const query: any = {
      isLatest: true,
    };

    if (filter.status && filter.status !== 'ALL') {
      query.status = filter.status;
    } else if (!filter.status) {
      query.status = VerificationDocumentStatusEnum.PENDING_REVIEW;
    }

    if (filter.ownerType) {
      query.ownerType = filter.ownerType;
    }
    if (filter.documentType) {
      query.documentType = filter.documentType;
    }

    const [items, total] = await Promise.all([
      this.model
        .find(query)
        .sort({ createdAt: 1 }) // First in, first out for compliance review
        .skip(skip)
        .limit(limit)
        .populate('ownerId')
        .populate('reviewedBy', 'userName email')
        .exec(),
      this.model.countDocuments(query).exec(),
    ]);

    return {
      items,
      total,
      page,
      limit,
    };
  }
}
