import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, Types } from 'mongoose';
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
    // 1. Resolve and validate polymorphic owner context
    const { ownerType, ownerId } = this.resolveAndValidateOwner(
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
    // 1. Resolve owner context from authenticated session
    const { ownerType, ownerId } = this.resolveAndValidateOwner(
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

    const objectMime = (head.contentType || '').toLowerCase().trim();
    if (!ALLOWED_MIME_TYPES[objectMime]) {
      throw new BadRequestException(
        `Uploaded file Content-Type "${objectMime}" is not in the allowed whitelist (JPEG, PNG, PDF)`,
      );
    }

    // 4. Sanitize original file name
    const sanitizedFileName = this.sanitizeFileName(dto.originalFileName);

    // 5. Atomic database transaction: Demote older versions and insert new active document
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
          fileSize: head.contentLength,
          originalFileName: sanitizedFileName,
          status: VerificationDocumentStatusEnum.PENDING_REVIEW,
          isLatest: true,
          version,
        },
        session ? { session } : undefined,
      );

      return newDoc;
    });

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

    // 1. Self-Review Protection: Reviewers CANNOT approve their own or their company's documents
    if (document.ownerType === VerificationOwnerTypeEnum.USER) {
      if (document.ownerId.toString() === reviewerIdStr) {
        throw new ForbiddenException(
          'Self-review forbidden: Reviewers cannot review their own verification documents',
        );
      }
    } else if (document.ownerType === VerificationOwnerTypeEnum.COMPANY) {
      if (
        reviewer.sellingEntityId &&
        reviewer.sellingEntityId.toString() === document.ownerId.toString()
      ) {
        throw new ForbiddenException(
          'Self-review forbidden: Reviewers cannot review documents belonging to their company',
        );
      }

      // Check if reviewer is the primaryOwnerId of this company
      const company = await this.sellingEntityRepo.getOne({
        _id: document.ownerId,
      });
      if (company && company.primaryOwnerId?.toString() === reviewerIdStr) {
        throw new ForbiddenException(
          'Self-review forbidden: Company primary owners cannot review their own company documents',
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
    const statusMap: Record<ReviewActionEnum, VerificationDocumentStatusEnum> = {
      [ReviewActionEnum.APPROVE]: VerificationDocumentStatusEnum.APPROVED,
      [ReviewActionEnum.REJECT]: VerificationDocumentStatusEnum.REJECTED,
      [ReviewActionEnum.RESUBMISSION_REQUIRED]:
        VerificationDocumentStatusEnum.RESUBMISSION_REQUIRED,
    };
    const targetStatus = statusMap[dto.action];

    const previousStatus = document.status;

    // 4. Update document record via Repository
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
    );

    // 5. Automatic Entity Verification Reconciliation
    if (targetStatus === VerificationDocumentStatusEnum.APPROVED) {
      await this.reconcileEntityVerification(document);
    }

    // 6. Record audit log
    await this.auditService.logAction({
      actorId: reviewerIdStr,
      action:
        dto.action === ReviewActionEnum.APPROVE
          ? AuditActionEnum.APPROVE
          : AuditActionEnum.REJECT,
      targetEntity: 'VerificationDocument',
      targetId: document._id.toString(),
      previousState: { status: previousStatus },
      newState: {
        status: targetStatus,
        rejectionReason: updatedDoc?.rejectionReason,
        reviewedBy: reviewerIdStr,
      },
    });

    this.logger.log(
      `[VERIFICATION] Document ${document._id} reviewed by ${reviewerIdStr}: ${targetStatus}`,
    );

    return updatedDoc!;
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

    // If user has associated selling entity
    if (user.sellingEntityId) {
      const companyDocs =
        await this.verificationDocumentRepo.findAllActiveByOwner(
          VerificationOwnerTypeEnum.COMPANY,
          user.sellingEntityId,
        );

      const entity = await this.sellingEntityRepo.getOne({
        _id: new Types.ObjectId(user.sellingEntityId),
      });

      result.companyVerification = {
        companyId: user.sellingEntityId.toString(),
        isVerified: Boolean(entity?.isVerified),
        status: entity?.status || 'UNKNOWN',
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
    };
  }

  /**
   * Retrieves pending verification review queue for platform staff.
   */
  async getPendingReviewQueue(query: PendingQueueFilter) {
    return this.verificationDocumentRepo.findPendingReviewQueue(query);
  }

  // ===========================================================================
  // PRIVATE HELPER & VALIDATION METHODS
  // ===========================================================================

  /**
   * Validates user role against document type and resolves polymorphic owner details.
   */
  private resolveAndValidateOwner(
    user: any,
    documentType: VerificationDocumentTypeEnum,
  ): {
    ownerType: VerificationOwnerTypeEnum;
    ownerId: Types.ObjectId;
  } {
    const role = (user.role || '').toLowerCase().trim();
    const userId = user.id || user._id;

    if (!userId || !Types.ObjectId.isValid(userId)) {
      throw new BadRequestException('Invalid user ID in authentication context');
    }

    // Individual Seller Documents: NATIONAL_ID_FRONT, NATIONAL_ID_BACK
    if (
      documentType === VerificationDocumentTypeEnum.NATIONAL_ID_FRONT ||
      documentType === VerificationDocumentTypeEnum.NATIONAL_ID_BACK
    ) {
      const isAllowedRole =
        role === RolesEnum.SELLER.toLowerCase() ||
        role === RolesEnum.COMPANY_ADMIN.toLowerCase() ||
        role === RolesEnum.ADMIN.toLowerCase() ||
        role === RolesEnum.SUPER_ADMIN.toLowerCase();

      if (!isAllowedRole) {
        throw new ForbiddenException(
          'Only registered sellers or company administrators can submit National ID verification documents',
        );
      }

      return {
        ownerType: VerificationOwnerTypeEnum.USER,
        ownerId: new Types.ObjectId(userId),
      };
    }

    // Company Documents: COMMERCIAL_REGISTER
    if (documentType === VerificationDocumentTypeEnum.COMMERCIAL_REGISTER) {
      const isCompanyRole =
        role === RolesEnum.COMPANY_ADMIN.toLowerCase() ||
        role === RolesEnum.ADMIN.toLowerCase() ||
        role === RolesEnum.SUPER_ADMIN.toLowerCase();

      if (!isCompanyRole) {
        throw new ForbiddenException(
          'Commercial register documents can only be submitted by a Company Admin',
        );
      }

      const entityId = user.sellingEntityId;
      if (!entityId || !Types.ObjectId.isValid(entityId)) {
        throw new BadRequestException(
          'User does not have an active company selling entity associated with their profile',
        );
      }

      return {
        ownerType: VerificationOwnerTypeEnum.COMPANY,
        ownerId: new Types.ObjectId(entityId),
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
   */
  private async reconcileEntityVerification(
    approvedDoc: TVerificationDocument,
  ): Promise<void> {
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
        );

        // Check if user owns an INDEPENDENT_SELLER entity
        const entity = await this.sellingEntityRepo.getOne({
          primaryOwnerId: approvedDoc.ownerId,
          type: EntityTypeEnum.INDEPENDENT_SELLER,
        });

        if (entity && entity.status === EntityStatusEnum.PENDING_APPROVAL) {
          await this.sellingEntityRepo.updateOne(
            { _id: entity._id },
            {
              $set: {
                status: EntityStatusEnum.APPROVED,
                isVerified: true,
                verifiedAt: new Date(),
              },
            },
          );
          this.logger.log(
            `[VERIFICATION RECONCILIATION] Seller User ${approvedDoc.ownerId} and Entity ${entity._id} automatically APPROVED!`,
          );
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

        if (company) {
          await this.sellingEntityRepo.updateOne(
            { _id: company._id },
            {
              $set: {
                status: EntityStatusEnum.APPROVED,
                isVerified: true,
                verifiedAt: new Date(),
              },
            },
          );
          this.logger.log(
            `[VERIFICATION RECONCILIATION] Company ${company._id} (${company.legalName}) automatically APPROVED!`,
          );
        }
      }
    }
  }
}
