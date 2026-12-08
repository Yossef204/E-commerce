import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
  Inject,
  Optional,
  forwardRef,
} from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, Types, ClientSession } from 'mongoose';
import { ConfigService } from '@nestjs/config';
import {
  VerificationDocumentRepo,
  PendingQueueFilter,
} from '../../models/verification-document/verification-document.repository';
import {
  TVerificationDocument,
  VerificationDocumentStatusEnum,
  VerificationDocumentTypeEnum,
  VerificationOwnerTypeEnum,
} from '../../models/verification-document/verification-document.schema';
import { UserRepo } from '../../models/user/user.repository';
import { SellingEntityRepo } from '../../models/selling-entity/selling-entity.repository';
import { SellingEntityService } from '../selling-entity/selling-entity.service';
import { FileUploadsService } from '../../shared/file-uploads/file-uploads.service';
import { AuditService } from '../audit/audit.service';
import { AuditActionEnum } from '../../common/enums/audit-action.enum';
import { RolesEnum } from '../../common/enums/roles';
import { EntityStatusEnum } from '../../common/enums/entity-status.enum';
import { EntityTypeEnum } from '../../common/enums/entity-type.enum';
import { RequestUploadUrlDto } from './dto/request-upload-url.dto';
import { ConfirmUploadDto } from './dto/confirm-upload.dto';
import { ReviewActionEnum, ReviewDocumentDto } from './dto/review-document.dto';
import { runSafeTransaction } from '../../common/utils/transaction.util';
import { Permission } from '../../common/enums/permissions.enum';

// 5MB strict limit
const MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024;

// Allowed MIME types whitelist and associated file extensions
const ALLOWED_MIME_TYPES: Record<string, string[]> = {
  'image/jpeg': ['jpg', 'jpeg'],
  'image/png': ['png'],
  'image/webp': ['webp'],
  'application/pdf': ['pdf'],
};

// Explicitly blocked/prohibited dangerous types
const FORBIDDEN_MIME_PATTERNS = [
  'svg',
  'html',
  'htm',
  'javascript',
  'xml',
  'php',
  'exe',
  'sh',
];

@Injectable()
export class VerificationDocumentService {
  private readonly logger = new Logger(VerificationDocumentService.name);

  constructor(
    private readonly verificationDocumentRepo: VerificationDocumentRepo,
    private readonly userRepo: UserRepo,
    private readonly sellingEntityRepo: SellingEntityRepo,
    private readonly fileUploadsService: FileUploadsService,
    private readonly auditService: AuditService,
    private readonly configService: ConfigService,
    @InjectConnection() private readonly connection: Connection,
    @Optional()
    @Inject(forwardRef(() => SellingEntityService))
    private readonly sellingEntityService?: SellingEntityService,
  ) {}

  /**
   * Generates a deterministic, server-controlled presigned PUT URL for uploading.
   */
  async requestUploadUrl(
    user: any,
    dto: RequestUploadUrlDto,
  ): Promise<{
    uploadUrl: string;
    storageKey: string;
    expiresIn: number;
    ownerType: VerificationOwnerTypeEnum;
    ownerId: string;
    documentType: VerificationDocumentTypeEnum;
  }> {
    // 1. Resolve and validate polymorphic owner context and entity status
    const { ownerType, ownerId } = await this.resolveAndValidateOwner(
      user,
      dto.documentType,
    );

    // 2. Enforce strict file size limits (<= 5MB)
    if (!dto.fileSize || dto.fileSize <= 0 || dto.fileSize > MAX_FILE_SIZE_BYTES) {
      throw new BadRequestException(
        `File size must be greater than 0 and cannot exceed 5MB (${MAX_FILE_SIZE_BYTES} bytes)`,
      );
    }

    // 3. Enforce strict MIME whitelist & reject dangerous formats (e.g. SVG)
    const normalizedMime = (dto.mimeType || '').trim().toLowerCase();
    this.assertMimeTypeAllowed(normalizedMime, dto.fileName);

    // 4. Extract safe canonical extension
    const extension = this.extractExtension(dto.fileName, normalizedMime);

    // 5. Generate deterministic, server-controlled storage key
    // Pattern: verification-docs/{ownerType}/{ownerId}/{documentType}/{timestamp}_{randomUuid}.{ext}
    const storageKey = this.fileUploadsService.generateVerificationDocKey(
      ownerType,
      ownerId.toString(),
      dto.documentType,
      extension,
    );

    // 6. Generate presigned PUT URL (15-minute expiration = 900s)
    const expiresIn = 900;
    const uploadUrl = await this.fileUploadsService.generatePresignedPutUrl({
      key: storageKey,
      contentType: normalizedMime,
      expiresInSeconds: expiresIn,
    });

    this.logger.log(
      `[VERIFICATION] Presigned PUT URL generated for ${ownerType}:${ownerId} (${dto.documentType}) -> Key: ${storageKey}`,
    );

    return {
      uploadUrl,
      storageKey,
      expiresIn,
      ownerType,
      ownerId: ownerId.toString(),
      documentType: dto.documentType,
    };
  }

