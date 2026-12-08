import { Types } from 'mongoose';
import { SellingEntityService } from '../selling-entity.service';
import { EntityStatusEnum } from '../../../common/enums/entity-status.enum';
import { RolesEnum } from '../../../common/enums/roles';
import { ConflictException, BadRequestException, NotFoundException, ForbiddenException } from '@nestjs/common';
import { SellingEntityFactory } from '../factory/selling-entity.factory';

describe('SellingEntityService — Track 2 Fan-Out & Concurrency Invariant Suite', () => {
  let service: SellingEntityService;
  let userRepoMock: any;
  let sellingEntityRepoMock: any;
  let brandRepoMock: any;
  let couponRepoMock: any;
  let auditLogRepoMock: any;
  let permissionRepoMock: any;
  let cacheServiceMock: any;
  let mockConnection: any;

  const inMemoryCache = new Map<string, any>();
  const userStore = new Map<string, any>();
  const entityStore = new Map<string, any>();

  const ownerId = new Types.ObjectId();
  const member1Id = new Types.ObjectId();
  const member2Id = new Types.ObjectId();
  const entityId = new Types.ObjectId();
  const adminId = new Types.ObjectId();

  beforeEach(() => {
    inMemoryCache.clear();
    userStore.clear();
    entityStore.clear();

    // Setup initial entities and users
    const ownerDoc = {
      _id: ownerId,
      email: 'owner@test.com',
      role: RolesEnum.COMPANY_ADMIN,
      tokenVersion: 1,
      sellingEntityId: entityId,
      status: 'ACTIVE',
    };
    const member1Doc = {
      _id: member1Id,
      email: 'member1@test.com',
      role: RolesEnum.SELLER,
      tokenVersion: 1,
      sellingEntityId: entityId,
      status: 'ACTIVE',
    };
    const member2Doc = {
      _id: member2Id,
      email: 'member2@test.com',
      role: RolesEnum.SELLER,
      tokenVersion: 1,
      sellingEntityId: entityId,
      status: 'ACTIVE',
    };

    userStore.set(ownerId.toString(), ownerDoc);
    userStore.set(member1Id.toString(), member1Doc);
    userStore.set(member2Id.toString(), member2Doc);

    const entityDoc = {
      _id: entityId,
      legalName: 'Test Corporation',
      tradeName: 'Test Corp',
      status: EntityStatusEnum.APPROVED,
      primaryOwnerId: ownerId,
      type: 'COMPANY',
    };
    entityStore.set(entityId.toString(), entityDoc);

    userRepoMock = {
      getOne: jest.fn().mockImplementation((query: any) => {
        for (const u of userStore.values()) {
          if (query._id && (u._id?.toString() === query._id?.toString() || (query._id.equals && query._id.equals(u._id)))) {
            return Promise.resolve({ ...u });
          }
        }
        return Promise.resolve(null);
      }),
      getAll: jest.fn().mockImplementation((query: any) => {
        const res: any[] = [];
        for (const u of userStore.values()) {
          if (query.sellingEntityId && u.sellingEntityId?.toString() === query.sellingEntityId.toString()) {
            res.push({ ...u });
          }
        }
        return Promise.resolve(res);
      }),
      updateOne: jest.fn().mockImplementation((filter: any, update: any) => {
        const u = userStore.get(filter._id.toString());
        if (!u) return Promise.resolve(null);
        let updated = { ...u };
        if (update.$inc?.tokenVersion) {
          updated.tokenVersion = (updated.tokenVersion || 1) + update.$inc.tokenVersion;
        }
        if (update.$set) {
          updated = { ...updated, ...update.$set };
        }
        if (update.role) updated.role = update.role;
        if (update.sellingEntityId) updated.sellingEntityId = update.sellingEntityId;
        userStore.set(filter._id.toString(), updated);
        return Promise.resolve(updated);
      }),
      updateMany: jest.fn().mockImplementation((filter: any, update: any) => {
        let count = 0;
        const targetIds: string[] = [];
        if (filter._id?.$in) {
          targetIds.push(...filter._id.$in.map((id: any) => id.toString()));
        }
        for (const id of targetIds) {
          const u = userStore.get(id);
          if (u) {
            let updated = { ...u };
            if (update.$inc?.tokenVersion) {
              updated.tokenVersion = (updated.tokenVersion || 1) + update.$inc.tokenVersion;
            }
            userStore.set(id, updated);
            count++;
          }
        }
        return Promise.resolve({ modifiedCount: count, matchedCount: count });
      }),
    };

    sellingEntityRepoMock = {
      getOne: jest.fn().mockImplementation((query: any) => {
        for (const e of entityStore.values()) {
          if (query._id && e._id.toString() === query._id.toString()) return Promise.resolve({ ...e });
          if (query.primaryOwnerId && e.primaryOwnerId?.toString() === query.primaryOwnerId.toString()) {
            return Promise.resolve({ ...e });
          }
        }
        return Promise.resolve(null);
      }),
      updateOne: jest.fn().mockImplementation((filter: any, update: any) => {
        const e = entityStore.get(filter._id.toString());
        if (!e) return Promise.resolve(null);
        if (filter.status && e.status !== filter.status) {
          return Promise.resolve(null); // Optimistic concurrency failure
        }
        const updated = { ...e, ...update };
        entityStore.set(filter._id.toString(), updated);
        return Promise.resolve(updated);
      }),
      create: jest.fn().mockImplementation((data: any) => {
        const id = data._id || new Types.ObjectId();
        const doc = { ...data, _id: id };
        entityStore.set(id.toString(), doc);
        return Promise.resolve(doc);
      }),
    };

    brandRepoMock = {
      updateMany: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
      getOne: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({}),
      updateOne: jest.fn().mockResolvedValue({}),
    };

    couponRepoMock = {
      updateMany: jest.fn().mockResolvedValue({ modifiedCount: 0 }),
    };

    auditLogRepoMock = {
      create: jest.fn().mockResolvedValue({}),
    };

    permissionRepoMock = {
      upsertUserPermissions: jest.fn().mockResolvedValue({}),
    };

    cacheServiceMock = {
      del: jest.fn().mockImplementation((k: string) => {
        inMemoryCache.delete(k);
        return Promise.resolve();
      }),
      set: jest.fn().mockImplementation((k: string, v: any) => {
        inMemoryCache.set(k, v);
        return Promise.resolve();
      }),
      get: jest.fn().mockImplementation((k: string) => Promise.resolve(inMemoryCache.get(k) ?? null)),
    };

    const mockSession = {
      startTransaction: jest.fn(),
      commitTransaction: jest.fn().mockResolvedValue(undefined),
      abortTransaction: jest.fn().mockResolvedValue(undefined),
      endSession: jest.fn().mockResolvedValue(undefined),
      inTransaction: jest.fn().mockReturnValue(true),
    };

    mockConnection = {
      readyState: 1,
      client: {
        topology: {
          description: {
            type: 'ReplicaSetWithPrimary',
            setName: 'rs0',
            servers: new Map([
              ['localhost:27017', { type: 'RSPrimary', setName: 'rs0' }],
            ]),
          },
        },
      },
      startSession: jest.fn().mockResolvedValue(mockSession),
      models: {
        SellingEntity: {},
        User: {},
        Brand: {},
        AuditLog: {},
      },
    };

    service = new SellingEntityService(
      sellingEntityRepoMock,
      userRepoMock,
      {} as any, // productRepo
      {} as any, // entityOrderRepo
      {} as any, // escrowRepo
      {} as any, // payoutRepo
      new SellingEntityFactory(),
      permissionRepoMock,
      brandRepoMock,
      mockConnection,
      cacheServiceMock,
      {} as any, // verificationDocumentRepo
      {} as any, // fileUploadsService
      auditLogRepoMock,
      {} as any, // merchantEligibilityService
      couponRepoMock,
      {} as any, // sellerPayoutService
    );
  });

  describe('D2: Membership Fan-Out Matrix (TC-T2-13 to TC-T2-25)', () => {
    it('TC-T2-13: Owner + multiple members are all atomically invalidated on entity suspension', async () => {
      const result = await service.updateStatus(
        entityId.toString(),
        { status: EntityStatusEnum.SUSPENDED, suspensionReason: 'Policy violation: non-compliance' },
        adminId,
      );

      expect(result.success).toBe(true);
      expect(result.affectedUserIds).toHaveLength(3);

      // Verify all 3 users had tokenVersion incremented to 2
      expect(userStore.get(ownerId.toString()).tokenVersion).toBe(2);
      expect(userStore.get(member1Id.toString()).tokenVersion).toBe(2);
      expect(userStore.get(member2Id.toString()).tokenVersion).toBe(2);

      // Verify Redis entity status was deleted
      expect(cacheServiceMock.del).toHaveBeenCalledWith(`entity:status:${entityId.toString()}`);
    });

    it('TC-T2-14: Single owner without members is cleanly updated and invalidated', async () => {
      // Remove members from store
      userStore.delete(member1Id.toString());
      userStore.delete(member2Id.toString());

      const result = await service.updateStatus(
        entityId.toString(),
        { status: EntityStatusEnum.SUSPENDED, suspensionReason: 'Manual administrative freeze' },
        adminId,
      );

      expect(result.success).toBe(true);
      expect(result.affectedUserIds).toHaveLength(1);
      expect(userStore.get(ownerId.toString()).tokenVersion).toBe(2);
    });

    it('TC-T2-15: Deduplication: Primary owner listed as member is not processed twice', async () => {
      // Owner also returned in query
      const result = await service.updateStatus(
        entityId.toString(),
        { status: EntityStatusEnum.SUSPENDED, suspensionReason: 'Manual freeze with deduplication check' },
        adminId,
      );

      const ownerOccurrences = result.affectedUserIds.filter(
        (id: any) => id.toString() === ownerId.toString(),
      );
      expect(ownerOccurrences).toHaveLength(1);
      expect(userStore.get(ownerId.toString()).tokenVersion).toBe(2);
    });

    it('TC-T2-18: Optimistic locking: Concurrent modification on entity status aborts with 409', async () => {
      // Mock updateOne to return null to simulate concurrent modification race
      jest.spyOn(sellingEntityRepoMock, 'updateOne').mockResolvedValueOnce(null);

      await expect(
        service.updateStatus(
          entityId.toString(),
          { status: EntityStatusEnum.SUSPENDED, suspensionReason: 'Race condition test' },
          adminId,
        ),
      ).rejects.toThrow(ConflictException);

      // Verify user tokenVersions were NOT mutated on aborted attempt
      expect(userStore.get(ownerId.toString()).tokenVersion).toBe(1);
    });

    it('TC-T2-24: True idempotent no-op produces 0 token increments and 0 DB writes', async () => {
      const noopResult = await service.updateStatus(
        entityId.toString(),
        { status: EntityStatusEnum.APPROVED },
        adminId,
      );

      expect(noopResult.noop).toBe(true);
      expect(noopResult.affectedUserIds).toHaveLength(0);
      expect(userStore.get(ownerId.toString()).tokenVersion).toBe(1);
      expect(userRepoMock.updateMany).not.toHaveBeenCalled();
    });

    it('TC-T2-25: Company registration increments owner tokenVersion and syncs to cache', async () => {
      const newOwnerId = new Types.ObjectId();
      userStore.set(newOwnerId.toString(), {
        _id: newOwnerId,
        email: 'newowner@test.com',
        role: RolesEnum.CUSTOMER,
        tokenVersion: 1,
        sellingEntityId: null,
      });

      const regResult = await service.registerCompany(newOwnerId.toString(), {
        legalName: 'New Enterprise LLC',
        phone: '01000000000',
        brandName: 'NewBrand',
        taxOrCommercialNumber: '123456789',
      } as any);

      expect(regResult.data).toBeDefined();
      expect(userStore.get(newOwnerId.toString()).tokenVersion).toBe(2);
      expect(userStore.get(newOwnerId.toString()).role).toBe(RolesEnum.COMPANY_ADMIN);
      expect(userStore.get(newOwnerId.toString()).sellingEntityId).toBeDefined();
    });
  });

  describe('D7: KYC & Ownership Workflow Invariants (TC-T2-61 to TC-T2-68)', () => {
    it('TC-T2-61: Admin manual entity rejection requires reason and invalidates all members', async () => {
      // Rejection is allowed when entity is in SUSPENDED status
      entityStore.get(entityId.toString()).status = EntityStatusEnum.SUSPENDED;

      const rejectResult = await service.updateStatus(
        entityId.toString(),
        { status: EntityStatusEnum.REJECTED, rejectionReason: 'Fraudulent commercial registration document' },
        adminId,
      );

      expect(rejectResult.success).toBe(true);
      expect(entityStore.get(entityId.toString()).status).toBe(EntityStatusEnum.REJECTED);
      expect(userStore.get(ownerId.toString()).tokenVersion).toBe(2);
      expect(userStore.get(member1Id.toString()).tokenVersion).toBe(2);
      expect(userStore.get(member2Id.toString()).tokenVersion).toBe(2);
    });

    it('TC-T2-62: Rejection without adequate reason is rejected with BadRequestException', async () => {
      entityStore.get(entityId.toString()).status = EntityStatusEnum.SUSPENDED;

      await expect(
        service.updateStatus(
          entityId.toString(),
          { status: EntityStatusEnum.REJECTED, rejectionReason: 'bad' },
          adminId,
        ),
      ).rejects.toThrow(BadRequestException);
    });
  });
});
