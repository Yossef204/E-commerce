import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { getConnectionToken } from '@nestjs/mongoose';
import { ConfigService } from '@nestjs/config';
import { Types } from 'mongoose';
import { VerificationDocumentService } from './verification-document.service';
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
  };

  const mockSellingEntityRepo = {
    getOne: jest.fn(),
    updateOne: jest.fn(),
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
      );

      // Verify SellingEntity automatically transitioned to APPROVED
      expect(mockSellingEntityRepo.updateOne).toHaveBeenCalledWith(
        { _id: mockSellerEntity._id },
        {
          $set: {
            status: EntityStatusEnum.APPROVED,
            isVerified: true,
            verifiedAt: expect.any(Date),
          },
        },
      );
    });

    it('should automatically reconcile company verification when COMMERCIAL_REGISTER is APPROVED', async () => {
      const companyId = new Types.ObjectId();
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

      mockVerificationDocRepo.findAllActiveByOwner.mockResolvedValue([
        {
          documentType: VerificationDocumentTypeEnum.COMMERCIAL_REGISTER,
          status: VerificationDocumentStatusEnum.APPROVED,
        },
      ]);

      const mockCompanyEntity = {
        _id: companyId,
        legalName: 'Test Tech Ltd',
        status: EntityStatusEnum.PENDING_APPROVAL,
      };
      mockSellingEntityRepo.getOne.mockResolvedValue(mockCompanyEntity);

      await service.reviewDocument(
        adminReviewer,
        mockCompanyDoc._id.toString(),
        { action: ReviewActionEnum.APPROVE },
      );

      expect(mockSellingEntityRepo.updateOne).toHaveBeenCalledWith(
        { _id: companyId },
        {
          $set: {
            status: EntityStatusEnum.APPROVED,
            isVerified: true,
            verifiedAt: expect.any(Date),
          },
        },
      );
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
});