  /**
   * Confirms upload after client has pushed binary to S3.
   * Validates storage key prefix, verifies S3 object metadata via HeadObject,
   * demotes previous active versions, and creates new document record.
   */
  async confirmUpload(
    user: any,
    dto: ConfirmUploadDto,
  ): Promise<TVerificationDocument> {
    // 1. Resolve owner context from authenticated session and validate status
    const { ownerType, ownerId, entity } = await this.resolveAndValidateOwner(
      user,
      dto.documentType,
    );

    // 2. Storage Key Security: Enforce server prefix and prevent path traversal
    const expectedPrefix = `verification-docs/${ownerType}/${ownerId.toString()}/${dto.documentType}/`;
    if (!dto.storageKey || !dto.storageKey.startsWith(expectedPrefix)) {
      this.logger.warn(
        `[SECURITY] Unauthorized storage key injection attempt: ${dto.storageKey} by User: ${user.id}`,
      );
      throw new ForbiddenException(
        'Invalid storage key: does not match your active verification session',
      );
    }

    if (dto.storageKey.includes('..') || dto.storageKey.includes('//')) {
      throw new ForbiddenException(
        'Storage key contains illegal path traversal characters',
      );
    }

    // 3. S3 Object Existence & Metadata Validation (HeadObject)
    const head = await this.fileUploadsService.headObject(dto.storageKey);
    if (!head || !head.contentLength) {
      throw new BadRequestException(
        'Uploaded file not found in storage. Please complete file upload before confirming.',
      );
    }

    if (head.contentLength > MAX_FILE_SIZE_BYTES) {
      throw new BadRequestException(
        `Uploaded file size (${head.contentLength} bytes) exceeds maximum allowed limit of 5MB`,
      );
    }

    let objectMime = (head.contentType || '').toLowerCase().trim();
    if (
      (!objectMime || objectMime === 'application/octet-stream') &&
      dto.mimeType
    ) {
      objectMime = dto.mimeType.toLowerCase().trim();
    }
    if (!ALLOWED_MIME_TYPES[objectMime]) {
      throw new BadRequestException(
        `Uploaded file Content-Type "${objectMime}" is not in the allowed whitelist (JPEG, PNG, WebP, PDF)`,
      );
    }

    // 4. Sanitize original file name
    const sanitizedFileName = this.sanitizeFileName(dto.originalFileName);

    // 5. Atomic database transaction: Demote older versions, insert new active document, and recover REJECTED entity if all requirements met
    let didTransitionEntityToPending = false;
    const createdDoc = await runSafeTransaction(this.connection, async (session) => {
      // Demote previous versions (isLatest = false)
      await this.verificationDocumentRepo.demotePreviousVersions(
        ownerType,
        ownerId,
        dto.documentType,
        session,
      );

      // Determine next version number
      const previousVersion =
        await this.verificationDocumentRepo.getLatestVersionNumber(
          ownerType,
          ownerId,
          dto.documentType,
          session,
        );
      const version = previousVersion + 1;

      // Create new verification document
      const newDoc = await this.verificationDocumentRepo.create(
        {
          ownerType,
          ownerId,
          documentType: dto.documentType,
          storageKey: dto.storageKey,
          mimeType: objectMime,
          fileSize: head.contentLength || dto.fileSize || 0,
          originalFileName: sanitizedFileName,
          status: VerificationDocumentStatusEnum.PENDING_REVIEW,
          isLatest: true,
          version,
        },
        session ? { session } : undefined,
      );

      // DEFECT-3D1-03: KYC Recovery for REJECTED entity
      if (
        entity &&
        (entity.status === EntityStatusEnum.REJECTED || entity.status === 'REJECTED')
      ) {
        const entityType = entity.type;
        let isResubmissionComplete = false;

        if (entityType === EntityTypeEnum.INDEPENDENT_SELLER) {
          // Independent Seller requires NATIONAL_ID_FRONT & NATIONAL_ID_BACK in PENDING_REVIEW (isLatest: true)
          const userDocs = await this.verificationDocumentRepo.getAll(
            {
              ownerType: VerificationOwnerTypeEnum.USER,
              ownerId: entity.primaryOwnerId,
              isLatest: true,
            } as any,
            undefined,
            session ? { session } : undefined,
          );

          const hasPendingFront = userDocs.some(
            (d: any) =>
              d.documentType === VerificationDocumentTypeEnum.NATIONAL_ID_FRONT &&
              d.status === VerificationDocumentStatusEnum.PENDING_REVIEW,
          );
          const hasPendingBack = userDocs.some(
            (d: any) =>
              d.documentType === VerificationDocumentTypeEnum.NATIONAL_ID_BACK &&
              d.status === VerificationDocumentStatusEnum.PENDING_REVIEW,
          );

          if (hasPendingFront && hasPendingBack) {
            isResubmissionComplete = true;
          }
        } else if (entityType === EntityTypeEnum.COMPANY) {
          // Company requires COMMERCIAL_REGISTER (COMPANY) & NATIONAL_ID_FRONT/BACK (USER) all in PENDING_REVIEW (isLatest: true)
          const companyDocs = await this.verificationDocumentRepo.getAll(
            {
              ownerType: VerificationOwnerTypeEnum.COMPANY,
              ownerId: entity._id,
              isLatest: true,
            } as any,
            undefined,
            session ? { session } : undefined,
          );

          const userDocs = await this.verificationDocumentRepo.getAll(
            {
              ownerType: VerificationOwnerTypeEnum.USER,
              ownerId: entity.primaryOwnerId,
              isLatest: true,
            } as any,
            undefined,
            session ? { session } : undefined,
          );

          const hasPendingCR = companyDocs.some(
            (d: any) =>
              d.documentType === VerificationDocumentTypeEnum.COMMERCIAL_REGISTER &&
              d.status === VerificationDocumentStatusEnum.PENDING_REVIEW,
          );
          const hasPendingFront = userDocs.some(
            (d: any) =>
              d.documentType === VerificationDocumentTypeEnum.NATIONAL_ID_FRONT &&
              d.status === VerificationDocumentStatusEnum.PENDING_REVIEW,
          );
          const hasPendingBack = userDocs.some(
            (d: any) =>
              d.documentType === VerificationDocumentTypeEnum.NATIONAL_ID_BACK &&
              d.status === VerificationDocumentStatusEnum.PENDING_REVIEW,
          );

          if (hasPendingCR && hasPendingFront && hasPendingBack) {
            isResubmissionComplete = true;
          }
        }

        if (isResubmissionComplete) {
          if (this.sellingEntityService) {
            await this.sellingEntityService.handleKycResubmission(
              entity._id.toString(),
              user.id || user._id,
              session,
            );
          } else {
            await this.sellingEntityRepo.updateOne(
              { _id: entity._id, status: EntityStatusEnum.REJECTED },
              {
                $set: {
                  status: EntityStatusEnum.PENDING_APPROVAL,
                  rejectionReason: null,
                },
              },
              session ? { session } : undefined,
            );
          }
          didTransitionEntityToPending = true;
        }
      }

      return newDoc;
    });

    if (didTransitionEntityToPending && entity) {
      await this.auditService.logAction({
        actorId: user.id || user._id,
        action: AuditActionEnum.UPDATE,
        targetEntity: 'SellingEntity',
        targetId: entity._id.toString(),
        newState: {
          status: EntityStatusEnum.PENDING_APPROVAL,
          reason: 'All required compliance verification documents resubmitted by merchant',
        },
      });
      if (this.sellingEntityService) {
        try {
          await this.sellingEntityService.invalidateEntityCache(
            entity._id.toString(),
          );
        } catch {
          // non-blocking
        }
      }
    }

    // 6. Record audit log
    await this.auditService.logAction({
      actorId: user.id || user._id,
      action: AuditActionEnum.CREATE,
      targetEntity: 'VerificationDocument',
      targetId: (createdDoc as any)._id.toString(),
      newState: {
        ownerType,
        ownerId: ownerId.toString(),
        documentType: dto.documentType,
        version: (createdDoc as any).version,
        status: VerificationDocumentStatusEnum.PENDING_REVIEW,
      },
    });

    this.logger.log(
      `[VERIFICATION] Confirmed document ${(createdDoc as any)._id} for ${ownerType}:${ownerId} (v${(createdDoc as any).version})`,
    );

    return createdDoc;
  }

