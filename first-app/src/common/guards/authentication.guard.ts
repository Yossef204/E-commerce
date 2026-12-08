import {
  CanActivate,
  Injectable,
  UnauthorizedException,
  ForbiddenException,
  Inject,
  Optional,
} from '@nestjs/common';
import { ExecutionContext } from '@nestjs/common/interfaces/features/execution-context.interface';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, Types } from 'mongoose';
import { GqlExecutionContext } from '@nestjs/graphql';
import {
  CACHE_SERVICE,
  ICache,
} from '../../shared/cache/interfaces/cache-service.interface';
import {
  parseAndValidateTokenVersion,
  syncTokenVersionToCache,
  getCachedTokenVersion,
} from '../utils/token-version.util';
import { IS_PUBLIC } from '../decorators/public.decorator';
import { AuditService } from '../../modules/audit/audit.service';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { AuditActionEnum } from '../enums/audit-action.enum';

export const AUTHENTICATED_REQUEST_SYMBOL = Symbol('AUTHENTICATED_REQUEST_VERIFIED');

export function normalizeTenantClaim(val: any): string | null {
  if (val === null || val === undefined) return null;
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (trimmed === '' || trimmed === 'null' || trimmed === 'undefined') return null;
    if (Types.ObjectId.isValid(trimmed)) return new Types.ObjectId(trimmed).toString();
    throw new UnauthorizedException('Authentication token contains malformed tenant identifier');
  }
  if (val instanceof Types.ObjectId) return val.toString();
  if (typeof val === 'object' && val._id && Types.ObjectId.isValid(val._id)) {
    return new Types.ObjectId(val._id).toString();
  }
  throw new UnauthorizedException('Authentication token contains invalid tenant claim type');
}

export function normalizeRole(val: any): string {
  if (val === null || val === undefined) return 'customer';
  if (typeof val !== 'string') {
    throw new UnauthorizedException('Authentication token contains malformed role claim');
  }
  const trimmed = val.trim().toLowerCase();
  if (trimmed === '') {
    throw new UnauthorizedException('Authentication token contains empty role claim');
  }
  if (trimmed === 'super_admin' || trimmed === 'superadmin') return 'admin';
  return trimmed;
}

@Injectable()
export class AuthenticationGuard implements CanActivate {
  constructor(
    private readonly jwtService: JwtService,
    private readonly reflector: Reflector,
    private readonly configService: ConfigService,
    @Optional() @Inject(CACHE_SERVICE) private readonly cacheService?: ICache,
    @Optional() @InjectConnection() private readonly connection?: Connection,
    @Optional() private readonly auditService?: AuditService,
    @Optional() private readonly eventEmitter?: EventEmitter2,
  ) {}

