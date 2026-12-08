import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { Types } from 'mongoose';
import {
  AuditIdempotencyCollisionError,
  AuditService,
  CanonicalTenantContext,
  validateCanonicalTenantContext,
} from '../audit.service';
import { AuditLogRepo } from '../../../models/audit-log/audit-log.repository';
import { AuditActionEnum } from '../../../common/enums/audit-action.enum';

describe('Phase A — Central Audit V2 Infrastructure', () => {
  const mockRepo = {
    create: jest.fn(),
    getOne: jest.fn(),
    getAll: jest.fn(),
  } as unknown as jest.Mocked<AuditLogRepo>;

  let auditService: AuditService;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.AUDIT_HMAC_SECRET = 'phase-a-test-secret-key';
    process.env.AUDIT_HMAC_KEY_VERSION = 'v1';
    auditService = new AuditService(mockRepo);
  });

  describe('1. CanonicalTenantContext Validation', () => {
    it('accepts valid GLOBAL context', () => {
      const ctx: CanonicalTenantContext = {
        scope: 'GLOBAL',
        sellingEntityId: null,
        canonicalKey: 'GLOBAL',
      };
      expect(validateCanonicalTenantContext(ctx)).toEqual(ctx);
    });

    it('rejects GLOBAL with non-null sellingEntityId', () => {
      expect(() =>
        validateCanonicalTenantContext({
          scope: 'GLOBAL',
          sellingEntityId: new Types.ObjectId() as any,
          canonicalKey: 'GLOBAL',
        }),
      ).toThrow(BadRequestException);
    });

    it('accepts valid SELLING_ENTITY context', () => {
      const id = new Types.ObjectId();
      const hex = id.toHexString().toLowerCase();
      const res = validateCanonicalTenantContext({
        scope: 'SELLING_ENTITY',
        sellingEntityId: id,
        canonicalKey: `SE:${hex}`,
      });
      expect(res.scope).toBe('SELLING_ENTITY');
      expect(res.canonicalKey).toBe(`SE:${hex}`);
    });

    it('normalizes, deduplicates, and sorts CROSS_TENANT seller IDs', () => {
      const idA = new Types.ObjectId('aaaaaaaaaaaaaaaaaaaaaaaa');
      const idB = new Types.ObjectId('bbbbbbbbbbbbbbbbbbbbbbbb');
      const res = validateCanonicalTenantContext({
        scope: 'CROSS_TENANT',
        sellingEntityIds: [idB, idA, idB],
        canonicalKey: `CT:${idA.toHexString()},${idB.toHexString()}`,
      });
      expect(res.canonicalKey).toBe(`CT:${idA.toHexString()},${idB.toHexString()}`);
    });

    it('rejects CROSS_TENANT with fewer than 2 distinct sellers', () => {
      const idA = new Types.ObjectId('aaaaaaaaaaaaaaaaaaaaaaaa');
      expect(() =>
        validateCanonicalTenantContext({
          scope: 'CROSS_TENANT',
          sellingEntityIds: [idA, idA],
          canonicalKey: `CT:${idA.toHexString()}`,
        }),
      ).toThrow(BadRequestException);
    });

    it('accepts UNKNOWN without promoting to GLOBAL', () => {
      const res = validateCanonicalTenantContext({
        scope: 'UNKNOWN',
        sellingEntityId: null,
        canonicalKey: 'UNKNOWN',
      });
      expect(res.scope).toBe('UNKNOWN');
      expect(res.canonicalKey).toBe('UNKNOWN');
    });
  });

  describe('2. V2 Identity, Namespace & HMAC Signing', () => {
    it('enforces identityVersion: 2 and server-derived namespace', async () => {
      const seId = new Types.ObjectId();
      const hex = seId.toHexString().toLowerCase();
      (mockRepo.create as jest.Mock).mockImplementation(async (doc) => doc);

      const result: any = await auditService.logAction(
        {
          actorId: new Types.ObjectId().toString(),
          action: AuditActionEnum.CREATE,
          targetEntity: 'Product',
          targetId: 'prod_1',
          idempotencyKey: 'key_1',
          newState: { name: 'Item' },
        },
        {
          tenantContext: {
            scope: 'SELLING_ENTITY',
            sellingEntityId: seId,
            canonicalKey: `SE:${hex}`,
          },
          subNamespace: 'PRODUCT_OP',
        },
      );

      expect(result.identityVersion).toBe(2);
      expect(result.idempotencyNamespace).toBe(`v2:SE:${hex}:PRODUCT_OP`);
      expect(auditService.verifyRecordIntegrity(result).status).toBe('VALID');

      // Tampering with canonicalKey fails HMAC verification
      const tampered = { ...result, canonicalKey: 'SE:000000000000000000000000' };
      expect(auditService.verifyRecordIntegrity(tampered).status).toBe('TAMPERED');
    });

    it('rejects caller-supplied idempotencyNamespace in V2', async () => {
      const seId = new Types.ObjectId();
      await expect(
        auditService.logAction(
          {
            actorId: new Types.ObjectId().toString(),
            action: AuditActionEnum.CREATE,
            targetEntity: 'Product',
            targetId: 'prod_1',
            idempotencyKey: 'key_1',
            idempotencyNamespace: 'EVIL_NS',
          },
          {
            tenantContext: {
              scope: 'SELLING_ENTITY',
              sellingEntityId: seId,
              canonicalKey: `SE:${seId.toHexString()}`,
            },
          },
        ),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('3. Repository Capability Enforcement', () => {
    it('rejects direct AuditLogRepo.create without capability', async () => {
      const realRepo = new AuditLogRepo({} as any);
      await expect(realRepo.create({} as any)).rejects.toThrow(ForbiddenException);
      await expect(
        realRepo.create({} as any, { _auditCapability: Symbol('FAKE') } as any),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('4. E11000 Post-Abort Recovery Contract', () => {
    it('throws AuditIdempotencyCollisionError without querying aborted session', async () => {
      const seId = new Types.ObjectId();
      const dupErr: any = new Error('E11000');
      dupErr.code = 11000;
      (mockRepo.getOne as jest.Mock).mockResolvedValueOnce(null);
      (mockRepo.create as jest.Mock).mockRejectedValueOnce(dupErr);

      await expect(
        auditService.logAction(
          {
            actorId: new Types.ObjectId().toString(),
            action: AuditActionEnum.CREATE,
            targetEntity: 'Order',
            targetId: 'ord_1',
            idempotencyKey: 'key_dup',
            newState: { total: 100 },
          },
          {
            session: { id: 'mock-session' } as any,
            tenantContext: {
              scope: 'SELLING_ENTITY',
              sellingEntityId: seId,
              canonicalKey: `SE:${seId.toHexString()}`,
            },
          },
        ),
      ).rejects.toThrow(AuditIdempotencyCollisionError);

      // Exactly 1 pre-flight getOne call before create(), and 0 recovery calls after E11000
      expect(mockRepo.getOne).toHaveBeenCalledTimes(1);
      expect(mockRepo.create).toHaveBeenCalledTimes(1);
    });

    it('recovers existing record outside session on matching actor and payload, or throws 409 on mismatch', async () => {
      const actorId = new Types.ObjectId();
      const existing: any = {
        _id: new Types.ObjectId(),
        actorId,
        newState: { total: 100 },
      };
      (mockRepo.getOne as jest.Mock).mockResolvedValueOnce(existing);

      const hash = (auditService as any).computePayloadHash({ total: 100 });
      const recovered = await auditService.recoverDuplicateAuditRecord(
        { idempotencyKey: 'k1' },
        actorId.toString(),
        hash,
      );
      expect(recovered).toBe(existing);

      // Different actor -> 409 Conflict
      (mockRepo.getOne as jest.Mock).mockResolvedValueOnce(existing);
      await expect(
        auditService.recoverDuplicateAuditRecord(
          { idempotencyKey: 'k1' },
          new Types.ObjectId().toString(),
          hash,
        ),
      ).rejects.toThrow(ConflictException);
    });
  });
});
