import {
  CallHandler,
  ExecutionContext,
  Injectable,
  Logger,
  NestInterceptor,
  Optional,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { from, Observable } from 'rxjs';
import { catchError, concatMap } from 'rxjs/operators';
import { AUDITABLE_KEY, AuditableOptions } from '../decorators/auditable.decorator';
import { AuditService } from '../../modules/audit/audit.service';
import { AuditActionEnum } from '../enums/audit-action.enum';

@Injectable()
export class AuditLogInterceptor implements NestInterceptor {
  private readonly logger = new Logger(AuditLogInterceptor.name);

  constructor(
    private readonly reflector: Reflector,
    @Optional() private readonly auditService?: AuditService,
    @Optional() private readonly eventEmitter?: EventEmitter2,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    const auditable = this.reflector.getAllAndOverride<AuditableOptions>(
      AUDITABLE_KEY,
      [context.getHandler(), context.getClass()],
    );

    if (!auditable) {
      return next.handle();
    }

    const http = context.switchToHttp();
    const req = http.getRequest();
    if (!req) {
      return next.handle();
    }

    const actorId =
      req.user?.id ||
      req.user?.sub ||
      req.user?._id ||
      req.user?.userId ||
      '000000000000000000000000';

    const actorType = req.user ? 'USER' : 'ANONYMOUS';

    const ipAddress =
      req.ip ||
      req.headers?.['x-forwarded-for'] ||
      req.socket?.remoteAddress ||
      '127.0.0.1';

    const correlationId =
      req.headers?.['x-correlation-id'] || req.headers?.['x-request-id'] || undefined;

    const action = (auditable.action as AuditActionEnum) || AuditActionEnum.UPDATE;

    // Strict previousState contract:
    // On CREATE, previousState is strictly undefined.
    // On UPDATE/DELETE, captured solely via previousStateExtractor. req.body is NEVER conflated with previousState.
    let previousStatePromise: Promise<Record<string, any> | undefined> | Record<string, any> | undefined;
    if (action !== AuditActionEnum.CREATE && typeof auditable.previousStateExtractor === 'function') {
      try {
        previousStatePromise = auditable.previousStateExtractor(req);
      } catch (extractorErr: any) {
        this.logger.warn(
          `Failed to extract previousState for ${auditable.targetEntity}: ${extractorErr?.message}`,
        );
      }
    }

    return next.handle().pipe(
      concatMap((resData) =>
        from(
          (async () => {
            try {
              const previousState = previousStatePromise
                ? this.sanitizeState(await previousStatePromise)
                : undefined;

              const targetId = this.resolveTargetId(auditable, req, resData, actorId);
              const newState = this.sanitizeState(resData?.data || resData);
              const targetEntity = auditable.targetEntity;

              // Zero-trust tenant attribution
              const tenantAttribution = this.resolveTenantAttribution(auditable, req, resData);

              const auditPayload: any = {
                actorId: String(actorId),
                action,
                targetEntity,
                targetId: String(targetId),
                previousState,
                newState,
                ipAddress: String(ipAddress),
                tenantScope: tenantAttribution.tenantScope,
              };

              if (actorType !== 'USER') {
                auditPayload.actorType = actorType;
              }
              if (tenantAttribution.sellingEntityId) {
                auditPayload.sellingEntityId = String(tenantAttribution.sellingEntityId);
              }
              if (correlationId) {
                auditPayload.correlationId = String(correlationId);
              }

              if (this.auditService) {
                await this.auditService.logAction(auditPayload);
              } else if (this.eventEmitter) {
                this.eventEmitter.emit('audit.log', {
                  actorId: auditPayload.actorId,
                  action: auditPayload.action,
                  targetEntity: auditPayload.targetEntity,
                  targetId: auditPayload.targetId,
                  previousState: auditPayload.previousState,
                  newState: auditPayload.newState,
                  ipAddress: auditPayload.ipAddress,
                  options: {
                    actorType: auditPayload.actorType,
                    sellingEntityId: auditPayload.sellingEntityId,
                    tenantScope: auditPayload.tenantScope,
                    correlationId: auditPayload.correlationId,
                  },
                });
              }
            } catch (err: any) {
              this.logger.warn(
                `Failed to record audit log for ${auditable.targetEntity}:${auditable.action} - ${err?.message}`,
              );
            }
            return resData;
          })(),
        ),
      ),
      catchError((err) =>
        from(
          (async () => {
            try {
              const previousState = previousStatePromise
                ? this.sanitizeState(await previousStatePromise)
                : undefined;

              const targetId = this.resolveTargetId(auditable, req, null, actorId);
              const targetEntity = auditable.targetEntity;
              const tenantAttribution = this.resolveTenantAttribution(auditable, req, null);

              const failedState = {
                error: err?.message || 'Unknown error',
                statusCode: err?.status || err?.statusCode || 500,
                status: 'FAILED',
              };

              const auditPayload: any = {
                actorId: String(actorId),
                action,
                targetEntity,
                targetId: String(targetId),
                previousState,
                newState: failedState,
                ipAddress: String(ipAddress),
                tenantScope: tenantAttribution.tenantScope,
              };

              if (actorType !== 'USER') {
                auditPayload.actorType = actorType;
              }
              if (tenantAttribution.sellingEntityId) {
                auditPayload.sellingEntityId = String(tenantAttribution.sellingEntityId);
              }
              if (correlationId) {
                auditPayload.correlationId = String(correlationId);
              }

              if (this.auditService) {
                await this.auditService.logAction(auditPayload);
              } else if (this.eventEmitter) {
                this.eventEmitter.emit('audit.log', {
                  actorId: auditPayload.actorId,
                  action: auditPayload.action,
                  targetEntity: auditPayload.targetEntity,
                  targetId: auditPayload.targetId,
                  previousState: auditPayload.previousState,
                  newState: auditPayload.newState,
                  ipAddress: auditPayload.ipAddress,
                  options: {
                    actorType: auditPayload.actorType,
                    sellingEntityId: auditPayload.sellingEntityId,
                    tenantScope: auditPayload.tenantScope,
                    correlationId: auditPayload.correlationId,
                  },
                });
              }
            } catch (auditErr: any) {
              this.logger.warn(
                `Failed to record failed audit log for ${auditable.targetEntity}:${auditable.action} - ${auditErr?.message}`,
              );
            }
            throw err;
          })(),
        ),
      ),
    );
  }

  public resolveTenantAttribution(
    auditable: AuditableOptions,
    req: any,
    resData?: any,
  ): { sellingEntityId?: string; tenantScope: string } {
    // 1. Authoritative: cryptographically verified JWT claims
    if (req.user?.sellingEntityId) {
      return {
        sellingEntityId: String(req.user.sellingEntityId),
        tenantScope: 'SELLING_ENTITY',
      };
    }

    // 2. Custom tenant extractor if configured on @Auditable
    if (typeof auditable.tenantIdExtractor === 'function') {
      try {
        const extracted = auditable.tenantIdExtractor(req, resData);
        if (extracted) {
          return {
            sellingEntityId: String(extracted),
            tenantScope: 'SELLING_ENTITY',
          };
        }
      } catch {
        // Fallback
      }
    }

    // 3. For creation responses (e.g. seller registration or entity creation), derive from response data
    const entity = resData?.data || resData;
    if (resData?.sellingEntity?.id || resData?.sellingEntity?._id) {
      return {
        sellingEntityId: String(resData.sellingEntity.id || resData.sellingEntity._id),
        tenantScope: 'SELLING_ENTITY',
      };
    }
    if (auditable.targetEntity === 'SellingEntity' && (entity?._id || entity?.id)) {
      return {
        sellingEntityId: String(entity._id || entity.id),
        tenantScope: 'SELLING_ENTITY',
      };
    }

    // 4. Admin / Super Admin acting on a specific route parameter
    const userRole = (req.user?.role || '').toString().toUpperCase().trim();
    if (
      (userRole === 'SUPER_ADMIN' || userRole === 'ADMIN') &&
      req.params?.sellingEntityId
    ) {
      return {
        sellingEntityId: String(req.params.sellingEntityId),
        tenantScope: 'SELLING_ENTITY',
      };
    }

    // Untrusted req.body.sellingEntityId is STRICTLY PROHIBITED and ignored.
    return {
      sellingEntityId: undefined,
      tenantScope: 'GLOBAL',
    };
  }

  private resolveTargetId(
    options: AuditableOptions,
    req: any,
    resData: any,
    actorId?: string,
  ): string {
    if (typeof options.targetIdExtractor === 'function') {
      try {
        const customId = options.targetIdExtractor(req, resData);
        if (customId) return String(customId);
      } catch {
        // fallback
      }
    }

    // 1. From request params
    if (req.params?.id) return String(req.params.id);
    if (req.params?.entityId) return String(req.params.entityId);
    if (req.params?.targetId) return String(req.params.targetId);
    if (req.params?.sellingEntityId) return String(req.params.sellingEntityId);

    // 2. From response data (crucial for CREATE operations)
    const entity = resData?.data || resData;
    if (entity?._id) return String(entity._id);
    if (entity?.id) return String(entity.id);
    if (Array.isArray(entity) && entity[0]?._id) return String(entity[0]._id);

    // 3. From request body (Only direct entity ID, NEVER sellingEntityId fallback)
    if (req.body?._id) return String(req.body._id);
    if (req.body?.id) return String(req.body.id);

    // 4. For User entity, target is the user themselves (actorId)
    if (options.targetEntity === 'User' && actorId && actorId !== '000000000000000000000000') {
      return String(actorId);
    }

    // 5. Fallback to UNKNOWN
    return 'UNKNOWN';
  }

  public sanitizeState(
    data: any,
    visited: WeakSet<object> = new WeakSet(),
    depth = 0,
  ): Record<string, any> | undefined {
    if (!data || typeof data !== 'object') return undefined;

    if (depth > 5) {
      return '[MAX_DEPTH_REACHED]' as any;
    }

    // Buffer handling
    if (typeof Buffer !== 'undefined' && Buffer.isBuffer(data)) {
      return '[BINARY_DATA]' as any;
    }

    // Convert Mongoose Document or object with .toObject()/.toJSON() into plain JavaScript object
    let raw = data;
    if (typeof raw.toObject === 'function') {
      try {
        raw = raw.toObject({ depopulate: true });
      } catch {
        // Fallback if toObject fails
      }
    } else if (typeof raw.toJSON === 'function' && !(raw instanceof Date)) {
      try {
        raw = raw.toJSON();
      } catch {
        // Fallback if toJSON fails
      }
    }

    if (!raw || typeof raw !== 'object') return undefined;

    // Cycle detection using WeakSet
    if (visited.has(raw)) {
      return '[CIRCULAR]' as any;
    }
    visited.add(raw);

    const sensitiveTokens = new Set([
      'password',
      'currentpassword',
      'newpassword',
      'confirmpassword',
      'token',
      'refreshtoken',
      'accesstoken',
      'resettoken',
      'otp',
      'otphash',
      'emailverificationotphash',
      'secret',
      'pin',
      'cvv',
      'cvc',
      'pan',
      'iban',
      'cardnumber',
      'accountnumber',
      'nationalid',
      'taxnumber',
      'privatekey',
      'creditcard',
      'passphrase',
      'authorization',
    ]);

    const isSensitiveKey = (key: string): boolean => {
      const lower = key.toLowerCase();
      // Safe exclusions: preserve company identity and general metadata
      if (
        lower === 'companyname' ||
        lower === 'company_name' ||
        lower === 'company' ||
        lower === 'title' ||
        lower === 'name' ||
        lower === 'description'
      ) {
        return false;
      }

      if (sensitiveTokens.has(lower)) {
        return true;
      }

      // Tokenize by delimiter (_, -, space) and camelCase
      const tokens = key
        .replace(/([a-z])([A-Z])/g, '$1 $2')
        .toLowerCase()
        .split(/[\s_\-]+/);

      return tokens.some((token) => sensitiveTokens.has(token));
    };

    const sanitizeValue = (val: any): any => {
      if (val === null || val === undefined) return val;
      if (typeof val !== 'object') return val;

      if (val instanceof Date) return val.toISOString();
      if (val._bsontype === 'ObjectID' || val.constructor?.name === 'ObjectId') {
        return val.toString();
      }

      if (typeof Buffer !== 'undefined' && Buffer.isBuffer(val)) {
        return '[BINARY_DATA]';
      }

      if (Array.isArray(val)) {
        return val.map((item) => sanitizeValue(item));
      }

      return this.sanitizeState(val, visited, depth + 1);
    };

    if (Array.isArray(raw)) {
      return raw.map((item) => sanitizeValue(item)) as any;
    }

    const sanitized: Record<string, any> = {};
    for (const [key, value] of Object.entries(raw)) {
      // Omit Mongoose internal structures and schema properties
      if (key.startsWith('$') || key === '_doc' || key === 'schema') {
        continue;
      }

      if (isSensitiveKey(key)) {
        sanitized[key] = '[REDACTED]';
      } else {
        sanitized[key] = sanitizeValue(value);
      }
    }
    return sanitized;
  }
}
