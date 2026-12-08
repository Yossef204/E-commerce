import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { getConnectionToken } from '@nestjs/mongoose';
import { ConfigService } from '@nestjs/config';
import { Types } from 'mongoose';
import { VerificationDocumentService } from './verification-document.service';
import { SellingEntityService } from '../selling-entity/selling-entity.service';
import { VerificationDocumentRepo } from '../../models/verification-document/verification-document.repository';
import {
  VerificationDocumentTypeEnum,
  VerificationDocumentStatusEnum,
  VerificationOwnerTypeEnum,
} from '../../models/verification-document/verification-document.schema';
import { UserRepo } from '../../models/user/user.repository';
import { SellingEntityRepo } from '../../models/selling-entity/selling-entity.repository';
import { FileUploadsService } from '../../shared/file-uploads/file-uploads.service';
import { AuditService } from '../audit/audit.service';
import { RolesEnum } from '../../common/enums/roles';
import { EntityStatusEnum } from '../../common/enums/entity-status.enum';
import { EntityTypeEnum } from '../../common/enums/entity-type.enum';
import { ReviewActionEnum } from './dto/review-document.dto';

describe('VerificationDocumentService', () => {
  let service: VerificationDocumentService;
  let mockSession: any;

  const mockVerificationDocRepo = {
    create: jest.fn(),
    getOne: jest.fn(),
    getAll: jest.fn(),
    updateOne: jest.fn(),
    findActiveByOwnerAndType: jest.fn(),
    findAllActiveByOwner: jest.fn(),
    findAllHistoryByOwner: jest.fn(),
    demotePreviousVersions: jest.fn(),
    getLatestVersionNumber: jest.fn(),
    findPendingReviewQueue: jest.fn(),
  };

  const mockUserRepo = {
    getOne: jest.fn(),
    updateOne: jest.fn(),
    updateMany: jest.fn(),
  };

  const mockSellingEntityRepo = {
    getOne: jest.fn(),
    updateOne: jest.fn(),
  };

  const mockSellingEntityService = {
    applyKycVerificationApproval: jest.fn().mockResolvedValue({ success: true, affectedUserIds: [] }),
    handleKycResubmission: jest.fn().mockResolvedValue({ success: true }),
    invalidateEntityCache: jest.fn().mockResolvedValue(undefined),
    syncUserTokenVersionPostCommit: jest.fn().mockResolvedValue(undefined),
  };

  const mockFileUploadsService = {
    generatePresignedPutUrl: jest.fn(),
    generatePresignedGetUrl: jest.fn(),
    headObject: jest.fn(),
    generateVerificationDocKey: jest.fn(),
  };

  const mockAuditService = {
    logAction: jest.fn(),
  };

  const mockConfigService = {
    get: jest.fn(),
  };

  const mockConnection = {
    client: {
      topology: {
        description: {
          type: 'ReplicaSetWithPrimary',
          setName: 'rs0',
        },
      },
    },
    startSession: jest.fn().mockReturnValue({
      startTransaction: jest.fn(),
      commitTransaction: jest.fn(),
      abortTransaction: jest.fn(),
      endSession: jest.fn(),
    }),
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    mockSession = {
      startTransaction: jest.fn(),
      commitTransaction: jest.fn(),
      abortTransaction: jest.fn(),
      endSession: jest.fn(),
      inTransaction: jest.fn().mockReturnValue(true),
    };
    mockConnection.startSession.mockReturnValue(mockSession);

    // Default User mock: independent administrative reviewer with no sellingEntityId
    mockUserRepo.getOne.mockImplementation((query: any) => {
      const id = query._id || new Types.ObjectId();
      return Promise.resolve({
        _id: id,
        role: RolesEnum.ADMIN,
      });
    });

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        VerificationDocumentService,
        {
          provide: VerificationDocumentRepo,
          useValue: mockVerificationDocRepo,
        },
        {
          provide: UserRepo,
          useValue: mockUserRepo,
        },
        {
          provide: SellingEntityRepo,
          useValue: mockSellingEntityRepo,
        },
        {
          provide: SellingEntityService,
          useValue: mockSellingEntityService,
        },
        {
          provide: FileUploadsService,
          useValue: mockFileUploadsService,
        },
        {
          provide: AuditService,
          useValue: mockAuditService,
        },
        {
          provide: ConfigService,
          useValue: mockConfigService,
        },
        {
          provide: getConnectionToken(),
          useValue: mockConnection,
        },
      ],
    }).compile();

    service = module.get<VerificationDocumentService>(VerificationDocumentService);

    // Default SellingEntity mock: PENDING_APPROVAL and matching owner
    mockSellingEntityRepo.getOne.mockImplementation((query: any) => {
      const entityId = query._id || new Types.ObjectId();
      const ownerId = query.primaryOwnerId || new Types.ObjectId();
      return Promise.resolve({
        _id: entityId,
        primaryOwnerId: ownerId,
        status: EntityStatusEnum.PENDING_APPROVAL,
        type: query._id ? EntityTypeEnum.COMPANY : EntityTypeEnum.INDEPENDENT_SELLER,
      });
    });
  });

  describe('1. requestUploadUrl', () => {
    const sellerUser = {
      id: new Types.ObjectId().toString(),
      role: RolesEnum.SELLER,
    };

    const companyAdminUser = {
      id: new Types.ObjectId().toString(),
      role: RolesEnum.COMPANY_ADMIN,
      sellingEntityId: new Types.ObjectId().toString(),
    };

    it('should successfully generate presigned PUT URL for Seller NATIONAL_ID_FRONT', async () => {
      mockFileUploadsService.generateVerificationDocKey.mockReturnValue(
        `verification-docs/USER/${sellerUser.id}/NATIONAL_ID_FRONT/12345_uuid.jpg`,
      );
      mockFileUploadsService.generatePresignedPutUrl.mockResolvedValue(
        'https://s3.amazonaws.com/test-bucket/put-url',
      );

      const result = await service.requestUploadUrl(sellerUser, {
        documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
        fileName: 'national_id_front.jpg',
        mimeType: 'image/jpeg',
        fileSize: 1024 * 500, // 500KB
      });

      expect(result.uploadUrl).toBe('https://s3.amazonaws.com/test-bucket/put-url');
      expect(result.ownerType).toBe(VerificationOwnerTypeEnum.USER);
      expect(result.ownerId).toBe(sellerUser.id);
      expect(result.expiresIn).toBe(900);
      expect(mockFileUploadsService.generatePresignedPutUrl).toHaveBeenCalledWith(
        expect.objectContaining({
          key: expect.stringContaining('verification-docs/USER'),
          contentType: 'image/jpeg',
          expiresInSeconds: 900,
        }),
      );
    });

    it('should successfully generate presigned PUT URL for Company Admin COMMERCIAL_REGISTER', async () => {
      mockFileUploadsService.generateVerificationDocKey.mockReturnValue(
        `verification-docs/COMPANY/${companyAdminUser.sellingEntityId}/COMMERCIAL_REGISTER/12345_uuid.pdf`,
      );
      mockFileUploadsService.generatePresignedPutUrl.mockResolvedValue(
        'https://s3.amazonaws.com/test-bucket/put-url-company',
      );

      const result = await service.requestUploadUrl(companyAdminUser, {
        documentType: VerificationDocumentTypeEnum.COMMERCIAL_REGISTER,
        fileName: 'cr_doc.pdf',
        mimeType: 'application/pdf',
        fileSize: 1024 * 1024, // 1MB
      });

      expect(result.uploadUrl).toBe('https://s3.amazonaws.com/test-bucket/put-url-company');
      expect(result.ownerType).toBe(VerificationOwnerTypeEnum.COMPANY);
      expect(result.ownerId).toBe(companyAdminUser.sellingEntityId);
    });

    it('should reject Seller attempting to upload COMMERCIAL_REGISTER', async () => {
      await expect(
        service.requestUploadUrl(sellerUser, {
          documentType: VerificationDocumentTypeEnum.COMMERCIAL_REGISTER,
          fileName: 'cr.pdf',
          mimeType: 'application/pdf',
          fileSize: 1024 * 100,
        }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('should reject Customer attempting to upload Seller verification documents', async () => {
      const customerUser = {
        id: new Types.ObjectId().toString(),
        role: RolesEnum.CUSTOMER,
      };

      await expect(
        service.requestUploadUrl(customerUser, {
          documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
          fileName: 'id.jpg',
          mimeType: 'image/jpeg',
          fileSize: 1024 * 100,
        }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('should reject Company Admin with missing sellingEntityId for COMMERCIAL_REGISTER', async () => {
      const brokenCompanyAdmin = {
        id: new Types.ObjectId().toString(),
        role: RolesEnum.COMPANY_ADMIN,
        sellingEntityId: null,
      };

      await expect(
        service.requestUploadUrl(brokenCompanyAdmin, {
          documentType: VerificationDocumentTypeEnum.COMMERCIAL_REGISTER,
          fileName: 'cr.pdf',
          mimeType: 'application/pdf',
          fileSize: 1024 * 100,
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('should reject oversized file (>5MB)', async () => {
      await expect(
        service.requestUploadUrl(sellerUser, {
          documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
          fileName: 'large_id.jpg',
          mimeType: 'image/jpeg',
          fileSize: 6 * 1024 * 1024, // 6MB
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('should reject zero or negative file size', async () => {
      await expect(
        service.requestUploadUrl(sellerUser, {
          documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
          fileName: 'empty.jpg',
          mimeType: 'image/jpeg',
          fileSize: 0,
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('should strictly reject SVG files (XSS vector prevention)', async () => {
      await expect(
        service.requestUploadUrl(sellerUser, {
          documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
          fileName: 'malicious.svg',
          mimeType: 'image/svg+xml',
          fileSize: 1024,
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('should reject extension and MIME type mismatch', async () => {
      await expect(
        service.requestUploadUrl(sellerUser, {
          documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
          fileName: 'document.png',
          mimeType: 'image/jpeg',
          fileSize: 1024 * 50,
        }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('2. confirmUpload', () => {
    const sellerUser = {
      id: new Types.ObjectId().toString(),
      role: RolesEnum.SELLER,
    };

    it('should successfully confirm upload, demote old versions, and increment version number', async () => {
      const validKey = `verification-docs/USER/${sellerUser.id}/NATIONAL_ID_FRONT/1794000000_uuid.jpg`;

      mockFileUploadsService.headObject.mockResolvedValue({
        contentLength: 204800,
        contentType: 'image/jpeg',
        eTag: '"sample-etag-123"',
      });

      mockVerificationDocRepo.getLatestVersionNumber.mockResolvedValue(1);
      mockVerificationDocRepo.create.mockImplementation((data) => ({
        _id: new Types.ObjectId(),
        ...data,
      }));

      const result = await service.confirmUpload(sellerUser, {
        storageKey: validKey,
        documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
        originalFileName: 'my_id_front.jpg',
      });

      expect(mockVerificationDocRepo.demotePreviousVersions).toHaveBeenCalledWith(
        VerificationOwnerTypeEnum.USER,
        expect.anything(),
        VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
        expect.anything(),
      );

      expect(mockVerificationDocRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          ownerType: VerificationOwnerTypeEnum.USER,
          documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
          storageKey: validKey,
          version: 2,
          isLatest: true,
          status: VerificationDocumentStatusEnum.PENDING_REVIEW,
          mimeType: 'image/jpeg',
          fileSize: 204800,
        }),
        expect.objectContaining({ session: expect.anything() }),
      );

      expect(mockAuditService.logAction).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'CREATE',
          targetEntity: 'VerificationDocument',
        }),
      );

      expect(result.version).toBe(2);
      expect(result.status).toBe(VerificationDocumentStatusEnum.PENDING_REVIEW);
    });

    it('should reject confirmation if storageKey prefix does not match authenticated user', async () => {
      const forgedKey = `verification-docs/USER/${new Types.ObjectId().toString()}/NATIONAL_ID_FRONT/1794000000_uuid.jpg`;

      await expect(
        service.confirmUpload(sellerUser, {
          storageKey: forgedKey,
          documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
          originalFileName: 'forged.jpg',
        }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('should reject confirmation if storageKey contains illegal path traversal', async () => {
      const traversalKey = `verification-docs/USER/${sellerUser.id}/NATIONAL_ID_FRONT/../../secret.jpg`;

      await expect(
        service.confirmUpload(sellerUser, {
          storageKey: traversalKey,
          documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
          originalFileName: 'traversal.jpg',
        }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('should reject confirmation if object is missing in S3 (headObject null)', async () => {
      const validKey = `verification-docs/USER/${sellerUser.id}/NATIONAL_ID_FRONT/1794000000_uuid.jpg`;
      mockFileUploadsService.headObject.mockResolvedValue(null);

      await expect(
        service.confirmUpload(sellerUser, {
          storageKey: validKey,
          documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
          originalFileName: 'missing.jpg',
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('should reject confirmation if S3 object Content-Type is invalid', async () => {
      const validKey = `verification-docs/USER/${sellerUser.id}/NATIONAL_ID_FRONT/1794000000_uuid.jpg`;
      mockFileUploadsService.headObject.mockResolvedValue({
        contentLength: 1024,
        contentType: 'text/html', // Not allowed
      });

      await expect(
        service.confirmUpload(sellerUser, {
          storageKey: validKey,
          documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
          originalFileName: 'bad_mime.jpg',
        }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('3. reviewDocument & Self-Review Protection', () => {
    const adminReviewer = {
      id: new Types.ObjectId().toString(),
      role: RolesEnum.ADMIN,
    };

    const targetUserId = new Types.ObjectId();
    const mockUserDoc = {
      _id: new Types.ObjectId(),
      ownerType: VerificationOwnerTypeEnum.USER,
      ownerId: targetUserId,
      documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
      status: VerificationDocumentStatusEnum.PENDING_REVIEW,
      storageKey: 'verification-docs/...',
    };

    it('should block self-review when reviewer attempts to approve their own document', async () => {
      const selfReviewer = {
        id: targetUserId.toString(),
        role: RolesEnum.ADMIN,
      };

      mockVerificationDocRepo.getOne.mockResolvedValue(mockUserDoc);

      await expect(
        service.reviewDocument(selfReviewer, mockUserDoc._id.toString(), {
          action: ReviewActionEnum.APPROVE,
        }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('should block company self-review when reviewer belongs to the company', async () => {
      const companyId = new Types.ObjectId();
      const mockCompanyDoc = {
        _id: new Types.ObjectId(),
        ownerType: VerificationOwnerTypeEnum.COMPANY,
        ownerId: companyId,
        documentType: VerificationDocumentTypeEnum.COMMERCIAL_REGISTER,
        status: VerificationDocumentStatusEnum.PENDING_REVIEW,
      };

      const companyAdminReviewer = {
        id: new Types.ObjectId().toString(),
        role: RolesEnum.ADMIN,
        sellingEntityId: companyId.toString(),
      };

      mockUserRepo.getOne.mockResolvedValue({
        _id: new Types.ObjectId(companyAdminReviewer.id),
        role: RolesEnum.ADMIN,
        sellingEntityId: companyId,
      });

      mockVerificationDocRepo.getOne.mockResolvedValue(mockCompanyDoc);

      await expect(
        service.reviewDocument(
          companyAdminReviewer,
          mockCompanyDoc._id.toString(),
          { action: ReviewActionEnum.APPROVE },
        ),
      ).rejects.toThrow(ForbiddenException);
    });

    it('should require rejectionReason when action is REJECT', async () => {
      mockVerificationDocRepo.getOne.mockResolvedValue(mockUserDoc);

      await expect(
        service.reviewDocument(adminReviewer, mockUserDoc._id.toString(), {
          action: ReviewActionEnum.REJECT,
          rejectionReason: '',
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('should reject when rejectionReason is too short (<5 chars)', async () => {
      mockVerificationDocRepo.getOne.mockResolvedValue(mockUserDoc);

      await expect(
        service.reviewDocument(adminReviewer, mockUserDoc._id.toString(), {
          action: ReviewActionEnum.REJECT,
          rejectionReason: 'bad',
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('should successfully REJECT document with valid reason', async () => {
      mockVerificationDocRepo.getOne.mockResolvedValue(mockUserDoc);
      mockVerificationDocRepo.updateOne.mockResolvedValue({
        ...mockUserDoc,
        status: VerificationDocumentStatusEnum.REJECTED,
        rejectionReason: 'ID is expired.',
      });

      const result = await service.reviewDocument(
        adminReviewer,
        mockUserDoc._id.toString(),
        {
          action: ReviewActionEnum.REJECT,
          rejectionReason: 'ID is expired.',
        },
      );

      expect(mockVerificationDocRepo.updateOne).toHaveBeenCalledWith(
        { _id: mockUserDoc._id },
        {
          $set: expect.objectContaining({
            status: VerificationDocumentStatusEnum.REJECTED,
            rejectionReason: 'ID is expired.',
            reviewedBy: expect.anything(),
          }),
        },
        { session: mockSession },
      );

      expect(mockAuditService.logAction).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'REJECT',
          targetEntity: 'VerificationDocument',
        }),
      );

      expect(result.status).toBe(VerificationDocumentStatusEnum.REJECTED);
    });

    it('should automatically reconcile seller verification when both front and back are APPROVED', async () => {
      mockVerificationDocRepo.getOne.mockResolvedValue(mockUserDoc);
      mockVerificationDocRepo.updateOne.mockResolvedValue({
        ...mockUserDoc,
        status: VerificationDocumentStatusEnum.APPROVED,
      });

      // Both front and back are active and approved
      mockVerificationDocRepo.findAllActiveByOwner.mockResolvedValue([
        {
          documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
          status: VerificationDocumentStatusEnum.APPROVED,
        },
        {
          documentType: VerificationDocumentTypeEnum.NATIONAL_ID_BACK,
          status: VerificationDocumentStatusEnum.APPROVED,
        },
      ]);

      const mockSellerEntity = {
        _id: new Types.ObjectId(),
        type: EntityTypeEnum.INDEPENDENT_SELLER,
        status: EntityStatusEnum.PENDING_APPROVAL,
      };
      mockSellingEntityRepo.getOne.mockResolvedValue(mockSellerEntity);

      await service.reviewDocument(adminReviewer, mockUserDoc._id.toString(), {
        action: ReviewActionEnum.APPROVE,
      });

      // Verify User sellerProfile updated to isVerified: true
      expect(mockUserRepo.updateOne).toHaveBeenCalledWith(
        { _id: targetUserId },
        {
          $set: {
            sellerProfile: {
              isVerified: true,
              verifiedAt: expect.any(Date),
            },
          },
        },
        { session: mockSession },
      );

      // Verify SellingEntity automatically transitioned to APPROVED via SellingEntityService
      expect(mockSellingEntityService.applyKycVerificationApproval).toHaveBeenCalledWith(
        mockSellerEntity._id.toString(),
        adminReviewer.id,
        {
          isVerified: true,
          verifiedAt: expect.any(Date),
          reason:
            'All required compliance verification documents (National ID Front and Back) approved by admin',
        },
        mockSession,
      );
      expect(mockSellingEntityRepo.updateOne).not.toHaveBeenCalled();
    });

    it('should automatically reconcile company verification when COMMERCIAL_REGISTER AND primary owner Front/Back IDs are ALL APPROVED', async () => {
      const companyId = new Types.ObjectId();
      const primaryOwnerId = new Types.ObjectId();
      const mockCompanyDoc = {
        _id: new Types.ObjectId(),
        ownerType: VerificationOwnerTypeEnum.COMPANY,
        ownerId: companyId,
        documentType: VerificationDocumentTypeEnum.COMMERCIAL_REGISTER,
        status: VerificationDocumentStatusEnum.PENDING_REVIEW,
      };

      mockVerificationDocRepo.getOne.mockResolvedValue(mockCompanyDoc);
      mockVerificationDocRepo.updateOne.mockResolvedValue({
        ...mockCompanyDoc,
        status: VerificationDocumentStatusEnum.APPROVED,
      });

      mockVerificationDocRepo.findAllActiveByOwner.mockImplementation(
        (ownerType: VerificationOwnerTypeEnum) => {
          if (ownerType === VerificationOwnerTypeEnum.COMPANY) {
            return Promise.resolve([
              {
                documentType: VerificationDocumentTypeEnum.COMMERCIAL_REGISTER,
                status: VerificationDocumentStatusEnum.APPROVED,
              },
            ]);
          }
          if (ownerType === VerificationOwnerTypeEnum.USER) {
            return Promise.resolve([
              {
                documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
                status: VerificationDocumentStatusEnum.APPROVED,
              },
              {
                documentType: VerificationDocumentTypeEnum.NATIONAL_ID_BACK,
                status: VerificationDocumentStatusEnum.APPROVED,
              },
            ]);
          }
          return Promise.resolve([]);
        },
      );

      const mockCompanyEntity = {
        _id: companyId,
        primaryOwnerId,
        legalName: 'Test Tech Ltd',
        status: EntityStatusEnum.PENDING_APPROVAL,
      };
      mockSellingEntityRepo.getOne.mockResolvedValue(mockCompanyEntity);

      await service.reviewDocument(
        adminReviewer,
        mockCompanyDoc._id.toString(),
        { action: ReviewActionEnum.APPROVE },
      );

      expect(mockSellingEntityService.applyKycVerificationApproval).toHaveBeenCalledWith(
        companyId.toString(),
        adminReviewer.id,
        {
          isVerified: true,
          verifiedAt: expect.any(Date),
          reason:
            'All required compliance verification documents (National ID Front/Back and Commercial Register) approved by admin',
        },
        mockSession,
      );
      expect(mockSellingEntityRepo.updateOne).not.toHaveBeenCalled();
    });

    it('should NOT auto-activate company when Commercial Register is APPROVED but owner National IDs are pending/missing', async () => {
      const companyId = new Types.ObjectId();
      const primaryOwnerId = new Types.ObjectId();
      const mockCompanyDoc = {
        _id: new Types.ObjectId(),
        ownerType: VerificationOwnerTypeEnum.COMPANY,
        ownerId: companyId,
        documentType: VerificationDocumentTypeEnum.COMMERCIAL_REGISTER,
        status: VerificationDocumentStatusEnum.PENDING_REVIEW,
      };

      mockVerificationDocRepo.getOne.mockResolvedValue(mockCompanyDoc);
      mockVerificationDocRepo.updateOne.mockResolvedValue({
        ...mockCompanyDoc,
        status: VerificationDocumentStatusEnum.APPROVED,
      });

      mockVerificationDocRepo.findAllActiveByOwner.mockImplementation(
        (ownerType: VerificationOwnerTypeEnum) => {
          if (ownerType === VerificationOwnerTypeEnum.COMPANY) {
            return Promise.resolve([
              {
                documentType: VerificationDocumentTypeEnum.COMMERCIAL_REGISTER,
                status: VerificationDocumentStatusEnum.APPROVED,
              },
            ]);
          }
          if (ownerType === VerificationOwnerTypeEnum.USER) {
            // Owner only has front ID, back ID is missing
            return Promise.resolve([
              {
                documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
                status: VerificationDocumentStatusEnum.APPROVED,
              },
            ]);
          }
          return Promise.resolve([]);
        },
      );

      const mockCompanyEntity = {
        _id: companyId,
        primaryOwnerId,
        legalName: 'Test Tech Ltd',
        status: EntityStatusEnum.PENDING_APPROVAL,
      };
      mockSellingEntityRepo.getOne.mockResolvedValue(mockCompanyEntity);

      await service.reviewDocument(
        adminReviewer,
        mockCompanyDoc._id.toString(),
        { action: ReviewActionEnum.APPROVE },
      );

      // Company must NOT be activated to APPROVED
      expect(mockSellingEntityService.applyKycVerificationApproval).not.toHaveBeenCalled();
      expect(mockSellingEntityRepo.updateOne).not.toHaveBeenCalled();
    });

    it('should NOT auto-activate seller when only Front ID is approved and Back ID is missing', async () => {
      mockVerificationDocRepo.getOne.mockResolvedValue(mockUserDoc);
      mockVerificationDocRepo.updateOne.mockResolvedValue({
        ...mockUserDoc,
        status: VerificationDocumentStatusEnum.APPROVED,
      });

      // Only front ID is approved
      mockVerificationDocRepo.findAllActiveByOwner.mockResolvedValue([
        {
          documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
          status: VerificationDocumentStatusEnum.APPROVED,
        },
      ]);

      const mockSellerEntity = {
        _id: new Types.ObjectId(),
        type: EntityTypeEnum.INDEPENDENT_SELLER,
        status: EntityStatusEnum.PENDING_APPROVAL,
      };
      mockSellingEntityRepo.getOne.mockResolvedValue(mockSellerEntity);

      await service.reviewDocument(adminReviewer, mockUserDoc._id.toString(), {
        action: ReviewActionEnum.APPROVE,
      });

      // SellingEntity must NOT be updated to APPROVED
      expect(mockSellingEntityService.applyKycVerificationApproval).not.toHaveBeenCalled();
      expect(mockSellingEntityRepo.updateOne).not.toHaveBeenCalled();
    });

    it('should NOT activate entity when document is REJECTED', async () => {
      mockVerificationDocRepo.getOne.mockResolvedValue(mockUserDoc);
      mockVerificationDocRepo.updateOne.mockResolvedValue({
        ...mockUserDoc,
        status: VerificationDocumentStatusEnum.REJECTED,
      });

      const mockSellerEntity = {
        _id: new Types.ObjectId(),
        type: EntityTypeEnum.INDEPENDENT_SELLER,
        status: EntityStatusEnum.PENDING_APPROVAL,
      };
      mockSellingEntityRepo.getOne.mockResolvedValue(mockSellerEntity);

      await service.reviewDocument(adminReviewer, mockUserDoc._id.toString(), {
        action: ReviewActionEnum.REJECT,
        rejectionReason: 'National ID image is completely blurred and unreadable',
      });

      expect(mockSellingEntityService.applyKycVerificationApproval).not.toHaveBeenCalled();
      expect(mockSellingEntityRepo.updateOne).not.toHaveBeenCalled();
    });

    it('should accept review decision when passed as status instead of action', async () => {
      mockVerificationDocRepo.getOne.mockResolvedValue(mockUserDoc);
      mockVerificationDocRepo.updateOne.mockResolvedValue({
        ...mockUserDoc,
        status: VerificationDocumentStatusEnum.APPROVED,
      });

      mockVerificationDocRepo.findAllActiveByOwner.mockResolvedValue([]);

      const result = await service.reviewDocument(
        adminReviewer,
        mockUserDoc._id.toString(),
        { status: 'APPROVED' } as any,
      );

      expect(result.status).toBe(VerificationDocumentStatusEnum.APPROVED);
    });
  });

  describe('4. getMyStatus & getDocumentViewUrl', () => {
    const sellerUser = {
      id: new Types.ObjectId().toString(),
      role: RolesEnum.SELLER,
      sellingEntityId: null,
    };

    it('should return safe status without leaking S3 storage keys', async () => {
      const docId = new Types.ObjectId();
      mockVerificationDocRepo.findAllActiveByOwner.mockResolvedValue([
        {
          _id: docId,
          documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
          status: VerificationDocumentStatusEnum.APPROVED,
          version: 1,
          reviewedAt: new Date(),
          rejectionReason: null,
          isLatest: true,
          storageKey: 'SECRET_S3_KEY', // Must not be leaked
        },
      ]);

      mockUserRepo.getOne.mockResolvedValue({
        _id: new Types.ObjectId(sellerUser.id),
        sellerProfile: { isVerified: false },
      });

      const status = await service.getMyStatus(sellerUser);

      expect(status.userVerification.isVerified).toBe(false);
      expect(status.userVerification.documents.length).toBe(1);
      expect(status.userVerification.documents[0].documentId).toBe(docId.toString());
      expect((status.userVerification.documents[0] as any).storageKey).toBeUndefined();
    });

    it('should generate short-lived presigned GET URL for document owner', async () => {
      const docId = new Types.ObjectId();
      mockVerificationDocRepo.getOne.mockResolvedValue({
        _id: docId,
        ownerType: VerificationOwnerTypeEnum.USER,
        ownerId: new Types.ObjectId(sellerUser.id),
        documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
        status: VerificationDocumentStatusEnum.APPROVED,
        version: 1,
        storageKey: `verification-docs/USER/${sellerUser.id}/NATIONAL_ID_FRONT/key.jpg`,
      });

      mockFileUploadsService.generatePresignedGetUrl.mockResolvedValue(
        'https://s3.amazonaws.com/get-url?token=xyz',
      );

      const result = await service.getDocumentViewUrl(sellerUser, docId.toString());

      expect(result.viewUrl).toBe('https://s3.amazonaws.com/get-url?token=xyz');
      expect(result.expiresIn).toBe(900);
      expect(mockFileUploadsService.generatePresignedGetUrl).toHaveBeenCalledWith({
        key: `verification-docs/USER/${sellerUser.id}/NATIONAL_ID_FRONT/key.jpg`,
        expiresInSeconds: 900,
      });
    });

    it('should reject non-owner viewing document with ForbiddenException', async () => {
      const foreignUser = {
        id: new Types.ObjectId().toString(),
        role: RolesEnum.SELLER,
      };

      const docId = new Types.ObjectId();
      mockVerificationDocRepo.getOne.mockResolvedValue({
        _id: docId,
        ownerType: VerificationOwnerTypeEnum.USER,
        ownerId: new Types.ObjectId(sellerUser.id),
        documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
        status: VerificationDocumentStatusEnum.APPROVED,
        storageKey: 'key.jpg',
      });

      await expect(
        service.getDocumentViewUrl(foreignUser, docId.toString()),
      ).rejects.toThrow(ForbiddenException);
    });

    it('should allow Super Admin to view any document', async () => {
      const superAdminUser = {
        id: new Types.ObjectId().toString(),
        role: RolesEnum.SUPER_ADMIN,
      };

      const docId = new Types.ObjectId();
      mockVerificationDocRepo.getOne.mockResolvedValue({
        _id: docId,
        ownerType: VerificationOwnerTypeEnum.USER,
        ownerId: new Types.ObjectId(sellerUser.id),
        documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
        status: VerificationDocumentStatusEnum.APPROVED,
        version: 1,
        storageKey: 'key.jpg',
      });

      mockFileUploadsService.generatePresignedGetUrl.mockResolvedValue(
        'https://s3.amazonaws.com/admin-get-url',
      );

      const result = await service.getDocumentViewUrl(superAdminUser, docId.toString());
      expect(result.viewUrl).toBe('https://s3.amazonaws.com/admin-get-url');
    });

    it('should reject non-super Admin from viewing foreign document', async () => {
      const regularAdminUser = {
        id: new Types.ObjectId().toString(),
        role: RolesEnum.ADMIN,
      };

      const docId = new Types.ObjectId();
      mockVerificationDocRepo.getOne.mockResolvedValue({
        _id: docId,
        ownerType: VerificationOwnerTypeEnum.USER,
        ownerId: new Types.ObjectId(sellerUser.id),
        documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
        status: VerificationDocumentStatusEnum.APPROVED,
        version: 1,
        storageKey: 'key.jpg',
      });

      await expect(
        service.getDocumentViewUrl(regularAdminUser, docId.toString()),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('5. Status-Based Access Control, Tenant Isolation & Entity Tailoring', () => {
    const sellerUser = {
      id: new Types.ObjectId().toString(),
      role: RolesEnum.SELLER,
    };

    const companyAdminUser = {
      id: new Types.ObjectId().toString(),
      role: RolesEnum.COMPANY_ADMIN,
      sellingEntityId: new Types.ObjectId().toString(),
    };

    it('should allow upload when SellingEntity status is PENDING_APPROVAL', async () => {
      mockSellingEntityRepo.getOne.mockResolvedValue({
        _id: new Types.ObjectId(),
        primaryOwnerId: new Types.ObjectId(sellerUser.id),
        status: EntityStatusEnum.PENDING_APPROVAL,
        type: EntityTypeEnum.INDEPENDENT_SELLER,
      });
      mockFileUploadsService.generateVerificationDocKey.mockReturnValue(
        `verification-docs/USER/${sellerUser.id}/NATIONAL_ID_FRONT/key.jpg`,
      );
      mockFileUploadsService.generatePresignedPutUrl.mockResolvedValue('https://s3.example.com/put');

      const result = await service.requestUploadUrl(sellerUser, {
        documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
        fileName: 'id.jpg',
        mimeType: 'image/jpeg',
        fileSize: 1024 * 100,
      });

      expect(result.uploadUrl).toBe('https://s3.example.com/put');
    });

    it('should allow upload when SellingEntity status is APPROVED', async () => {
      mockSellingEntityRepo.getOne.mockResolvedValue({
        _id: new Types.ObjectId(),
        primaryOwnerId: new Types.ObjectId(sellerUser.id),
        status: EntityStatusEnum.APPROVED,
        type: EntityTypeEnum.INDEPENDENT_SELLER,
      });
      mockFileUploadsService.generateVerificationDocKey.mockReturnValue(
        `verification-docs/USER/${sellerUser.id}/NATIONAL_ID_FRONT/key.jpg`,
      );
      mockFileUploadsService.generatePresignedPutUrl.mockResolvedValue('https://s3.example.com/put');

      const result = await service.requestUploadUrl(sellerUser, {
        documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
        fileName: 'id.jpg',
        mimeType: 'image/jpeg',
        fileSize: 1024 * 100,
      });

      expect(result.uploadUrl).toBe('https://s3.example.com/put');
    });

    it('should reject upload when SellingEntity status is SUSPENDED', async () => {
      mockSellingEntityRepo.getOne.mockResolvedValue({
        _id: new Types.ObjectId(),
        primaryOwnerId: new Types.ObjectId(sellerUser.id),
        status: 'SUSPENDED' as any,
        type: EntityTypeEnum.INDEPENDENT_SELLER,
      });

      await expect(
        service.requestUploadUrl(sellerUser, {
          documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
          fileName: 'id.jpg',
          mimeType: 'image/jpeg',
          fileSize: 1024 * 100,
        }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('should allow upload URL request when SellingEntity status is REJECTED (KYC Resubmission Recovery)', async () => {
      mockSellingEntityRepo.getOne.mockResolvedValue({
        _id: new Types.ObjectId(),
        primaryOwnerId: new Types.ObjectId(sellerUser.id),
        status: EntityStatusEnum.REJECTED,
        type: EntityTypeEnum.INDEPENDENT_SELLER,
      });

      const res = await service.requestUploadUrl(sellerUser, {
        documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
        fileName: 'id.jpg',
        mimeType: 'image/jpeg',
        fileSize: 1024 * 100,
      });

      expect(res.uploadUrl).toBeDefined();
      expect(res.storageKey).toBeDefined();
    });

    it('should reject upload when SellingEntity status is DEACTIVATED', async () => {
      mockSellingEntityRepo.getOne.mockResolvedValue({
        _id: new Types.ObjectId(),
        primaryOwnerId: new Types.ObjectId(sellerUser.id),
        status: EntityStatusEnum.DEACTIVATED,
        type: EntityTypeEnum.INDEPENDENT_SELLER,
      });

      await expect(
        service.requestUploadUrl(sellerUser, {
          documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
          fileName: 'id.jpg',
          mimeType: 'image/jpeg',
          fileSize: 1024 * 100,
        }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('should reject upload when SellingEntity is not found (unknown/missing status)', async () => {
      mockSellingEntityRepo.getOne.mockResolvedValue(null);

      await expect(
        service.requestUploadUrl(sellerUser, {
          documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
          fileName: 'id.jpg',
          mimeType: 'image/jpeg',
          fileSize: 1024 * 100,
        }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('should reject upload when user does not own the SellingEntity (cross-tenant attempt)', async () => {
      const foreignOwnerId = new Types.ObjectId();
      mockSellingEntityRepo.getOne.mockResolvedValue({
        _id: new Types.ObjectId(),
        primaryOwnerId: foreignOwnerId,
        status: EntityStatusEnum.PENDING_APPROVAL,
        type: EntityTypeEnum.INDEPENDENT_SELLER,
      });

      await expect(
        service.requestUploadUrl(sellerUser, {
          documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
          fileName: 'id.jpg',
          mimeType: 'image/jpeg',
          fileSize: 1024 * 100,
        }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('should reject independent seller attempting to upload COMMERCIAL_REGISTER', async () => {
      mockSellingEntityRepo.getOne.mockResolvedValue({
        _id: new Types.ObjectId(),
        primaryOwnerId: new Types.ObjectId(sellerUser.id),
        status: EntityStatusEnum.PENDING_APPROVAL,
        type: EntityTypeEnum.INDEPENDENT_SELLER,
      });

      await expect(
        service.requestUploadUrl(sellerUser, {
          documentType: VerificationDocumentTypeEnum.COMMERCIAL_REGISTER,
          fileName: 'cr.pdf',
          mimeType: 'application/pdf',
          fileSize: 1024 * 100,
        }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('should return entityStatus, entityType, and sellingEntityId in getMyStatus', async () => {
      const entityId = new Types.ObjectId();
      mockSellingEntityRepo.getOne.mockResolvedValue({
        _id: entityId,
        primaryOwnerId: new Types.ObjectId(sellerUser.id),
        status: EntityStatusEnum.PENDING_APPROVAL,
        type: EntityTypeEnum.INDEPENDENT_SELLER,
      });
      mockVerificationDocRepo.findAllActiveByOwner.mockResolvedValue([]);
      mockUserRepo.getOne.mockResolvedValue({
        _id: new Types.ObjectId(sellerUser.id),
        sellerProfile: { isVerified: false },
      });

      const res = await service.getMyStatus(sellerUser);

      expect(res.entityStatus).toBe(EntityStatusEnum.PENDING_APPROVAL);
      expect(res.entityType).toBe(EntityTypeEnum.INDEPENDENT_SELLER);
      expect(res.sellingEntityId).toBe(entityId.toString());
      expect(res.companyVerification).toBeUndefined();
    });
  });

  describe('6. getPendingReviewQueue Enrichment', () => {
    it('should enrich queue items with ownerDetails and entityDetails', async () => {
      const docOwnerId = new Types.ObjectId();
      const mockDoc = {
        _id: new Types.ObjectId(),
        ownerType: VerificationOwnerTypeEnum.USER,
        ownerId: docOwnerId,
        documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
        status: VerificationDocumentStatusEnum.PENDING_REVIEW,
        version: 1,
        fileSize: 10240,
        mimeType: 'image/jpeg',
        originalFileName: 'front_id.jpg',
        createdAt: new Date(),
      };

      mockVerificationDocRepo.findPendingReviewQueue.mockResolvedValue({
        items: [mockDoc],
        total: 1,
        page: 1,
        limit: 10,
      });

      mockUserRepo.getOne.mockResolvedValue({
        _id: docOwnerId,
        userName: 'Mahmoud Test',
        email: 'mahmoud@test.com',
        phoneNumber: '+201012345678',
        role: RolesEnum.SELLER,
        sellingEntityId: new Types.ObjectId(),
      });

      mockSellingEntityRepo.getOne.mockResolvedValue({
        _id: new Types.ObjectId(),
        tradeName: 'Mahmoud Electronics',
        legalName: 'Mahmoud Trade LLC',
        type: EntityTypeEnum.INDEPENDENT_SELLER,
        status: EntityStatusEnum.PENDING_APPROVAL,
        businessDetails: {
          phone: '+201012345678',
          taxNumber: '123456',
        },
      });

      const res = await service.getPendingReviewQueue({ page: 1, limit: 10 });

      expect(res.items).toHaveLength(1);
      const item = res.items[0];
      expect(item.fileSizeBytes).toBe(10240);
      expect(item.ownerDetails).toBeDefined();
      expect(item.ownerDetails.userName).toBe('Mahmoud Test');
      expect(item.ownerDetails.email).toBe('mahmoud@test.com');
      expect(item.ownerDetails.tradeName).toBe('Mahmoud Electronics');
      expect(item.entityDetails).toBeDefined();
      expect(item.entityDetails.tradeName).toBe('Mahmoud Electronics');
      expect(res.totalPages).toBe(1);
    });
  });

  describe('Batch 2 Security & Integrity Matrix (13 Scenarios)', () => {
    let mockSession: any;

    beforeEach(() => {
      mockSession = {
        startTransaction: jest.fn(),
        commitTransaction: jest.fn(),
        abortTransaction: jest.fn(),
        endSession: jest.fn(),
      };
      mockConnection.startSession.mockReturnValue(mockSession);
    });

    // Scenario 1: Full independent seller KYC document approval triggers applyKycVerificationApproval
    it('TC-B2-01: should trigger applyKycVerificationApproval with session for fully approved independent seller', async () => {
      const sellerId = new Types.ObjectId();
      const entityId = new Types.ObjectId();
      const reviewer = { id: new Types.ObjectId().toString(), role: RolesEnum.ADMIN };
      const doc = {
        _id: new Types.ObjectId(),
        ownerType: VerificationOwnerTypeEnum.USER,
        ownerId: sellerId,
        documentType: VerificationDocumentTypeEnum.NATIONAL_ID_BACK,
        status: VerificationDocumentStatusEnum.PENDING_REVIEW,
      };

      mockVerificationDocRepo.getOne.mockResolvedValue(doc);
      mockVerificationDocRepo.updateOne.mockResolvedValue({ ...doc, status: VerificationDocumentStatusEnum.APPROVED });
      mockVerificationDocRepo.findAllActiveByOwner.mockResolvedValue([
        { documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT, status: VerificationDocumentStatusEnum.APPROVED },
        { documentType: VerificationDocumentTypeEnum.NATIONAL_ID_BACK, status: VerificationDocumentStatusEnum.APPROVED },
      ]);
      mockSellingEntityRepo.getOne.mockResolvedValue({
        _id: entityId,
        type: EntityTypeEnum.INDEPENDENT_SELLER,
        status: EntityStatusEnum.PENDING_APPROVAL,
        primaryOwnerId: sellerId,
      });

      await service.reviewDocument(reviewer, doc._id.toString(), { action: ReviewActionEnum.APPROVE });

      expect(mockSellingEntityService.applyKycVerificationApproval).toHaveBeenCalledWith(
        entityId.toString(),
        reviewer.id,
        expect.objectContaining({
          isVerified: true,
          verifiedAt: expect.any(Date),
          reason: expect.stringContaining('National ID Front and Back'),
        }),
        mockSession,
      );
      expect(mockSellingEntityRepo.updateOne).not.toHaveBeenCalled();
      expect(mockSession.commitTransaction).toHaveBeenCalled();
      expect(mockSellingEntityService.invalidateEntityCache).toHaveBeenCalledWith(
        entityId.toString(),
      );
    });

    // Scenario 2: Full company KYC document approval triggers applyKycVerificationApproval
    it('TC-B2-02: should trigger applyKycVerificationApproval with session for fully approved company', async () => {
      const companyId = new Types.ObjectId();
      const ownerId = new Types.ObjectId();
      const reviewer = { id: new Types.ObjectId().toString(), role: RolesEnum.ADMIN };
      const doc = {
        _id: new Types.ObjectId(),
        ownerType: VerificationOwnerTypeEnum.COMPANY,
        ownerId: companyId,
        documentType: VerificationDocumentTypeEnum.COMMERCIAL_REGISTER,
        status: VerificationDocumentStatusEnum.PENDING_REVIEW,
      };

      mockVerificationDocRepo.getOne.mockResolvedValue(doc);
      mockVerificationDocRepo.updateOne.mockResolvedValue({ ...doc, status: VerificationDocumentStatusEnum.APPROVED });
      mockVerificationDocRepo.findAllActiveByOwner.mockImplementation((ownerType: VerificationOwnerTypeEnum) => {
        if (ownerType === VerificationOwnerTypeEnum.COMPANY) {
          return Promise.resolve([
            { documentType: VerificationDocumentTypeEnum.COMMERCIAL_REGISTER, status: VerificationDocumentStatusEnum.APPROVED },
          ]);
        }
        return Promise.resolve([
          { documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT, status: VerificationDocumentStatusEnum.APPROVED },
          { documentType: VerificationDocumentTypeEnum.NATIONAL_ID_BACK, status: VerificationDocumentStatusEnum.APPROVED },
        ]);
      });
      mockSellingEntityRepo.getOne.mockResolvedValue({
        _id: companyId,
        type: EntityTypeEnum.COMPANY,
        primaryOwnerId: ownerId,
        status: EntityStatusEnum.PENDING_APPROVAL,
      });

      await service.reviewDocument(reviewer, doc._id.toString(), { action: ReviewActionEnum.APPROVE });

      expect(mockSellingEntityService.applyKycVerificationApproval).toHaveBeenCalledWith(
        companyId.toString(),
        reviewer.id,
        expect.objectContaining({
          isVerified: true,
          verifiedAt: expect.any(Date),
          reason: expect.stringContaining('Commercial Register'),
        }),
        mockSession,
      );
      expect(mockSellingEntityRepo.updateOne).not.toHaveBeenCalled();
      expect(mockSession.commitTransaction).toHaveBeenCalled();
      expect(mockSellingEntityService.invalidateEntityCache).toHaveBeenCalledWith(
        companyId.toString(),
      );
    });

    // Scenario 3: Missing or pending documents do NOT trigger applyKycVerificationApproval
    it('TC-B2-03: should NOT trigger applyKycVerificationApproval when documents remain pending', async () => {
      const sellerId = new Types.ObjectId();
      const entityId = new Types.ObjectId();
      const reviewer = { id: new Types.ObjectId().toString(), role: RolesEnum.ADMIN };
      const doc = {
        _id: new Types.ObjectId(),
        ownerType: VerificationOwnerTypeEnum.USER,
        ownerId: sellerId,
        documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
        status: VerificationDocumentStatusEnum.PENDING_REVIEW,
      };

      mockVerificationDocRepo.getOne.mockResolvedValue(doc);
      mockVerificationDocRepo.updateOne.mockResolvedValue({ ...doc, status: VerificationDocumentStatusEnum.APPROVED });
      mockVerificationDocRepo.findAllActiveByOwner.mockResolvedValue([
        { documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT, status: VerificationDocumentStatusEnum.APPROVED },
        { documentType: VerificationDocumentTypeEnum.NATIONAL_ID_BACK, status: VerificationDocumentStatusEnum.PENDING_REVIEW },
      ]);
      mockSellingEntityRepo.getOne.mockResolvedValue({
        _id: entityId,
        type: EntityTypeEnum.INDEPENDENT_SELLER,
        status: EntityStatusEnum.PENDING_APPROVAL,
      });

      await service.reviewDocument(reviewer, doc._id.toString(), { action: ReviewActionEnum.APPROVE });

      expect(mockSellingEntityService.applyKycVerificationApproval).not.toHaveBeenCalled();
      expect(mockSellingEntityRepo.updateOne).not.toHaveBeenCalled();
    });

    // Scenario 4: Entity not in PENDING_APPROVAL does NOT trigger applyKycVerificationApproval
    it('TC-B2-04: should NOT trigger applyKycVerificationApproval if entity is already APPROVED or SUSPENDED', async () => {
      const sellerId = new Types.ObjectId();
      const entityId = new Types.ObjectId();
      const reviewer = { id: new Types.ObjectId().toString(), role: RolesEnum.ADMIN };
      const doc = {
        _id: new Types.ObjectId(),
        ownerType: VerificationOwnerTypeEnum.USER,
        ownerId: sellerId,
        documentType: VerificationDocumentTypeEnum.NATIONAL_ID_BACK,
        status: VerificationDocumentStatusEnum.PENDING_REVIEW,
      };

      mockVerificationDocRepo.getOne.mockResolvedValue(doc);
      mockVerificationDocRepo.updateOne.mockResolvedValue({ ...doc, status: VerificationDocumentStatusEnum.APPROVED });
      mockVerificationDocRepo.findAllActiveByOwner.mockResolvedValue([
        { documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT, status: VerificationDocumentStatusEnum.APPROVED },
        { documentType: VerificationDocumentTypeEnum.NATIONAL_ID_BACK, status: VerificationDocumentStatusEnum.APPROVED },
      ]);
      mockSellingEntityRepo.getOne.mockResolvedValue({
        _id: entityId,
        type: EntityTypeEnum.INDEPENDENT_SELLER,
        status: EntityStatusEnum.APPROVED, // already approved
      });

      await service.reviewDocument(reviewer, doc._id.toString(), { action: ReviewActionEnum.APPROVE });

      expect(mockSellingEntityService.applyKycVerificationApproval).not.toHaveBeenCalled();
      expect(mockSellingEntityRepo.updateOne).not.toHaveBeenCalled();
    });

    // Scenario 5: Partial approval (e.g. company CR approved, owner IDs missing) does not update SellingEntity
    it('TC-B2-05: should NOT update SellingEntity when company CR is approved but owner IDs are missing', async () => {
      const companyId = new Types.ObjectId();
      const ownerId = new Types.ObjectId();
      const reviewer = { id: new Types.ObjectId().toString(), role: RolesEnum.ADMIN };
      const doc = {
        _id: new Types.ObjectId(),
        ownerType: VerificationOwnerTypeEnum.COMPANY,
        ownerId: companyId,
        documentType: VerificationDocumentTypeEnum.COMMERCIAL_REGISTER,
        status: VerificationDocumentStatusEnum.PENDING_REVIEW,
      };

      mockVerificationDocRepo.getOne.mockResolvedValue(doc);
      mockVerificationDocRepo.updateOne.mockResolvedValue({ ...doc, status: VerificationDocumentStatusEnum.APPROVED });
      mockVerificationDocRepo.findAllActiveByOwner.mockImplementation((ownerType: VerificationOwnerTypeEnum) => {
        if (ownerType === VerificationOwnerTypeEnum.COMPANY) {
          return Promise.resolve([
            { documentType: VerificationDocumentTypeEnum.COMMERCIAL_REGISTER, status: VerificationDocumentStatusEnum.APPROVED },
          ]);
        }
        return Promise.resolve([]); // No owner docs
      });
      mockSellingEntityRepo.getOne.mockResolvedValue({
        _id: companyId,
        type: EntityTypeEnum.COMPANY,
        primaryOwnerId: ownerId,
        status: EntityStatusEnum.PENDING_APPROVAL,
      });

      await service.reviewDocument(reviewer, doc._id.toString(), { action: ReviewActionEnum.APPROVE });

      expect(mockSellingEntityService.applyKycVerificationApproval).not.toHaveBeenCalled();
      expect(mockSellingEntityRepo.updateOne).not.toHaveBeenCalled();
    });

    // Scenario 6: ForbiddenException from applyKycVerificationApproval propagates immediately and is NOT swallowed
    it('TC-B2-06: should propagate ForbiddenException from applyKycVerificationApproval without swallowing', async () => {
      const sellerId = new Types.ObjectId();
      const entityId = new Types.ObjectId();
      const reviewer = { id: new Types.ObjectId().toString(), role: RolesEnum.ADMIN };
      const doc = {
        _id: new Types.ObjectId(),
        ownerType: VerificationOwnerTypeEnum.USER,
        ownerId: sellerId,
        documentType: VerificationDocumentTypeEnum.NATIONAL_ID_BACK,
        status: VerificationDocumentStatusEnum.PENDING_REVIEW,
      };

      mockVerificationDocRepo.getOne.mockResolvedValue(doc);
      mockVerificationDocRepo.updateOne.mockResolvedValue({ ...doc, status: VerificationDocumentStatusEnum.APPROVED });
      mockVerificationDocRepo.findAllActiveByOwner.mockResolvedValue([
        { documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT, status: VerificationDocumentStatusEnum.APPROVED },
        { documentType: VerificationDocumentTypeEnum.NATIONAL_ID_BACK, status: VerificationDocumentStatusEnum.APPROVED },
      ]);
      mockSellingEntityRepo.getOne.mockResolvedValue({
        _id: entityId,
        type: EntityTypeEnum.INDEPENDENT_SELLER,
        status: EntityStatusEnum.PENDING_APPROVAL,
      });
      mockSellingEntityService.applyKycVerificationApproval.mockRejectedValue(
        new ForbiddenException('Reviewers cannot approve entities they are affiliated with.'),
      );

      await expect(
        service.reviewDocument(reviewer, doc._id.toString(), { action: ReviewActionEnum.APPROVE }),
      ).rejects.toThrow(ForbiddenException);

      expect(mockSellingEntityRepo.updateOne).not.toHaveBeenCalled();
      expect(mockSession.abortTransaction).toHaveBeenCalled();
      expect(mockSession.commitTransaction).not.toHaveBeenCalled();
      expect(mockSellingEntityService.invalidateEntityCache).not.toHaveBeenCalled();
    });

    // Scenario 7: ConflictException from applyKycVerificationApproval propagates immediately and is NOT swallowed
    it('TC-B2-07: should propagate ConflictException from applyKycVerificationApproval without swallowing', async () => {
      const sellerId = new Types.ObjectId();
      const entityId = new Types.ObjectId();
      const reviewer = { id: new Types.ObjectId().toString(), role: RolesEnum.ADMIN };
      const doc = {
        _id: new Types.ObjectId(),
        ownerType: VerificationOwnerTypeEnum.USER,
        ownerId: sellerId,
        documentType: VerificationDocumentTypeEnum.NATIONAL_ID_BACK,
        status: VerificationDocumentStatusEnum.PENDING_REVIEW,
      };

      mockVerificationDocRepo.getOne.mockResolvedValue(doc);
      mockVerificationDocRepo.updateOne.mockResolvedValue({ ...doc, status: VerificationDocumentStatusEnum.APPROVED });
      mockVerificationDocRepo.findAllActiveByOwner.mockResolvedValue([
        { documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT, status: VerificationDocumentStatusEnum.APPROVED },
        { documentType: VerificationDocumentTypeEnum.NATIONAL_ID_BACK, status: VerificationDocumentStatusEnum.APPROVED },
      ]);
      mockSellingEntityRepo.getOne.mockResolvedValue({
        _id: entityId,
        type: EntityTypeEnum.INDEPENDENT_SELLER,
        status: EntityStatusEnum.PENDING_APPROVAL,
      });
      mockSellingEntityService.applyKycVerificationApproval.mockRejectedValue(
        new ConflictException('Entity status has been concurrently modified.'),
      );

      await expect(
        service.reviewDocument(reviewer, doc._id.toString(), { action: ReviewActionEnum.APPROVE }),
      ).rejects.toThrow(ConflictException);

      expect(mockSellingEntityRepo.updateOne).not.toHaveBeenCalled();
      expect(mockSession.abortTransaction).toHaveBeenCalled();
      expect(mockSession.commitTransaction).not.toHaveBeenCalled();
      expect(mockSellingEntityService.invalidateEntityCache).not.toHaveBeenCalled();
    });

    // Scenario 8: BadRequestException from applyKycVerificationApproval propagates immediately and is NOT swallowed
    it('TC-B2-08: should propagate BadRequestException from applyKycVerificationApproval without swallowing', async () => {
      const sellerId = new Types.ObjectId();
      const entityId = new Types.ObjectId();
      const reviewer = { id: new Types.ObjectId().toString(), role: RolesEnum.ADMIN };
      const doc = {
        _id: new Types.ObjectId(),
        ownerType: VerificationOwnerTypeEnum.USER,
        ownerId: sellerId,
        documentType: VerificationDocumentTypeEnum.NATIONAL_ID_BACK,
        status: VerificationDocumentStatusEnum.PENDING_REVIEW,
      };

      mockVerificationDocRepo.getOne.mockResolvedValue(doc);
      mockVerificationDocRepo.updateOne.mockResolvedValue({ ...doc, status: VerificationDocumentStatusEnum.APPROVED });
      mockVerificationDocRepo.findAllActiveByOwner.mockResolvedValue([
        { documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT, status: VerificationDocumentStatusEnum.APPROVED },
        { documentType: VerificationDocumentTypeEnum.NATIONAL_ID_BACK, status: VerificationDocumentStatusEnum.APPROVED },
      ]);
      mockSellingEntityRepo.getOne.mockResolvedValue({
        _id: entityId,
        type: EntityTypeEnum.INDEPENDENT_SELLER,
        status: EntityStatusEnum.PENDING_APPROVAL,
      });
      mockSellingEntityService.applyKycVerificationApproval.mockRejectedValue(
        new BadRequestException('Invalid verification state transition.'),
      );

      await expect(
        service.reviewDocument(reviewer, doc._id.toString(), { action: ReviewActionEnum.APPROVE }),
      ).rejects.toThrow(BadRequestException);

      expect(mockSellingEntityRepo.updateOne).not.toHaveBeenCalled();
      expect(mockSession.abortTransaction).toHaveBeenCalled();
      expect(mockSession.commitTransaction).not.toHaveBeenCalled();
      expect(mockSellingEntityService.invalidateEntityCache).not.toHaveBeenCalled();
    });

    // Scenario 9: Total elimination of direct sellingEntityRepo.updateOne approval fallbacks
    it('TC-B2-09: should verify zero calls to sellingEntityRepo.updateOne when applyKycVerificationApproval succeeds', async () => {
      const sellerId = new Types.ObjectId();
      const entityId = new Types.ObjectId();
      const reviewer = { id: new Types.ObjectId().toString(), role: RolesEnum.ADMIN };
      const doc = {
        _id: new Types.ObjectId(),
        ownerType: VerificationOwnerTypeEnum.USER,
        ownerId: sellerId,
        documentType: VerificationDocumentTypeEnum.NATIONAL_ID_BACK,
        status: VerificationDocumentStatusEnum.PENDING_REVIEW,
      };

      mockVerificationDocRepo.getOne.mockResolvedValue(doc);
      mockVerificationDocRepo.updateOne.mockResolvedValue({ ...doc, status: VerificationDocumentStatusEnum.APPROVED });
      mockVerificationDocRepo.findAllActiveByOwner.mockResolvedValue([
        { documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT, status: VerificationDocumentStatusEnum.APPROVED },
        { documentType: VerificationDocumentTypeEnum.NATIONAL_ID_BACK, status: VerificationDocumentStatusEnum.APPROVED },
      ]);
      mockSellingEntityRepo.getOne.mockResolvedValue({
        _id: entityId,
        type: EntityTypeEnum.INDEPENDENT_SELLER,
        status: EntityStatusEnum.PENDING_APPROVAL,
      });
      mockSellingEntityService.applyKycVerificationApproval.mockResolvedValue({ success: true });

      await service.reviewDocument(reviewer, doc._id.toString(), { action: ReviewActionEnum.APPROVE });

      expect(mockSellingEntityRepo.updateOne).not.toHaveBeenCalled();
    });

    // Scenario 10: Document resubmission on rejected entity triggers canonical handleKycResubmission with session
    it('TC-B2-10: should delegate to handleKycResubmission with session upon confirming upload for REJECTED entity', async () => {
      const sellerId = new Types.ObjectId();
      const entityId = new Types.ObjectId();
      const user = { id: sellerId.toString(), role: RolesEnum.SELLER, sellingEntityId: entityId.toString() };
      const validKey = `verification-docs/USER/${sellerId}/NATIONAL_ID_FRONT/1794000000_uuid.jpg`;

      mockFileUploadsService.headObject.mockResolvedValue({
        contentLength: 1024,
        contentType: 'image/jpeg',
      });
      mockVerificationDocRepo.demotePreviousVersions.mockResolvedValue(undefined);
      mockVerificationDocRepo.getLatestVersionNumber.mockResolvedValue(1);
      mockSellingEntityRepo.getOne.mockResolvedValue({
        _id: entityId,
        type: EntityTypeEnum.INDEPENDENT_SELLER,
        primaryOwnerId: sellerId,
        status: EntityStatusEnum.REJECTED,
      });
      mockVerificationDocRepo.getAll.mockResolvedValue([
        {
          documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
          status: VerificationDocumentStatusEnum.PENDING_REVIEW,
        },
        {
          documentType: VerificationDocumentTypeEnum.NATIONAL_ID_BACK,
          status: VerificationDocumentStatusEnum.PENDING_REVIEW,
        },
      ]);
      mockVerificationDocRepo.create.mockResolvedValue({
        _id: new Types.ObjectId(),
        version: 2,
        status: VerificationDocumentStatusEnum.PENDING_REVIEW,
      });

      await service.confirmUpload(user, {
        storageKey: validKey,
        documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
        originalFileName: 'new_front.jpg',
      });

      expect(mockSellingEntityService.handleKycResubmission).toHaveBeenCalledWith(
        entityId.toString(),
        user.id,
        mockSession,
      );
    });

    // Scenario 11: Document resubmission calls canonical invalidateEntityCache (not old typo)
    it('TC-B2-11: should call invalidateEntityCache on handleKycResubmission completion', async () => {
      const sellerId = new Types.ObjectId();
      const entityId = new Types.ObjectId();
      const user = { id: sellerId.toString(), role: RolesEnum.SELLER, sellingEntityId: entityId.toString() };
      const validKey = `verification-docs/USER/${sellerId}/NATIONAL_ID_FRONT/1794000000_uuid.jpg`;

      mockFileUploadsService.headObject.mockResolvedValue({
        contentLength: 1024,
        contentType: 'image/jpeg',
      });
      mockVerificationDocRepo.demotePreviousVersions.mockResolvedValue(undefined);
      mockVerificationDocRepo.getLatestVersionNumber.mockResolvedValue(1);
      mockSellingEntityRepo.getOne.mockResolvedValue({
        _id: entityId,
        type: EntityTypeEnum.INDEPENDENT_SELLER,
        primaryOwnerId: sellerId,
        status: EntityStatusEnum.REJECTED,
      });
      mockVerificationDocRepo.getAll.mockResolvedValue([
        {
          documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
          status: VerificationDocumentStatusEnum.PENDING_REVIEW,
        },
        {
          documentType: VerificationDocumentTypeEnum.NATIONAL_ID_BACK,
          status: VerificationDocumentStatusEnum.PENDING_REVIEW,
        },
      ]);
      mockVerificationDocRepo.create.mockResolvedValue({
        _id: new Types.ObjectId(),
        version: 2,
        status: VerificationDocumentStatusEnum.PENDING_REVIEW,
      });

      await service.confirmUpload(user, {
        storageKey: validKey,
        documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
        originalFileName: 'new_front.jpg',
      });

      expect(mockSellingEntityService.invalidateEntityCache).toHaveBeenCalledWith(
        entityId.toString(),
      );
    });

    // Scenario 12: Authoritative self-review guard blocks company member from reviewing company document even if JWT lacks sellingEntityId
    it('TC-B2-12: should block company document review using database authoritative sellingEntityId when JWT lacks it', async () => {
      const companyId = new Types.ObjectId();
      const reviewerUserId = new Types.ObjectId();
      const reviewerJwt = { id: reviewerUserId.toString(), role: RolesEnum.ADMIN }; // No sellingEntityId in JWT!
      const doc = {
        _id: new Types.ObjectId(),
        ownerType: VerificationOwnerTypeEnum.COMPANY,
        ownerId: companyId,
        documentType: VerificationDocumentTypeEnum.COMMERCIAL_REGISTER,
        status: VerificationDocumentStatusEnum.PENDING_REVIEW,
      };

      mockVerificationDocRepo.getOne.mockResolvedValue(doc);
      // Authoritative lookup reveals reviewer belongs to this company
      mockUserRepo.getOne.mockResolvedValue({
        _id: reviewerUserId,
        sellingEntityId: companyId,
      });

      await expect(
        service.reviewDocument(reviewerJwt, doc._id.toString(), { action: ReviewActionEnum.APPROVE }),
      ).rejects.toThrow(ForbiddenException);
    });

    // Scenario 13: Authoritative self-review guard blocks company member from reviewing owner's personal document
    it('TC-B2-13: should block reviewer from reviewing company owner personal ID when affiliated with company', async () => {
      const companyId = new Types.ObjectId();
      const primaryOwnerId = new Types.ObjectId();
      const reviewerUserId = new Types.ObjectId();
      const reviewerJwt = { id: reviewerUserId.toString(), role: RolesEnum.ADMIN };
      const doc = {
        _id: new Types.ObjectId(),
        ownerType: VerificationOwnerTypeEnum.USER,
        ownerId: primaryOwnerId,
        documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
        status: VerificationDocumentStatusEnum.PENDING_REVIEW,
      };

      mockVerificationDocRepo.getOne.mockResolvedValue(doc);
      // Authoritative lookup reveals reviewer belongs to company
      mockUserRepo.getOne.mockResolvedValue({
        _id: reviewerUserId,
        sellingEntityId: companyId,
      });
      // Entity has primaryOwnerId equal to doc ownerId
      mockSellingEntityRepo.getOne.mockResolvedValue({
        _id: companyId,
        primaryOwnerId: primaryOwnerId,
      });

      await expect(
        service.reviewDocument(reviewerJwt, doc._id.toString(), { action: ReviewActionEnum.APPROVE }),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('Batch 2A Security & Transaction Integrity Remediations (LIM-01 to LIM-05)', () => {
    let b2aSession: any;

    beforeEach(() => {
      b2aSession = {
        startTransaction: jest.fn(),
        commitTransaction: jest.fn(),
        abortTransaction: jest.fn(),
        endSession: jest.fn(),
        inTransaction: jest.fn().mockReturnValue(true),
      };
      mockConnection.startSession.mockReturnValue(b2aSession);
      mockSellingEntityService.applyKycVerificationApproval.mockReset();
      mockSellingEntityService.applyKycVerificationApproval.mockResolvedValue({ success: true, affectedUserIds: [] });
      mockSellingEntityService.invalidateEntityCache.mockReset();
      mockSellingEntityService.invalidateEntityCache.mockResolvedValue(undefined);
      mockSellingEntityService.syncUserTokenVersionPostCommit.mockReset();
      mockSellingEntityService.syncUserTokenVersionPostCommit.mockResolvedValue(undefined);
      mockUserRepo.updateOne.mockReset();
      mockUserRepo.updateOne.mockResolvedValue({});
      mockUserRepo.getOne.mockReset();
      mockUserRepo.getOne.mockImplementation((query: any) => {
        const id = query._id || new Types.ObjectId();
        return Promise.resolve({
          _id: id,
          role: RolesEnum.ADMIN,
        });
      });
      mockSellingEntityRepo.getOne.mockReset();
    });

    // LIM-01: Stale JWT claims must not override DB affiliation
    it('TC-B2A-01: JWT Company B vs DB Company A (stale JWT claim blocked)', async () => {
      const companyAId = new Types.ObjectId();
      const companyBId = new Types.ObjectId();
      const reviewerUserId = new Types.ObjectId();
      const reviewerJwt = {
        id: reviewerUserId.toString(),
        role: RolesEnum.ADMIN,
        sellingEntityId: companyBId.toString(), // Stale JWT claim pointing to Company B
      };
      const doc = {
        _id: new Types.ObjectId(),
        ownerType: VerificationOwnerTypeEnum.COMPANY,
        ownerId: companyAId,
        documentType: VerificationDocumentTypeEnum.COMMERCIAL_REGISTER,
        status: VerificationDocumentStatusEnum.PENDING_REVIEW,
      };

      mockVerificationDocRepo.getOne.mockResolvedValue(doc);
      // Authoritative database record proves reviewer belongs to Company A
      mockUserRepo.getOne.mockResolvedValue({
        _id: reviewerUserId,
        sellingEntityId: companyAId,
      });

      await expect(
        service.reviewDocument(reviewerJwt, doc._id.toString(), { action: ReviewActionEnum.APPROVE }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('TC-B2A-02: JWT Company A vs DB clean (stale JWT claim does not block legitimate reviewer)', async () => {
      const companyAId = new Types.ObjectId();
      const reviewerUserId = new Types.ObjectId();
      const reviewerJwt = {
        id: reviewerUserId.toString(),
        role: RolesEnum.ADMIN,
        sellingEntityId: companyAId.toString(), // Stale JWT claim pointing to Company A
      };
      const doc = {
        _id: new Types.ObjectId(),
        ownerType: VerificationOwnerTypeEnum.COMPANY,
        ownerId: companyAId,
        documentType: VerificationDocumentTypeEnum.COMMERCIAL_REGISTER,
        status: VerificationDocumentStatusEnum.PENDING_REVIEW,
      };

      mockVerificationDocRepo.getOne.mockResolvedValue(doc);
      mockVerificationDocRepo.updateOne.mockResolvedValue({
        ...doc,
        status: VerificationDocumentStatusEnum.APPROVED,
      });
      // Authoritative database record proves reviewer has NO affiliation (sellingEntityId: null)
      mockUserRepo.getOne.mockResolvedValue({
        _id: reviewerUserId,
        sellingEntityId: null,
      });
      mockSellingEntityRepo.getOne.mockResolvedValue({
        _id: companyAId,
        type: EntityTypeEnum.COMPANY,
        primaryOwnerId: new Types.ObjectId(),
        status: EntityStatusEnum.PENDING_APPROVAL,
      });

      const result = await service.reviewDocument(reviewerJwt, doc._id.toString(), {
        action: ReviewActionEnum.APPROVE,
      });

      expect(result.status).toBe(VerificationDocumentStatusEnum.APPROVED);
    });

    // LIM-02: Authoritative reviewer resolution fail-closed
    it('TC-B2A-03: Missing reviewer DB record fails closed with UnauthorizedException', async () => {
      const reviewer = { id: new Types.ObjectId().toString(), role: RolesEnum.ADMIN };
      const doc = {
        _id: new Types.ObjectId(),
        ownerType: VerificationOwnerTypeEnum.USER,
        ownerId: new Types.ObjectId(),
        documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
        status: VerificationDocumentStatusEnum.PENDING_REVIEW,
      };

      mockVerificationDocRepo.getOne.mockResolvedValue(doc);
      // DB lookup returns null (deleted or non-existent user record)
      mockUserRepo.getOne.mockResolvedValue(null);

      await expect(
        service.reviewDocument(reviewer, doc._id.toString(), { action: ReviewActionEnum.APPROVE }),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('TC-B2A-04: Reviewer DB lookup error fails closed with UnauthorizedException', async () => {
      const reviewer = { id: new Types.ObjectId().toString(), role: RolesEnum.ADMIN };
      const doc = {
        _id: new Types.ObjectId(),
        ownerType: VerificationOwnerTypeEnum.USER,
        ownerId: new Types.ObjectId(),
        documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
        status: VerificationDocumentStatusEnum.PENDING_REVIEW,
      };

      mockVerificationDocRepo.getOne.mockResolvedValue(doc);
      // DB lookup throws connection/query failure
      mockUserRepo.getOne.mockRejectedValue(new Error('MongoNetworkTimeoutException'));

      await expect(
        service.reviewDocument(reviewer, doc._id.toString(), { action: ReviewActionEnum.APPROVE }),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('TC-B2A-05: Company primary owner reviewing company document is blocked', async () => {
      const companyId = new Types.ObjectId();
      const primaryOwnerId = new Types.ObjectId();
      const reviewer = { id: primaryOwnerId.toString(), role: RolesEnum.ADMIN };
      const doc = {
        _id: new Types.ObjectId(),
        ownerType: VerificationOwnerTypeEnum.COMPANY,
        ownerId: companyId,
        documentType: VerificationDocumentTypeEnum.COMMERCIAL_REGISTER,
        status: VerificationDocumentStatusEnum.PENDING_REVIEW,
      };

      mockVerificationDocRepo.getOne.mockResolvedValue(doc);
      mockUserRepo.getOne.mockResolvedValue({
        _id: primaryOwnerId,
        sellingEntityId: null,
      });
      mockSellingEntityRepo.getOne.mockResolvedValue({
        _id: companyId,
        primaryOwnerId: primaryOwnerId,
        status: EntityStatusEnum.PENDING_APPROVAL,
      });

      await expect(
        service.reviewDocument(reviewer, doc._id.toString(), { action: ReviewActionEnum.APPROVE }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('TC-B2A-06: Company primary owner reviewing employee document is blocked', async () => {
      const companyId = new Types.ObjectId();
      const primaryOwnerId = new Types.ObjectId();
      const employeeUserId = new Types.ObjectId();
      const reviewer = { id: primaryOwnerId.toString(), role: RolesEnum.ADMIN };
      const doc = {
        _id: new Types.ObjectId(),
        ownerType: VerificationOwnerTypeEnum.USER,
        ownerId: employeeUserId,
        documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
        status: VerificationDocumentStatusEnum.PENDING_REVIEW,
      };

      mockVerificationDocRepo.getOne.mockResolvedValue(doc);
      mockUserRepo.getOne.mockImplementation((q: any) => {
        if (q._id.toString() === primaryOwnerId.toString()) {
          return Promise.resolve({ _id: primaryOwnerId, sellingEntityId: null });
        }
        if (q._id.toString() === employeeUserId.toString()) {
          return Promise.resolve({ _id: employeeUserId, sellingEntityId: companyId });
        }
        return Promise.resolve(null);
      });
      mockSellingEntityRepo.getOne.mockImplementation((q: any) => {
        if (q._id?.toString() === companyId.toString() || q.primaryOwnerId?.toString() === employeeUserId.toString()) {
          return Promise.resolve({ _id: companyId, primaryOwnerId: primaryOwnerId });
        }
        return Promise.resolve(null);
      });

      await expect(
        service.reviewDocument(reviewer, doc._id.toString(), { action: ReviewActionEnum.APPROVE }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('TC-B2A-07: Company employee reviewing unrelated company document is allowed', async () => {
      const companyAId = new Types.ObjectId();
      const companyBId = new Types.ObjectId();
      const otherOwnerId = new Types.ObjectId();
      const reviewerUserId = new Types.ObjectId();
      const reviewer = { id: reviewerUserId.toString(), role: RolesEnum.ADMIN };
      const doc = {
        _id: new Types.ObjectId(),
        ownerType: VerificationOwnerTypeEnum.COMPANY,
        ownerId: companyAId,
        documentType: VerificationDocumentTypeEnum.COMMERCIAL_REGISTER,
        status: VerificationDocumentStatusEnum.PENDING_REVIEW,
      };

      mockVerificationDocRepo.getOne.mockResolvedValue(doc);
      mockVerificationDocRepo.updateOne.mockResolvedValue({
        ...doc,
        status: VerificationDocumentStatusEnum.APPROVED,
      });
      // Reviewer belongs to Company B in DB
      mockUserRepo.getOne.mockResolvedValue({
        _id: reviewerUserId,
        sellingEntityId: companyBId,
      });
      // Target document belongs to Company A, owned by otherOwnerId
      mockSellingEntityRepo.getOne.mockResolvedValue({
        _id: companyAId,
        primaryOwnerId: otherOwnerId,
        status: EntityStatusEnum.PENDING_APPROVAL,
      });

      const res = await service.reviewDocument(reviewer, doc._id.toString(), {
        action: ReviewActionEnum.APPROVE,
      });

      expect(res.status).toBe(VerificationDocumentStatusEnum.APPROVED);
    });

    // LIM-03: Atomic Transaction & Rollback
    it('TC-B2A-08: Transaction rollback when applyKycVerificationApproval throws ConflictException', async () => {
      const sellerId = new Types.ObjectId();
      const entityId = new Types.ObjectId();
      const reviewer = { id: new Types.ObjectId().toString(), role: RolesEnum.ADMIN };
      const doc = {
        _id: new Types.ObjectId(),
        ownerType: VerificationOwnerTypeEnum.USER,
        ownerId: sellerId,
        documentType: VerificationDocumentTypeEnum.NATIONAL_ID_BACK,
        status: VerificationDocumentStatusEnum.PENDING_REVIEW,
      };

      mockVerificationDocRepo.getOne.mockResolvedValue(doc);
      mockVerificationDocRepo.updateOne.mockResolvedValue({
        ...doc,
        status: VerificationDocumentStatusEnum.APPROVED,
      });
      mockVerificationDocRepo.findAllActiveByOwner.mockResolvedValue([
        { documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT, status: VerificationDocumentStatusEnum.APPROVED },
        { documentType: VerificationDocumentTypeEnum.NATIONAL_ID_BACK, status: VerificationDocumentStatusEnum.APPROVED },
      ]);
      mockSellingEntityRepo.getOne.mockResolvedValue({
        _id: entityId,
        type: EntityTypeEnum.INDEPENDENT_SELLER,
        status: EntityStatusEnum.PENDING_APPROVAL,
        primaryOwnerId: sellerId,
      });
      mockSellingEntityService.applyKycVerificationApproval.mockRejectedValue(
        new ConflictException('Entity status concurrently modified'),
      );

      await expect(
        service.reviewDocument(reviewer, doc._id.toString(), { action: ReviewActionEnum.APPROVE }),
      ).rejects.toThrow(ConflictException);

      expect(b2aSession.abortTransaction).toHaveBeenCalled();
      expect(b2aSession.commitTransaction).not.toHaveBeenCalled();
      expect(mockSellingEntityService.invalidateEntityCache).not.toHaveBeenCalled();
    });

    it('TC-B2A-09: Same ClientSession across all participating transactional writes', async () => {
      const sellerId = new Types.ObjectId();
      const entityId = new Types.ObjectId();
      const reviewer = { id: new Types.ObjectId().toString(), role: RolesEnum.ADMIN };
      const doc = {
        _id: new Types.ObjectId(),
        ownerType: VerificationOwnerTypeEnum.USER,
        ownerId: sellerId,
        documentType: VerificationDocumentTypeEnum.NATIONAL_ID_BACK,
        status: VerificationDocumentStatusEnum.PENDING_REVIEW,
      };

      mockVerificationDocRepo.getOne.mockResolvedValue(doc);
      mockVerificationDocRepo.updateOne.mockResolvedValue({
        ...doc,
        status: VerificationDocumentStatusEnum.APPROVED,
      });
      mockVerificationDocRepo.findAllActiveByOwner.mockResolvedValue([
        { documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT, status: VerificationDocumentStatusEnum.APPROVED },
        { documentType: VerificationDocumentTypeEnum.NATIONAL_ID_BACK, status: VerificationDocumentStatusEnum.APPROVED },
      ]);
      mockSellingEntityRepo.getOne.mockResolvedValue({
        _id: entityId,
        type: EntityTypeEnum.INDEPENDENT_SELLER,
        status: EntityStatusEnum.PENDING_APPROVAL,
        primaryOwnerId: sellerId,
      });

      await service.reviewDocument(reviewer, doc._id.toString(), { action: ReviewActionEnum.APPROVE });

      // 1. VerificationDocument update received session
      expect(mockVerificationDocRepo.updateOne).toHaveBeenCalledWith(
        { _id: doc._id },
        expect.anything(),
        { session: b2aSession },
      );

      // 2. User sellerProfile update received session
      expect(mockUserRepo.updateOne).toHaveBeenCalledWith(
        { _id: sellerId },
        expect.anything(),
        { session: b2aSession },
      );

      // 3. SellingEntityService applyKycVerificationApproval received exact same session
      expect(mockSellingEntityService.applyKycVerificationApproval).toHaveBeenCalledWith(
        entityId.toString(),
        reviewer.id,
        expect.anything(),
        b2aSession,
      );
    });

    it('TC-B2A-10: No nested transaction when external ClientSession is supplied', async () => {
      const sellerId = new Types.ObjectId();
      const entityId = new Types.ObjectId();
      const reviewer = { id: new Types.ObjectId().toString(), role: RolesEnum.ADMIN };
      const doc = {
        _id: new Types.ObjectId(),
        ownerType: VerificationOwnerTypeEnum.USER,
        ownerId: sellerId,
        documentType: VerificationDocumentTypeEnum.NATIONAL_ID_BACK,
        status: VerificationDocumentStatusEnum.PENDING_REVIEW,
      };

      mockVerificationDocRepo.getOne.mockResolvedValue(doc);
      mockVerificationDocRepo.updateOne.mockResolvedValue({
        ...doc,
        status: VerificationDocumentStatusEnum.APPROVED,
      });
      mockVerificationDocRepo.findAllActiveByOwner.mockResolvedValue([
        { documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT, status: VerificationDocumentStatusEnum.APPROVED },
        { documentType: VerificationDocumentTypeEnum.NATIONAL_ID_BACK, status: VerificationDocumentStatusEnum.APPROVED },
      ]);
      mockSellingEntityRepo.getOne.mockResolvedValue({
        _id: entityId,
        type: EntityTypeEnum.INDEPENDENT_SELLER,
        status: EntityStatusEnum.PENDING_APPROVAL,
        primaryOwnerId: sellerId,
      });

      const externalSession: any = {
        inTransaction: jest.fn().mockReturnValue(true),
        startTransaction: jest.fn(),
        commitTransaction: jest.fn(),
        abortTransaction: jest.fn(),
      };

      mockConnection.startSession.mockClear();

      await service.reviewDocument(
        reviewer,
        doc._id.toString(),
        { action: ReviewActionEnum.APPROVE },
        externalSession,
      );

      // No nested session started
      expect(mockConnection.startSession).not.toHaveBeenCalled();

      // VerificationDoc updated with external session
      expect(mockVerificationDocRepo.updateOne).toHaveBeenCalledWith(
        { _id: doc._id },
        expect.anything(),
        { session: externalSession },
      );

      // Approval delegated with external session
      expect(mockSellingEntityService.applyKycVerificationApproval).toHaveBeenCalledWith(
        entityId.toString(),
        reviewer.id,
        expect.anything(),
        externalSession,
      );

      // Cache invalidation deferred to external caller
      expect(mockSellingEntityService.invalidateEntityCache).not.toHaveBeenCalled();
    });

    // LIM-04: Cache Invalidation Boundary
    it('TC-B2A-11: No cache invalidation before transaction commit', async () => {
      const sellerId = new Types.ObjectId();
      const entityId = new Types.ObjectId();
      const reviewer = { id: new Types.ObjectId().toString(), role: RolesEnum.ADMIN };
      const doc = {
        _id: new Types.ObjectId(),
        ownerType: VerificationOwnerTypeEnum.USER,
        ownerId: sellerId,
        documentType: VerificationDocumentTypeEnum.NATIONAL_ID_BACK,
        status: VerificationDocumentStatusEnum.PENDING_REVIEW,
      };

      mockVerificationDocRepo.getOne.mockResolvedValue(doc);
      mockVerificationDocRepo.updateOne.mockResolvedValue({
        ...doc,
        status: VerificationDocumentStatusEnum.APPROVED,
      });
      mockVerificationDocRepo.findAllActiveByOwner.mockResolvedValue([
        { documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT, status: VerificationDocumentStatusEnum.APPROVED },
        { documentType: VerificationDocumentTypeEnum.NATIONAL_ID_BACK, status: VerificationDocumentStatusEnum.APPROVED },
      ]);
      mockSellingEntityRepo.getOne.mockResolvedValue({
        _id: entityId,
        type: EntityTypeEnum.INDEPENDENT_SELLER,
        status: EntityStatusEnum.PENDING_APPROVAL,
        primaryOwnerId: sellerId,
      });
      mockSellingEntityService.applyKycVerificationApproval.mockRejectedValue(
        new Error('Database write error'),
      );

      await expect(
        service.reviewDocument(reviewer, doc._id.toString(), { action: ReviewActionEnum.APPROVE }),
      ).rejects.toThrow('Database write error');

      expect(b2aSession.commitTransaction).not.toHaveBeenCalled();
      expect(mockSellingEntityService.invalidateEntityCache).not.toHaveBeenCalled();
    });

    it('TC-B2A-12: Cache invalidation after successful transaction commit', async () => {
      const sellerId = new Types.ObjectId();
      const entityId = new Types.ObjectId();
      const reviewer = { id: new Types.ObjectId().toString(), role: RolesEnum.ADMIN };
      const doc = {
        _id: new Types.ObjectId(),
        ownerType: VerificationOwnerTypeEnum.USER,
        ownerId: sellerId,
        documentType: VerificationDocumentTypeEnum.NATIONAL_ID_BACK,
        status: VerificationDocumentStatusEnum.PENDING_REVIEW,
      };

      mockVerificationDocRepo.getOne.mockResolvedValue(doc);
      mockVerificationDocRepo.updateOne.mockResolvedValue({
        ...doc,
        status: VerificationDocumentStatusEnum.APPROVED,
      });
      mockVerificationDocRepo.findAllActiveByOwner.mockResolvedValue([
        { documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT, status: VerificationDocumentStatusEnum.APPROVED },
        { documentType: VerificationDocumentTypeEnum.NATIONAL_ID_BACK, status: VerificationDocumentStatusEnum.APPROVED },
      ]);
      mockSellingEntityRepo.getOne.mockResolvedValue({
        _id: entityId,
        type: EntityTypeEnum.INDEPENDENT_SELLER,
        status: EntityStatusEnum.PENDING_APPROVAL,
        primaryOwnerId: sellerId,
      });

      await service.reviewDocument(reviewer, doc._id.toString(), { action: ReviewActionEnum.APPROVE });

      expect(b2aSession.commitTransaction).toHaveBeenCalled();
      expect(mockSellingEntityService.invalidateEntityCache).toHaveBeenCalledWith(entityId.toString());

      // Assert commit happened before cache invalidation
      const commitOrder = b2aSession.commitTransaction.mock.invocationCallOrder[0];
      const cacheOrder = mockSellingEntityService.invalidateEntityCache.mock.invocationCallOrder[0];
      expect(commitOrder).toBeLessThan(cacheOrder);
    });

    it('TC-B2A-13: Redis failure after commit does not fail review or report rollback', async () => {
      const sellerId = new Types.ObjectId();
      const entityId = new Types.ObjectId();
      const reviewer = { id: new Types.ObjectId().toString(), role: RolesEnum.ADMIN };
      const doc = {
        _id: new Types.ObjectId(),
        ownerType: VerificationOwnerTypeEnum.USER,
        ownerId: sellerId,
        documentType: VerificationDocumentTypeEnum.NATIONAL_ID_BACK,
        status: VerificationDocumentStatusEnum.PENDING_REVIEW,
      };

      mockVerificationDocRepo.getOne.mockResolvedValue(doc);
      mockVerificationDocRepo.updateOne.mockResolvedValue({
        ...doc,
        status: VerificationDocumentStatusEnum.APPROVED,
      });
      mockVerificationDocRepo.findAllActiveByOwner.mockResolvedValue([
        { documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT, status: VerificationDocumentStatusEnum.APPROVED },
        { documentType: VerificationDocumentTypeEnum.NATIONAL_ID_BACK, status: VerificationDocumentStatusEnum.APPROVED },
      ]);
      mockSellingEntityRepo.getOne.mockResolvedValue({
        _id: entityId,
        type: EntityTypeEnum.INDEPENDENT_SELLER,
        status: EntityStatusEnum.PENDING_APPROVAL,
        primaryOwnerId: sellerId,
      });
      mockSellingEntityService.invalidateEntityCache.mockRejectedValue(
        new Error('Redis connection timeout: ECONNREFUSED'),
      );

      const result = await service.reviewDocument(reviewer, doc._id.toString(), {
        action: ReviewActionEnum.APPROVE,
      });

      expect(result.status).toBe(VerificationDocumentStatusEnum.APPROVED);
      expect(b2aSession.commitTransaction).toHaveBeenCalled();
      expect(b2aSession.abortTransaction).not.toHaveBeenCalled();
    });

    it('TC-B2A-14: SellingEntityService.updateStatus skips cache invalidation when session is supplied', async () => {
      const mockSellingEntityRepoLocal = {
        getOne: jest.fn().mockResolvedValue({
          _id: new Types.ObjectId(),
          type: EntityTypeEnum.INDEPENDENT_SELLER,
          status: EntityStatusEnum.PENDING_APPROVAL,
          primaryOwnerId: new Types.ObjectId(),
        }),
        updateOne: jest.fn().mockResolvedValue({
          _id: new Types.ObjectId(),
          status: EntityStatusEnum.APPROVED,
          isVerified: true,
        }),
      };
      const mockUserRepoLocal = {
        getAll: jest.fn().mockResolvedValue([]),
        updateOne: jest.fn().mockResolvedValue({}),
        updateMany: jest.fn().mockResolvedValue({ modifiedCount: 0 }),
      };
      const mockBrandRepoLocal = {
        updateMany: jest.fn().mockResolvedValue({ modifiedCount: 0 }),
      };
      const mockAuditRepoLocal = {
        create: jest.fn().mockResolvedValue({}),
      };
      const mockCacheServiceLocal = {
        del: jest.fn().mockResolvedValue(undefined),
      };

      const seService = new SellingEntityService(
        mockSellingEntityRepoLocal as any,
        mockUserRepoLocal as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        mockBrandRepoLocal as any,
        mockConnection as any,
        mockCacheServiceLocal as any,
        undefined,
        undefined,
        mockAuditRepoLocal as any,
      );

      const invalidateSpy = jest.spyOn(seService, 'invalidateEntityCache');

      const externalSession: any = {
        inTransaction: jest.fn().mockReturnValue(true),
      };

      const result = await seService.updateStatus(
        new Types.ObjectId().toString(),
        {
          status: EntityStatusEnum.APPROVED,
          reason: 'KYC Verification Approved by Admin',
        },
        new Types.ObjectId().toString(),
        undefined,
        {
          workflowOrigin: 'KYC_VERIFICATION',
          isVerified: true,
          verifiedAt: new Date(),
          session: externalSession,
        },
      );

      expect(result.success).toBe(true);
      expect(result.data.status).toBe(EntityStatusEnum.APPROVED);
      expect(invalidateSpy).not.toHaveBeenCalled();
      expect(mockCacheServiceLocal.del).not.toHaveBeenCalled();
    });
  });

  describe('Batch 2B Post-Commit Token Version Synchronization (Finding 2A-01 Remediation)', () => {
    let b2bSession: any;

    beforeEach(() => {
      b2bSession = {
        startTransaction: jest.fn(),
        commitTransaction: jest.fn(),
        abortTransaction: jest.fn(),
        endSession: jest.fn(),
        inTransaction: jest.fn().mockReturnValue(true),
      };
      mockConnection.startSession.mockReturnValue(b2bSession);
      mockSellingEntityService.applyKycVerificationApproval.mockReset();
      mockSellingEntityService.applyKycVerificationApproval.mockResolvedValue({ success: true, affectedUserIds: [] });
      mockSellingEntityService.invalidateEntityCache.mockReset();
      mockSellingEntityService.invalidateEntityCache.mockResolvedValue(undefined);
      mockSellingEntityService.syncUserTokenVersionPostCommit.mockReset();
      mockSellingEntityService.syncUserTokenVersionPostCommit.mockResolvedValue(undefined);
      mockUserRepo.updateOne.mockReset();
      mockUserRepo.updateOne.mockResolvedValue({});
      mockUserRepo.getOne.mockReset();
      mockUserRepo.getOne.mockImplementation((query: any) => {
        const id = query._id || new Types.ObjectId();
        return Promise.resolve({
          _id: id,
          role: RolesEnum.ADMIN,
        });
      });
      mockSellingEntityRepo.getOne.mockReset();
    });

    // =========================================================================
    // Test Group A — Exact User ID Propagation
    // =========================================================================
    describe('Test Group A — Exact User ID Propagation', () => {
      it('TC-B2B-01: updateStatus returns exact associatedUserIds used in MongoDB tokenVersion increment', async () => {
        const primaryOwnerId = new Types.ObjectId();
        const employeeId = new Types.ObjectId();
        const entityId = new Types.ObjectId();
        const mockSellingEntityRepoLocal = {
          getOne: jest.fn().mockResolvedValue({
            _id: entityId,
            type: EntityTypeEnum.COMPANY,
            status: EntityStatusEnum.PENDING_APPROVAL,
            primaryOwnerId,
          }),
          updateOne: jest.fn().mockResolvedValue({
            _id: entityId,
            status: EntityStatusEnum.APPROVED,
            isVerified: true,
          }),
        };
        const mockUserRepoLocal = {
          getAll: jest.fn().mockResolvedValue([{ _id: employeeId, sellingEntityId: entityId }]),
          updateOne: jest.fn().mockResolvedValue({}),
          updateMany: jest.fn().mockResolvedValue({ modifiedCount: 2 }),
        };
        const mockBrandRepoLocal = {
          updateMany: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
        };
        const mockAuditRepoLocal = {
          create: jest.fn().mockResolvedValue({}),
        };

        const seService = new SellingEntityService(
          mockSellingEntityRepoLocal as any,
          mockUserRepoLocal as any,
          {} as any,
          {} as any,
          {} as any,
          {} as any,
          {} as any,
          {} as any,
          mockBrandRepoLocal as any,
          mockConnection as any,
          { del: jest.fn() } as any,
          undefined,
          undefined,
          mockAuditRepoLocal as any,
        );

        const result = await seService.updateStatus(
          entityId.toString(),
          { status: EntityStatusEnum.APPROVED, reason: 'KYC Approved' },
          new Types.ObjectId().toString(),
          undefined,
          { workflowOrigin: 'KYC_VERIFICATION', isVerified: true, verifiedAt: new Date() },
        );

        expect(result.success).toBe(true);
        expect(result.affectedUserIds).toEqual([
          primaryOwnerId.toString(),
          employeeId.toString(),
        ]);

        // Verify updateMany inside MongoDB received the exact same IDs
        expect(mockUserRepoLocal.updateMany).toHaveBeenCalledWith(
          { _id: { $in: [expect.any(Types.ObjectId), expect.any(Types.ObjectId)] } },
          { $inc: { tokenVersion: 1 } },
          expect.anything(),
        );
      });

      it('TC-B2B-02: primary owner is included when eligible', async () => {
        const primaryOwnerId = new Types.ObjectId();
        const entityId = new Types.ObjectId();
        const mockSellingEntityRepoLocal = {
          getOne: jest.fn().mockResolvedValue({
            _id: entityId,
            type: EntityTypeEnum.INDEPENDENT_SELLER,
            status: EntityStatusEnum.PENDING_APPROVAL,
            primaryOwnerId,
          }),
          updateOne: jest.fn().mockResolvedValue({ _id: entityId, status: EntityStatusEnum.APPROVED }),
        };
        const mockUserRepoLocal = {
          getAll: jest.fn().mockResolvedValue([]),
          updateOne: jest.fn().mockResolvedValue({}),
          updateMany: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
        };

        const seService = new SellingEntityService(
          mockSellingEntityRepoLocal as any,
          mockUserRepoLocal as any,
          {} as any,
          {} as any,
          {} as any,
          {} as any,
          {} as any,
          {} as any,
          { updateMany: jest.fn() } as any,
          mockConnection as any,
          { del: jest.fn() } as any,
          undefined,
          undefined,
          { create: jest.fn() } as any,
        );

        const result = await seService.updateStatus(
          entityId.toString(),
          { status: EntityStatusEnum.APPROVED, reason: 'Approved' },
          new Types.ObjectId().toString(),
          undefined,
          { workflowOrigin: 'KYC_VERIFICATION', isVerified: true, verifiedAt: new Date() },
        );

        expect(result.affectedUserIds).toEqual([primaryOwnerId.toString()]);
      });

      it('TC-B2B-03: associated employees are included alongside primary owner', async () => {
        const primaryOwnerId = new Types.ObjectId();
        const emp1 = new Types.ObjectId();
        const emp2 = new Types.ObjectId();
        const entityId = new Types.ObjectId();
        const mockSellingEntityRepoLocal = {
          getOne: jest.fn().mockResolvedValue({
            _id: entityId,
            type: EntityTypeEnum.COMPANY,
            status: EntityStatusEnum.PENDING_APPROVAL,
            primaryOwnerId,
          }),
          updateOne: jest.fn().mockResolvedValue({ _id: entityId, status: EntityStatusEnum.APPROVED }),
        };
        const mockUserRepoLocal = {
          getAll: jest.fn().mockResolvedValue([
            { _id: emp1, sellingEntityId: entityId },
            { _id: emp2, sellingEntityId: entityId },
          ]),
          updateOne: jest.fn().mockResolvedValue({}),
          updateMany: jest.fn().mockResolvedValue({ modifiedCount: 3 }),
        };

        const seService = new SellingEntityService(
          mockSellingEntityRepoLocal as any,
          mockUserRepoLocal as any,
          {} as any,
          {} as any,
          {} as any,
          {} as any,
          {} as any,
          {} as any,
          { updateMany: jest.fn() } as any,
          mockConnection as any,
          { del: jest.fn() } as any,
          undefined,
          undefined,
          { create: jest.fn() } as any,
        );

        const result = await seService.updateStatus(
          entityId.toString(),
          { status: EntityStatusEnum.APPROVED, reason: 'Approved' },
          new Types.ObjectId().toString(),
          undefined,
          { workflowOrigin: 'KYC_VERIFICATION', isVerified: true, verifiedAt: new Date() },
        );

        expect(result.affectedUserIds).toEqual([
          primaryOwnerId.toString(),
          emp1.toString(),
          emp2.toString(),
        ]);
      });

      it('TC-B2B-04: no tokenVersion increment means an empty affected-user list', async () => {
        const primaryOwnerId = new Types.ObjectId();
        const entityId = new Types.ObjectId();
        const mockSellingEntityRepoLocal = {
          getOne: jest.fn().mockResolvedValue({
            _id: entityId,
            type: EntityTypeEnum.INDEPENDENT_SELLER,
            status: EntityStatusEnum.REJECTED,
            primaryOwnerId,
          }),
          updateOne: jest.fn().mockResolvedValue({ _id: entityId, status: EntityStatusEnum.PENDING_APPROVAL }),
        };
        const mockUserRepoLocal = {
          getAll: jest.fn().mockResolvedValue([]),
          updateOne: jest.fn().mockResolvedValue({}),
          updateMany: jest.fn().mockResolvedValue({ modifiedCount: 0 }),
        };

        const seService = new SellingEntityService(
          mockSellingEntityRepoLocal as any,
          mockUserRepoLocal as any,
          {} as any,
          {} as any,
          {} as any,
          {} as any,
          {} as any,
          {} as any,
          { updateMany: jest.fn() } as any,
          mockConnection as any,
          { del: jest.fn() } as any,
          undefined,
          undefined,
          { create: jest.fn() } as any,
        );

        // KYC Resubmission: shouldIncrementTokenVersion is false
        const result = await seService.updateStatus(
          entityId.toString(),
          { status: EntityStatusEnum.PENDING_APPROVAL, reason: 'Resubmitted' },
          primaryOwnerId.toString(),
          undefined,
          { workflowOrigin: 'KYC_RESUBMISSION' },
        );

        expect(result.affectedUserIds).toEqual([]);
        expect(mockUserRepoLocal.updateMany).not.toHaveBeenCalled();
      });

      it('TC-B2B-05: no-op transitions return an empty affected-user list without DB writes', async () => {
        const entityId = new Types.ObjectId();
        const primaryOwnerId = new Types.ObjectId();
        const mockSellingEntityRepoLocal = {
          getOne: jest.fn().mockResolvedValue({
            _id: entityId,
            status: EntityStatusEnum.APPROVED,
            primaryOwnerId,
          }),
          updateOne: jest.fn(),
        };
        const mockUserRepoLocal = {
          getAll: jest.fn(),
          updateMany: jest.fn(),
        };

        const seService = new SellingEntityService(
          mockSellingEntityRepoLocal as any,
          mockUserRepoLocal as any,
          {} as any,
          {} as any,
          {} as any,
          {} as any,
          {} as any,
          {} as any,
          {} as any,
          mockConnection as any,
        );

        const result = await seService.updateStatus(
          entityId.toString(),
          { status: EntityStatusEnum.APPROVED, reason: 'Already approved' },
          new Types.ObjectId().toString(),
        );

        expect(result.noop).toBe(true);
        expect(result.affectedUserIds).toEqual([]);
        expect(mockSellingEntityRepoLocal.updateOne).not.toHaveBeenCalled();
        expect(mockUserRepoLocal.updateMany).not.toHaveBeenCalled();
      });
    });

    // =========================================================================
    // Test Group B — Post-Commit Redis Synchronization
    // =========================================================================
    describe('Test Group B — Post-Commit Redis Synchronization', () => {
      it('TC-B2B-06: successful KYC approval commits MongoDB before first call to syncUserTokenVersionPostCommit', async () => {
        const sellerId = new Types.ObjectId();
        const entityId = new Types.ObjectId();
        const reviewer = { id: new Types.ObjectId().toString(), role: RolesEnum.ADMIN };
        const doc = {
          _id: new Types.ObjectId(),
          ownerType: VerificationOwnerTypeEnum.USER,
          ownerId: sellerId,
          documentType: VerificationDocumentTypeEnum.NATIONAL_ID_BACK,
          status: VerificationDocumentStatusEnum.PENDING_REVIEW,
        };

        mockVerificationDocRepo.getOne.mockResolvedValue(doc);
        mockVerificationDocRepo.updateOne.mockResolvedValue({ ...doc, status: VerificationDocumentStatusEnum.APPROVED });
        mockVerificationDocRepo.findAllActiveByOwner.mockResolvedValue([
          { documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT, status: VerificationDocumentStatusEnum.APPROVED },
          { documentType: VerificationDocumentTypeEnum.NATIONAL_ID_BACK, status: VerificationDocumentStatusEnum.APPROVED },
        ]);
        mockSellingEntityRepo.getOne.mockResolvedValue({
          _id: entityId,
          type: EntityTypeEnum.INDEPENDENT_SELLER,
          status: EntityStatusEnum.PENDING_APPROVAL,
          primaryOwnerId: sellerId,
        });
        mockSellingEntityService.applyKycVerificationApproval.mockResolvedValue({
          success: true,
          affectedUserIds: [sellerId.toString()],
        });

        await service.reviewDocument(reviewer, doc._id.toString(), { action: ReviewActionEnum.APPROVE });

        expect(b2bSession.commitTransaction).toHaveBeenCalled();
        expect(mockSellingEntityService.syncUserTokenVersionPostCommit).toHaveBeenCalledWith(sellerId.toString());

        // Verify ordering: commitTransaction BEFORE syncUserTokenVersionPostCommit
        const commitOrder = b2bSession.commitTransaction.mock.invocationCallOrder[0];
        const syncOrder = mockSellingEntityService.syncUserTokenVersionPostCommit.mock.invocationCallOrder[0];
        expect(commitOrder).toBeLessThan(syncOrder);
      });

      it('TC-B2B-07: every affected user is synchronized exactly once', async () => {
        const companyId = new Types.ObjectId();
        const ownerId = new Types.ObjectId();
        const empId = new Types.ObjectId();
        const reviewer = { id: new Types.ObjectId().toString(), role: RolesEnum.ADMIN };
        const doc = {
          _id: new Types.ObjectId(),
          ownerType: VerificationOwnerTypeEnum.COMPANY,
          ownerId: companyId,
          documentType: VerificationDocumentTypeEnum.COMMERCIAL_REGISTER,
          status: VerificationDocumentStatusEnum.PENDING_REVIEW,
        };

        mockVerificationDocRepo.getOne.mockResolvedValue(doc);
        mockVerificationDocRepo.updateOne.mockResolvedValue({ ...doc, status: VerificationDocumentStatusEnum.APPROVED });
        mockVerificationDocRepo.findAllActiveByOwner.mockImplementation((ownerType: VerificationOwnerTypeEnum) => {
          if (ownerType === VerificationOwnerTypeEnum.COMPANY) {
            return Promise.resolve([
              { documentType: VerificationDocumentTypeEnum.COMMERCIAL_REGISTER, status: VerificationDocumentStatusEnum.APPROVED },
            ]);
          }
          return Promise.resolve([
            { documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT, status: VerificationDocumentStatusEnum.APPROVED },
            { documentType: VerificationDocumentTypeEnum.NATIONAL_ID_BACK, status: VerificationDocumentStatusEnum.APPROVED },
          ]);
        });
        mockSellingEntityRepo.getOne.mockResolvedValue({
          _id: companyId,
          type: EntityTypeEnum.COMPANY,
          primaryOwnerId: ownerId,
          status: EntityStatusEnum.PENDING_APPROVAL,
        });
        mockSellingEntityService.applyKycVerificationApproval.mockResolvedValue({
          success: true,
          affectedUserIds: [ownerId.toString(), empId.toString()],
        });

        await service.reviewDocument(reviewer, doc._id.toString(), { action: ReviewActionEnum.APPROVE });

        expect(mockSellingEntityService.syncUserTokenVersionPostCommit).toHaveBeenCalledTimes(2);
        expect(mockSellingEntityService.syncUserTokenVersionPostCommit).toHaveBeenCalledWith(ownerId.toString());
        expect(mockSellingEntityService.syncUserTokenVersionPostCommit).toHaveBeenCalledWith(empId.toString());
      });

      it('TC-B2B-08: entity cache invalidation remains post-commit alongside tokenVersion sync', async () => {
        const sellerId = new Types.ObjectId();
        const entityId = new Types.ObjectId();
        const reviewer = { id: new Types.ObjectId().toString(), role: RolesEnum.ADMIN };
        const doc = {
          _id: new Types.ObjectId(),
          ownerType: VerificationOwnerTypeEnum.USER,
          ownerId: sellerId,
          documentType: VerificationDocumentTypeEnum.NATIONAL_ID_BACK,
          status: VerificationDocumentStatusEnum.PENDING_REVIEW,
        };

        mockVerificationDocRepo.getOne.mockResolvedValue(doc);
        mockVerificationDocRepo.updateOne.mockResolvedValue({ ...doc, status: VerificationDocumentStatusEnum.APPROVED });
        mockVerificationDocRepo.findAllActiveByOwner.mockResolvedValue([
          { documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT, status: VerificationDocumentStatusEnum.APPROVED },
          { documentType: VerificationDocumentTypeEnum.NATIONAL_ID_BACK, status: VerificationDocumentStatusEnum.APPROVED },
        ]);
        mockSellingEntityRepo.getOne.mockResolvedValue({
          _id: entityId,
          type: EntityTypeEnum.INDEPENDENT_SELLER,
          status: EntityStatusEnum.PENDING_APPROVAL,
          primaryOwnerId: sellerId,
        });
        mockSellingEntityService.applyKycVerificationApproval.mockResolvedValue({
          success: true,
          affectedUserIds: [sellerId.toString()],
        });

        await service.reviewDocument(reviewer, doc._id.toString(), { action: ReviewActionEnum.APPROVE });

        expect(b2bSession.commitTransaction).toHaveBeenCalled();
        const commitOrder = b2bSession.commitTransaction.mock.invocationCallOrder[0];
        const cacheOrder = mockSellingEntityService.invalidateEntityCache.mock.invocationCallOrder[0];
        const syncOrder = mockSellingEntityService.syncUserTokenVersionPostCommit.mock.invocationCallOrder[0];

        expect(commitOrder).toBeLessThan(cacheOrder);
        expect(commitOrder).toBeLessThan(syncOrder);
      });

      it('TC-B2B-09: Redis synchronization failure for one user does not prevent attempts for other users', async () => {
        const companyId = new Types.ObjectId();
        const ownerId = new Types.ObjectId();
        const empId = new Types.ObjectId();
        const reviewer = { id: new Types.ObjectId().toString(), role: RolesEnum.ADMIN };
        const doc = {
          _id: new Types.ObjectId(),
          ownerType: VerificationOwnerTypeEnum.COMPANY,
          ownerId: companyId,
          documentType: VerificationDocumentTypeEnum.COMMERCIAL_REGISTER,
          status: VerificationDocumentStatusEnum.PENDING_REVIEW,
        };

        mockVerificationDocRepo.getOne.mockResolvedValue(doc);
        mockVerificationDocRepo.updateOne.mockResolvedValue({ ...doc, status: VerificationDocumentStatusEnum.APPROVED });
        mockVerificationDocRepo.findAllActiveByOwner.mockImplementation((ownerType: VerificationOwnerTypeEnum) => {
          if (ownerType === VerificationOwnerTypeEnum.COMPANY) {
            return Promise.resolve([
              { documentType: VerificationDocumentTypeEnum.COMMERCIAL_REGISTER, status: VerificationDocumentStatusEnum.APPROVED },
            ]);
          }
          return Promise.resolve([
            { documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT, status: VerificationDocumentStatusEnum.APPROVED },
            { documentType: VerificationDocumentTypeEnum.NATIONAL_ID_BACK, status: VerificationDocumentStatusEnum.APPROVED },
          ]);
        });
        mockSellingEntityRepo.getOne.mockResolvedValue({
          _id: companyId,
          type: EntityTypeEnum.COMPANY,
          primaryOwnerId: ownerId,
          status: EntityStatusEnum.PENDING_APPROVAL,
        });
        mockSellingEntityService.applyKycVerificationApproval.mockResolvedValue({
          success: true,
          affectedUserIds: [ownerId.toString(), empId.toString()],
        });

        // Fail first user's sync with Redis timeout
        mockSellingEntityService.syncUserTokenVersionPostCommit
          .mockRejectedValueOnce(new Error('Redis connection timeout for user 1'))
          .mockResolvedValueOnce(undefined);

        const result = await service.reviewDocument(reviewer, doc._id.toString(), { action: ReviewActionEnum.APPROVE });

        expect(result.status).toBe(VerificationDocumentStatusEnum.APPROVED);
        // Both users were attempted
        expect(mockSellingEntityService.syncUserTokenVersionPostCommit).toHaveBeenCalledWith(ownerId.toString());
        expect(mockSellingEntityService.syncUserTokenVersionPostCommit).toHaveBeenCalledWith(empId.toString());
      });

      it('TC-B2B-10: Redis synchronization failure does not convert a successful MongoDB commit into reported failure', async () => {
        const sellerId = new Types.ObjectId();
        const entityId = new Types.ObjectId();
        const reviewer = { id: new Types.ObjectId().toString(), role: RolesEnum.ADMIN };
        const doc = {
          _id: new Types.ObjectId(),
          ownerType: VerificationOwnerTypeEnum.USER,
          ownerId: sellerId,
          documentType: VerificationDocumentTypeEnum.NATIONAL_ID_BACK,
          status: VerificationDocumentStatusEnum.PENDING_REVIEW,
        };

        mockVerificationDocRepo.getOne.mockResolvedValue(doc);
        mockVerificationDocRepo.updateOne.mockResolvedValue({ ...doc, status: VerificationDocumentStatusEnum.APPROVED });
        mockVerificationDocRepo.findAllActiveByOwner.mockResolvedValue([
          { documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT, status: VerificationDocumentStatusEnum.APPROVED },
          { documentType: VerificationDocumentTypeEnum.NATIONAL_ID_BACK, status: VerificationDocumentStatusEnum.APPROVED },
        ]);
        mockSellingEntityRepo.getOne.mockResolvedValue({
          _id: entityId,
          type: EntityTypeEnum.INDEPENDENT_SELLER,
          status: EntityStatusEnum.PENDING_APPROVAL,
          primaryOwnerId: sellerId,
        });
        mockSellingEntityService.applyKycVerificationApproval.mockResolvedValue({
          success: true,
          affectedUserIds: [sellerId.toString()],
        });

        // Entire Redis cluster down
        mockSellingEntityService.syncUserTokenVersionPostCommit.mockRejectedValue(
          new Error('ECONNREFUSED: Redis offline'),
        );
        mockSellingEntityService.invalidateEntityCache.mockRejectedValue(
          new Error('ECONNREFUSED: Redis offline'),
        );

        const result = await service.reviewDocument(reviewer, doc._id.toString(), { action: ReviewActionEnum.APPROVE });

        expect(result.status).toBe(VerificationDocumentStatusEnum.APPROVED);
        expect(b2bSession.commitTransaction).toHaveBeenCalled();
        expect(b2bSession.abortTransaction).not.toHaveBeenCalled();
      });

      it('TC-B2B-11: no Redis token synchronization occurs when MongoDB transaction aborts', async () => {
        const sellerId = new Types.ObjectId();
        const entityId = new Types.ObjectId();
        const reviewer = { id: new Types.ObjectId().toString(), role: RolesEnum.ADMIN };
        const doc = {
          _id: new Types.ObjectId(),
          ownerType: VerificationOwnerTypeEnum.USER,
          ownerId: sellerId,
          documentType: VerificationDocumentTypeEnum.NATIONAL_ID_BACK,
          status: VerificationDocumentStatusEnum.PENDING_REVIEW,
        };

        mockVerificationDocRepo.getOne.mockResolvedValue(doc);
        mockVerificationDocRepo.updateOne.mockResolvedValue({ ...doc, status: VerificationDocumentStatusEnum.APPROVED });
        mockVerificationDocRepo.findAllActiveByOwner.mockResolvedValue([
          { documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT, status: VerificationDocumentStatusEnum.APPROVED },
          { documentType: VerificationDocumentTypeEnum.NATIONAL_ID_BACK, status: VerificationDocumentStatusEnum.APPROVED },
        ]);
        mockSellingEntityRepo.getOne.mockResolvedValue({
          _id: entityId,
          type: EntityTypeEnum.INDEPENDENT_SELLER,
          status: EntityStatusEnum.PENDING_APPROVAL,
          primaryOwnerId: sellerId,
        });
        mockSellingEntityService.applyKycVerificationApproval.mockRejectedValue(
          new ConflictException('Concurrent entity modification'),
        );

        await expect(
          service.reviewDocument(reviewer, doc._id.toString(), { action: ReviewActionEnum.APPROVE }),
        ).rejects.toThrow(ConflictException);

        expect(b2bSession.abortTransaction).toHaveBeenCalled();
        expect(b2bSession.commitTransaction).not.toHaveBeenCalled();
        expect(mockSellingEntityService.syncUserTokenVersionPostCommit).not.toHaveBeenCalled();
        expect(mockSellingEntityService.invalidateEntityCache).not.toHaveBeenCalled();
      });

      it('TC-B2B-12: no Redis token synchronization occurs before transaction commit', async () => {
        const sellerId = new Types.ObjectId();
        const entityId = new Types.ObjectId();
        const reviewer = { id: new Types.ObjectId().toString(), role: RolesEnum.ADMIN };
        const doc = {
          _id: new Types.ObjectId(),
          ownerType: VerificationOwnerTypeEnum.USER,
          ownerId: sellerId,
          documentType: VerificationDocumentTypeEnum.NATIONAL_ID_BACK,
          status: VerificationDocumentStatusEnum.PENDING_REVIEW,
        };

        mockVerificationDocRepo.getOne.mockResolvedValue(doc);
        mockVerificationDocRepo.updateOne.mockResolvedValue({ ...doc, status: VerificationDocumentStatusEnum.APPROVED });
        mockVerificationDocRepo.findAllActiveByOwner.mockResolvedValue([
          { documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT, status: VerificationDocumentStatusEnum.APPROVED },
          { documentType: VerificationDocumentTypeEnum.NATIONAL_ID_BACK, status: VerificationDocumentStatusEnum.APPROVED },
        ]);
        mockSellingEntityRepo.getOne.mockResolvedValue({
          _id: entityId,
          type: EntityTypeEnum.INDEPENDENT_SELLER,
          status: EntityStatusEnum.PENDING_APPROVAL,
          primaryOwnerId: sellerId,
        });

        let syncCalledBeforeCommit = false;
        b2bSession.commitTransaction.mockImplementation(() => {
          if (mockSellingEntityService.syncUserTokenVersionPostCommit.mock.calls.length > 0) {
            syncCalledBeforeCommit = true;
          }
          return Promise.resolve();
        });

        mockSellingEntityService.applyKycVerificationApproval.mockResolvedValue({
          success: true,
          affectedUserIds: [sellerId.toString()],
        });

        await service.reviewDocument(reviewer, doc._id.toString(), { action: ReviewActionEnum.APPROVE });

        expect(syncCalledBeforeCommit).toBe(false);
        expect(mockSellingEntityService.syncUserTokenVersionPostCommit).toHaveBeenCalledWith(sellerId.toString());
      });
    });

    // =========================================================================
    // Test Group C — Transaction Ownership
    // =========================================================================
    describe('Test Group C — Transaction Ownership', () => {
      it('TC-B2B-13: standard HTTP path owns exactly one transaction', async () => {
        const sellerId = new Types.ObjectId();
        const reviewer = { id: new Types.ObjectId().toString(), role: RolesEnum.ADMIN };
        const doc = {
          _id: new Types.ObjectId(),
          ownerType: VerificationOwnerTypeEnum.USER,
          ownerId: sellerId,
          documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
          status: VerificationDocumentStatusEnum.PENDING_REVIEW,
        };

        mockVerificationDocRepo.getOne.mockResolvedValue(doc);
        mockVerificationDocRepo.updateOne.mockResolvedValue({ ...doc, status: VerificationDocumentStatusEnum.APPROVED });
        mockVerificationDocRepo.findAllActiveByOwner.mockResolvedValue([
          { documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT, status: VerificationDocumentStatusEnum.APPROVED },
        ]);

        mockConnection.startSession.mockClear();

        await service.reviewDocument(reviewer, doc._id.toString(), { action: ReviewActionEnum.APPROVE });

        expect(mockConnection.startSession).toHaveBeenCalledTimes(1);
        expect(b2bSession.startTransaction).toHaveBeenCalledTimes(1);
        expect(b2bSession.commitTransaction).toHaveBeenCalledTimes(1);
      });

      it('TC-B2B-14: external-session path does not commit or abort caller session', async () => {
        const sellerId = new Types.ObjectId();
        const reviewer = { id: new Types.ObjectId().toString(), role: RolesEnum.ADMIN };
        const doc = {
          _id: new Types.ObjectId(),
          ownerType: VerificationOwnerTypeEnum.USER,
          ownerId: sellerId,
          documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
          status: VerificationDocumentStatusEnum.PENDING_REVIEW,
        };

        mockVerificationDocRepo.getOne.mockResolvedValue(doc);
        mockVerificationDocRepo.updateOne.mockResolvedValue({ ...doc, status: VerificationDocumentStatusEnum.APPROVED });
        mockVerificationDocRepo.findAllActiveByOwner.mockResolvedValue([
          { documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT, status: VerificationDocumentStatusEnum.APPROVED },
        ]);

        const externalSession: any = {
          inTransaction: jest.fn().mockReturnValue(true),
          startTransaction: jest.fn(),
          commitTransaction: jest.fn(),
          abortTransaction: jest.fn(),
        };

        await service.reviewDocument(
          reviewer,
          doc._id.toString(),
          { action: ReviewActionEnum.APPROVE },
          externalSession,
        );

        expect(externalSession.commitTransaction).not.toHaveBeenCalled();
        expect(externalSession.abortTransaction).not.toHaveBeenCalled();
      });

      it('TC-B2B-15: external-session path does not perform Redis synchronization before external owner commits', async () => {
        const sellerId = new Types.ObjectId();
        const entityId = new Types.ObjectId();
        const reviewer = { id: new Types.ObjectId().toString(), role: RolesEnum.ADMIN };
        const doc = {
          _id: new Types.ObjectId(),
          ownerType: VerificationOwnerTypeEnum.USER,
          ownerId: sellerId,
          documentType: VerificationDocumentTypeEnum.NATIONAL_ID_BACK,
          status: VerificationDocumentStatusEnum.PENDING_REVIEW,
        };

        mockVerificationDocRepo.getOne.mockResolvedValue(doc);
        mockVerificationDocRepo.updateOne.mockResolvedValue({ ...doc, status: VerificationDocumentStatusEnum.APPROVED });
        mockVerificationDocRepo.findAllActiveByOwner.mockResolvedValue([
          { documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT, status: VerificationDocumentStatusEnum.APPROVED },
          { documentType: VerificationDocumentTypeEnum.NATIONAL_ID_BACK, status: VerificationDocumentStatusEnum.APPROVED },
        ]);
        mockSellingEntityRepo.getOne.mockResolvedValue({
          _id: entityId,
          type: EntityTypeEnum.INDEPENDENT_SELLER,
          status: EntityStatusEnum.PENDING_APPROVAL,
          primaryOwnerId: sellerId,
        });
        mockSellingEntityService.applyKycVerificationApproval.mockResolvedValue({
          success: true,
          affectedUserIds: [sellerId.toString()],
        });

        const externalSession: any = {
          inTransaction: jest.fn().mockReturnValue(true),
          startTransaction: jest.fn(),
          commitTransaction: jest.fn(),
          abortTransaction: jest.fn(),
        };

        await service.reviewDocument(
          reviewer,
          doc._id.toString(),
          { action: ReviewActionEnum.APPROVE },
          externalSession,
        );

        // Redis token sync and cache invalidation are deferred to external caller
        expect(mockSellingEntityService.syncUserTokenVersionPostCommit).not.toHaveBeenCalled();
        expect(mockSellingEntityService.invalidateEntityCache).not.toHaveBeenCalled();
      });

      it('TC-B2B-16: no nested transaction is introduced when external session is provided', async () => {
        const sellerId = new Types.ObjectId();
        const reviewer = { id: new Types.ObjectId().toString(), role: RolesEnum.ADMIN };
        const doc = {
          _id: new Types.ObjectId(),
          ownerType: VerificationOwnerTypeEnum.USER,
          ownerId: sellerId,
          documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
          status: VerificationDocumentStatusEnum.PENDING_REVIEW,
        };

        mockVerificationDocRepo.getOne.mockResolvedValue(doc);
        mockVerificationDocRepo.updateOne.mockResolvedValue({ ...doc, status: VerificationDocumentStatusEnum.APPROVED });
        mockVerificationDocRepo.findAllActiveByOwner.mockResolvedValue([]);

        const externalSession: any = {
          inTransaction: jest.fn().mockReturnValue(true),
        };

        mockConnection.startSession.mockClear();

        await service.reviewDocument(
          reviewer,
          doc._id.toString(),
          { action: ReviewActionEnum.APPROVE },
          externalSession,
        );

        expect(mockConnection.startSession).not.toHaveBeenCalled();
      });
    });

    // =========================================================================
    // Test Group D — KYC Resubmission Regression
    // =========================================================================
    describe('Test Group D — KYC Resubmission Regression', () => {
      it('TC-B2B-17: confirmUpload does not increment tokenVersion for KYC resubmission', async () => {
        const sellerId = new Types.ObjectId();
        const entityId = new Types.ObjectId();
        const user = { id: sellerId.toString(), role: RolesEnum.SELLER, sellingEntityId: entityId.toString() };
        const validKey = `verification-docs/USER/${sellerId}/NATIONAL_ID_FRONT/1794000000_uuid.jpg`;

        mockFileUploadsService.headObject.mockResolvedValue({ contentLength: 1024, contentType: 'image/jpeg' });
        mockVerificationDocRepo.demotePreviousVersions.mockResolvedValue(undefined);
        mockVerificationDocRepo.getLatestVersionNumber.mockResolvedValue(1);
        mockSellingEntityRepo.getOne.mockResolvedValue({
          _id: entityId,
          type: EntityTypeEnum.INDEPENDENT_SELLER,
          primaryOwnerId: sellerId,
          status: EntityStatusEnum.REJECTED,
        });
        mockVerificationDocRepo.getAll.mockResolvedValue([
          { documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT, status: VerificationDocumentStatusEnum.PENDING_REVIEW },
          { documentType: VerificationDocumentTypeEnum.NATIONAL_ID_BACK, status: VerificationDocumentStatusEnum.PENDING_REVIEW },
        ]);
        mockVerificationDocRepo.create.mockResolvedValue({
          _id: new Types.ObjectId(),
          version: 2,
          status: VerificationDocumentStatusEnum.PENDING_REVIEW,
        });

        await service.confirmUpload(user, {
          storageKey: validKey,
          documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
          originalFileName: 'new_front.jpg',
        });

        // handleKycResubmission called
        expect(mockSellingEntityService.handleKycResubmission).toHaveBeenCalledWith(
          entityId.toString(),
          user.id,
          b2bSession,
        );
        // confirmUpload does NOT increment tokenVersion
        expect(mockUserRepo.updateMany).not.toHaveBeenCalled();
      });

      it('TC-B2B-18: confirmUpload does not invoke syncUserTokenVersionPostCommit', async () => {
        const sellerId = new Types.ObjectId();
        const entityId = new Types.ObjectId();
        const user = { id: sellerId.toString(), role: RolesEnum.SELLER, sellingEntityId: entityId.toString() };
        const validKey = `verification-docs/USER/${sellerId}/NATIONAL_ID_FRONT/1794000000_uuid.jpg`;

        mockFileUploadsService.headObject.mockResolvedValue({ contentLength: 1024, contentType: 'image/jpeg' });
        mockVerificationDocRepo.demotePreviousVersions.mockResolvedValue(undefined);
        mockVerificationDocRepo.getLatestVersionNumber.mockResolvedValue(1);
        mockSellingEntityRepo.getOne.mockResolvedValue({
          _id: entityId,
          type: EntityTypeEnum.INDEPENDENT_SELLER,
          primaryOwnerId: sellerId,
          status: EntityStatusEnum.REJECTED,
        });
        mockVerificationDocRepo.getAll.mockResolvedValue([
          { documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT, status: VerificationDocumentStatusEnum.PENDING_REVIEW },
          { documentType: VerificationDocumentTypeEnum.NATIONAL_ID_BACK, status: VerificationDocumentStatusEnum.PENDING_REVIEW },
        ]);
        mockVerificationDocRepo.create.mockResolvedValue({
          _id: new Types.ObjectId(),
          version: 2,
          status: VerificationDocumentStatusEnum.PENDING_REVIEW,
        });

        await service.confirmUpload(user, {
          storageKey: validKey,
          documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
          originalFileName: 'new_front.jpg',
        });

        expect(mockSellingEntityService.syncUserTokenVersionPostCommit).not.toHaveBeenCalled();
      });

      it('TC-B2B-19: existing entity cache invalidation remains post-commit in confirmUpload', async () => {
        const sellerId = new Types.ObjectId();
        const entityId = new Types.ObjectId();
        const user = { id: sellerId.toString(), role: RolesEnum.SELLER, sellingEntityId: entityId.toString() };
        const validKey = `verification-docs/USER/${sellerId}/NATIONAL_ID_FRONT/1794000000_uuid.jpg`;

        mockFileUploadsService.headObject.mockResolvedValue({ contentLength: 1024, contentType: 'image/jpeg' });
        mockVerificationDocRepo.demotePreviousVersions.mockResolvedValue(undefined);
        mockVerificationDocRepo.getLatestVersionNumber.mockResolvedValue(1);
        mockSellingEntityRepo.getOne.mockResolvedValue({
          _id: entityId,
          type: EntityTypeEnum.INDEPENDENT_SELLER,
          primaryOwnerId: sellerId,
          status: EntityStatusEnum.REJECTED,
        });
        mockVerificationDocRepo.getAll.mockResolvedValue([
          { documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT, status: VerificationDocumentStatusEnum.PENDING_REVIEW },
          { documentType: VerificationDocumentTypeEnum.NATIONAL_ID_BACK, status: VerificationDocumentStatusEnum.PENDING_REVIEW },
        ]);
        mockVerificationDocRepo.create.mockResolvedValue({
          _id: new Types.ObjectId(),
          version: 2,
          status: VerificationDocumentStatusEnum.PENDING_REVIEW,
        });

        await service.confirmUpload(user, {
          storageKey: validKey,
          documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
          originalFileName: 'new_front.jpg',
        });

        expect(b2bSession.commitTransaction).toHaveBeenCalled();
        expect(mockSellingEntityService.invalidateEntityCache).toHaveBeenCalledWith(entityId.toString());

        const commitOrder = b2bSession.commitTransaction.mock.invocationCallOrder[0];
        const cacheOrder = mockSellingEntityService.invalidateEntityCache.mock.invocationCallOrder[0];
        expect(commitOrder).toBeLessThan(cacheOrder);
      });

      it('TC-B2B-20: only REJECTED -> PENDING_APPROVAL is allowed for resubmission', async () => {
        const entityId = new Types.ObjectId();
        const primaryOwnerId = new Types.ObjectId();
        const mockSellingEntityRepoLocal = {
          getOne: jest.fn().mockResolvedValue({
            _id: entityId,
            status: EntityStatusEnum.REJECTED,
            primaryOwnerId,
          }),
        };

        const seService = new SellingEntityService(
          mockSellingEntityRepoLocal as any,
          {} as any,
          {} as any,
          {} as any,
          {} as any,
          {} as any,
          {} as any,
          {} as any,
          {} as any,
          mockConnection as any,
        );

        // Attempting direct REJECTED -> APPROVED throws BadRequestException
        await expect(
          seService.updateStatus(
            entityId.toString(),
            { status: EntityStatusEnum.APPROVED, reason: 'Direct approval attempt' },
            new Types.ObjectId().toString(),
          ),
        ).rejects.toThrow(BadRequestException);
      });
    });
  });
});