  /**
   * Reviews a submitted document.
   * Enforces self-review protection, updates status, and reconciles entity verification on approval.
   */
  async reviewDocument(
    reviewer: any,
    documentId: string,
    dto: ReviewDocumentDto,
    session?: ClientSession,
  ): Promise<TVerificationDocument> {
    if (!Types.ObjectId.isValid(documentId)) {
      throw new BadRequestException('Invalid document ID format');
    }

    const document = await this.verificationDocumentRepo.getOne({
      _id: new Types.ObjectId(documentId),
    });

    if (!document) {
      throw new NotFoundException('Verification document not found');
    }

    const reviewerIdStr = (reviewer.id || reviewer._id || reviewer.sub || '').toString();
    if (!reviewerIdStr || !Types.ObjectId.isValid(reviewerIdStr)) {
      throw new BadRequestException('Valid administrative reviewer identifier is required');
    }
    const reviewerObjectId = new Types.ObjectId(reviewerIdStr);

    // 1. Immediate Direct User Identity Check
    if (
      document.ownerType === VerificationOwnerTypeEnum.USER &&
      document.ownerId.toString() === reviewerIdStr
    ) {
      throw new ForbiddenException(
        'Self-review forbidden: Reviewers cannot review their own verification documents',
      );
    }

    // 2. Resolve Authoritative Reviewer Affiliation from Database (Fail Closed)
    let authoritativeReviewer: any = null;
    try {
      authoritativeReviewer = await this.userRepo.getOne({ _id: reviewerObjectId });
    } catch {
      throw new UnauthorizedException(
        'Failed to query authoritative administrative reviewer record',
      );
    }

    if (!authoritativeReviewer) {
      throw new UnauthorizedException(
        'Administrative reviewer identity cannot be authoritatively verified',
      );
    }

    // Authoritative sellingEntityId strictly from database record
    // NEVER allow JWT claims to override database affiliation
    // Do NOT fall back to JWT affiliation when the database record exists but has no valid affiliation
    const reviewerEntityIdStr = authoritativeReviewer.sellingEntityId
      ? authoritativeReviewer.sellingEntityId.toString()
      : '';

    // 3. Resolve Target Selling Entity for the Target Document
    let targetSellingEntity: any = null;
    if (document.ownerType === VerificationOwnerTypeEnum.COMPANY) {
      if (
        reviewerEntityIdStr &&
        reviewerEntityIdStr === document.ownerId.toString()
      ) {
        throw new ForbiddenException(
          'Self-review forbidden: Reviewers cannot review documents belonging to their company',
        );
      }
      targetSellingEntity = await this.sellingEntityRepo.getOne({
        _id: document.ownerId,
      });
    } else if (document.ownerType === VerificationOwnerTypeEnum.USER) {
      targetSellingEntity = await this.sellingEntityRepo.getOne({
        primaryOwnerId: document.ownerId,
      });
      if (!targetSellingEntity) {
        const documentOwnerUser = await this.userRepo.getOne({ _id: document.ownerId });
        if (documentOwnerUser?.sellingEntityId) {
          targetSellingEntity = await this.sellingEntityRepo.getOne({
            _id: documentOwnerUser.sellingEntityId,
          });
        }
      }
    }

    // 4. Enforce Strict Entity-Level Self-Review Boundaries
    if (targetSellingEntity) {
      const targetEntityIdStr = targetSellingEntity._id.toString();
      const primaryOwnerIdStr = targetSellingEntity.primaryOwnerId?.toString() || '';

      if (primaryOwnerIdStr && primaryOwnerIdStr === reviewerIdStr) {
        throw new ForbiddenException(
          'Self-review forbidden: Selling entity primary owners cannot review verification documents for their entity or employees',
        );
      }

      if (reviewerEntityIdStr && reviewerEntityIdStr === targetEntityIdStr) {
        throw new ForbiddenException(
          'Self-review forbidden: Reviewers belonging to or employed by this selling entity cannot review its verification documents',
        );
      }
    }

    // 2. Validate mandatory rejection reason
    if (
      dto.action === ReviewActionEnum.REJECT ||
      dto.action === ReviewActionEnum.RESUBMISSION_REQUIRED
    ) {
      if (!dto.rejectionReason || dto.rejectionReason.trim().length < 5) {
        throw new BadRequestException(
          'A detailed rejectionReason (at least 5 characters) is required when rejecting or requesting resubmission',
        );
      }
    }

    // 3. Map action to status
    const effectiveAction =
      dto.action ||
      (dto.status === 'APPROVED' ? ReviewActionEnum.APPROVE : undefined) ||
      (dto.status === 'REJECTED' ? ReviewActionEnum.REJECT : undefined);

    if (!effectiveAction) {
      throw new BadRequestException(
        'Action or valid status (APPROVE/APPROVED or REJECT/REJECTED) is required',
      );
    }

    const statusMap: Record<ReviewActionEnum, VerificationDocumentStatusEnum> = {
      [ReviewActionEnum.APPROVE]: VerificationDocumentStatusEnum.APPROVED,
      [ReviewActionEnum.REJECT]: VerificationDocumentStatusEnum.REJECTED,
      [ReviewActionEnum.RESUBMISSION_REQUIRED]:
        VerificationDocumentStatusEnum.RESUBMISSION_REQUIRED,
    };
    const targetStatus = statusMap[effectiveAction];

    const previousStatus = document.status;

    // 7. Atomic Transaction Execution (LIM-03)
    // If an external ClientSession is provided, join it without starting a new transaction.
    // Otherwise, reviewDocument is the transaction owner via runSafeTransaction.
    const isTransactionOwner = !session;

    const executeReviewWork = async (activeSession?: ClientSession) => {
      // 7.1 Update document record via Repository within activeSession
      const updatedDoc = await this.verificationDocumentRepo.updateOne(
        { _id: document._id },
        {
          $set: {
            status: targetStatus,
            rejectionReason:
              targetStatus === VerificationDocumentStatusEnum.APPROVED
                ? null
                : dto.rejectionReason?.trim() || null,
            reviewedBy: new Types.ObjectId(reviewerIdStr),
            reviewedAt: new Date(),
          },
        },
        ...(activeSession ? [{ session: activeSession }] : []),
      );

      // 7.2 Reconcile Entity Verification within the SAME activeSession
      let approvedEntityId: string | null = null;
      let affectedUserIds: string[] = [];
      if (targetStatus === VerificationDocumentStatusEnum.APPROVED) {
        const reconciliation = await this.reconcileEntityVerification(
          document,
          reviewerIdStr,
          activeSession,
        );
        if (reconciliation) {
          approvedEntityId = reconciliation.approvedEntityId;
          affectedUserIds = reconciliation.affectedUserIds || [];
        }
      }

      return { updatedDoc, approvedEntityId, affectedUserIds };
    };

    let txResult: {
      updatedDoc: any;
      approvedEntityId: string | null;
      affectedUserIds: string[];
    };
    if (!isTransactionOwner) {
      txResult = await executeReviewWork(session);
    } else {
      txResult = await runSafeTransaction(
        this.connection,
        executeReviewWork,
        this.logger,
      );
    }

    // 8. Post-Commit Side Effects (Executed ONLY after successful MongoDB transaction commit)
    if (isTransactionOwner && txResult.approvedEntityId && this.sellingEntityService) {
      // 8.1 Invalidate entity status cache (DEL only)
      try {
        await this.sellingEntityService.invalidateEntityCache(txResult.approvedEntityId);
      } catch (cacheErr: any) {
        this.logger.warn(
          `[POST-COMMIT] Failed to invalidate cache for entity ${txResult.approvedEntityId}: ${cacheErr?.message}`,
        );
      }

      // 8.2 Proactive Token Version Synchronization (SET auth:token_version:${userId})
      if (txResult.affectedUserIds && txResult.affectedUserIds.length > 0) {
        for (const userId of txResult.affectedUserIds) {
          try {
            await this.sellingEntityService.syncUserTokenVersionPostCommit(userId);
          } catch (syncErr: any) {
            this.logger.warn(
              `[POST-COMMIT] Failed to sync token version for user ${userId}: ${syncErr?.message}`,
            );
          }
        }
      }
    }

    // 9. Record audit log post-commit (non-blocking)
    try {
      await this.auditService.logAction({
        actorId: reviewerIdStr,
        action:
          effectiveAction === ReviewActionEnum.APPROVE
            ? AuditActionEnum.APPROVE
            : AuditActionEnum.REJECT,
        targetEntity: 'VerificationDocument',
        targetId: document._id.toString(),
        previousState: { status: previousStatus },
        newState: {
          status: targetStatus,
          rejectionReason: txResult.updatedDoc?.rejectionReason,
          reviewedBy: reviewerIdStr,
        },
      });
    } catch (auditErr: any) {
      this.logger.warn(`[POST-COMMIT] Failed to record audit log: ${auditErr?.message}`);
    }

    this.logger.log(
      `[VERIFICATION] Document ${document._id} reviewed by ${reviewerIdStr}: ${targetStatus}`,
    );

    return txResult.updatedDoc!;
  }

