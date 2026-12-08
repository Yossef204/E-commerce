import { BadRequestException, ConflictException, Injectable, Logger, Optional } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { ConfigService } from '@nestjs/config';
import { ClientSession, Types } from 'mongoose';
import * as crypto from 'crypto';
import { AuditLogRepo, acquireAuditWriteCapability } from '../../models/audit-log/audit-log.repository';
import { CreateAuditLogDto } from './dto/create-audit-log.dto';
import { AuditLogEvent } from '../../common/events/audit-log.event';
import { IAuditLog } from '../../common/interfaces/audit-log.interface';
import { TAuditLog } from '../../models/audit-log/audit-log.schema';

export interface AuditQueryPaginationOptions {
  page?: number;
  limit?: number;
  skip?: number;
  tenantScope?: string;
  sellingEntityId?: string;
}

export type IntegrityVerificationStatus =
  | 'VALID'
  | 'TAMPERED'
  | 'LEGACY_UNSIGNED'
  | 'DOWNGRADE_ATTACK_REJECTED'
  | 'UNKNOWN_KEY';

export interface IntegrityVerificationResult {
  status: IntegrityVerificationStatus;
  isValid: boolean;
  keyVersion?: string;
}

/**
 * RFC 8785 conforming canonical JSON serializer.
 * Recursively sorts object keys lexicographically in Unicode code point order,
 * normalizes Date to ISO-8601 UTC strings, ObjectId to hex strings, and floats.
 */
export function canonicalizeJson(val: any): string {
  if (val === null || val === undefined) {
    return 'null';
  }
  if (typeof val !== 'object') {
    if (typeof val === 'number') {
      if (Object.is(val, -0)) return '0';
      if (!Number.isFinite(val)) return 'null';
    }
    return JSON.stringify(val);
  }
  if (val instanceof Date) {
    return JSON.stringify(val.toISOString());
  }
  if (typeof val.toHexString === 'function') {
    return JSON.stringify(val.toHexString());
  }
  if (typeof val.toString === 'function' && val._bsontype === 'ObjectId') {
    return JSON.stringify(val.toString());
  }
  if (Array.isArray(val)) {
    return '[' + val.map((item) => canonicalizeJson(item)).join(',') + ']';
  }
  const keys = Object.keys(val).sort();
  const entries: string[] = [];
  for (const key of keys) {
    const propVal = val[key];
    if (propVal !== undefined && typeof propVal !== 'function' && typeof propVal !== 'symbol') {
      entries.push(`${JSON.stringify(key)}:${canonicalizeJson(propVal)}`);
    }
  }
  return '{' + entries.join(',') + '}';
}

const SENSITIVE_KEY_REGEX = /password|secret|token|otp|authorization|refreshtoken|accesstoken|creditcard/i;

export function deepSanitizeAuditData(
  data: any,
  visited: WeakSet<object> = new WeakSet(),
  depth = 0,
): any {
  if (!data || typeof data !== 'object') return data;
  if (depth > 6) return '[MAX_DEPTH_REACHED]';
  if (typeof Buffer !== 'undefined' && Buffer.isBuffer(data)) return '[BINARY_DATA]';
  if (data instanceof Date) return data;
  if (data instanceof Types.ObjectId || typeof data.toHexString === 'function') return data;

  if (visited.has(data)) return '[CIRCULAR_REF]';
  visited.add(data);

  if (Array.isArray(data)) {
    return data.map((item) => deepSanitizeAuditData(item, visited, depth + 1));
  }

  const sanitized: Record<string, any> = {};
  for (const key of Object.keys(data)) {
    if (SENSITIVE_KEY_REGEX.test(key)) {
      sanitized[key] = '[REDACTED]';
    } else {
      sanitized[key] = deepSanitizeAuditData(data[key], visited, depth + 1);
    }
  }
  return sanitized;
}

export type CanonicalTenantContext =
  | {
      scope: 'GLOBAL';
      sellingEntityId: null;
      canonicalKey: 'GLOBAL';
    }
  | {
      scope: 'SELLING_ENTITY';
      sellingEntityId: Types.ObjectId;
      canonicalKey: `SE:${string}`;
    }
  | {
      scope: 'CROSS_TENANT';
      sellingEntityIds: Types.ObjectId[];
      canonicalKey: `CT:${string}`;
    }
  | {
      scope: 'UNKNOWN';
      sellingEntityId: null;
      canonicalKey: 'UNKNOWN';
    };

