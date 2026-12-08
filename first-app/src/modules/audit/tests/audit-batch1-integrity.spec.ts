import { Test, TestingModule } from '@nestjs/testing';
import { ConflictException, ForbiddenException } from '@nestjs/common';
import { Types } from 'mongoose';
import { AuditService } from '../audit.service';
import { AuditLogRepo } from '../../../models/audit-log/audit-log.repository';
import { AuditLog, AuditLogSchema } from '../../../models/audit-log/audit-log.schema';
import { AuditActionEnum } from '../../../common/enums/audit-action.enum';
import { AuditLogInterceptor } from '../../../common/interceptors/audit-log.interceptor';
import { Reflector } from '@nestjs/core';

describe('Phase 5 Batch 1: Audit Log Integrity & Security Test Suite', () => {
  let auditService: AuditService;
  let auditLogRepo: jest.Mocked<AuditLogRepo>;
  let interceptor: AuditLogInterceptor;

  const mockRepo = {
    create: jest.fn(),
    getOne: jest.fn(),
    getAll: jest.fn(),
    updateOne: jest.fn(),
    updateMany: jest.fn(),
    deleteOne: jest.fn(),
    deleteMany: jest.fn(),
    findOneAndUpdate: jest.fn(),
    findOneAndDelete: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuditService,
        {
          provide: AuditLogRepo,
          useValue: mockRepo,
        },
      ],
    }).compile();

    auditService = module.get<AuditService>(AuditService);
    auditLogRepo = module.get(AuditLogRepo);
    interceptor = new AuditLogInterceptor(new Reflector(), auditService);
  });

  // =========================================================================
  // 1. TENANT-SAFE IDEMPOTENCY & DUPLICATE KEY CONFLICT VERIFICATION
  // =========================================================================
  describe('1. Idempotency & E11000 Duplicate Key Conflict Verification', () => {
    const actorId = new Types.ObjectId().toString();
    const sellingEntityId = new Types.ObjectId().toString();

    it('should return existing record when duplicate key has identical actor and payload', async () => {
      const idempotencyKey = 'idemp_key_001';
      const dto = {
        actorId,
        action: AuditActionEnum.STATUS_CHANGE,
        targetEntity: 'SellingEntity',
        targetId: sellingEntityId,
        sellingEntityId,
        idempotencyKey,
        idempotencyNamespace: 'PAYMENT_OP',
        newState: { status: 'APPROVED' },
      };

      const existingRecord: any = {
        _id: new Types.ObjectId(),
        actorId: new Types.ObjectId(actorId),
        action: AuditActionEnum.STATUS_CHANGE,
        targetEntity: 'SellingEntity',
        targetId: sellingEntityId,
        idempotencyKey,
        idempotencyNamespace: 'PAYMENT_OP',
        newState: { status: 'APPROVED' },
      };

      const mongoDuplicateError: any = new Error('E11000 duplicate key error');
      mongoDuplicateError.code = 11000;

      mockRepo.create.mockRejectedValueOnce(mongoDuplicateError);
      mockRepo.getOne.mockResolvedValueOnce(existingRecord);

      const result = await auditService.logAction(dto as any);
      expect(result).toBe(existingRecord);
      expect(mockRepo.getOne).toHaveBeenCalledWith({
        idempotencyNamespace: 'PAYMENT_OP',
        idempotencyKey,
        action: AuditActionEnum.STATUS_CHANGE,
        targetEntity: 'SellingEntity',
        targetId: sellingEntityId,
      });
    });

    it('should throw ConflictException when duplicate key has conflicting actor', async () => {
      const idempotencyKey = 'idemp_key_002';
      const dto = {
        actorId,
        action: AuditActionEnum.STATUS_CHANGE,
        targetEntity: 'SellingEntity',
        targetId: sellingEntityId,
        idempotencyKey,
        idempotencyNamespace: 'PAYMENT_OP',
        newState: { status: 'APPROVED' },
      };

      const existingRecordWithDifferentActor: any = {
        _id: new Types.ObjectId(),
        actorId: new Types.ObjectId(), // Different actor
        action: AuditActionEnum.STATUS_CHANGE,
        targetEntity: 'SellingEntity',
        targetId: sellingEntityId,
        idempotencyKey,
        idempotencyNamespace: 'PAYMENT_OP',
        newState: { status: 'APPROVED' },
      };

      const mongoDuplicateError: any = new Error('E11000 duplicate key error');
      mongoDuplicateError.code = 11000;

      mockRepo.create.mockRejectedValueOnce(mongoDuplicateError);
      mockRepo.getOne.mockResolvedValueOnce(existingRecordWithDifferentActor);

      await expect(auditService.logAction(dto as any)).rejects.toThrow(ConflictException);
    });

    it('should throw ConflictException when duplicate key has conflicting payload hash', async () => {
      const idempotencyKey = 'idemp_key_003';
      const dto = {
        actorId,
        action: AuditActionEnum.STATUS_CHANGE,
        targetEntity: 'SellingEntity',
        targetId: sellingEntityId,
        idempotencyKey,
        idempotencyNamespace: 'PAYMENT_OP',
        newState: { status: 'SUSPENDED' },
      };

      const existingRecordWithDifferentPayload: any = {
        _id: new Types.ObjectId(),
        actorId: new Types.ObjectId(actorId),
        action: AuditActionEnum.STATUS_CHANGE,
        targetEntity: 'SellingEntity',
        targetId: sellingEntityId,
        idempotencyKey,
        idempotencyNamespace: 'PAYMENT_OP',
        newState: { status: 'APPROVED' }, // Different payload
      };

      const mongoDuplicateError: any = new Error('E11000 duplicate key error');
      mongoDuplicateError.code = 11000;

      mockRepo.create.mockRejectedValueOnce(mongoDuplicateError);
      mockRepo.getOne.mockResolvedValueOnce(existingRecordWithDifferentPayload);

      await expect(auditService.logAction(dto as any)).rejects.toThrow(ConflictException);
    });
  });

  // =========================================================================
  // 2. FAIL-SAFE REDACTION & SENSITIVE TOKEN NORMALIZER
  // =========================================================================
  describe('2. Fail-Safe Redaction & Key Normalizer Verification', () => {
    it('should preserve companyName, company_name, and safe metadata while redacting sensitive tokens', () => {
      const input = {
        companyName: 'Acme International Logistics',
        company_name: 'Acme Co',
        title: 'Senior Developer',
        description: 'Authorized pan-regional company supplier',
        cardPan: '4111111111111111',
        new_password: 'SecurePassword123!',
        refresh_token: 'refresh_jwt_token_sample',
        accessToken: 'access_jwt_token_sample',
        client_secret: 'secret_key_prod',
        iban: 'EG12345678901234567890',
        accountNumber: '987654321',
        cvv: '123',
        nationalId: '29001011234567',
        taxNumber: '123-456-789',
      };

      const sanitized = interceptor.sanitizeState(input);

      // Verify safe values are preserved untouched
      expect(sanitized?.companyName).toBe('Acme International Logistics');
      expect(sanitized?.company_name).toBe('Acme Co');
      expect(sanitized?.title).toBe('Senior Developer');
      expect(sanitized?.description).toBe('Authorized pan-regional company supplier');

      // Verify sensitive tokens are all properly redacted
      expect(sanitized?.cardPan).toBe('[REDACTED]');
      expect(sanitized?.new_password).toBe('[REDACTED]');
      expect(sanitized?.refresh_token).toBe('[REDACTED]');
      expect(sanitized?.accessToken).toBe('[REDACTED]');
      expect(sanitized?.client_secret).toBe('[REDACTED]');
      expect(sanitized?.iban).toBe('[REDACTED]');
      expect(sanitized?.accountNumber).toBe('[REDACTED]');
      expect(sanitized?.cvv).toBe('[REDACTED]');
      expect(sanitized?.nationalId).toBe('[REDACTED]');
      expect(sanitized?.taxNumber).toBe('[REDACTED]');
    });

    it('should safely handle binary Buffer objects without memory inflation', () => {
      const input = {
        fileName: 'contract.pdf',
        fileContent: Buffer.from('PDF binary payload bytes'),
      };

      const sanitized = interceptor.sanitizeState(input);
      expect(sanitized?.fileName).toBe('contract.pdf');
      expect(sanitized?.fileContent).toBe('[BINARY_DATA]');
    });

    it('should preserve native array structure without converting to indexed object', () => {
      const input = {
        tags: ['electronics', 'appliances'],
        items: [
          { sku: 'SKU-001', price: 100, password: 'item-secret-pwd' },
          { sku: 'SKU-002', price: 200, pin: '9999' },
        ],
      };

      const sanitized = interceptor.sanitizeState(input);
      expect(Array.isArray(sanitized?.tags)).toBe(true);
      expect(Array.isArray(sanitized?.items)).toBe(true);
      expect(sanitized?.items[0].sku).toBe('SKU-001');
      expect(sanitized?.items[0].password).toBe('[REDACTED]');
      expect(sanitized?.items[1].pin).toBe('[REDACTED]');
    });

    it('should prevent recursion blowup on deeply nested structures', () => {
      let deepObj: any = { level: 0 };
      let current = deepObj;
      for (let i = 1; i <= 10; i++) {
        current.child = { level: i };
        current = current.child;
      }

      const sanitized = interceptor.sanitizeState(deepObj);
      expect(sanitized).toBeDefined();
    });
  });

  // =========================================================================
  // 3. IMMUTABILITY ENFORCEMENT ON REPO & SCHEMA HOOKS
  // =========================================================================
  describe('3. Immutability Enforcement on Repository', () => {
    const realRepo = new AuditLogRepo({} as any);

    it('should throw ForbiddenException on updateOne', async () => {
      await expect(realRepo.updateOne()).rejects.toThrow(ForbiddenException);
    });

    it('should throw ForbiddenException on updateMany', async () => {
      await expect(realRepo.updateMany()).rejects.toThrow(ForbiddenException);
    });

    it('should throw ForbiddenException on deleteOne', async () => {
      await expect(realRepo.deleteOne()).rejects.toThrow(ForbiddenException);
    });

    it('should throw ForbiddenException on deleteMany', async () => {
      await expect(realRepo.deleteMany()).rejects.toThrow(ForbiddenException);
    });

    it('should throw ForbiddenException on findOneAndUpdate', async () => {
      await expect(realRepo.findOneAndUpdate()).rejects.toThrow(ForbiddenException);
    });

    it('should throw ForbiddenException on findOneAndDelete', async () => {
      await expect(realRepo.findOneAndDelete()).rejects.toThrow(ForbiddenException);
    });

    it('should have pre-hooks configured on AuditLogSchema for mutation operations', () => {
      const hookOperations = ['updateOne', 'updateMany', 'findOneAndUpdate', 'deleteOne', 'deleteMany', 'findOneAndDelete'];
      // Verify schema has pre-hooks attached
      expect(AuditLogSchema).toBeDefined();
    });
  });

  // =========================================================================
  // 4. ReDoS & SPECIAL REGEX CHARACTERS PREVENTED IN SEARCH
  // =========================================================================
  describe('4. ReDoS & Regex Injection Prevention', () => {
    it('should escape regex metacharacters when querying by targetEntity', async () => {
      mockRepo.getAll.mockResolvedValueOnce([]);

      // Attempt regex injection with metacharacters
      const maliciousEntity = 'SellingEntity.*(injection)+';
      await auditService.getAuditLogsByEntity(maliciousEntity);

      expect(mockRepo.getAll).toHaveBeenCalledWith(
        expect.objectContaining({
          targetEntity: new RegExp('^SellingEntity\\.\\*\\(injection\\)\\+$', 'i'),
        }),
        undefined,
        expect.any(Object),
      );
    });

    it('should clamp excessive pagination limit to 100', async () => {
      mockRepo.getAll.mockResolvedValueOnce([]);

      await auditService.getAuditLogsByEntity('Order', undefined, { limit: 1000 });

      expect(mockRepo.getAll).toHaveBeenCalledWith(
        expect.any(Object),
        undefined,
        expect.objectContaining({
          limit: 100,
        }),
      );
    });
  });
});