  /**
   * Retrieves safe verification status for the authenticated user/company.
   * Never leaks raw S3 keys or permanent URLs.
   */
  async getMyStatus(user: any): Promise<{
    userVerification: {
      isVerified: boolean;
      documents: Array<{
        documentType: VerificationDocumentTypeEnum;
        status: VerificationDocumentStatusEnum;
        version: number;
        reviewedAt: Date | null | undefined;
        rejectionReason: string | null | undefined;
        isLatest: boolean;
        documentId: string;
      }>;
    };
    companyVerification?: {
      companyId: string;
      isVerified: boolean;
      status: string;
      documents: Array<{
        documentType: VerificationDocumentTypeEnum;
        status: VerificationDocumentStatusEnum;
        version: number;
        reviewedAt: Date | null | undefined;
        rejectionReason: string | null | undefined;
        isLatest: boolean;
        documentId: string;
      }>;
    };
    entityStatus?: string;
    entityType?: string;
    sellingEntityId?: string;
  }> {
    const userId = user.id || user._id;

    // Fetch user documents
    const userDocs = await this.verificationDocumentRepo.findAllActiveByOwner(
      VerificationOwnerTypeEnum.USER,
      userId,
    );

    // Check user verification
    const dbUser = await this.userRepo.getOne({ _id: new Types.ObjectId(userId) });
    const isUserVerified = Boolean(dbUser?.sellerProfile?.isVerified);

    const userDocsSummary = userDocs.map((d: any) => ({
      documentId: d._id.toString(),
      documentType: d.documentType,
      status: d.status,
      version: d.version,
      reviewedAt: d.reviewedAt,
      rejectionReason: d.rejectionReason,
      isLatest: d.isLatest,
    }));

    const result: any = {
      userVerification: {
        isVerified: isUserVerified,
        documents: userDocsSummary,
      },
    };

    // Resolve selling entity for status and entity type
    let entity: any = null;
    if (user.sellingEntityId && Types.ObjectId.isValid(user.sellingEntityId)) {
      entity = await this.sellingEntityRepo.getOne({
        _id: new Types.ObjectId(user.sellingEntityId),
      });
    }
    if (!entity && userId && Types.ObjectId.isValid(userId)) {
      entity = await this.sellingEntityRepo.getOne({
        primaryOwnerId: new Types.ObjectId(userId),
      });
    }

    if (entity) {
      result.entityStatus = entity.status;
      result.entityType = entity.type;
      result.sellingEntityId = entity._id.toString();

      // Only include company verification if entity is a COMPANY
      if (entity.type === EntityTypeEnum.COMPANY) {
        const companyDocs =
          await this.verificationDocumentRepo.findAllActiveByOwner(
            VerificationOwnerTypeEnum.COMPANY,
            entity._id,
          );

        result.companyVerification = {
          companyId: entity._id.toString(),
          isVerified: Boolean(entity.isVerified),
          status: entity.status || 'UNKNOWN',
          documents: companyDocs.map((d: any) => ({
            documentId: d._id.toString(),
            documentType: d.documentType,
            status: d.status,
            version: d.version,
            reviewedAt: d.reviewedAt,
            rejectionReason: d.rejectionReason,
            isLatest: d.isLatest,
          })),
        };
      }
    } else {
      result.entityStatus = user.entityStatus || 'UNKNOWN';
      result.entityType =
        user.role?.toLowerCase() === RolesEnum.COMPANY_ADMIN.toLowerCase()
          ? EntityTypeEnum.COMPANY
          : EntityTypeEnum.INDEPENDENT_SELLER;
      result.sellingEntityId = user.sellingEntityId
        ? user.sellingEntityId.toString()
        : null;
    }

    return result;
  }