export class AuditIdempotencyCollisionError extends Error {
  constructor(
    public readonly identity: Record<string, any>,
    public readonly actorId: string | null,
    public readonly payloadHash: string,
  ) {
    super('Duplicate audit idempotency key collision inside transaction.');
    this.name = 'AuditIdempotencyCollisionError';
  }
}

const SUB_NAMESPACE_REGEX = /^[A-Z0-9_:-]{1,48}$/;

export function validateCanonicalTenantContext(ctx: CanonicalTenantContext): CanonicalTenantContext {
  if (!ctx || typeof ctx !== 'object') {
    throw new BadRequestException('Trusted CanonicalTenantContext is required.');
  }
  if (ctx.scope === 'GLOBAL') {
    if (ctx.sellingEntityId !== null || ctx.canonicalKey !== 'GLOBAL') {
      throw new BadRequestException('Invalid GLOBAL CanonicalTenantContext.');
    }
    return ctx;
  }
  if (ctx.scope === 'UNKNOWN') {
    if (ctx.sellingEntityId !== null || ctx.canonicalKey !== 'UNKNOWN') {
      throw new BadRequestException('Invalid UNKNOWN CanonicalTenantContext.');
    }
    return ctx;
  }
  if (ctx.scope === 'SELLING_ENTITY') {
    if (!ctx.sellingEntityId || !Types.ObjectId.isValid(ctx.sellingEntityId.toString())) {
      throw new BadRequestException('SELLING_ENTITY context requires a valid ObjectId.');
    }
    const hex = new Types.ObjectId(ctx.sellingEntityId.toString()).toHexString().toLowerCase();
    if (ctx.canonicalKey !== `SE:${hex}`) {
      throw new BadRequestException('SELLING_ENTITY canonicalKey mismatch.');
    }
    return {
      scope: 'SELLING_ENTITY',
      sellingEntityId: new Types.ObjectId(hex),
      canonicalKey: `SE:${hex}`,
    };
  }
  if (ctx.scope === 'CROSS_TENANT') {
    if (!Array.isArray(ctx.sellingEntityIds) || ctx.sellingEntityIds.length < 2) {
      throw new BadRequestException('CROSS_TENANT context requires at least 2 distinct sellers.');
    }
    const normalized = Array.from(
      new Set(
        ctx.sellingEntityIds.map((id) => {
          if (!id || !Types.ObjectId.isValid(id.toString())) {
            throw new BadRequestException('CROSS_TENANT contains invalid seller ObjectId.');
          }
          return new Types.ObjectId(id.toString()).toHexString().toLowerCase();
        }),
      ),
    ).sort();
    if (normalized.length < 2) {
      throw new BadRequestException('CROSS_TENANT context requires at least 2 distinct sellers.');
    }
    const expectedKey = `CT:${normalized.join(',')}` as `CT:${string}`;
    if (ctx.canonicalKey !== expectedKey) {
      throw new BadRequestException('CROSS_TENANT canonicalKey mismatch.');
    }
    return {
      scope: 'CROSS_TENANT',
      sellingEntityIds: normalized.map((h) => new Types.ObjectId(h)),
      canonicalKey: expectedKey,
    };
  }
  throw new BadRequestException('Unsupported CanonicalTenantContext scope.');
}

