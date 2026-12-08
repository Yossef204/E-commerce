import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ClientSession, Types } from 'mongoose';
import { EntityStatusEnum } from '../../common/enums/entity-status.enum';
import { SellingEntity } from '../../models/selling-entity/selling-entity.schema';
import { SellingEntityRepo } from '../../models/selling-entity/selling-entity.repository';
import {
  CACHE_SERVICE,
  ICache,
} from '../../shared/cache/interfaces/cache-service.interface';

export interface IMerchantEligibilityService {
  isEligible(status?: string | null): boolean;
  validateEntity(
    entityId: string | Types.ObjectId,
    session?: ClientSession,
  ): Promise<{
    isEligible: boolean;
    status?: EntityStatusEnum;
    entity?: SellingEntity;
  }>;
  assertEntityEligible(
    entityId: string | Types.ObjectId,
    session?: ClientSession,
  ): Promise<SellingEntity>;
  assertEntitiesEligible(
    entityIds: (string | Types.ObjectId)[],
    session?: ClientSession,
  ): Promise<Map<string, SellingEntity>>;
  getEligibleEntityIds(): Promise<Types.ObjectId[]>;
  invalidateEligibleEntitiesCache(): Promise<void>;
}

@Injectable()
export class MerchantEligibilityService implements IMerchantEligibilityService {
  private readonly logger = new Logger(MerchantEligibilityService.name);
  public static readonly CACHE_KEY = 'cache:eligible_merchants';
  public static readonly CACHE_TTL_SECONDS = 300;

  constructor(
    private readonly sellingEntityRepo: SellingEntityRepo,
    @Optional() @Inject(CACHE_SERVICE) private readonly cacheService?: ICache,
  ) {}

  /**
   * Authoritative canonical check for merchant operational eligibility.
   * Only APPROVED and legacy ACTIVE are eligible.
   * All other statuses (PENDING_APPROVAL, SUSPENDED, REJECTED, DEACTIVATED, null, undefined) fail closed.
   */
  isEligible(status?: string | null): boolean {
    if (!status) return false;
    return (
      status === EntityStatusEnum.APPROVED ||
      status === EntityStatusEnum.ACTIVE
    );
  }

  /**
   * Validates whether an entity exists and is operational without throwing.
   */
  async validateEntity(
    entityId: string | Types.ObjectId,
    session?: ClientSession,
  ): Promise<{
    isEligible: boolean;
    status?: EntityStatusEnum;
    entity?: SellingEntity;
  }> {
    const rawId = (entityId as any)?._id || entityId;
    if (!rawId || !Types.ObjectId.isValid(rawId.toString())) {
      return { isEligible: false };
    }

    const objId =
      rawId instanceof Types.ObjectId
        ? rawId
        : new Types.ObjectId(rawId);

    const query = this.sellingEntityRepo.model.findById(objId);
    if (session) {
      query.session(session);
    }
    const entity = await query.exec();

    if (!entity) {
      return { isEligible: false };
    }

    const eligible = this.isEligible(entity.status);
    return {
      isEligible: eligible,
      status: entity.status,
      entity: entity as unknown as SellingEntity,
    };
  }

  /**
   * Asserts an entity is eligible. Throws specific domain exceptions if not.
   */
  async assertEntityEligible(
    entityId: string | Types.ObjectId,
    session?: ClientSession,
  ): Promise<SellingEntity> {
    const rawId = (entityId as any)?._id || entityId;
    if (!rawId || !Types.ObjectId.isValid(rawId.toString())) {
      throw new NotFoundException('متجر البائع المطلوب غير موجود');
    }

    const objId =
      rawId instanceof Types.ObjectId
        ? rawId
        : new Types.ObjectId(rawId);

    const query = this.sellingEntityRepo.model.findById(objId);
    if (session) {
      query.session(session);
    }
    const entity = await query.exec();

    if (!entity) {
      throw new NotFoundException('متجر البائع المطلوب غير موجود');
    }

    if (this.isEligible(entity.status)) {
      return entity as unknown as SellingEntity;
    }

    if (entity.status === EntityStatusEnum.PENDING_APPROVAL) {
      throw new BadRequestException(
        'حساب التاجر قيد المراجعة والاعتماد وغير متاح للشراء',
      );
    }

    if (
      entity.status === EntityStatusEnum.SUSPENDED ||
      entity.status === EntityStatusEnum.DEACTIVATED
    ) {
      throw new BadRequestException(
        'متجر البائع معلق حالياً من قبل الإدارة وغير متاح للشراء',
      );
    }

    if (entity.status === EntityStatusEnum.REJECTED) {
      throw new BadRequestException(
        'متجر البائع غير معتمد أو محظور من قبل الإدارة',
      );
    }

    throw new BadRequestException('متجر البائع غير متاح للشراء');
  }