  /**
   * Generates a short-lived (15-minute) presigned GET URL for authorized viewers.
   */
  async getDocumentViewUrl(
    user: any,
    documentId: string,
  ): Promise<{
    viewUrl: string;
    expiresIn: number;
    documentType: VerificationDocumentTypeEnum;
    status: VerificationDocumentStatusEnum;
    version: number;
    mimeType?: string;
  }> {
    if (!Types.ObjectId.isValid(documentId)) {
      throw new BadRequestException('Invalid document ID format');
    }

    const document = await this.verificationDocumentRepo.getOne({
      _id: new Types.ObjectId(documentId),
    });

    if (!document) {
      throw new NotFoundException('Verification document not found');
    }

    // Authorization: Owner or Platform Admin
    this.assertCanViewDocument(user, document);

    // 15-minute short-lived Presigned GET URL
    const expiresIn = 900;
    const viewUrl = await this.fileUploadsService.generatePresignedGetUrl({
      key: document.storageKey,
      expiresInSeconds: expiresIn,
    });

    return {
      viewUrl,
      expiresIn,
      documentType: document.documentType,
      status: document.status,
      version: document.version,
      mimeType: document.mimeType,
    };
  }

  /**
   * Retrieves pending verification review queue for platform staff,
   * populating rich contextual owner and selling entity details.
   */
  async getPendingReviewQueue(query: PendingQueueFilter) {
    const { items, total, page, limit } =
      await this.verificationDocumentRepo.findPendingReviewQueue(query);

    const enrichedItems = await Promise.all(
      items.map(async (doc: any) => {
        const docObj = doc.toObject ? doc.toObject() : { ...doc };
        let user: any = null;
        let entity: any = null;

        if (docObj.ownerType === VerificationOwnerTypeEnum.USER) {
          user = await this.userRepo.getOne({ _id: docObj.ownerId });
          if (user?.sellingEntityId) {
            entity = await this.sellingEntityRepo.getOne({
              _id: user.sellingEntityId,
            });
          }
          if (!entity) {
            entity = await this.sellingEntityRepo.getOne({
              primaryOwnerId: docObj.ownerId,
            });
          }
        } else if (docObj.ownerType === VerificationOwnerTypeEnum.COMPANY) {
          entity = await this.sellingEntityRepo.getOne({ _id: docObj.ownerId });
          if (entity?.primaryOwnerId) {
            user = await this.userRepo.getOne({ _id: entity.primaryOwnerId });
          }
        }

        const tradeName =
          entity?.tradeName ||
          entity?.legalName ||
          user?.userName ||
          'غير محدد';
        const companyLegalName = entity?.legalName || '';
        const sellerFullName = user?.userName || '';
        const email = user?.email || '';
        const phoneNumber =
          user?.phoneNumber || entity?.businessDetails?.phone || '';
        const role =
          user?.role ||
          (docObj.ownerType === VerificationOwnerTypeEnum.COMPANY
            ? 'company_admin'
            : 'seller');
        const entityType =
          entity?.type ||
          (docObj.ownerType === VerificationOwnerTypeEnum.COMPANY
            ? 'COMPANY'
            : 'INDEPENDENT_SELLER');
        const entityStatus = entity?.status || 'PENDING_APPROVAL';
        const commercialRegister =
          entity?.businessDetails?.commercialRegister || '';
        const taxNumber = entity?.businessDetails?.taxNumber || '';
        const sellingEntityId = entity?._id
          ? entity._id.toString()
          : user?.sellingEntityId
            ? user.sellingEntityId.toString()
            : '';

        return {
          ...docObj,
          _id: docObj._id ? docObj._id.toString() : docObj._id,
          fileSize: docObj.fileSize || docObj.fileSizeBytes || 0,
          fileSizeBytes: docObj.fileSize || docObj.fileSizeBytes || 0,
          originalFileName:
            docObj.originalFileName ||
            docObj.storageKey?.split('/').pop() ||
            'document.pdf',
          mimeType: docObj.mimeType || 'application/octet-stream',
          submittedAt: docObj.createdAt || new Date(),
          createdAt: docObj.createdAt || new Date(),
          rejectionReason: docObj.rejectionReason || null,
          ownerDetails: {
            userName: sellerFullName || tradeName,
            name: sellerFullName || tradeName,
            email,
            phone: phoneNumber,
            phoneNumber,
            role,
            sellingEntityId,
            tradeName,
            companyLegalName,
            sellerFullName,
            type: entityType,
            entityType,
            entityStatus,
            commercialRegister,
            taxNumber,
          },
          entityDetails: {
            _id: sellingEntityId,
            tradeName,
            name: tradeName,
            legalName: companyLegalName,
            entityType,
            status: entityStatus,
            commercialRegister,
            taxNumber,
          },
        };
      }),
    );

    return {
      items: enrichedItems,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 1,
    };
  }

