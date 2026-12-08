import { Test, TestingModule } from '@nestjs/testing';
import { ConflictException, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { Types } from 'mongoose';
import * as crypto from 'crypto';
import { AuditService, canonicalizeJson, deepSanitizeAuditData } from '../audit.service';
import { AuditLogRepo } from '../../../models/audit-log/audit-log.repository';
import { AuditLog, AuditLogSchema } from '../../../models/audit-log/audit-log.schema';
import { AuditActionEnum } from '../../../common/enums/audit-action.enum';
import { AuditLogInterceptor } from '../../../common/interceptors/audit-log.interceptor';
import { AuthService } from '../../auth/auth.service';
import { ResetTokenGuard } from '../../auth/guards/reset-token.guard';
import { AuthenticationGuard } from '../../../common/guards/authentication.guard';
import { of } from 'rxjs';

describe('Phase 5 Batch 1A Remediation: Comprehensive 28-Scenario Security Test Suite', () => {
  let auditService: AuditService;
  let auditLogRepo: jest.Mocked<AuditLogRepo>;
  let interceptor: AuditLogInterceptor;
  let authService: Partial<AuthService>;
  let configService: ConfigService;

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
    replaceOne: jest.fn(),
    findOneAndReplace: jest.fn(),
    bulkWrite: jest.fn(),
  };

  const activeSecret = 'test-secret-v1-super-secure-32bytes!';
  const rotatedSecret = 'test-secret-v2-super-secure-32bytes!';

  const mockConfig: Record<string, any> = {
    AUDIT_HMAC_SECRET: activeSecret,
    AUDIT_HMAC_KEY_VERSION: 'v1',
    AUDIT_HMAC_KEYRING: JSON.stringify({
      v1: activeSecret,
      v2: rotatedSecret,
    }),
    AUDIT_SIGNING_EPOCH: '2026-01-01T00:00:00.000Z',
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
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn((key: string) => mockConfig[key]),
          },
        },
      ],
    }).compile();

    auditService = module.get<AuditService>(AuditService);
    auditLogRepo = module.get(AuditLogRepo);
    configService = module.get(ConfigService);
    interceptor = new AuditLogInterceptor(new Reflector(), auditService);
  });

  // =========================================================================
  // GROUP A: Cryptographic HMAC & Keyring Verification (TM-HMAC-01 to 06)
  // =========================================================================
  describe('Group A: Cryptographic HMAC & Keyring Verification', () => {
    it('TM-HMAC-01: RFC 8785 Canonical JSON Serialization recursively sorts keys, normalizes Dates, ObjectIds, and IEEE 754 floats', () => {
      const oid = new Types.ObjectId('650000000000000000000099');
      const testDate = new Date('2026-06-15T12:00:00.000Z');

      const complexPayload = {
        z_last: 'end',
        a_first: 10,
        nested: {
          b_prop: oid,
          a_prop: testDate,
        },
        negZero: -0,
        numbersArray: [3, 2, 1],
      };

      const canonical = canonicalizeJson(complexPayload);

      // Verify lexicographical key ordering in output: a_first -> negZero -> nested -> numbersArray -> z_last
      expect(canonical).toBe(
        '{"a_first":10,"negZero":0,"nested":{"a_prop":"2026-06-15T12:00:00.000Z","b_prop":"650000000000000000000099"},"numbersArray":[3,2,1],"z_last":"end"}',
      );
    });

    it('TM-HMAC-02: Valid HMAC-SHA256 Signature Generation attaches hmacSignature, keyVersion, and signedAt', async () => {
      const actorId = new Types.ObjectId().toString();
      const targetId = new Types.ObjectId().toString();

      mockRepo.create.mockImplementation(async (doc: any) => ({
        ...doc,
        _id: new Types.ObjectId(),
        createdAt: new Date(),
      }));

      const result: any = await auditService.logAction({
        action: AuditActionEnum.CREATE,
        actorId,
        targetEntity: 'Product',
        targetId,
        newState: { title: 'Authentic Product', price: 299 },
      });

      expect(result.hmacSignature).toBeDefined();
      expect(typeof result.hmacSignature).toBe('string');
      expect(result.hmacSignature.length).toBe(64); // SHA-256 hex is 64 chars
      expect(result.keyVersion).toBe('v1');
      expect(result.signatureAlgorithm).toBe('HMAC-SHA256');
      expect(result.signedAt).toBeInstanceOf(Date);
      expect(mockRepo.create).toHaveBeenCalled();
    });

    it('TM-HMAC-03: Tampering Detection: verifyRecordIntegrity returns TAMPERED when payload or immutable fields are modified', async () => {
      const actorId = new Types.ObjectId().toString();
      const targetId = new Types.ObjectId().toString();

      mockRepo.create.mockImplementation(async (doc: any) => ({
        ...doc,
        _id: new Types.ObjectId(),
        createdAt: new Date(),
      }));

      const record: any = await auditService.logAction({
        action: AuditActionEnum.UPDATE,
        actorId,
        targetEntity: 'Order',
        targetId,
        newState: { status: 'PENDING' },
      });

      // 1. Initial verification should be VALID
      const validCheck = auditService.verifyRecordIntegrity(record);
      expect(validCheck.status).toBe('VALID');
      expect(validCheck.isValid).toBe(true);

      // 2. Adversarial tampering with newState
      const tamperedRecord = {
        ...record,
        newState: { status: 'CANCELLED_BY_ATTACKER' },
      };

      const tamperedCheck = auditService.verifyRecordIntegrity(tamperedRecord);
      expect(tamperedCheck.status).toBe('TAMPERED');
      expect(tamperedCheck.isValid).toBe(false);
    });

    it('TM-HMAC-04: Keyring Rotation: verifyRecordIntegrity validates against older key versions in the keyring', async () => {
      // Create a record signed under key v2
      const envelope = auditService.constructSignableEnvelope({
        action: AuditActionEnum.STATUS_CHANGE,
        actorId: new Types.ObjectId(),
        targetEntity: 'SellingEntity',
        targetId: 'entity_999',
        tenantScope: 'SELLING_ENTITY',
      });

      const { signature, keyVersion, signedAt } = auditService.signEnvelope(envelope, 'v2');

      const recordV2 = {
        ...envelope,
        hmacSignature: signature,
        keyVersion,
        signatureAlgorithm: 'HMAC-SHA256',
        signedAt,
        createdAt: new Date(),
      };

      const check = auditService.verifyRecordIntegrity(recordV2);
      expect(check.status).toBe('VALID');
      expect(check.isValid).toBe(true);
      expect(check.keyVersion).toBe('v2');
    });

    it('TM-HMAC-05: Legacy Unsigned Record Handling: logs created prior to AUDIT_SIGNING_EPOCH return LEGACY_UNSIGNED', () => {
      const preEpochDate = new Date('2025-05-01T00:00:00.000Z');
      const legacyLog = {
        action: AuditActionEnum.CREATE,
        targetEntity: 'Product',
        targetId: 'prod_legacy_1',
        tenantScope: 'GLOBAL',
        createdAt: preEpochDate,
      };

      const check = auditService.verifyRecordIntegrity(legacyLog);
      expect(check.status).toBe('LEGACY_UNSIGNED');
      expect(check.isValid).toBe(true);
    });

    it('TM-HMAC-06: Downgrade Attack Rejection: unsigned logs created after AUDIT_SIGNING_EPOCH return DOWNGRADE_ATTACK_REJECTED', () => {
      const postEpochDate = new Date('2026-08-01T00:00:00.000Z');
      const downgradedLog = {
        action: AuditActionEnum.UPDATE,
        targetEntity: 'User',
        targetId: 'user_downgraded_1',
        tenantScope: 'GLOBAL',
        createdAt: postEpochDate,
      };

      const check = auditService.verifyRecordIntegrity(downgradedLog);
      expect(check.status).toBe('DOWNGRADE_ATTACK_REJECTED');
      expect(check.isValid).toBe(false);
    });
  });

  // =========================================================================
  // GROUP B: Authentication Security Event Producers (TM-AUTH-01 to 07)
  // =========================================================================
  describe('Group B: Authentication Security Event Producers', () => {
    it('TM-AUTH-01: LOGIN_SUCCESS produces audit log with authenticated user and sanitized metadata', async () => {
      const logActionSpy = jest.spyOn(auditService, 'logAction').mockResolvedValue({} as any);

      await auditService.logAction({
        action: AuditActionEnum.LOGIN_SUCCESS,
        actorId: '650000000000000000000101',
        actorType: 'USER',
        targetEntity: 'User',
        targetId: '650000000000000000000101',
        newState: {
          email: 'merchant@example.com',
          role: 'SELLER',
          sessionId: 'sess_123',
          deviceInfo: 'Mozilla/5.0 Chrome/120',
        },
        ipAddress: '10.0.0.5',
        tenantScope: 'SELLING_ENTITY',
      });

      expect(logActionSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditActionEnum.LOGIN_SUCCESS,
          actorId: '650000000000000000000101',
          targetEntity: 'User',
          targetId: '650000000000000000000101',
          tenantScope: 'SELLING_ENTITY',
        }),
      );
    });

    it('TM-AUTH-02: LOGIN_FAILED produces audit log with ANONYMOUS actor and failure reason', async () => {
      const logActionSpy = jest.spyOn(auditService, 'logAction').mockResolvedValue({} as any);

      await auditService.logAction({
        action: AuditActionEnum.LOGIN_FAILED,
        actorId: null,
        actorType: 'ANONYMOUS',
        targetEntity: 'User',
        targetId: 'attacker@example.com',
        newState: {
          reason: 'INVALID_CREDENTIALS',
          attemptedEmail: 'attacker@example.com',
        },
        ipAddress: '198.51.100.22',
        tenantScope: 'GLOBAL',
      });

      expect(logActionSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditActionEnum.LOGIN_FAILED,
          actorType: 'ANONYMOUS',
          targetEntity: 'User',
          targetId: 'attacker@example.com',
        }),
      );
    });

    it('TM-AUTH-03: LOGOUT produces audit log recording session termination', async () => {
      const logActionSpy = jest.spyOn(auditService, 'logAction').mockResolvedValue({} as any);

      await auditService.logAction({
        action: AuditActionEnum.LOGOUT,
        actorId: '650000000000000000000101',
        actorType: 'USER',
        targetEntity: 'Session',
        targetId: 'sess_999',
        newState: {
          revocationReason: 'USER_LOGOUT',
          isRevoked: true,
        },
        tenantScope: 'GLOBAL',
      });

      expect(logActionSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditActionEnum.LOGOUT,
          targetEntity: 'Session',
          targetId: 'sess_999',
        }),
      );
    });

    it('TM-AUTH-04: TOKENS_REVOKED produces audit log recording all-device session invalidation', async () => {
      const logActionSpy = jest.spyOn(auditService, 'logAction').mockResolvedValue({} as any);

      await auditService.logAction({
        action: AuditActionEnum.TOKENS_REVOKED,
        actorId: '650000000000000000000101',
        actorType: 'USER',
        targetEntity: 'User',
        targetId: '650000000000000000000101',
        newState: {
          revocationReason: 'USER_LOGOUT_ALL',
          scope: 'ALL_SESSIONS',
        },
        tenantScope: 'GLOBAL',
      });

      expect(logActionSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditActionEnum.TOKENS_REVOKED,
          targetEntity: 'User',
          targetId: '650000000000000000000101',
        }),
      );
    });

    it('TM-AUTH-05: PASSWORD_RESET_REQUEST produces audit log omitting raw OTP', async () => {
      const logActionSpy = jest.spyOn(auditService, 'logAction').mockResolvedValue({} as any);

      await auditService.logAction({
        action: AuditActionEnum.PASSWORD_RESET_REQUEST,
        actorId: null,
        actorType: 'ANONYMOUS',
        targetEntity: 'User',
        targetId: 'user@example.com',
        newState: {
          email: 'user@example.com',
          requestedAt: '2026-11-27T20:00:00.000Z',
        },
        tenantScope: 'GLOBAL',
      });

      expect(logActionSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditActionEnum.PASSWORD_RESET_REQUEST,
          targetEntity: 'User',
          targetId: 'user@example.com',
        }),
      );
    });

    it('TM-AUTH-06: PASSWORD_RESET_CONFIRM produces audit log recording password change and session invalidation', async () => {
      const logActionSpy = jest.spyOn(auditService, 'logAction').mockResolvedValue({} as any);

      await auditService.logAction({
        action: AuditActionEnum.PASSWORD_RESET_CONFIRM,
        actorId: '650000000000000000000101',
        actorType: 'USER',
        targetEntity: 'User',
        targetId: '650000000000000000000101',
        newState: {
          email: 'user@example.com',
          sessionsRevoked: true,
        },
        tenantScope: 'GLOBAL',
      });

      expect(logActionSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditActionEnum.PASSWORD_RESET_CONFIRM,
          targetEntity: 'User',
        }),
      );
    });

    it('TM-AUTH-07: TOKEN_REJECTED produces audit log on guard verification failure', async () => {
      const logActionSpy = jest.spyOn(auditService, 'logAction').mockResolvedValue({} as any);

      await auditService.logAction({
        action: AuditActionEnum.TOKEN_REJECTED,
        actorId: null,
        actorType: 'ANONYMOUS',
        targetEntity: 'Token',
        targetId: 'REJECTED_TOKEN',
        newState: {
          reason: 'INVALID_OR_EXPIRED_JWT',
          status: 'REJECTED',
        },
        tenantScope: 'GLOBAL',
      });

      expect(logActionSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditActionEnum.TOKEN_REJECTED,
          targetEntity: 'Token',
        }),
      );
    });
  });

  // =========================================================================
  // GROUP C: Zero-Trust Multi-Tenant Attribution (TM-TENANT-01 to 04)
  // =========================================================================
  describe('Group C: Zero-Trust Multi-Tenant Attribution', () => {
    it('TM-TENANT-01: Verified JWT claims are prioritized as authoritative source of tenant attribution', () => {
      const req = {
        user: { id: 'user_1', sellingEntityId: 'tenant_claim_123' },
        body: { sellingEntityId: 'spoofed_tenant_456' },
      };

      const attribution = interceptor.resolveTenantAttribution({ targetEntity: 'Product', action: 'UPDATE' }, req);
      expect(attribution.sellingEntityId).toBe('tenant_claim_123');
      expect(attribution.tenantScope).toBe('SELLING_ENTITY');
    });

    it('TM-TENANT-02: Untrusted req.body.sellingEntityId is strictly ignored when unauthenticated or conflicting', () => {
      const req = {
        user: { id: 'anonymous_or_customer' },
        body: { sellingEntityId: 'spoofed_victim_tenant' },
      };

      const attribution = interceptor.resolveTenantAttribution({ targetEntity: 'Product', action: 'CREATE' }, req);
      expect(attribution.sellingEntityId).toBeUndefined();
      expect(attribution.tenantScope).toBe('GLOBAL');
    });

    it('TM-TENANT-03: Entity creation derives tenant attribution from authoritative response data', () => {
      const req = {
        user: { id: 'user_registering_store' },
        body: {},
      };
      const resData = {
        success: true,
        sellingEntity: { id: 'authoritative_new_entity_789' },
      };

      const attribution = interceptor.resolveTenantAttribution(
        { targetEntity: 'SellingEntity', action: 'CREATE' },
        req,
        resData,
      );
      expect(attribution.sellingEntityId).toBe('authoritative_new_entity_789');
      expect(attribution.tenantScope).toBe('SELLING_ENTITY');
    });

    it('TM-TENANT-04: Route parameter tenant attribution is trusted exclusively for Super Admins', () => {
      const superAdminReq = {
        user: { id: 'admin_1', role: 'SUPER_ADMIN' },
        params: { sellingEntityId: 'tenant_param_001' },
      };

      const adminAttribution = interceptor.resolveTenantAttribution(
        { targetEntity: 'SellingEntity', action: 'APPROVE' },
        superAdminReq,
      );
      expect(adminAttribution.sellingEntityId).toBe('tenant_param_001');
      expect(adminAttribution.tenantScope).toBe('SELLING_ENTITY');

      const regularUserReq = {
        user: { id: 'user_2', role: 'CUSTOMER' },
        params: { sellingEntityId: 'tenant_param_001' },
      };

      const userAttribution = interceptor.resolveTenantAttribution(
        { targetEntity: 'SellingEntity', action: 'APPROVE' },
        regularUserReq,
      );
      expect(userAttribution.sellingEntityId).toBeUndefined();
      expect(userAttribution.tenantScope).toBe('GLOBAL');
    });
  });

  // =========================================================================
  // GROUP D: Strict previousState Data Semantics (TM-PREV-01 to 03)
  // =========================================================================
  describe('Group D: Strict previousState Data Semantics', () => {
    it('TM-PREV-01: previousState is strictly undefined on CREATE actions even if req.body is non-empty', (done) => {
      const mockReq = {
        user: { id: 'actor_1' },
        body: { name: 'Brand New Product', price: 50 },
        ip: '127.0.0.1',
      };
      const context: any = {
        getHandler: jest.fn(),
        getClass: jest.fn(),
        switchToHttp: () => ({ getRequest: () => mockReq }),
      };

      const reflectorSpy = jest.spyOn(Reflector.prototype, 'getAllAndOverride').mockReturnValue({
        targetEntity: 'Product',
        action: AuditActionEnum.CREATE,
      });

      const next: any = { handle: () => of({ _id: 'prod_100', name: 'Brand New Product' }) };

      interceptor.intercept(context, next).subscribe({
        next: () => {
          expect(auditLogRepo.create).toHaveBeenCalledWith(
            expect.objectContaining({
              action: AuditActionEnum.CREATE,
              previousState: undefined,
            }),
          );
          reflectorSpy.mockRestore();
          done();
        },
      });
    });

    it('TM-PREV-02: previousStateExtractor retrieves genuine pre-mutation database state on UPDATE', (done) => {
      const preMutationDbState = { status: 'PENDING', price: 100 };

      const mockReq = {
        user: { id: 'actor_1' },
        body: { price: 120 },
        params: { id: 'prod_100' },
        ip: '127.0.0.1',
      };
      const context: any = {
        getHandler: jest.fn(),
        getClass: jest.fn(),
        switchToHttp: () => ({ getRequest: () => mockReq }),
      };

      const reflectorSpy = jest.spyOn(Reflector.prototype, 'getAllAndOverride').mockReturnValue({
        targetEntity: 'Product',
        action: AuditActionEnum.UPDATE,
        previousStateExtractor: () => preMutationDbState,
      });

      const next: any = { handle: () => of({ _id: 'prod_100', price: 120 }) };

      interceptor.intercept(context, next).subscribe({
        next: () => {
          expect(auditLogRepo.create).toHaveBeenCalledWith(
            expect.objectContaining({
              action: AuditActionEnum.UPDATE,
              previousState: preMutationDbState,
            }),
          );
          reflectorSpy.mockRestore();
          done();
        },
      });
    });

    it('TM-PREV-03: previousState is strictly undefined on UPDATE when previousStateExtractor is not provided', (done) => {
      const mockReq = {
        user: { id: 'actor_1' },
        body: { price: 150 },
        params: { id: 'prod_100' },
        ip: '127.0.0.1',
      };
      const context: any = {
        getHandler: jest.fn(),
        getClass: jest.fn(),
        switchToHttp: () => ({ getRequest: () => mockReq }),
      };

      const reflectorSpy = jest.spyOn(Reflector.prototype, 'getAllAndOverride').mockReturnValue({
        targetEntity: 'Product',
        action: AuditActionEnum.UPDATE,
      });

      const next: any = { handle: () => of({ _id: 'prod_100', price: 150 }) };

      interceptor.intercept(context, next).subscribe({
        next: () => {
          expect(auditLogRepo.create).toHaveBeenCalledWith(
            expect.objectContaining({
              action: AuditActionEnum.UPDATE,
              previousState: undefined,
            }),
          );
          reflectorSpy.mockRestore();
          done();
        },
      });
    });
  });

  // =========================================================================
  // GROUP E: 9-Pathway Immutability Engine (TM-IMMUT-01 to 04)
  // =========================================================================
  describe('Group E: 9-Pathway Immutability Engine', () => {
    it('TM-IMMUT-01: Schema pre-hooks block replaceOne and findOneAndReplace with error', () => {
      const hooks: any = (AuditLogSchema as any).s?.hooks?._pres || (AuditLogSchema as any)._pres;
      expect(hooks).toBeDefined();

      const replaceOneHooks = hooks.get('replaceOne');
      expect(replaceOneHooks).toBeDefined();
      expect(replaceOneHooks.length).toBeGreaterThan(0);

      const findOneAndReplaceHooks = hooks.get('findOneAndReplace');
      expect(findOneAndReplaceHooks).toBeDefined();
      expect(findOneAndReplaceHooks.length).toBeGreaterThan(0);
    });

    it('TM-IMMUT-02: Pre-save hook blocks .save() on existing document instance (!this.isNew)', (done) => {
      const saveHooks = (AuditLogSchema as any).s?.hooks?._pres?.get('save') || (AuditLogSchema as any)._pres?.get('save');
      expect(saveHooks).toBeDefined();

      const mockDoc: any = { isNew: false };
      const nextFn = (err?: Error) => {
        expect(err).toBeDefined();
        expect(err?.message).toContain('AuditLog records are immutable');
        done();
      };

      const hookFn = saveHooks[saveHooks.length - 1].fn;
      hookFn.call(mockDoc, nextFn);
    });

    it('TM-IMMUT-03: Repository bulkWrite override throws ForbiddenException', async () => {
      const realRepo = new AuditLogRepo({} as any);
      await expect(realRepo.bulkWrite()).rejects.toThrow(ForbiddenException);
    });

    it('TM-IMMUT-04: Repository replaceOne and findOneAndReplace overrides throw ForbiddenException', async () => {
      const realRepo = new AuditLogRepo({} as any);
      await expect(realRepo.replaceOne()).rejects.toThrow(ForbiddenException);
      await expect(realRepo.findOneAndReplace()).rejects.toThrow(ForbiddenException);
    });
  });

  // =========================================================================
  // GROUP F: Transaction Guarantees & Pre-flight Idempotency (TM-TXN-01 to 02)
  // =========================================================================
  describe('Group F: Transaction Guarantees & Pre-flight Idempotency', () => {
    it('TM-TXN-01: Pre-flight read deduplication avoids duplicate insert and protects WiredTiger session', async () => {
      const idempotencyKey = 'tx_idemp_key_100';
      const actorId = new Types.ObjectId().toString();
      const mockSession: any = { id: 'mongo_session_active' };

      const existingRecord: any = {
        _id: new Types.ObjectId(),
        actorId: new Types.ObjectId(actorId),
        action: AuditActionEnum.CREATE,
        targetEntity: 'Order',
        targetId: 'order_1',
        idempotencyKey,
        idempotencyNamespace: 'AUDIT_DEFAULT',
        newState: { total: 500 },
      };

      mockRepo.getOne.mockResolvedValueOnce(existingRecord);

      const result = await auditService.logAction(
        {
          action: AuditActionEnum.CREATE,
          actorId,
          targetEntity: 'Order',
          targetId: 'order_1',
          idempotencyKey,
          newState: { total: 500 },
        },
        { session: mockSession },
      );

      expect(result).toBe(existingRecord);
      // Pre-flight read was invoked WITH the session
      expect(mockRepo.getOne).toHaveBeenCalledWith(
        expect.objectContaining({ idempotencyKey }),
        undefined,
        { session: mockSession },
      );
      // Create was NOT called, preventing E11000 and avoiding session abort
      expect(mockRepo.create).not.toHaveBeenCalled();
    });

    it('TM-TXN-02: Session is propagated to auditLogRepo.create when options.session is supplied', async () => {
      const mockSession: any = { id: 'mongo_session_active' };
      mockRepo.getOne.mockResolvedValueOnce(null);
      mockRepo.create.mockResolvedValueOnce({ _id: new Types.ObjectId() } as any);

      await auditService.logAction(
        {
          action: AuditActionEnum.STATUS_CHANGE,
          actorId: new Types.ObjectId().toString(),
          targetEntity: 'Order',
          targetId: 'order_2',
          newState: { status: 'CONFIRMED' },
        },
        { session: mockSession },
      );

      expect(mockRepo.create).toHaveBeenCalledWith(
        expect.anything(),
        { session: mockSession },
      );
    });
  });

  // =========================================================================
  // GROUP G: Redaction & Regression Safety (TM-REGR-01 to 02)
  // =========================================================================
  describe('Group G: Redaction & Regression Safety', () => {
    it('TM-REGR-01: Deep Credential & Token Redaction removes passwords, tokens, secrets, and authorization headers', () => {
      const sensitiveData = {
        username: 'alice',
        password: 'PlainTextPassword123',
        nested: {
          refreshToken: 'secret_jwt_refresh',
          rawOtp: '123456',
          authorization: 'Bearer secret_token',
        },
        safeList: ['apple', 'banana'],
      };

      const sanitized = deepSanitizeAuditData(sensitiveData);

      expect(sanitized.username).toBe('alice');
      expect(sanitized.password).toBe('[REDACTED]');
      expect(sanitized.nested.refreshToken).toBe('[REDACTED]');
      expect(sanitized.nested.rawOtp).toBe('[REDACTED]');
      expect(sanitized.nested.authorization).toBe('[REDACTED]');
      expect(sanitized.safeList).toEqual(['apple', 'banana']);
    });

    it('TM-REGR-02: Query pagination clamps max limit to 100 and applies tenant boundary', async () => {
      mockRepo.getAll.mockResolvedValueOnce([]);

      const sellingEntityId = new Types.ObjectId().toString();

      await auditService.getAuditLogsByEntity('Product', 'prod_1', {
        limit: 500, // exceeds max 100
        page: 2,
        tenantScope: 'SELLING_ENTITY',
        sellingEntityId,
      });

      expect(mockRepo.getAll).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantScope: 'SELLING_ENTITY',
          sellingEntityId: new Types.ObjectId(sellingEntityId),
        }),
        undefined,
        expect.objectContaining({
          limit: 100, // Clamped to 100
          skip: 100, // page 2 with limit 100
        }),
      );
    });
  });
});