  /**
   * Batch assertion for multiple merchant entities inside or outside a transaction.
   * In transactional contexts, performs an atomic conditional write touch ($set concurrencyFence)
   * to strictly serialize checkout operations against concurrent merchant status transitions.
   * Fails closed atomically on the first ineligible merchant found.
   */
  async assertEntitiesEligible(
    entityIds: (string | Types.ObjectId)[],
    session?: ClientSession,
  ): Promise<Map<string, SellingEntity>> {
    const result = new Map<string, SellingEntity>();
    if (!entityIds || entityIds.length === 0) {
      return result;
    }

    // 1. Deduplicate, validate, and deterministically sort merchant IDs
    const rawIds = entityIds
      .map((id) => (id ? id.toString().trim() : ''))
      .filter(Boolean);
    const uniqueIds = Array.from(new Set(rawIds));

    for (const idStr of uniqueIds) {
      if (!Types.ObjectId.isValid(idStr)) {
        throw new NotFoundException('متجر البائع المطلوب غير موجود');
      }
    }

    // Sort deterministically to normalize queries
    uniqueIds.sort((a, b) => a.localeCompare(b));
    const objectIds = uniqueIds.map((id) => new Types.ObjectId(id));

    // 2. Perform conditional write touch ONLY when in an active MongoDB transaction
    const isInTransaction = Boolean(
      session &&
        typeof session.inTransaction === 'function' &&
        session.inTransaction(),
    );

    let touchResult: { matchedCount: number } | null = null;
    if (isInTransaction) {
      if (typeof this.sellingEntityRepo?.model?.updateMany !== 'function') {
        throw new BadRequestException('متجر البائع غير متاح للشراء');
      }

      touchResult = await this.sellingEntityRepo.model.updateMany(
        {
          _id: { $in: objectIds },
          status: {
            $in: [EntityStatusEnum.APPROVED, EntityStatusEnum.ACTIVE],
          },
        },
        {
          $set: { concurrencyFence: new Types.ObjectId() },
        },
        { session },
      );
    }

    // 3. Resolve entities within the same session snapshot
    const query = this.sellingEntityRepo.model.find({
      _id: { $in: objectIds },
    });
    if (session) {
      query.session(session);
    }
    const entities = await query.exec();

    for (const e of entities) {
      result.set(e._id.toString(), e as unknown as SellingEntity);
    }

    // 4. Verify all requested entities exist and are eligible
    for (const idStr of uniqueIds) {
      const entity = result.get(idStr);
      if (!entity) {
        throw new NotFoundException('متجر البائع المطلوب غير موجود');
      }

      if (this.isEligible(entity.status)) {
        continue;
      }

      if (entity.status === EntityStatusEnum.PENDING_APPROVAL) {
        throw new BadRequestException(
          'حساب التاجر قيد المراجعة والاعتماد وغير متاح للشراء',
        );
      }

      if (
        entity.status === EntityStatusEnum.SUSPENDED ||
        entity.status === EntityStatusEnum.DEACTIVATED
      ) {
        throw new BadRequestException(
          'متجر البائع معلق حالياً من قبل الإدارة وغير متاح للشراء',
        );
      }

      if (entity.status === EntityStatusEnum.REJECTED) {
        throw new BadRequestException(
          'متجر البائع غير معتمد أو محظور من قبل الإدارة',
        );
      }

      throw new BadRequestException('متجر البائع غير متاح للشراء');
    }

    // 5. Fail closed if fence write was missing or did not match all merchants in an active transaction
    if (
      isInTransaction &&
      (!touchResult || touchResult.matchedCount !== objectIds.length)
    ) {
      throw new BadRequestException('متجر البائع غير متاح للشراء');
    }

    return result;
  }

  /**
   * Retrieves all eligible selling entity IDs for public storefront filtering.
   * Utilizes Redis cache (`cache:eligible_merchants`, TTL 300s) as a performance layer,
   * falling back to MongoDB if cache is absent or fails.
   */
  async getEligibleEntityIds(): Promise<Types.ObjectId[]> {
    if (this.cacheService) {
      try {
        const cached = await this.cacheService.get<string[] | Types.ObjectId[]>(
          MerchantEligibilityService.CACHE_KEY,
        );
        if (cached && Array.isArray(cached) && cached.length >= 0) {
          return cached.map((id) =>
            id instanceof Types.ObjectId ? id : new Types.ObjectId(id),
          );
        }
      } catch (err: any) {
        this.logger.warn(
          `Redis get ${MerchantEligibilityService.CACHE_KEY} failed: ${err?.message}`,
        );
      }
    }

    // Authoritative MongoDB query
    const distinctIds = await this.sellingEntityRepo.model
      .find({
        status: { $in: [EntityStatusEnum.APPROVED, EntityStatusEnum.ACTIVE] },
      })
      .distinct('_id')
      .exec();

    const objectIds = (distinctIds || []).map((id: any) =>
      id instanceof Types.ObjectId ? id : new Types.ObjectId(id),
    );

    if (this.cacheService) {
      try {
        await this.cacheService.set(
          MerchantEligibilityService.CACHE_KEY,
          objectIds.map((id) => id.toString()),
          MerchantEligibilityService.CACHE_TTL_SECONDS,
        );
      } catch (err: any) {
        this.logger.warn(
          `Redis set ${MerchantEligibilityService.CACHE_KEY} failed: ${err?.message}`,
        );
      }
    }

    return objectIds;
  }

  /**
   * Invalidates the eligible entities cache when any merchant status changes.
   */
  async invalidateEligibleEntitiesCache(): Promise<void> {
    if (this.cacheService) {
      try {
        await this.cacheService.del(MerchantEligibilityService.CACHE_KEY);
      } catch (err: any) {
        this.logger.warn(
          `Redis del ${MerchantEligibilityService.CACHE_KEY} failed: ${err?.message}`,
        );
      }
    }
  }
}