@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);
  private readonly writeCapability: symbol;

  constructor(
    private readonly auditLogRepo: AuditLogRepo,
    @Optional() private readonly configService?: ConfigService,
  ) {
    this.writeCapability = acquireAuditWriteCapability(this);
  }

  public getActiveKeyVersion(): string {
    return (
      this.configService?.get<string>('AUDIT_HMAC_KEY_VERSION') ||
      process.env.AUDIT_HMAC_KEY_VERSION ||
      'v1'
    );
  }

  public getKeySecret(version: string): string | null {
    const keyringStr =
      this.configService?.get<string>('AUDIT_HMAC_KEYRING') ||
      process.env.AUDIT_HMAC_KEYRING;

    if (keyringStr) {
      try {
        const keyring = typeof keyringStr === 'string' ? JSON.parse(keyringStr) : keyringStr;
        if (keyring && keyring[version]) {
          return keyring[version];
        }
      } catch (err: any) {
        this.logger.warn(`Failed to parse AUDIT_HMAC_KEYRING: ${err?.message}`);
      }
    }

    const activeVersion = this.getActiveKeyVersion();
    if (version === activeVersion) {
      return (
        this.configService?.get<string>('AUDIT_HMAC_SECRET') ||
        process.env.AUDIT_HMAC_SECRET ||
        'audit-hmac-default-secret-key-3d6'
      );
    }

    return null;
  }

  public getSigningEpoch(): Date {
    const epochStr =
      this.configService?.get<string>('AUDIT_SIGNING_EPOCH') ||
      process.env.AUDIT_SIGNING_EPOCH ||
      '2026-01-01T00:00:00.000Z';
    return new Date(epochStr);
  }

  public constructSignableEnvelope(doc: {
    action: any;
    actorId?: any;
    actorType?: any;
    canonicalKey?: any;
    correlationId?: any;
    idempotencyKey?: any;
    idempotencyNamespace?: any;
    identityVersion?: any;
    ipAddress?: any;
    newState?: any;
    origin?: any;
    previousState?: any;
    sellingEntityId?: any;
    sellingEntityIds?: any[];
    targetEntity: string;
    targetId: string;
    tenantScope: string;
  }) {
    const base: Record<string, any> = {
      action: doc.action,
      actorId: doc.actorId ? doc.actorId.toString() : null,
      actorType: doc.actorType || 'USER',
      correlationId: doc.correlationId || null,
      idempotencyKey: doc.idempotencyKey || null,
      idempotencyNamespace: doc.idempotencyNamespace || null,
      ipAddress: doc.ipAddress || null,
      newState: doc.newState || null,
      origin: doc.origin || null,
      previousState: doc.previousState || null,
      sellingEntityId: doc.sellingEntityId ? doc.sellingEntityId.toString() : null,
      targetEntity: doc.targetEntity,
      targetId: String(doc.targetId),
      tenantScope: doc.tenantScope || 'GLOBAL',
    };

    if (doc.identityVersion === 2) {
      base.identityVersion = 2;
      base.canonicalKey = doc.canonicalKey || null;
      base.sellingEntityIds = Array.isArray(doc.sellingEntityIds)
        ? doc.sellingEntityIds.map((id) => id.toString()).sort()
        : null;
    }

    return base;
  }

  public signEnvelope(
    envelope: Record<string, any>,
    keyVersion?: string,
  ): { signature: string; keyVersion: string; signedAt: Date } {
    const version = keyVersion || this.getActiveKeyVersion();
    const secret = this.getKeySecret(version);
    if (!secret) {
      throw new Error(`Cannot sign audit record: no secret found for key version ${version}`);
    }

    const canonicalJson = canonicalizeJson(envelope);
    const signature = crypto.createHmac('sha256', secret).update(canonicalJson).digest('hex');
    return {
      signature,
      keyVersion: version,
      signedAt: new Date(),
    };
  }

  public verifyRecordIntegrity(log: TAuditLog | IAuditLog | any): IntegrityVerificationResult {
    if (!log.hmacSignature) {
      const createdAt = log.createdAt ? new Date(log.createdAt) : log.signedAt ? new Date(log.signedAt) : new Date();
      const epoch = this.getSigningEpoch();
      if (createdAt < epoch) {
        return { status: 'LEGACY_UNSIGNED', isValid: true };
      }
      return { status: 'DOWNGRADE_ATTACK_REJECTED', isValid: false };
    }

    const keyVersion = log.keyVersion || 'v1';
    const secret = this.getKeySecret(keyVersion);
    if (!secret) {
      return { status: 'UNKNOWN_KEY', isValid: false, keyVersion };
    }

    const signableEnvelope = this.constructSignableEnvelope(log);
    const canonicalJson = canonicalizeJson(signableEnvelope);
    const expectedSignature = crypto.createHmac('sha256', secret).update(canonicalJson).digest('hex');

    const expectedBuf = Buffer.from(expectedSignature, 'hex');
    const actualBuf = Buffer.from(log.hmacSignature, 'hex');

    if (expectedBuf.length !== actualBuf.length || !crypto.timingSafeEqual(expectedBuf, actualBuf)) {
      return { status: 'TAMPERED', isValid: false, keyVersion };
    }

    return { status: 'VALID', isValid: true, keyVersion };
  }

  private computePayloadHash(payload: any): string {
    if (!payload) return '';
    try {
      const canonical = canonicalizeJson(payload);
      return crypto.createHash('sha256').update(canonical).digest('hex');
    } catch {
      return '';
    }
  }

  public async logAction(
    dto: CreateAuditLogDto,
    options?: {
      session?: ClientSession;
      tenantContext?: CanonicalTenantContext;
      subNamespace?: string;
    },
  ) {
    this.logger.log(
      `AuditLog [${dto.action}] on ${dto.targetEntity}:${dto.targetId} by actor ${dto.actorId || 'N/A'}`,
    );

    let actorObjectId: Types.ObjectId | null = null;
    let actorType = dto.actorType || 'USER';

    if (dto.actorId && Types.ObjectId.isValid(dto.actorId)) {
      actorObjectId = new Types.ObjectId(dto.actorId);
    } else if (dto.actorId) {
      actorObjectId = new Types.ObjectId('000000000000000000000000');
    } else if (actorType === 'USER' && !dto.actorId) {
      actorType = 'ANONYMOUS';
    }

    const isV2 = Boolean(options?.tenantContext);
    let sellingEntityObjectId: Types.ObjectId | null = null;
    let sellingEntityIds: Types.ObjectId[] | undefined = undefined;
    let tenantScope: string;
    let idempotencyNamespace: string | undefined;
    let identityVersion: number | undefined;
    let canonicalKey: string | undefined;

    if (isV2 && options?.tenantContext) {
      if ((dto as any).idempotencyNamespace !== undefined) {
        throw new BadRequestException('Caller-supplied idempotencyNamespace is prohibited in V2.');
      }
      if ((dto as any).identityVersion !== undefined) {
        throw new BadRequestException('Caller-supplied identityVersion is prohibited in V2.');
      }
      if ((dto as any).hmacSignature !== undefined || (dto as any).keyVersion !== undefined) {
        throw new BadRequestException('Caller-supplied signing metadata is prohibited in V2.');
      }

      const validatedCtx = validateCanonicalTenantContext(options.tenantContext);
      identityVersion = 2;
      tenantScope = validatedCtx.scope;
      canonicalKey = validatedCtx.canonicalKey;

      if (validatedCtx.scope === 'SELLING_ENTITY') {
        sellingEntityObjectId = validatedCtx.sellingEntityId;
      } else if (validatedCtx.scope === 'CROSS_TENANT') {
        sellingEntityObjectId = null;
        sellingEntityIds = validatedCtx.sellingEntityIds;
      } else {
        sellingEntityObjectId = null;
      }

      const subNs = (options.subNamespace || 'AUDIT').toUpperCase();
      if (!SUB_NAMESPACE_REGEX.test(subNs)) {
        throw new BadRequestException('Invalid server subNamespace format.');
      }
      if (dto.idempotencyKey) {
        idempotencyNamespace = `v2:${validatedCtx.canonicalKey}:${subNs}`;
      }
    } else {
      // Legacy V1 compatibility path for deferred callers
      if (dto.sellingEntityId && Types.ObjectId.isValid(dto.sellingEntityId)) {
        sellingEntityObjectId = new Types.ObjectId(dto.sellingEntityId);
      }
      tenantScope = dto.tenantScope || (sellingEntityObjectId ? 'SELLING_ENTITY' : 'GLOBAL');
      idempotencyNamespace =
        dto.idempotencyNamespace || (dto.idempotencyKey ? 'AUDIT_DEFAULT' : undefined);
    }

    // Defense-in-depth sanitization of previous and new state
    const sanitizedPreviousState = dto.previousState
      ? deepSanitizeAuditData(dto.previousState)
      : undefined;
    const sanitizedNewState = dto.newState
      ? deepSanitizeAuditData(dto.newState)
      : undefined;

    // 1. Pre-flight read deduplication to avoid WiredTiger session abort on E11000
    if (dto.idempotencyKey) {
      const existing = options?.session
        ? await this.auditLogRepo.getOne(
            {
              idempotencyNamespace,
              idempotencyKey: dto.idempotencyKey,
              action: dto.action,
              targetEntity: dto.targetEntity,
              targetId: String(dto.targetId || 'N/A'),
            },
            undefined,
            { session: options.session },
          )
        : await this.auditLogRepo.getOne({
            idempotencyNamespace,
            idempotencyKey: dto.idempotencyKey,
            action: dto.action,
            targetEntity: dto.targetEntity,
            targetId: String(dto.targetId || 'N/A'),
          });

      if (existing) {
        this.logger.warn(
          `Idempotent duplicate avoided via pre-flight check for key: ${dto.idempotencyKey}`,
        );

        const existingActorId = existing.actorId ? existing.actorId.toString() : null;
        const incomingActorId = actorObjectId ? actorObjectId.toString() : null;

        if (existingActorId !== incomingActorId) {
          throw new ConflictException(
            'Idempotency conflict: existing audit log with same key belongs to a different actor.',
          );
        }

        const existingHash = this.computePayloadHash(existing.newState || existing.previousState);
        const incomingHash = this.computePayloadHash(sanitizedNewState || sanitizedPreviousState);

        if (existingHash && incomingHash && existingHash !== incomingHash) {
          throw new ConflictException(
            'Idempotency conflict: existing audit log with same key has conflicting payload.',
          );
        }

        return existing;
      }
    }

    // 2. Prepare envelope and sign with HMAC keyring
    const envelope = this.constructSignableEnvelope({
      action: dto.action,
      actorId: actorObjectId,
      actorType,
      canonicalKey,
      correlationId: dto.correlationId,
      idempotencyKey: dto.idempotencyKey,
      idempotencyNamespace,
      identityVersion,
      ipAddress: dto.ipAddress,
      newState: sanitizedNewState,
      origin: dto.origin,
      previousState: sanitizedPreviousState,
      sellingEntityId: sellingEntityObjectId,
      sellingEntityIds,
      targetEntity: dto.targetEntity,
      targetId: String(dto.targetId || 'N/A'),
      tenantScope,
    });

    const { signature, keyVersion, signedAt } = this.signEnvelope(envelope);

    const docToCreate: Record<string, any> = {
      ...envelope,
      actorId: actorObjectId,
      sellingEntityId: sellingEntityObjectId,
      previousState: sanitizedPreviousState,
      newState: sanitizedNewState,
      hmacSignature: signature,
      keyVersion,
      signatureAlgorithm: 'HMAC-SHA256',
      signedAt,
    };

    if (isV2) {
      docToCreate.identityVersion = identityVersion;
      docToCreate.canonicalKey = canonicalKey;
      if (sellingEntityIds) {
        docToCreate.sellingEntityIds = sellingEntityIds;
      }
    }

    try {
      if (options?.session) {
        return await this.auditLogRepo.create(docToCreate as any, {
          session: options.session,
          _auditCapability: this.writeCapability,
        } as any);
      }
      return await this.auditLogRepo.create(docToCreate as any, {
        _auditCapability: this.writeCapability,
      } as any);
    } catch (err: any) {
      // Handle MongoDB duplicate key error (code 11000) for idempotency in race condition
      if (err?.code === 11000 && dto.idempotencyKey) {
        this.logger.warn(
          `Duplicate audit log detected on write for idempotencyKey: ${dto.idempotencyKey}`,
        );

        const identityFilter: Record<string, any> = isV2
          ? {
              identityVersion: 2,
              tenantScope,
              sellingEntityId: sellingEntityObjectId,
              idempotencyNamespace,
              idempotencyKey: dto.idempotencyKey,
              action: dto.action,
              targetEntity: dto.targetEntity,
              targetId: String(dto.targetId || 'N/A'),
            }
          : {
              idempotencyNamespace,
              idempotencyKey: dto.idempotencyKey,
              action: dto.action,
              targetEntity: dto.targetEntity,
              targetId: String(dto.targetId || 'N/A'),
            };

        const incomingActorId = actorObjectId ? actorObjectId.toString() : null;
        const incomingHash = this.computePayloadHash(sanitizedNewState || sanitizedPreviousState);

        if (options?.session) {
          // Never query through an aborted transaction session. Signal caller to abort & recover outside.
          throw new AuditIdempotencyCollisionError(identityFilter, incomingActorId, incomingHash);
        }

        return await this.recoverDuplicateAuditRecord(
          identityFilter,
          incomingActorId,
          incomingHash,
        );
      }
      throw err;
    }
  }

  public async recoverDuplicateAuditRecord(
    identityFilter: Record<string, any>,
    incomingActorId: string | null,
    incomingPayloadHash: string,
  ): Promise<TAuditLog> {
    const existing = await this.auditLogRepo.getOne(identityFilter);
    if (!existing) {
      throw new ConflictException('Idempotency conflict: duplicate audit record could not be recovered.');
    }

    const existingActorId = existing.actorId ? existing.actorId.toString() : null;
    if (existingActorId !== incomingActorId) {
      throw new ConflictException(
        'Idempotency conflict: existing audit log with same key cannot be reused.',
      );
    }

    const existingHash = this.computePayloadHash(existing.newState || existing.previousState);
    if (existingHash && incomingPayloadHash && existingHash !== incomingPayloadHash) {
      throw new ConflictException(
        'Idempotency conflict: existing audit log with same key has conflicting payload.',
      );
    }

    return existing;
  }

  @OnEvent('audit.log', { async: true })
  public async handleAuditLogEvent(event: AuditLogEvent) {
    try {
      const payload: any = {
        actorId: event.actorId,
        action: event.action,
        targetEntity: event.targetEntity,
        targetId: event.targetId,
        previousState: event.previousState,
        newState: event.newState,
        ipAddress: event.ipAddress,
      };

      if (event.options?.actorType) payload.actorType = event.options.actorType;
      if (event.options?.tenantScope) payload.tenantScope = event.options.tenantScope;
      if (event.options?.sellingEntityId) payload.sellingEntityId = event.options.sellingEntityId;
      if (event.options?.idempotencyNamespace)
        payload.idempotencyNamespace = event.options.idempotencyNamespace;
      if (event.options?.idempotencyKey) payload.idempotencyKey = event.options.idempotencyKey;
      if (event.options?.correlationId) payload.correlationId = event.options.correlationId;
      if (event.options?.origin) payload.origin = event.options.origin;

      await this.logAction(payload);
    } catch (err) {
      this.logger.error('Failed to persist audit log event', err);
    }
  }

  public async getAuditLogsByEntity(
    targetEntity: string,
    targetId?: string,
    queryOptions?: AuditQueryPaginationOptions,
  ) {
    const escapedEntity = targetEntity.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const filter: any = {
      targetEntity: new RegExp(`^${escapedEntity}$`, 'i'),
    };
    if (targetId) {
      filter.targetId = targetId;
    }
    if (queryOptions?.tenantScope) {
      filter.tenantScope = queryOptions.tenantScope;
    }
    if (queryOptions?.sellingEntityId && Types.ObjectId.isValid(queryOptions.sellingEntityId)) {
      filter.sellingEntityId = new Types.ObjectId(queryOptions.sellingEntityId);
    }

    const paginationOptions: any = { sort: { createdAt: -1 } };
    if (
      queryOptions?.limit !== undefined ||
      queryOptions?.skip !== undefined ||
      queryOptions?.page !== undefined
    ) {
      const limit = Math.min(Math.max(Number(queryOptions?.limit) || 50, 1), 100);
      const skip = Math.max(
        Number(queryOptions?.skip) || ((Number(queryOptions?.page) || 1) - 1) * limit,
        0,
      );
      paginationOptions.limit = limit;
      paginationOptions.skip = skip;
    }

    return this.auditLogRepo.getAll(filter, undefined, paginationOptions);
  }

  public async getAuditLogsByActor(
    actorId: string,
    queryOptions?: AuditQueryPaginationOptions,
  ) {
    if (!Types.ObjectId.isValid(actorId)) {
      return [];
    }

    const paginationOptions: any = { sort: { createdAt: -1 } };
    if (
      queryOptions?.limit !== undefined ||
      queryOptions?.skip !== undefined ||
      queryOptions?.page !== undefined
    ) {
      const limit = Math.min(Math.max(Number(queryOptions?.limit) || 50, 1), 100);
      const skip = Math.max(
        Number(queryOptions?.skip) || ((Number(queryOptions?.page) || 1) - 1) * limit,
        0,
      );
      paginationOptions.limit = limit;
      paginationOptions.skip = skip;
    }

    return this.auditLogRepo.getAll(
      { actorId: new Types.ObjectId(actorId) },
      undefined,
      paginationOptions,
    );
  }
}