  // ===========================================================================
  // PRIVATE HELPER & VALIDATION METHODS
  // ===========================================================================

  /**
   * Validates user role against document type and resolves polymorphic owner details.
   * Enforces SellingEntity status-based access control (only PENDING_APPROVAL and APPROVED allowed),
   * strict tenant isolation/ownership validation, and entity type document compatibility.
   */
  private async resolveAndValidateOwner(
    user: any,
    documentType: VerificationDocumentTypeEnum,
  ): Promise<{
    ownerType: VerificationOwnerTypeEnum;
    ownerId: Types.ObjectId;
    entity?: any;
  }> {
    const role = (user.role || '').toLowerCase().trim();
    const userId = user.id || user._id;

    if (!userId || !Types.ObjectId.isValid(userId)) {
      throw new BadRequestException('Invalid user ID in authentication context');
    }

    const isSellerRole =
      role === RolesEnum.SELLER.toLowerCase() ||
      role === RolesEnum.COMPANY_ADMIN.toLowerCase();
    const isAdminRole =
      role === RolesEnum.ADMIN.toLowerCase() ||
      role === RolesEnum.SUPER_ADMIN.toLowerCase() ||
      role === 'superadmin';

    if (!isSellerRole && !isAdminRole) {
      throw new ForbiddenException(
        'Only registered sellers or company administrators can submit National ID verification documents',
      );
    }

    // Commercial Register specific role & profile validation
    if (documentType === VerificationDocumentTypeEnum.COMMERCIAL_REGISTER) {
      if (role === RolesEnum.SELLER.toLowerCase()) {
        throw new ForbiddenException(
          'Commercial register documents can only be submitted by a Company Admin',
        );
      }
      if (!user.sellingEntityId || !Types.ObjectId.isValid(user.sellingEntityId)) {
        throw new BadRequestException(
          'User does not have an active company selling entity associated with their profile',
        );
      }
    }

    // 1. Resolve SellingEntity for this user
    let entity: any = null;
    if (user.sellingEntityId && Types.ObjectId.isValid(user.sellingEntityId)) {
      entity = await this.sellingEntityRepo.getOne({
        _id: new Types.ObjectId(user.sellingEntityId),
      });
    }

    if (!entity && Types.ObjectId.isValid(userId)) {
      entity = await this.sellingEntityRepo.getOne({
        primaryOwnerId: new Types.ObjectId(userId),
      });
    }

    // 2. Strict status check and ownership validation for sellers
    if (!entity) {
      if (!isAdminRole) {
        throw new ForbiddenException(
          'Document upload is only allowed for selling entities with PENDING_APPROVAL or APPROVED status. No selling entity found for this account.',
        );
      }
    } else {
      // Tenant Isolation & Ownership Check
      const entityOwnerIdStr = (entity.primaryOwnerId || '').toString();
      const userIdStr = userId.toString();

      if (role === RolesEnum.SELLER.toLowerCase()) {
        if (entityOwnerIdStr && entityOwnerIdStr !== userIdStr) {
          throw new ForbiddenException(
            'Cross-tenant upload forbidden: You do not own this selling entity',
          );
        }
      } else if (role === RolesEnum.COMPANY_ADMIN.toLowerCase()) {
        const userEntityIdStr = (user.sellingEntityId || '').toString();
        const entityIdStr = entity._id.toString();
        if (
          entityOwnerIdStr &&
          entityOwnerIdStr !== userIdStr &&
          userEntityIdStr !== entityIdStr
        ) {
          throw new ForbiddenException(
            'Cross-tenant upload forbidden: You are not authorized for this company',
          );
        }
      }

      // Status-Based Access Control: ONLY PENDING_APPROVAL, APPROVED, or REJECTED
      const statusUpper = (entity.status || '').toUpperCase().trim();
      const isAllowedStatus =
        statusUpper === EntityStatusEnum.PENDING_APPROVAL ||
        statusUpper === EntityStatusEnum.APPROVED ||
        statusUpper === EntityStatusEnum.ACTIVE ||
        statusUpper === EntityStatusEnum.REJECTED ||
        statusUpper === 'PENDING_APPROVAL' ||
        statusUpper === 'APPROVED' ||
        statusUpper === 'ACTIVE' ||
        statusUpper === 'REJECTED';

      if (!isAllowedStatus) {
        throw new ForbiddenException(
          `Document upload is only allowed for entities with PENDING_APPROVAL, APPROVED, or REJECTED status. Current status: ${entity.status}`,
        );
      }

      // Entity Type vs Document Type Compatibility
      if (
        (entity.type === EntityTypeEnum.INDEPENDENT_SELLER ||
          role === RolesEnum.SELLER.toLowerCase()) &&
        documentType === VerificationDocumentTypeEnum.COMMERCIAL_REGISTER
      ) {
        throw new BadRequestException(
          'Commercial register is not applicable for independent sellers. Only National ID documents are required.',
        );
      }
    }

    // Individual Seller Documents: NATIONAL_ID_FRONT, NATIONAL_ID_BACK
    if (
      documentType === VerificationDocumentTypeEnum.NATIONAL_ID_FRONT ||
      documentType === VerificationDocumentTypeEnum.NATIONAL_ID_BACK
    ) {
      return {
        ownerType: VerificationOwnerTypeEnum.USER,
        ownerId: new Types.ObjectId(userId),
        entity,
      };
    }

    // Company Documents: COMMERCIAL_REGISTER
    if (documentType === VerificationDocumentTypeEnum.COMMERCIAL_REGISTER) {
      if (role === RolesEnum.SELLER.toLowerCase()) {
        throw new ForbiddenException(
          'Commercial register documents can only be submitted by a Company Admin',
        );
      }

      const entityId = entity?._id || user.sellingEntityId;
      if (!entityId || !Types.ObjectId.isValid(entityId)) {
        throw new BadRequestException(
          'User does not have an active company selling entity associated with their profile',
        );
      }

      return {
        ownerType: VerificationOwnerTypeEnum.COMPANY,
        ownerId: new Types.ObjectId(entityId),
        entity,
      };
    }

    throw new BadRequestException(`Unsupported document type: ${documentType}`);
  }

