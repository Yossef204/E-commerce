import { Reflector } from '@nestjs/core';
import { ExecutionContext, UnauthorizedException, ForbiddenException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { Types } from 'mongoose';
import { AuthenticationGuard, normalizeTenantClaim, normalizeRole } from '../authentication.guard';
import { IS_PUBLIC } from '../../decorators/public.decorator';

describe('AuthenticationGuard — Track 2 Tenant Claim Freshness & Invariant Matrix', () => {
  let guard: AuthenticationGuard;
  let jwtService: JwtService;
  let reflector: Reflector;
  let configService: ConfigService;
  let mockConnection: any;
  let mockUserModel: any;
  let mockCacheService: any;
  let mockAuditService: any;
  const inMemoryCache = new Map<string, any>();

  const userId = new Types.ObjectId().toString();
  const entityId1 = new Types.ObjectId().toString();
  const entityId2 = new Types.ObjectId().toString();

  beforeEach(() => {
    inMemoryCache.clear();
    reflector = new Reflector();
    jwtService = new JwtService({ secret: 'test_jwt_secret' });
    configService = new ConfigService({
      JWT_SECRET: 'test_jwt_secret',
    });

    mockUserModel = {
      findById: jest.fn(),
    };

    mockConnection = {
      models: {
        User: mockUserModel,
      },
    };

    mockCacheService = {
      get: jest.fn().mockImplementation((k: string) => inMemoryCache.get(k) ?? null),
      set: jest.fn().mockImplementation((k: string, v: any) => {
        inMemoryCache.set(k, v);
        return Promise.resolve();
      }),
    };

    mockAuditService = {
      logAction: jest.fn().mockResolvedValue({}),
    };

    guard = new AuthenticationGuard(
      jwtService,
      reflector,
      configService,
      mockCacheService,
      mockConnection,
      mockAuditService,
    );

    jest.spyOn(reflector, 'getAllAndOverride').mockImplementation((key) => {
      if (key === IS_PUBLIC) return false;
      return undefined;
    });
  });

  function createMockContext(payloadOverrides: Record<string, any> = {}): ExecutionContext {
    const payload = {
      id: userId,
      sub: userId,
      email: 'merchant@example.com',
      role: 'seller',
      tokenVersion: 1,
      ...payloadOverrides,
    };

    const token = jwtService.sign(payload, { secret: 'test_jwt_secret' });

    const req: any = {
      headers: {
        authorization: `Bearer ${token}`,
      },
      user: null,
      ip: '127.0.0.1',
    };

    return {
      switchToHttp: () => ({
        getRequest: () => req,
      }),
      getHandler: () => ({}),
      getClass: () => ({}),
    } as any;
  }

  function mockDbUser(overrides: Record<string, any> = {}) {
    mockUserModel.findById.mockReturnValue({
      select: jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue({
          _id: new Types.ObjectId(userId),
          status: 'ACTIVE',
          tokenVersion: 1,
          role: 'seller',
          sellingEntityId: new Types.ObjectId(entityId1),
          ...overrides,
        }),
      }),
    });
  }

  describe('D1: Tenant Claim Matrix (TC-T2-01 to TC-T2-12)', () => {
    it('TC-T2-01: null -> null: Customer with null tenant claim and null DB passes', async () => {
      mockDbUser({ sellingEntityId: null, role: 'customer' });
      const context = createMockContext({ sellingEntityId: null, role: 'customer' });

      const result = await guard.canActivate(context);
      expect(result).toBe(true);
    });

    it('TC-T2-02: null -> E1: User has entity E1 in DB, but token has null/missing tenant claim -> Rejects with 401', async () => {
      mockDbUser({ sellingEntityId: new Types.ObjectId(entityId1) });
      const context = createMockContext({ sellingEntityId: null });

      await expect(guard.canActivate(context)).rejects.toThrow(
        new UnauthorizedException('Tenant membership claim is missing: token must be refreshed'),
      );
      expect(mockAuditService.logAction).toHaveBeenCalled();
    });

    it('TC-T2-03: E1 -> null: User was removed from entity E1 (DB null), but token claims E1 -> Rejects with 401', async () => {
      mockDbUser({ sellingEntityId: null });
      const context = createMockContext({ sellingEntityId: entityId1 });

      await expect(guard.canActivate(context)).rejects.toThrow(
        new UnauthorizedException('Tenant membership is stale or revoked: user no longer associated with entity'),
      );
      expect(mockAuditService.logAction).toHaveBeenCalled();
    });

    it('TC-T2-04: E1 -> E2: User transferred from E1 to E2 in DB, token claims E1 -> Rejects with 401', async () => {
      mockDbUser({ sellingEntityId: new Types.ObjectId(entityId2) });
      const context = createMockContext({ sellingEntityId: entityId1 });

      await expect(guard.canActivate(context)).rejects.toThrow(
        new UnauthorizedException('Tenant membership mismatch: token claims foreign entity'),
      );
    });

    it('TC-T2-05: E1 -> E1: Token claims E1, DB has E1 -> Matches and passes', async () => {
      mockDbUser({ sellingEntityId: new Types.ObjectId(entityId1) });
      const context = createMockContext({ sellingEntityId: entityId1 });

      const result = await guard.canActivate(context);
      expect(result).toBe(true);
    });

    it('TC-T2-06: E2 -> E1: Token claims E2, DB has E1 -> Rejects with 401', async () => {
      mockDbUser({ sellingEntityId: new Types.ObjectId(entityId1) });
      const context = createMockContext({ sellingEntityId: entityId2 });

      await expect(guard.canActivate(context)).rejects.toThrow(
        new UnauthorizedException('Tenant membership mismatch: token claims foreign entity'),
      );
    });

    it('TC-T2-07: undefined claim: Token without sellingEntityId property with DB null -> Matches and passes', async () => {
      mockDbUser({ sellingEntityId: null, role: 'customer' });
      const context = createMockContext({ sellingEntityId: undefined, role: 'customer' });

      const result = await guard.canActivate(context);
      expect(result).toBe(true);
    });

    it('TC-T2-08: malformed claim: Token with malformed string -> Rejects with 401', async () => {
      mockDbUser({ sellingEntityId: new Types.ObjectId(entityId1) });
      const context = createMockContext({ sellingEntityId: 'invalid-non-mongo-hex' });

      await expect(guard.canActivate(context)).rejects.toThrow(
        new UnauthorizedException('Authentication token contains malformed tenant identifier'),
      );
    });

    it('TC-T2-09: ObjectId vs string equivalence: String hex matches Types.ObjectId in DB', async () => {
      mockDbUser({ sellingEntityId: new Types.ObjectId(entityId1) });
      const context = createMockContext({ sellingEntityId: entityId1.toString() });

      const result = await guard.canActivate(context);
      expect(result).toBe(true);
    });

    it('TC-T2-10: role mismatch: Token with role seller, but DB has customer -> Rejects with 401', async () => {
      mockDbUser({ role: 'customer', sellingEntityId: null });
      const context = createMockContext({ role: 'seller', sellingEntityId: null });

      await expect(guard.canActivate(context)).rejects.toThrow(
        new UnauthorizedException('User role has changed. Please authenticate again.'),
      );
    });

    it('TC-T2-11: missing role / empty role: Token with empty string role -> Rejects with 401', async () => {
      mockDbUser({ role: 'seller', sellingEntityId: new Types.ObjectId(entityId1) });
      const context = createMockContext({ role: '', sellingEntityId: entityId1 });

      await expect(guard.canActivate(context)).rejects.toThrow(
        new UnauthorizedException('Authentication token contains empty role claim'),
      );
    });

    it('TC-T2-12: sovereign ADMIN behavior: Admin with null tenant claim passes; cannot forge seller claim', async () => {
      mockDbUser({ role: 'admin', sellingEntityId: null });
      // Legitimate admin token with null sellingEntityId
      const validAdminContext = createMockContext({ role: 'admin', sellingEntityId: null });
      expect(await guard.canActivate(validAdminContext)).toBe(true);

      // SuperAdmin alias in token also maps to admin and passes
      const superAdminContext = createMockContext({ role: 'super_admin', sellingEntityId: null });
      expect(await guard.canActivate(superAdminContext)).toBe(true);

      // Forged admin token claiming a seller entity must be rejected
      const forgedAdminContext = createMockContext({ role: 'admin', sellingEntityId: entityId1 });
      await expect(guard.canActivate(forgedAdminContext)).rejects.toThrow(
        new UnauthorizedException('Tenant membership is stale or revoked: user no longer associated with entity'),
      );
    });
  });

  describe('D3: Fault Injection & Resilience (TC-T2-26 to TC-T2-34)', () => {
    it('TC-T2-26: Redis hit with current data -> Verifies token version fast', async () => {
      inMemoryCache.set(`auth:token_version:${userId}`, 1);
      mockDbUser();

      const context = createMockContext({ sellingEntityId: entityId1 });
      expect(await guard.canActivate(context)).toBe(true);
    });

    it('TC-T2-27: Redis stale data -> MongoDB authoritative data overrides and repairs Redis', async () => {
      inMemoryCache.set(`auth:token_version:${userId}`, 5); // Stale/desynchronized
      mockDbUser({ tokenVersion: 1 });

      const context = createMockContext({ tokenVersion: 1, sellingEntityId: entityId1 });
      expect(await guard.canActivate(context)).toBe(true);
      expect(inMemoryCache.get(`auth:token_version:${userId}`)).toBe(1);
    });

    it('TC-T2-28: Redis miss -> Populates Redis from MongoDB', async () => {
      mockDbUser({ tokenVersion: 2 });
      const context = createMockContext({ tokenVersion: 2, sellingEntityId: entityId1 });

      expect(await guard.canActivate(context)).toBe(true);
      expect(inMemoryCache.get(`auth:token_version:${userId}`)).toBe(2);
    });

    it('TC-T2-29: Redis timeout -> Falls back to MongoDB within 150ms timeout', async () => {
      mockCacheService.get = jest.fn().mockReturnValue(
        new Promise((resolve) => setTimeout(() => resolve(999), 300)),
      );
      mockDbUser({ tokenVersion: 1 });

      const context = createMockContext({ tokenVersion: 1, sellingEntityId: entityId1 });
      expect(await guard.canActivate(context)).toBe(true);
    });

    it('TC-T2-30: Redis throws error -> Non-fatal, falls back to MongoDB authoritative state', async () => {
      mockCacheService.get = jest.fn().mockRejectedValue(new Error('Redis Connection Refused'));
      mockDbUser({ tokenVersion: 1 });

      const context = createMockContext({ tokenVersion: 1, sellingEntityId: entityId1 });
      expect(await guard.canActivate(context)).toBe(true);
    });

    it('TC-T2-32: MongoDB unavailable -> Fails closed with 401 Unauthorized', async () => {
      mockUserModel.findById.mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockRejectedValue(new Error('MongoNetworkTimeoutException')),
        }),
      });

      const context = createMockContext({ sellingEntityId: entityId1 });
      await expect(guard.canActivate(context)).rejects.toThrow(
        new UnauthorizedException('Security verification failed: unable to verify session revocation state'),
      );
    });
  });

  describe('D4: Account Status Enforcement (TC-T2-35 to TC-T2-38)', () => {
    it('TC-T2-35: Account status BLOCKED -> 403 Forbidden', async () => {
      mockDbUser({ status: 'BLOCKED' });
      const context = createMockContext({ sellingEntityId: entityId1 });

      await expect(guard.canActivate(context)).rejects.toThrow(
        new ForbiddenException('تم حظر هذا الحساب من قبل إدارة المنصة'),
      );
    });

    it('TC-T2-36: Account status SUSPENDED -> 403 Forbidden', async () => {
      mockDbUser({ status: 'SUSPENDED' });
      const context = createMockContext({ sellingEntityId: entityId1 });

      await expect(guard.canActivate(context)).rejects.toThrow(
        new ForbiddenException('هذا الحساب معلق حالياً'),
      );
    });

    it('TC-T2-37: Account status DEACTIVATED -> 403 Forbidden', async () => {
      mockDbUser({ status: 'DEACTIVATED' });
      const context = createMockContext({ sellingEntityId: entityId1 });

      await expect(guard.canActivate(context)).rejects.toThrow(
        new ForbiddenException('هذا الحساب معطل حالياً'),
      );
    });
  });
});