  private recordTokenRejected(reason: string, req: any, userId?: string): void {
    try {
      const ip = req?.ip || req?.headers?.['x-forwarded-for'] || '127.0.0.1';
      const payload = {
        actorId: userId && Types.ObjectId.isValid(userId) ? userId : null,
        actorType: (userId ? 'USER' : 'ANONYMOUS') as any,
        action: AuditActionEnum.TOKEN_REJECTED,
        targetEntity: 'Token',
        targetId: userId || 'REJECTED_ACCESS_TOKEN',
        newState: { reason, status: 'REJECTED' },
        ipAddress: String(ip),
        tenantScope: 'GLOBAL',
      };
      if (this.auditService) {
        this.auditService.logAction(payload).catch(() => {});
      } else if (this.eventEmitter) {
        this.eventEmitter.emit('audit.log', {
          actorId: payload.actorId,
          action: payload.action,
          targetEntity: payload.targetEntity,
          targetId: payload.targetId,
          previousState: undefined,
          newState: payload.newState,
          ipAddress: payload.ipAddress,
          options: { actorType: payload.actorType, tenantScope: payload.tenantScope },
        });
      }
    } catch {
      // Non-fatal
    }
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    let req: any;
    if (typeof context.getType === 'function' && context.getType<string>() === 'graphql') {
      const gqlContext = GqlExecutionContext.create(context);
      req = gqlContext.getContext()?.req;
    } else {
      req = context.switchToHttp().getRequest();
    }

    // Only allow bypass if AuthenticationGuard ITSELF has already performed complete cryptographic,
    // revocation, and status verification in the exact same request lifecycle (e.g. global + controller guard).
    // An untrusted pre-populated req.user cannot forge the internal Symbol.
    if (req && req[AUTHENTICATED_REQUEST_SYMBOL] === true && (req.user?.id || req.user?.sub)) {
      return true;
    }

    const authorization = req?.headers?.authorization;
    if (!authorization) {
      this.recordTokenRejected('MISSING_AUTHORIZATION_HEADER', req);
      throw new UnauthorizedException('Authentication token is missing');
    }

    const token = authorization.split(' ')[1];
    if (!token) {
      this.recordTokenRejected('MALFORMED_AUTHORIZATION_TOKEN', req);
      throw new UnauthorizedException('Authentication token is malformed');
    }

    const jwtConfig = this.configService.get<any>('jwt');
    const accessSecret =
      this.configService.get<string>('JWT_SECRET') ||
      jwtConfig?.accessSecret ||
      this.configService.get<string>('jwt.accessSecret') ||
      process.env.ACCESS_TOKEN_SECRET;

    if (!accessSecret || typeof accessSecret !== 'string' || accessSecret.trim() === '') {
      throw new UnauthorizedException(
        'Authentication service is misconfigured: missing JWT secret',
      );
    }

    let activeUserId: string | undefined = undefined;
    try {
      const decoded: any = await this.jwtService.verifyAsync(token, {
        secret: accessSecret,
      });

      if (decoded) {
        if (!decoded.id && decoded.sub) decoded.id = decoded.sub;
        if (!decoded.sub && decoded.id) decoded.sub = decoded.id;
      }

      // Enforce presence and validity of MongoDB user identifier (sub / id)
      const userId = decoded?.sub || decoded?.id;
      activeUserId = userId;
      if (!userId || typeof userId !== 'string' || !Types.ObjectId.isValid(userId)) {
        throw new UnauthorizedException(
          'Authentication token contains invalid or missing user identifier',
        );
      }

      // Token Invalidation Check via Redis and Database authoritative source
      try {
          // 1. Check cache using canonical key first (with legacy fallback)
          let currentRedisVersion: number | null = null;
          if (this.cacheService) {
            currentRedisVersion = await Promise.race([
              getCachedTokenVersion(this.cacheService, userId),
              new Promise<null>((resolve) => setTimeout(() => resolve(null), 150)),
            ]);
          }

          let dbUser: any = null;
          let dbError = false;

          // 2. Authoritative Verification from MongoDB
          const isDbConnected = !this.connection || this.connection.readyState === undefined || this.connection.readyState === 1;
          if (this.connection && isDbConnected && Types.ObjectId.isValid(userId)) {
            try {
              const userModel = this.connection.models['User'];
              if (userModel) {
                dbUser = await userModel.findById(userId).select('tokenVersion status sellingEntityId role').lean();
              }
            } catch (dbErr: any) {
              if (dbErr instanceof UnauthorizedException) throw dbErr;
              dbError = true;
            }
          } else {
            dbError = true;
          }

          // Case: MongoDB Unavailable or Error -> Fail closed
          if (dbError) {
            throw new UnauthorizedException(
              'Security verification failed: unable to verify session revocation state',
            );
          }

          if (!dbUser) {
            throw new UnauthorizedException('User account not found');
          }

          // Parse authoritative version from MongoDB (validates >= 0 integer, rejects NaN/negative)
          const dbVersion = parseAndValidateTokenVersion(
            (dbUser as any).tokenVersion,
            'dbTokenVersion',
          );

          // Account status enforcement: Inactive/blocked accounts are forbidden (403)
          const status = ((dbUser as any).status || '').toString().toUpperCase().trim();
          if (status && status !== 'ACTIVE') {
            if (status === 'BLOCKED') {
              throw new ForbiddenException('تم حظر هذا الحساب من قبل إدارة المنصة');
            }
            if (status === 'SUSPENDED') {
              throw new ForbiddenException('هذا الحساب معلق حالياً');
            }
            if (status === 'DEACTIVATED') {
              throw new ForbiddenException('هذا الحساب معطل حالياً');
            }
            throw new ForbiddenException(`الحساب غير نشط (الحالة: ${status})`);
          }

          // MongoDB is ALWAYS the authoritative source of truth.
          const expectedVersion = dbVersion;

          // Repair or populate cache if cache was missing or desynchronized
          if (currentRedisVersion !== dbVersion && this.cacheService) {
            await syncTokenVersionToCache(this.cacheService, userId, dbVersion);
          }

          // Parse and validate incoming tokenVersion from JWT claims
          const incomingTokenVersion = parseAndValidateTokenVersion(
            decoded.tokenVersion,
            'incomingTokenVersion',
          );

          if (incomingTokenVersion !== expectedVersion) {
            throw new UnauthorizedException('الجلسة ملغاة، يرجى تسجيل الدخول مجدداً');
          }

          // 3. Role Freshness Cross-Check
          if (decoded.role !== undefined && decoded.role !== null) {
            const incomingRole = normalizeRole(decoded.role);
            const dbRole = normalizeRole((dbUser as any).role);
            if (incomingRole !== dbRole) {
              throw new UnauthorizedException('User role has changed. Please authenticate again.');
            }
          }

          // 4. Symmetric Tenant Claim Validation (7-Case Truth Table)
          const incomingSellingEntityId = normalizeTenantClaim(decoded.sellingEntityId);
          const dbSellingEntityId = normalizeTenantClaim((dbUser as any).sellingEntityId);

          if (incomingSellingEntityId !== dbSellingEntityId) {
            if (incomingSellingEntityId && !dbSellingEntityId) {
              throw new UnauthorizedException('Tenant membership is stale or revoked: user no longer associated with entity');
            }
            if (!incomingSellingEntityId && dbSellingEntityId) {
              throw new UnauthorizedException('Tenant membership claim is missing: token must be refreshed');
            }
            throw new UnauthorizedException('Tenant membership mismatch: token claims foreign entity');
          }
        } catch (cacheErr: any) {
          if (
            cacheErr instanceof UnauthorizedException ||
            cacheErr instanceof ForbiddenException
          ) {
            throw cacheErr;
          }
          throw new UnauthorizedException('Authentication verification failed');
        }

      req.user = decoded;
      req[AUTHENTICATED_REQUEST_SYMBOL] = true;
      return true;
    } catch (error: any) {
      this.recordTokenRejected(error?.message || 'INVALID_OR_EXPIRED_TOKEN', req, activeUserId);
      if (
        error instanceof UnauthorizedException ||
        error instanceof ForbiddenException
      ) {
        throw error;
      }
      if (
        error?.name === 'TokenExpiredError' ||
        error?.message === 'SESSION_EXPIRED'
      ) {
        throw new UnauthorizedException('SESSION_EXPIRED');
      }
      throw new UnauthorizedException('Invalid or expired authentication token');
    }
  }
}