  /**
   * Asserts that the MIME type is in the allowed whitelist and does not contain dangerous formats.
   */
  private assertMimeTypeAllowed(mimeType: string, fileName: string) {
    // 1. Whitelist check
    if (!ALLOWED_MIME_TYPES[mimeType]) {
      throw new BadRequestException(
        `Unsupported MIME type: "${mimeType}". Allowed formats: JPEG, PNG, PDF.`,
      );
    }

    // 2. Prohibited patterns check (especially SVG which can carry XSS payloads)
    const lowerFileName = (fileName || '').toLowerCase();
    for (const pattern of FORBIDDEN_MIME_PATTERNS) {
      if (mimeType.includes(pattern) || lowerFileName.endsWith(`.${pattern}`)) {
        throw new BadRequestException(
          `Forbidden file format "${pattern}" detected. Vector graphics and script files are strictly prohibited.`,
        );
      }
    }
  }

  /**
   * Extracts and validates file extension against MIME type.
   */
  private extractExtension(fileName: string, mimeType: string): string {
    const parts = (fileName || '').split('.');
    if (parts.length < 2) {
      throw new BadRequestException('File name must include a valid extension');
    }
    const ext = parts.pop()!.toLowerCase().trim();
    const validExtensions = ALLOWED_MIME_TYPES[mimeType] || [];
    if (!validExtensions.includes(ext)) {
      throw new BadRequestException(
        `File extension ".${ext}" does not match declared MIME type "${mimeType}"`,
      );
    }
    return ext;
  }

  /**
   * Sanitizes original file name against path traversal and dangerous characters.
   */
  private sanitizeFileName(fileName: string): string {
    return (fileName || 'document')
      .replace(/[^a-zA-Z0-9._\- ]/g, '_')
      .substring(0, 100);
  }

  /**
   * Asserts that the user is authorized to view the requested document.
   */
  private assertCanViewDocument(user: any, document: TVerificationDocument) {
    const role = (user.role || '').toLowerCase().trim();
    if (
      role === 'super_admin' ||
      role === 'superadmin' ||
      (Array.isArray(user.permissions) &&
        (user.permissions.includes(Permission.PLATFORM_SUPER_ADMIN) ||
          user.permissions.includes('platform.super_admin')))
    ) {
      return; // Platform Super Admin allowed
    }

    const userIdStr = (user.id || user._id || '').toString();

    if (document.ownerType === VerificationOwnerTypeEnum.USER) {
      if (document.ownerId.toString() !== userIdStr) {
        throw new ForbiddenException(
          'Access denied: You do not own this verification document',
        );
      }
      return;
    }

    if (document.ownerType === VerificationOwnerTypeEnum.COMPANY) {
      const userEntityStr = (user.sellingEntityId || '').toString();
      if (
        document.ownerId.toString() === userEntityStr &&
        role === RolesEnum.COMPANY_ADMIN.toLowerCase()
      ) {
        return;
      }
      throw new ForbiddenException(
        'Access denied: You are not authorized to view documents for this company',
      );
    }

    throw new ForbiddenException('Access denied');
  }

  /**
   * Automatically reconciles verification status on entity/user when all required documents are approved.
   * Auto-activates SellingEntity status to APPROVED, cascades Brand active state, increments tokenVersion,
   * records transactional audit log, and invalidates Redis status cache.
   */
  private async reconcileEntityVerification(
    approvedDoc: TVerificationDocument,
    reviewerId?: string,
    session?: ClientSession,
  ): Promise<{ approvedEntityId: string; affectedUserIds: string[] } | null> {
    if (approvedDoc.ownerType === VerificationOwnerTypeEnum.USER) {
      // Required Seller Documents: NATIONAL_ID_FRONT & NATIONAL_ID_BACK
      const activeDocs =
        await this.verificationDocumentRepo.findAllActiveByOwner(
          VerificationOwnerTypeEnum.USER,
          approvedDoc.ownerId,
        );

      const hasFrontApproved = activeDocs.some(
        (d: any) =>
          d.documentType === VerificationDocumentTypeEnum.NATIONAL_ID_FRONT &&
          d.status === VerificationDocumentStatusEnum.APPROVED,
      );

      const hasBackApproved = activeDocs.some(
        (d: any) =>
          d.documentType === VerificationDocumentTypeEnum.NATIONAL_ID_BACK &&
          d.status === VerificationDocumentStatusEnum.APPROVED,
      );

      if (hasFrontApproved && hasBackApproved) {
        // Mark user verified
        await this.userRepo.updateOne(
          { _id: approvedDoc.ownerId },
          {
            $set: {
              sellerProfile: {
                isVerified: true,
                verifiedAt: new Date(),
              },
            },
          },
          ...(session ? [{ session }] : []),
        );

        // Resolve selling entity for this user
        let entity = await this.sellingEntityRepo.getOne({
          primaryOwnerId: approvedDoc.ownerId,
        });

        if (!entity) {
          const user = await this.userRepo.getOne({ _id: approvedDoc.ownerId });
          if (user?.sellingEntityId) {
            entity = await this.sellingEntityRepo.getOne({
              _id: user.sellingEntityId,
            });
          }
        }

        if (entity && entity.status === EntityStatusEnum.PENDING_APPROVAL) {
          if (entity.type === EntityTypeEnum.INDEPENDENT_SELLER) {
            if (this.sellingEntityService) {
              const approvalResult = await this.sellingEntityService.applyKycVerificationApproval(
                entity._id.toString(),
                reviewerId!,
                {
                  isVerified: true,
                  verifiedAt: new Date(),
                  reason:
                    'All required compliance verification documents (National ID Front and Back) approved by admin',
                },
                session,
              );
              this.logger.log(
                `[VERIFICATION RECONCILIATION] Seller User ${approvedDoc.ownerId} and Entity ${entity._id} automatically APPROVED!`,
              );
              const affectedUserIds = (approvalResult as any)?.affectedUserIds || [];
              return { approvedEntityId: entity._id.toString(), affectedUserIds };
            }
          } else if (entity.type === EntityTypeEnum.COMPANY) {
            // For Company: Front & Back ID + Commercial Register are ALL required
            const companyDocs =
              await this.verificationDocumentRepo.findAllActiveByOwner(
                VerificationOwnerTypeEnum.COMPANY,
                entity._id,
              );
            const hasCommercialRegisterApproved = companyDocs.some(
              (d: any) =>
                d.documentType === VerificationDocumentTypeEnum.COMMERCIAL_REGISTER &&
                d.status === VerificationDocumentStatusEnum.APPROVED,
            );

            if (hasCommercialRegisterApproved) {
              if (this.sellingEntityService) {
                const approvalResult = await this.sellingEntityService.applyKycVerificationApproval(
                  entity._id.toString(),
                  reviewerId!,
                  {
                    isVerified: true,
                    verifiedAt: new Date(),
                    reason:
                      'All required compliance verification documents (National ID Front/Back and Commercial Register) approved by admin',
                  },
                  session,
                );
                this.logger.log(
                  `[VERIFICATION RECONCILIATION] Company ${entity._id} (${entity.legalName || entity.tradeName}) automatically APPROVED!`,
                );
                const affectedUserIds = (approvalResult as any)?.affectedUserIds || [];
                return { approvedEntityId: entity._id.toString(), affectedUserIds };
              }
            } else {
              this.logger.log(
                `[VERIFICATION RECONCILIATION] Owner ${approvedDoc.ownerId} National IDs approved, but Company ${entity._id} Commercial Register still pending. Keeping entity PENDING_APPROVAL.`,
              );
            }
          }
        }
      }
    } else if (approvedDoc.ownerType === VerificationOwnerTypeEnum.COMPANY) {
      // Required Company Documents: COMMERCIAL_REGISTER
      const activeDocs =
        await this.verificationDocumentRepo.findAllActiveByOwner(
          VerificationOwnerTypeEnum.COMPANY,
          approvedDoc.ownerId,
        );

      const hasCommercialRegisterApproved = activeDocs.some(
        (d: any) =>
          d.documentType === VerificationDocumentTypeEnum.COMMERCIAL_REGISTER &&
          d.status === VerificationDocumentStatusEnum.APPROVED,
      );

      if (hasCommercialRegisterApproved) {
        const company = await this.sellingEntityRepo.getOne({
          _id: approvedDoc.ownerId,
        });

        if (company && company.primaryOwnerId) {
          // Check primary owner's National ID Front & Back
          const ownerDocs =
            await this.verificationDocumentRepo.findAllActiveByOwner(
              VerificationOwnerTypeEnum.USER,
              company.primaryOwnerId,
            );

          const hasFrontApproved = ownerDocs.some(
            (d: any) =>
              d.documentType === VerificationDocumentTypeEnum.NATIONAL_ID_FRONT &&
              d.status === VerificationDocumentStatusEnum.APPROVED,
          );

          const hasBackApproved = ownerDocs.some(
            (d: any) =>
              d.documentType === VerificationDocumentTypeEnum.NATIONAL_ID_BACK &&
              d.status === VerificationDocumentStatusEnum.APPROVED,
          );

          if (hasFrontApproved && hasBackApproved) {
            // Mark user verified
            await this.userRepo.updateOne(
              { _id: company.primaryOwnerId },
              {
                $set: {
                  sellerProfile: {
                    isVerified: true,
                    verifiedAt: new Date(),
                  },
                },
              },
              ...(session ? [{ session }] : []),
            );

            if (company.status === EntityStatusEnum.PENDING_APPROVAL) {
              if (this.sellingEntityService) {
                const approvalResult = await this.sellingEntityService.applyKycVerificationApproval(
                  company._id.toString(),
                  reviewerId!,
                  {
                    isVerified: true,
                    verifiedAt: new Date(),
                    reason:
                      'All required compliance verification documents (National ID Front/Back and Commercial Register) approved by admin',
                  },
                  session,
                );
                this.logger.log(
                  `[VERIFICATION RECONCILIATION] Company ${company._id} (${company.legalName || company.tradeName}) automatically APPROVED!`,
                );
                const affectedUserIds = (approvalResult as any)?.affectedUserIds || [];
                return { approvedEntityId: company._id.toString(), affectedUserIds };
              }
            }
          } else {
            this.logger.log(
              `[VERIFICATION RECONCILIATION] Company ${company._id} Commercial Register approved, but primary owner ${company.primaryOwnerId} National IDs still pending/rejected. Keeping entity PENDING_APPROVAL.`,
            );
          }
        }
      }
    }
    return null;
  }
}
