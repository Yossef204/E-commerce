import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  BadRequestException,
  Inject,
  Optional,
  Logger,
} from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, Types, ClientSession } from 'mongoose';
import { SellingEntityRepo } from '../../models/selling-entity/selling-entity.repository';
import { UserRepo } from '../../models/user/user.repository';
import { ProductRepo } from '../../models/product/product.repository';
import { EntityOrderRepo } from '../../models/order/entity-order.repository';
import { EscrowRepo } from '../../models/escrow/escrow.repository';
import { PayoutRepo } from '../../models/payout/payout.repository';
import { BrandRepo } from '../../models/brand/brand.repository';
import { PermissionRepo } from '../../models/permission/permission.repository';
import { SellingEntityFactory } from './factory/selling-entity.factory';
import { CreateCompanyDto } from './dto/create-company.dto';
import { CreateIndependentSellerDto } from './dto/create-independent-seller.dto';
import { UpdateEntityStatusDto } from './dto/update-entity-status.dto';
import { RolesEnum } from '../../common/enums/roles';
import { AccountStatusEnum } from '../../common/enums/account-status';
import { EntityStatusEnum } from '../../common/enums/entity-status.enum';
import { ProductApprovalStatusEnum } from '../../common/enums/product-approval-status.enum';
import { EntityOrderStatusEnum } from '../../common/enums/entity-order-status.enum';
import { EscrowStatusEnum } from '../../common/enums/escrow-status.enum';
import {
  parseAndValidateTokenVersion,
  syncTokenVersionToCache,
} from '../../common/utils/token-version.util';
import {
  DEFAULT_COMPANY_ADMIN_PERMISSIONS,
  DEFAULT_SELLER_PERMISSIONS,
} from '../../common/enums/default-role-permissions';
import { runSafeTransaction, getTopologyDescription } from '../../common/utils/transaction.util';
import {
  CACHE_SERVICE,
  ICache,
} from '../../shared/cache/interfaces/cache-service.interface';
import { escapeRegExp } from '../../common/utils/regex.util';
import { validateAndExtractS3Key } from '../../common/utils/s3-key.util';
import {
  InternalStatusUpdateOptions,
  SellingEntityWorkflowOrigin,
} from './interfaces/internal-status-update-options.interface';
import { EntityTypeEnum } from '../../common/enums/entity-type.enum';
import { VerificationDocumentRepo } from '../../models/verification-document/verification-document.repository';
import {
  VerificationDocumentTypeEnum,
  VerificationOwnerTypeEnum,
  VerificationDocumentStatusEnum,
} from '../../models/verification-document/verification-document.schema';
import { FileUploadsService } from '../../shared/file-uploads/file-uploads.service';
import { AuditService, CanonicalTenantContext } from '../audit/audit.service';
import { AuditActionEnum } from '../../common/enums/audit-action.enum';
import { MerchantEligibilityService } from './merchant-eligibility.service';
import { CouponScopeEnum } from '../../common/enums/coupon-scope.enum';
import { CouponRepo } from '../../models/coupon/coupon.repository';
import { Coupon, CouponSchema } from '../../models/coupon/coupon.schema';
import { SellerPayoutService } from '../seller-payout/seller-payout.service';

@Injectable()
export class SellingEntityService {
  private readonly logger = new Logger(SellingEntityService.name);

  constructor(
    private readonly sellingEntityRepo: SellingEntityRepo,
    private readonly userRepo: UserRepo,
    private readonly productRepo: ProductRepo,
    private readonly entityOrderRepo: EntityOrderRepo,
    private readonly escrowRepo: EscrowRepo,
    private readonly payoutRepo: PayoutRepo,
    private readonly sellingEntityFactory: SellingEntityFactory,
    private readonly permissionRepo: PermissionRepo,
    private readonly brandRepo: BrandRepo,
    @InjectConnection() private readonly connection: Connection,
    @Optional() @Inject(CACHE_SERVICE) private readonly cacheService?: ICache,
    @Optional() private readonly verificationDocumentRepo?: VerificationDocumentRepo,
    @Optional() private readonly fileUploadsService?: FileUploadsService,
    @Optional() private readonly auditService?: AuditService,
    @Optional() private readonly merchantEligibilityService?: MerchantEligibilityService,
    @Optional() private readonly couponRepo?: CouponRepo,
    @Optional() private readonly sellerPayoutService?: SellerPayoutService,
  ) {}

  async invalidateEntityCache(entityId: string | Types.ObjectId): Promise<void> {
    if (!entityId) return;
    const entityKey = `entity:status:${entityId.toString()}`;
    const sharedKey = MerchantEligibilityService.CACHE_KEY;
    const keysToInvalidate = [entityKey, sharedKey];
    const retries = [25, 50, 100];

    for (const key of keysToInvalidate) {
      for (let attempt = 0; attempt <= retries.length; attempt++) {
        try {
          if (this.cacheService) {
            await this.cacheService.del(key);
          }
          break;
        } catch (err: any) {
          if (attempt < retries.length) {
            await new Promise((resolve) => setTimeout(resolve, retries[attempt]));
          } else {
            this.logger.warn(
              `Failed to invalidate cache for ${key} after 3 retries: ${err.message}`,
            );
          }
        }
      }
    }

    if (this.merchantEligibilityService) {
      try {
        await this.merchantEligibilityService.invalidateEligibleEntitiesCache();
      } catch (err: any) {
        this.logger.warn(
          `Failed to invalidate eligible entities cache via MerchantEligibilityService: ${err.message}`,
        );
      }
    }
  }

  async syncUserTokenVersionPostCommit(userId: string | Types.ObjectId): Promise<void> {
    if (!userId || !this.cacheService) return;
    const userIdStr = userId.toString();
    try {
      if (this.userRepo && Types.ObjectId.isValid(userIdStr)) {
        const u = await this.userRepo.getOne({ _id: new Types.ObjectId(userIdStr) });
        if (u) {
          const authoritativeVersion = parseAndValidateTokenVersion((u as any).tokenVersion);
          await syncTokenVersionToCache(this.cacheService, userIdStr, authoritativeVersion);
        }
      }
    } catch (err: any) {
      this.logger.warn(
        `Post-commit token version cache sync failed for user ${userIdStr}: ${err.message}`,
      );
    }
  }

  async invalidateTokenVersion(
    userId: string | Types.ObjectId,
  ): Promise<void> {
    if (!userId) return;
    const userIdStr = userId.toString();

    try {
      let authoritativeVersion = 1;

      // 1. Atomically increment tokenVersion in authoritative MongoDB User document first
      if (this.userRepo && Types.ObjectId.isValid(userIdStr)) {
        const updatedUser = await this.userRepo.updateOne(
          { _id: new Types.ObjectId(userIdStr) },
          { $inc: { tokenVersion: 1 } },
          { new: true },
        );
        if (updatedUser && (updatedUser as any).tokenVersion !== undefined) {
          authoritativeVersion = parseAndValidateTokenVersion((updatedUser as any).tokenVersion);
        } else {
          const u = await this.userRepo.getOne({ _id: new Types.ObjectId(userIdStr) });
          authoritativeVersion = parseAndValidateTokenVersion((u as any)?.tokenVersion);
        }
      }

      // 2. Synchronize single canonical version across cache layers
      if (this.cacheService) {
        await syncTokenVersionToCache(this.cacheService, userIdStr, authoritativeVersion);
      }
    } catch {
      // non-blocking
    }
  }

  async registerCompany(
    ownerIdStr: string,
    createCompanyDto: CreateCompanyDto,
  ) {
    this.logger.debug(
      `[REGISTER_COMPANY_SERVICE] Step 1: Validating ownerId="${ownerIdStr}", legalName="${createCompanyDto.legalName}", tax="${createCompanyDto.taxNumber}", CR="${createCompanyDto.commercialRegister}"`,
    );

    try {
      if (!Types.ObjectId.isValid(ownerIdStr)) {
        this.logger.warn(`[REGISTER_COMPANY_SERVICE] Invalid owner ID format: "${ownerIdStr}"`);
        throw new BadRequestException('Invalid owner ID format');
      }
      const ownerId = new Types.ObjectId(ownerIdStr);

      this.logger.debug(`[REGISTER_COMPANY_SERVICE] Step 2: Looking up owner user in MongoDB (ID: "${ownerId}")...`);
      const user = await this.userRepo.getOne({ _id: ownerId });
      if (!user) {
        this.logger.warn(`[REGISTER_COMPANY_SERVICE] Owner user not found for ID: "${ownerId}"`);
        throw new NotFoundException('Owner user not found');
      }
      this.logger.debug(`[REGISTER_COMPANY_SERVICE] Owner user found: email="${user.email}", currentRole="${user.role}"`);

      // S3 fileKey validation
      const rawDoc = createCompanyDto.fileKey || createCompanyDto.documentKey || createCompanyDto.documentUrl;
      const validatedStorageKey = validateAndExtractS3Key(rawDoc);

      this.logger.debug(`[REGISTER_COMPANY_SERVICE] Step 3: Checking existing entity for owner...`);
      const existingEntity = await this.sellingEntityRepo.getOne({
        primaryOwnerId: ownerId,
      });

      if (existingEntity) {
        const isApprovedOrActive =
          existingEntity.status === EntityStatusEnum.APPROVED ||
          existingEntity.status === EntityStatusEnum.ACTIVE;
        if (isApprovedOrActive) {
          this.logger.warn(
            `[REGISTER_COMPANY_SERVICE] Conflict: User "${ownerId}" already owns active/approved entity "${existingEntity._id}"`,
          );
          throw new ConflictException('User already owns a registered active selling entity');
        }
      }

      this.logger.debug(`[REGISTER_COMPANY_SERVICE] Step 4: Starting database transaction via runSafeTransaction...`);
      const hasTopology = this.connection && getTopologyDescription(this.connection);
      const shouldRunTxn = this.connection && (hasTopology || process.env.NODE_ENV === 'production');

      const executeTxn = async (session?: any) => {
        const passOptions = session ? [{ session }] : [];
        let finalEntity: any;

        const effectiveLegalName = (createCompanyDto.legalName || createCompanyDto.companyLegalName || '').trim();
        const effectiveTradeName = (createCompanyDto.tradeName || createCompanyDto.brandName || effectiveLegalName).trim();
        const effectiveTax = (createCompanyDto.taxNumber || createCompanyDto.taxCardNumber || '').trim();
        const effectiveCr = (createCompanyDto.commercialRegister || createCompanyDto.commercialRegisterNumber || '').trim();

        // Safe Regex check for store name uniqueness across OTHER entities
        const escapedName = escapeRegExp(effectiveLegalName);
        const nameFilter: any = {
          $or: [
            { legalName: { $regex: new RegExp(`^${escapedName}$`, 'i') } },
            { tradeName: { $regex: new RegExp(`^${escapedName}$`, 'i') } },
          ],
        };
        if (existingEntity) {
          nameFilter._id = { $ne: existingEntity._id };
        }
        const duplicateStore = await this.sellingEntityRepo.getOne(nameFilter, undefined, ...passOptions);
        if (duplicateStore) {
          throw new ConflictException('اسم الشركة أو المتجر مستخدم بالفعل من قبل كيان آخر');
        }

        if (existingEntity && existingEntity.status === EntityStatusEnum.PENDING_APPROVAL) {
          this.logger.debug(
            `[REGISTER_COMPANY_SERVICE] Dual-flow completion: Enriching existing PENDING_APPROVAL entity "${existingEntity._id}"...`,
          );
          await this.sellingEntityRepo.updateOne(
            { _id: existingEntity._id },
            {
              legalName: effectiveLegalName,
              tradeName: effectiveTradeName,
              type: EntityTypeEnum.COMPANY,
              businessDetails: {
                taxNumber: effectiveTax || existingEntity.businessDetails?.taxNumber,
                commercialRegister: effectiveCr || existingEntity.businessDetails?.commercialRegister,
                phone: createCompanyDto.phone || existingEntity.businessDetails?.phone,
                address: createCompanyDto.address || existingEntity.businessDetails?.address,
              },
              documentUrl: validatedStorageKey || existingEntity.documentUrl,
            },
            ...passOptions,
          );
          finalEntity = await this.sellingEntityRepo.getOne({ _id: existingEntity._id }, undefined, ...passOptions);
        } else {
          this.logger.debug(`[REGISTER_COMPANY_SERVICE] Step 4a: Building company entity data from factory...`);
          const entityData = this.sellingEntityFactory.createCompanyEntity(
            ownerId,
            createCompanyDto,
          );
          if (validatedStorageKey) {
            entityData.documentUrl = validatedStorageKey;
          }

          this.logger.debug(`[REGISTER_COMPANY_SERVICE] Step 4b: Creating SellingEntity in MongoDB...`);
          finalEntity = await this.sellingEntityRepo.create(entityData, ...passOptions);
        }

        this.logger.debug(`[REGISTER_COMPANY_SERVICE] Final SellingEntity ID="${finalEntity._id}"`);

        this.logger.debug(
          `[REGISTER_COMPANY_SERVICE] Step 4c: Updating User role to COMPANY_ADMIN and linking sellingEntityId="${finalEntity._id}"...`,
        );
        await this.userRepo.updateOne(
          { _id: ownerId },
          {
            role: RolesEnum.COMPANY_ADMIN,
            sellingEntityId: finalEntity._id,
            $inc: { tokenVersion: 1 },
          },
          ...passOptions,
        );

        // Safe collision-free Brand slug with entity ID suffix
        const rawBrand = (createCompanyDto.brandName || effectiveTradeName || 'brand').trim();
        const latinPart = rawBrand.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)+/g, '');
        const slugBase = latinPart && latinPart.length >= 2 ? latinPart : 'brand';
        const entityHex = finalEntity._id.toString().slice(-6);
        const brandSlug = `${slugBase}-${entityHex}`.toLowerCase();

        this.logger.debug(
          `[REGISTER_COMPANY_SERVICE] Step 4d: Upserting Brand with slug="${brandSlug}", name="${rawBrand}"...`,
        );
        const existingBrand = await this.brandRepo.getOne({ sellingEntityId: finalEntity._id }, undefined, ...passOptions);
        if (existingBrand) {
          await this.brandRepo.updateOne(
            { _id: existingBrand._id },
            { name: rawBrand, slug: brandSlug, isActive: false },
            ...passOptions,
          );
        } else {
          await this.brandRepo.create(
            {
              name: rawBrand,
              slug: brandSlug,
              sellingEntityId: finalEntity._id,
              isActive: false,
            } as any,
            ...passOptions,
          );
        }

        this.logger.debug(
          `[REGISTER_COMPANY_SERVICE] Step 4f: Upserting DEFAULT_COMPANY_ADMIN_PERMISSIONS for user="${ownerIdStr}"...`,
        );
        await this.permissionRepo.upsertUserPermissions(
          ownerIdStr,
          DEFAULT_COMPANY_ADMIN_PERMISSIONS,
          ...passOptions,
        );

        this.logger.debug(
          `[REGISTER_COMPANY_SERVICE] Company registration transaction committed successfully. Entity ID="${finalEntity._id}"`,
        );

        return {
          message: 'Company registered successfully. Pending super admin approval.',
          data: finalEntity,
        };
      };

      const regResult = shouldRunTxn
        ? await runSafeTransaction(this.connection, executeTxn, this.logger)
        : await executeTxn(undefined);

      try {
        await this.syncUserTokenVersionPostCommit(ownerId);
      } catch (syncErr: any) {
        this.logger.warn(`Post-commit token sync failed for owner ${ownerIdStr}: ${syncErr?.message}`);
      }

      return regResult;
    } catch (err: any) {
      this.logger.error(
        `[REGISTER_COMPANY_SERVICE] FATAL ERROR during registerCompany for ownerId="${ownerIdStr}": ${err.name} - ${err.message} (Mongo Code: ${err.code || 'N/A'})`,
        err.stack,
      );
      throw err;
    }
  }

  async registerIndependentSeller(
    ownerIdStr: string,
    createIndependentSellerDto: CreateIndependentSellerDto,
  ) {
    this.logger.debug(
      `[REGISTER_INDEPENDENT_SELLER_SERVICE] Step 1: Validating ownerId="${ownerIdStr}", legalName="${createIndependentSellerDto.legalName}", phone="${createIndependentSellerDto.phone}"`,
    );

    try {
      if (!Types.ObjectId.isValid(ownerIdStr)) {
        this.logger.warn(`[REGISTER_INDEPENDENT_SELLER_SERVICE] Invalid owner ID format: "${ownerIdStr}"`);
        throw new BadRequestException('Invalid owner ID format');
      }
      const ownerId = new Types.ObjectId(ownerIdStr);

      this.logger.debug(`[REGISTER_INDEPENDENT_SELLER_SERVICE] Step 2: Looking up owner user in MongoDB (ID: "${ownerId}")...`);
      const user = await this.userRepo.getOne({ _id: ownerId });
      if (!user) {
        this.logger.warn(`[REGISTER_INDEPENDENT_SELLER_SERVICE] Owner user not found for ID: "${ownerId}"`);
        throw new NotFoundException('Owner user not found');
      }
      this.logger.debug(`[REGISTER_INDEPENDENT_SELLER_SERVICE] Owner user found: email="${user.email}", currentRole="${user.role}"`);

      // S3 fileKey validation
      const rawDoc = createIndependentSellerDto.fileKey || createIndependentSellerDto.documentKey || createIndependentSellerDto.documentUrl;
      const validatedStorageKey = validateAndExtractS3Key(rawDoc);

      this.logger.debug(`[REGISTER_INDEPENDENT_SELLER_SERVICE] Step 3: Checking existing entity for owner...`);
      const existingEntity = await this.sellingEntityRepo.getOne({
        primaryOwnerId: ownerId,
      });

      if (existingEntity) {
        const isApprovedOrActive =
          existingEntity.status === EntityStatusEnum.APPROVED ||
          existingEntity.status === EntityStatusEnum.ACTIVE;
        if (isApprovedOrActive) {
          this.logger.warn(
            `[REGISTER_INDEPENDENT_SELLER_SERVICE] Conflict: User "${ownerId}" already owns active/approved entity "${existingEntity._id}"`,
          );
          throw new ConflictException('User already owns a registered active selling entity');
        }
      }

      this.logger.debug(`[REGISTER_INDEPENDENT_SELLER_SERVICE] Step 4: Starting database transaction via runSafeTransaction...`);
      const hasTopology = this.connection && getTopologyDescription(this.connection);
      const shouldRunTxn = this.connection && (hasTopology || process.env.NODE_ENV === 'production');

      const executeTxn = async (session?: any) => {
        const passOptions = session ? [{ session }] : [];
        let finalEntity: any;

        const effectiveLegalName = (createIndependentSellerDto.legalName || createIndependentSellerDto.tradeName || '').trim();
        const effectiveTradeName = (createIndependentSellerDto.tradeName || effectiveLegalName).trim();

        // Safe Regex check for store name uniqueness across OTHER entities
        const escapedName = escapeRegExp(effectiveLegalName);
        const nameFilter: any = {
          $or: [
            { legalName: { $regex: new RegExp(`^${escapedName}$`, 'i') } },
            { tradeName: { $regex: new RegExp(`^${escapedName}$`, 'i') } },
          ],
        };
        if (existingEntity) {
          nameFilter._id = { $ne: existingEntity._id };
        }
        const duplicateStore = await this.sellingEntityRepo.getOne(nameFilter, undefined, ...passOptions);
        if (duplicateStore) {
          throw new ConflictException('اسم المتجر مستخدم بالفعل من قبل كيان آخر');
        }

        if (existingEntity && existingEntity.status === EntityStatusEnum.PENDING_APPROVAL) {
          this.logger.debug(
            `[REGISTER_INDEPENDENT_SELLER_SERVICE] Dual-flow completion: Enriching existing PENDING_APPROVAL entity "${existingEntity._id}"...`,
          );
          await this.sellingEntityRepo.updateOne(
            { _id: existingEntity._id },
            {
              legalName: effectiveLegalName,
              tradeName: effectiveTradeName,
              type: EntityTypeEnum.INDEPENDENT_SELLER,
              businessDetails: {
                taxNumber: createIndependentSellerDto.taxNumber || createIndependentSellerDto.nationalId || existingEntity.businessDetails?.taxNumber,
                commercialRegister: undefined,
                phone: createIndependentSellerDto.phone || existingEntity.businessDetails?.phone,
                address: createIndependentSellerDto.address || existingEntity.businessDetails?.address,
              },
              documentUrl: validatedStorageKey || existingEntity.documentUrl,
            },
            ...passOptions,
          );
          finalEntity = await this.sellingEntityRepo.getOne({ _id: existingEntity._id }, undefined, ...passOptions);
        } else {
          this.logger.debug(`[REGISTER_INDEPENDENT_SELLER_SERVICE] Step 4a: Building independent seller entity data from factory...`);
          const entityData = this.sellingEntityFactory.createIndependentSellerEntity(
            ownerId,
            createIndependentSellerDto,
          );
          if (validatedStorageKey) {
            entityData.documentUrl = validatedStorageKey;
          }

          this.logger.debug(`[REGISTER_INDEPENDENT_SELLER_SERVICE] Step 4b: Creating SellingEntity in MongoDB...`);
          finalEntity = await this.sellingEntityRepo.create(entityData, ...passOptions);
        }

        this.logger.debug(`[REGISTER_INDEPENDENT_SELLER_SERVICE] Created/Enriched SellingEntity with ID="${finalEntity._id}"`);

        this.logger.debug(
          `[REGISTER_INDEPENDENT_SELLER_SERVICE] Step 4c: Updating User role to SELLER and linking sellingEntityId="${finalEntity._id}"...`,
        );
        // CRITICAL FIX: explicitly link sellingEntityId
        await this.userRepo.updateOne(
          { _id: ownerId },
          {
            role: RolesEnum.SELLER,
            sellingEntityId: finalEntity._id,
            $inc: { tokenVersion: 1 },
          },
          ...passOptions,
        );

        this.logger.debug(
          `[REGISTER_INDEPENDENT_SELLER_SERVICE] Step 4e: Upserting DEFAULT_SELLER_PERMISSIONS for user="${ownerIdStr}"...`,
        );
        await this.permissionRepo.upsertUserPermissions(
          ownerIdStr,
          DEFAULT_SELLER_PERMISSIONS,
          ...passOptions,
        );

        this.logger.debug(
          `[REGISTER_INDEPENDENT_SELLER_SERVICE] Independent seller registration completed successfully. Entity ID="${finalEntity._id}"`,
        );

        return {
          message: 'Independent seller registered successfully. Pending super admin approval.',
          data: finalEntity,
        };
      };

      const regResult = shouldRunTxn
        ? await runSafeTransaction(this.connection, executeTxn, this.logger)
        : await executeTxn(undefined);

      try {
        await this.syncUserTokenVersionPostCommit(ownerId);
      } catch (syncErr: any) {
        this.logger.warn(`Post-commit token sync failed for owner ${ownerIdStr}: ${syncErr?.message}`);
      }

      return regResult;
    } catch (err: any) {
      this.logger.error(
        `[REGISTER_INDEPENDENT_SELLER_SERVICE] FATAL ERROR during registerIndependentSeller for ownerId="${ownerIdStr}": ${err.name} - ${err.message} (Mongo Code: ${err.code || 'N/A'})`,
        err.stack,
      );
      throw err;
    }
  }

  async updateStatus(
    entityIdStr: string,
    updateStatusDto: UpdateEntityStatusDto,
    actorId?: string | Types.ObjectId,
    clientIp?: string,
    internalOptions?: InternalStatusUpdateOptions,
  ) {
    if (!Types.ObjectId.isValid(entityIdStr)) {
      throw new BadRequestException('Invalid entity ID format');
    }
    const entityId = new Types.ObjectId(entityIdStr);

    if (!actorId || !Types.ObjectId.isValid(actorId.toString())) {
      throw new BadRequestException('Valid administrative actor ID is required');
    }
    const actorObjectId = new Types.ObjectId(actorId.toString());

    const entity = await this.sellingEntityRepo.getOne({ _id: entityId });
    if (!entity) {
      throw new NotFoundException('Selling entity not found');
    }

    const workflowOrigin: SellingEntityWorkflowOrigin =
      internalOptions?.workflowOrigin || 'ADMIN_MANUAL';
    const isKycResubmission = workflowOrigin === 'KYC_RESUBMISSION';

    if (
      !isKycResubmission &&
      entity.primaryOwnerId &&
      actorObjectId.toString() === entity.primaryOwnerId.toString()
    ) {
      throw new ForbiddenException(
        'Administrators are forbidden from approving, rejecting, suspending, or managing their own selling entity',
      );
    }

    const currentStatus = (entity.status || '').toUpperCase().trim();
    const incomingStatus = (updateStatusDto.status || '').toUpperCase().trim();

    // Map incoming status aliases to canonical target status:
    // ACTIVE -> APPROVED; DEACTIVATED -> SUSPENDED
    let canonicalTarget = incomingStatus;
    if (incomingStatus === 'ACTIVE') {
      canonicalTarget = EntityStatusEnum.APPROVED;
    } else if (incomingStatus === 'DEACTIVATED') {
      canonicalTarget = EntityStatusEnum.SUSPENDED;
    }

    const isCurrentApprovedTier =
      currentStatus === EntityStatusEnum.APPROVED ||
      currentStatus === EntityStatusEnum.ACTIVE;
    const isCurrentSuspendedTier =
      currentStatus === EntityStatusEnum.SUSPENDED ||
      currentStatus === EntityStatusEnum.DEACTIVATED;

    // 1. True Idempotent No-Ops (Zero database writes, zero audit logs, zero token increments, zero cache changes)
    const isPhysicalExactMatch = currentStatus === incomingStatus;
    const isApprovedTierNoOp =
      currentStatus === EntityStatusEnum.APPROVED && incomingStatus === 'ACTIVE';
    const isSuspendedTierNoOp =
      currentStatus === EntityStatusEnum.SUSPENDED && incomingStatus === 'DEACTIVATED';
    const isLegacyActiveReaffirmNoOp =
      currentStatus === EntityStatusEnum.ACTIVE && incomingStatus === 'ACTIVE';
    const isLegacyDeactivatedReaffirmNoOp =
      currentStatus === EntityStatusEnum.DEACTIVATED && incomingStatus === 'DEACTIVATED';

    if (
      isPhysicalExactMatch ||
      isApprovedTierNoOp ||
      isSuspendedTierNoOp ||
      isLegacyActiveReaffirmNoOp ||
      isLegacyDeactivatedReaffirmNoOp
    ) {
      const doc = (entity as any)?.toObject ? (entity as any).toObject() : entity;
      return {
        success: true,
        message: `Entity status is already ${currentStatus}`,
        noop: true,
        data: doc,
        affectedUserIds: [],
      };
    }

    // 2. Explicit Legacy Normalization detection
    const isExplicitActiveToApprovedNormalization =
      currentStatus === EntityStatusEnum.ACTIVE &&
      incomingStatus === EntityStatusEnum.APPROVED;
    const isExplicitDeactivatedToSuspendedNormalization =
      currentStatus === EntityStatusEnum.DEACTIVATED &&
      incomingStatus === EntityStatusEnum.SUSPENDED;
    const isExplicitNormalization =
      isExplicitActiveToApprovedNormalization ||
      isExplicitDeactivatedToSuspendedNormalization;

    // 3. State Transition Matrix Validation
    if (!isExplicitNormalization) {
      if (currentStatus === EntityStatusEnum.PENDING_APPROVAL) {
        if (
          canonicalTarget !== EntityStatusEnum.APPROVED &&
          canonicalTarget !== EntityStatusEnum.REJECTED
        ) {
          throw new BadRequestException(
            'لا يمكن تجميد متجر لم يتم اعتماده بعد (قيد المراجعة)',
          );
        }
      } else if (isCurrentApprovedTier) {
        if (canonicalTarget === EntityStatusEnum.REJECTED) {
          throw new BadRequestException(
            'لا يمكن رفض متجر معتمد مباشرة. يجب تجميد المتجر أولاً (SUSPENDED)',
          );
        }
        if (canonicalTarget === EntityStatusEnum.PENDING_APPROVAL) {
          throw new BadRequestException(
            'لا يمكن إعادة متجر معتمد إلى حالة قيد المراجعة',
          );
        }
        if (
          canonicalTarget !== EntityStatusEnum.SUSPENDED &&
          canonicalTarget !== EntityStatusEnum.APPROVED
        ) {
          throw new BadRequestException(
            `الانتقال من الحالة ${currentStatus} إلى ${canonicalTarget} غير مسموح به`,
          );
        }
      } else if (currentStatus === EntityStatusEnum.REJECTED) {
        if (canonicalTarget === EntityStatusEnum.APPROVED) {
          throw new BadRequestException(
            'Direct approval of a rejected entity is forbidden. Seller must resubmit KYC verification documents.',
          );
        }
        if (canonicalTarget === EntityStatusEnum.SUSPENDED) {
          throw new BadRequestException('لا يمكن تجميد متجر مرفوض بالفعل');
        }
        if (canonicalTarget === EntityStatusEnum.PENDING_APPROVAL) {
          if (!isKycResubmission) {
            throw new BadRequestException(
              'لا يمكن تغيير حالة المتجر المرفوض مباشرة؛ يجب إعادة رفع وثائق التحقق (KYC)',
            );
          }
          // Legitimate transition permitted exclusively for KYC resubmission workflow
        } else {
          throw new BadRequestException(
            'لا يمكن تغيير حالة المتجر المرفوض مباشرة؛ يجب إعادة رفع وثائق التحقق (KYC)',
          );
        }
      } else if (isCurrentSuspendedTier) {
        if (canonicalTarget === EntityStatusEnum.PENDING_APPROVAL) {
          throw new BadRequestException(
            'لا يمكن نقل متجر مجمد إلى قيد المراجعة مباشرة',
          );
        }
        if (
          canonicalTarget !== EntityStatusEnum.APPROVED &&
          canonicalTarget !== EntityStatusEnum.REJECTED &&
          canonicalTarget !== EntityStatusEnum.SUSPENDED
        ) {
          throw new BadRequestException(
            `الانتقال من الحالة ${currentStatus} إلى ${canonicalTarget} غير مسموح به`,
          );
        }
      } else {
        throw new BadRequestException(
          `الحالة الحالية للكيان (${currentStatus}) غير صالحة للانتقال`,
        );
      }
    }

    // 4. Standardized Status Reason Validation
    const rawReason = (
      updateStatusDto.reason ||
      updateStatusDto.rejectionReason ||
      updateStatusDto.suspensionReason ||
      updateStatusDto.reactivationReason ||
      ''
    ).trim();

    if (canonicalTarget === EntityStatusEnum.REJECTED) {
      if (!rawReason || rawReason.length < 5) {
        if (isCurrentSuspendedTier) {
          throw new BadRequestException(
            'يجب توضيح سبب الحظر النهائي بحيث لا يقل عن 5 أحرف',
          );
        }
        throw new BadRequestException(
          'يجب توضيح سبب الرفض بحيث لا يقل عن 5 أحرف',
        );
      }
    } else if (
      canonicalTarget === EntityStatusEnum.SUSPENDED &&
      !isExplicitNormalization
    ) {
      if (!rawReason || rawReason.length < 5) {
        throw new BadRequestException(
          'يجب توضيح سبب التجميد بحيث لا يقل عن 5 أحرف',
        );
      }
    }

    // 5. Determine whether tokenVersion should be incremented
    // Normalization transitions, no-ops, and KYC resubmissions explicitly preserve sessions (0 increments)
    const shouldIncrementTokenVersion =
      !isExplicitNormalization && !isKycResubmission;

    // Resolve associated users for session invalidation
    const associatedUserIds: Types.ObjectId[] = [];
    if (
      entity.primaryOwnerId &&
      Types.ObjectId.isValid(entity.primaryOwnerId.toString())
    ) {
      associatedUserIds.push(new Types.ObjectId(entity.primaryOwnerId.toString()));
    }
    try {
      const users = await this.userRepo.getAll({
        sellingEntityId: entityId,
      } as any);
      for (const u of users) {
        if (u._id && Types.ObjectId.isValid(u._id.toString())) {
          const uId = new Types.ObjectId(u._id.toString());
          if (!associatedUserIds.some((id) => id.toString() === uId.toString())) {
            associatedUserIds.push(uId);
          }
        }
      }
    } catch {
      // non-blocking
    }

    // Validated actorObjectId is strictly retained without merchant fallback

    // 6. MongoDB ClientSession Transaction (runSafeTransaction or joined session)
    const executeTransactionWork = async (session?: ClientSession) => {
      const options = session ? { session } : undefined;

      // 6.1 Optimistic Locking: update condition on exact current status
      const updatePayload: any = { status: canonicalTarget };
      if (canonicalTarget === EntityStatusEnum.APPROVED) {
        updatePayload.rejectionReason = null;
        updatePayload.suspensionReason = null;
        if (internalOptions?.isVerified !== undefined) {
          updatePayload.isVerified = internalOptions.isVerified;
        }
        if (internalOptions?.verifiedAt !== undefined) {
          updatePayload.verifiedAt = internalOptions.verifiedAt;
        }
      } else if (canonicalTarget === EntityStatusEnum.REJECTED) {
        updatePayload.rejectionReason = rawReason;
        updatePayload.suspensionReason = null;
        if (internalOptions?.isVerified !== undefined) {
          updatePayload.isVerified = internalOptions.isVerified;
        } else {
          updatePayload.isVerified = false;
        }
      } else if (canonicalTarget === EntityStatusEnum.SUSPENDED) {
        if (!isExplicitNormalization) {
          updatePayload.suspensionReason = rawReason;
        }
      } else if (canonicalTarget === EntityStatusEnum.PENDING_APPROVAL) {
        if (isKycResubmission) {
          updatePayload.rejectionReason = null;
          updatePayload.suspensionReason = null;
          updatePayload.isVerified = false;
          updatePayload.verifiedAt = null;
        }
      }

      const updatedEntity = await this.sellingEntityRepo.updateOne(
        { _id: entityId, status: currentStatus },
        updatePayload,
        options,
      );

      if (!updatedEntity) {
        throw new ConflictException(
          'The entity status was concurrently modified by another operator. Please refresh and retry.',
        );
      }

      // 6.2 Cascade Brand active state & User status
      if (canonicalTarget === EntityStatusEnum.APPROVED) {
        if (entity.primaryOwnerId) {
          await this.userRepo.updateOne(
            { _id: entity.primaryOwnerId },
            { status: AccountStatusEnum.ACTIVE },
            options,
          );
        }
        await this.brandRepo.updateMany(
          { sellingEntityId: entityId },
          { isActive: true },
          options,
        );
      } else if (
        canonicalTarget === EntityStatusEnum.SUSPENDED ||
        canonicalTarget === EntityStatusEnum.REJECTED
      ) {
        await this.brandRepo.updateMany(
          { sellingEntityId: entityId },
          { isActive: false },
          options,
        );

        // BUG-3DB-014: Brand Coupon Deactivation Cascade
        // Soft-deactivate all active vendor coupons linked to this selling entity / brand.
        // Platform coupons (scope: PLATFORM, sellingEntityId: null) and other entities' coupons are untouched.
        const couponFilter = {
          sellingEntityId: entityId,
          scope: CouponScopeEnum.VENDOR,
          isActive: true,
        };
        if (this.couponRepo) {
          await this.couponRepo.updateMany(
            couponFilter,
            { $set: { isActive: false } },
            options,
          );
        } else {
          const couponModel =
            this.connection.models[Coupon.name] ||
            (typeof this.connection.model === 'function'
              ? this.connection.model(Coupon.name, CouponSchema)
              : null);
          if (couponModel?.updateMany) {
            await couponModel.updateMany(
              couponFilter,
              { $set: { isActive: false } },
              options,
            );
          }
        }
      }

      // 6.3 Atomically persist signed V2 AuditLog within the SAME session
      if (this.auditService) {
        const entityHex = entity._id.toString().toLowerCase();
        const tenantContext: CanonicalTenantContext = {
          scope: 'SELLING_ENTITY',
          sellingEntityId: new Types.ObjectId(entityHex),
          canonicalKey: `SE:${entityHex}`,
        };

        await this.auditService.logAction(
          {
            actorId: actorObjectId.toString(),
            actorType: 'USER',
            action: AuditActionEnum.STATUS_CHANGE,
            targetEntity: 'SellingEntity',
            targetId: entityId.toString(),
            previousState: {
              status: currentStatus,
              rejectionReason: entity.rejectionReason,
              suspensionReason: entity.suspensionReason,
            },
            newState: {
              status: canonicalTarget,
              rejectionReason:
                updatePayload.rejectionReason !== undefined
                  ? updatePayload.rejectionReason
                  : entity.rejectionReason,
              suspensionReason:
                updatePayload.suspensionReason !== undefined
                  ? updatePayload.suspensionReason
                  : entity.suspensionReason,
            },
            ipAddress: clientIp,
          },
          {
            session: options?.session,
            tenantContext,
            subNamespace: 'SELLING_ENTITY_STATUS',
          },
        );
      }

      // 6.4 Atomic Token Revocation: Increment User.tokenVersion INSIDE the ClientSession transaction
      if (shouldIncrementTokenVersion && associatedUserIds.length > 0) {
        await this.userRepo.updateMany(
          { _id: { $in: associatedUserIds } },
          { $inc: { tokenVersion: 1 } },
          options,
        );
      }

      return updatedEntity;
    };

    let transactionResult: any;
    if (internalOptions?.session) {
      transactionResult = await executeTransactionWork(internalOptions.session);
    } else {
      transactionResult = await runSafeTransaction(
        this.connection,
        executeTransactionWork,
        this.logger,
      );
    }

    // 7. Post-Commit Side Effects (Outside Transaction, Non-Blocking, Resilient)
    // Only execute when updateStatus owns the transaction boundary. When an external ClientSession
    // is supplied, post-commit side effects (cache invalidation) are deferred to the transaction owner.
    if (!internalOptions?.session) {
      // 7.1 Invalidate entity status cache (DEL only, 3 bounded retries)
      try {
        await this.invalidateEntityCache(entityId);
      } catch (cacheErr: any) {
        this.logger.warn(
          `[POST-COMMIT] Failed to invalidate entity status cache: ${cacheErr?.message}`,
        );
      }

      // 7.2 Sync new tokenVersion to Redis (Performance Cache)
      if (shouldIncrementTokenVersion && associatedUserIds.length > 0) {
        for (const uid of associatedUserIds) {
          try {
            await this.syncUserTokenVersionPostCommit(uid);
          } catch (syncErr: any) {
            this.logger.warn(
              `[POST-COMMIT] Failed to sync user token version: ${syncErr?.message}`,
            );
          }
        }
      }
    }

    const doc = (transactionResult as any)?.toObject
      ? (transactionResult as any).toObject()
      : transactionResult;

    const normalizedEntity = {
      ...doc,
      tradeName: doc?.legalName || doc?.tradeName || 'غير محدد',
      companyLegalName: doc?.legalName,
      commercialRegisterNumber:
        doc?.businessDetails?.commercialRegister ||
        doc?.commercialRegisterNumber,
      taxCardNumber: doc?.businessDetails?.taxNumber || doc?.taxCardNumber,
      sellerFullName: doc?.legalName,
      nationalIdNumber:
        doc?.businessDetails?.taxNumber ||
        doc?.businessDetails?.commercialRegister,
    };

    const successMessage = isExplicitNormalization
      ? `Entity status normalized to ${canonicalTarget}`
      : `Selling entity status updated to ${canonicalTarget}`;

    const affectedUserIdsStr: string[] =
      shouldIncrementTokenVersion && associatedUserIds.length > 0
        ? associatedUserIds.map((id) => id.toString())
        : [];

    return {
      success: true,
      message: successMessage,
      data: normalizedEntity,
      affectedUserIds: affectedUserIdsStr,
    };
  }

  /**
   * Internal-only workflow method for automated KYC reconciliation.
   * Invoked exclusively by VerificationDocumentService within a trusted context.
   * Guarantees atomic verification metadata update, self-approval enforcement,
   * and transaction joining.
   */
  async applyKycVerificationApproval(
    entityIdStr: string,
    reviewerId: string | Types.ObjectId,
    verificationMetadata: {
      isVerified: true;
      verifiedAt: Date;
      reason?: string;
    },
    session?: ClientSession,
  ) {
    return this.updateStatus(
      entityIdStr,
      {
        status: EntityStatusEnum.APPROVED,
        reason:
          verificationMetadata.reason ||
          'All required compliance verification documents approved by admin',
      },
      reviewerId,
      undefined,
      {
        isVerified: true,
        verifiedAt: verificationMetadata.verifiedAt,
        workflowOrigin: 'KYC_VERIFICATION',
        session,
      },
    );
  }

  /**
   * Internal-only workflow method for merchant KYC document resubmission.
   * Invoked exclusively by VerificationDocumentService.confirmUpload within a trusted context.
   * Transitions REJECTED -> PENDING_APPROVAL without triggering self-action blocking
   * and without revoking merchant JWT tokenVersion.
   */
  async handleKycResubmission(
    entityIdStr: string,
    merchantUserId: string | Types.ObjectId,
    session?: ClientSession,
  ) {
    return this.updateStatus(
      entityIdStr,
      {
        status: EntityStatusEnum.PENDING_APPROVAL,
        reason:
          'All required compliance verification documents resubmitted by merchant',
      },
      merchantUserId,
      undefined,
      {
        workflowOrigin: 'KYC_RESUBMISSION',
        session,
      },
    );
  }

  async getProfile(ownerIdStr: string) {
    if (!Types.ObjectId.isValid(ownerIdStr)) {
      throw new BadRequestException('Invalid owner ID format');
    }
    const ownerId = new Types.ObjectId(ownerIdStr);

    const entity = await this.sellingEntityRepo.getOne({
      primaryOwnerId: ownerId,
    });
    if (!entity) {
      throw new NotFoundException(
        'No selling entity profile found for this user',
      );
    }

    let brand = await this.brandRepo.getOne({
      sellingEntityId: entity._id,
    });

    if (!brand) {
      const brandName = entity.legalName || 'Default Brand';
      const brandSlug =
        brandName
          .toLowerCase()
          .trim()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/(^-|-$)+/g, '') || `brand-${Date.now()}`;
      try {
        brand = await this.brandRepo.create({
          name: brandName,
          slug: `${brandSlug}-${entity._id}`,
          sellingEntityId: entity._id,
          isActive: entity.status === EntityStatusEnum.ACTIVE || entity.status === EntityStatusEnum.APPROVED,
        } as any);
      } catch (e) {
        brand = await this.brandRepo.getOne({
          sellingEntityId: entity._id,
        });
      }
    }

    const entityDoc = (entity as any)?.toObject ? (entity as any).toObject() : entity;

    return {
      success: true,
      data: {
        ...entityDoc,
        brand,
      },
    };
  }

  async findAll() {
    const entities = await this.sellingEntityRepo.getAll({});
    const normalizedEntities = entities.map((entity: any) => {
      const doc = entity.toObject ? entity.toObject() : entity;
      return {
        ...doc,
        tradeName: doc.legalName || doc.tradeName || 'غير محدد',
        companyLegalName: doc.legalName,
        commercialRegisterNumber: doc.businessDetails?.commercialRegister || doc.commercialRegisterNumber,
        taxCardNumber: doc.businessDetails?.taxNumber || doc.taxCardNumber,
        sellerFullName: doc.legalName,
        nationalIdNumber: doc.businessDetails?.taxNumber || doc.businessDetails?.commercialRegister,
      };
    });

    return {
      success: true,
      data: normalizedEntities,
    };
  }

  async getDashboardMetrics(sellingEntityIdStr: string) {
    if (!Types.ObjectId.isValid(sellingEntityIdStr)) {
      throw new BadRequestException('Invalid selling entity ID format');
    }
    const sellingEntityId = new Types.ObjectId(sellingEntityIdStr);

    const entity = await this.sellingEntityRepo.getOne({
      _id: sellingEntityId,
    });
    if (!entity) {
      throw new NotFoundException('Selling entity not found');
    }

    const allProducts = await this.productRepo.getAll({ sellingEntityId });
    const activeProductsCount = allProducts.filter(
      (p) => p.approvalStatus === ProductApprovalStatusEnum.APPROVED,
    ).length;

    // Database-level query for 5 recent orders with graceful fallback for legacy repository mocks
    let recentOrders: any[] = [];
    let totalSales = 0;
    let pendingOrdersCount = 0;

    const pendingStatuses = [
      EntityOrderStatusEnum.PENDING,
      EntityOrderStatusEnum.PENDING_COD_VERIFICATION,
      EntityOrderStatusEnum.CONFIRMED,
      EntityOrderStatusEnum.PROCESSING,
    ];

    if (this.entityOrderRepo?.model && typeof this.entityOrderRepo.model.find === 'function') {
      recentOrders = await this.entityOrderRepo.model
        .find({ sellingEntityId })
        .sort({ createdAt: -1 })
        .limit(5)
        .lean()
        .exec();

      const salesOrders = await this.entityOrderRepo.model
        .find({
          sellingEntityId,
          status: { $ne: EntityOrderStatusEnum.CANCELLED },
        })
        .select('subtotal discountAmount')
        .lean()
        .exec();

      totalSales = (salesOrders as any[]).reduce(
        (sum, o) => sum + ((o.subtotal || 0) - (o.discountAmount || 0)),
        0,
      );

      if (typeof this.entityOrderRepo.model.countDocuments === 'function') {
        pendingOrdersCount = await this.entityOrderRepo.model.countDocuments({
          sellingEntityId,
          status: { $in: pendingStatuses },
        });
      }
    } else if (typeof this.entityOrderRepo.getAll === 'function') {
      const allOrders = await this.entityOrderRepo.getAll({ sellingEntityId });
      recentOrders = [...allOrders]
        .sort((a: any, b: any) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
        .slice(0, 5);

      const salesOrders = allOrders.filter(
        (o: any) => o.status !== EntityOrderStatusEnum.CANCELLED,
      );
      totalSales = salesOrders.reduce(
        (sum: number, o: any) => sum + ((o.subtotal || 0) - (o.discountAmount || 0)),
        0,
      );

      pendingOrdersCount = allOrders.filter((o: any) =>
        pendingStatuses.includes(o.status),
      ).length;
    }

    let escrowBalance = 0;
    let availablePayoutBalance = 0;

    if (this.sellerPayoutService && typeof this.sellerPayoutService.getWalletBalance === 'function') {
      const wallet = await this.sellerPayoutService.getWalletBalance(sellingEntityId);
      availablePayoutBalance = wallet.availableBalance;
      escrowBalance = wallet.pendingBalance;
    } else {
      const ledgerModel = this.connection.models['LedgerEntry'];
      if (ledgerModel) {
        const [ledgerAgg] = await ledgerModel.aggregate([
          { $match: { sellingEntityId } },
          {
            $group: {
              _id: null,
              availableOrderCredit: {
                $sum: {
                  $cond: [
                    {
                      $and: [
                        { $eq: ['$entryType', 'ORDER_CREDIT'] },
                        { $eq: ['$status', 'AVAILABLE'] },
                      ],
                    },
                    { $abs: '$amount' },
                    0,
                  ],
                },
              },
              heldEscrowBalance: {
                $sum: {
                  $cond: [
                    {
                      $and: [
                        { $eq: ['$entryType', 'ORDER_CREDIT'] },
                        { $eq: ['$status', 'HELD_ESCROW'] },
                      ],
                    },
                    { $abs: '$amount' },
                    0,
                  ],
                },
              },
              refundDebit: {
                $sum: {
                  $cond: [
                    {
                      $and: [
                        { $eq: ['$entryType', 'REFUND_DEBIT'] },
                        { $eq: ['$status', 'SETTLED'] },
                      ],
                    },
                    { $abs: '$amount' },
                    0,
                  ],
                },
              },
              payoutDebit: {
                $sum: {
                  $cond: [
                    {
                      $and: [
                        { $eq: ['$entryType', 'PAYOUT_DEBIT'] },
                        {
                          $in: ['$status', ['SETTLED', 'AVAILABLE']],
                        },
                      ],
                    },
                    { $abs: '$amount' },
                    0,
                  ],
                },
              },
              codDues: {
                $sum: {
                  $cond: [
                    {
                      $and: [
                        { $eq: ['$entryType', 'PLATFORM_FEE_DEBIT'] },
                        { $eq: ['$status', 'SETTLED'] }, // Corrected: Must be SETTLED!
                        {
                          $or: [
                            { $eq: ['$paymentMethod', 'COD'] },
                            {
                              $regexMatch: {
                                input: { $ifNull: ['$reference', ''] },
                                regex: /^COD/i,
                              },
                            },
                            {
                              $regexMatch: {
                                input: { $ifNull: ['$description', ''] },
                                regex: /COD|دفع عند الاستلام|كاش/i,
                              },
                            },
                          ],
                        },
                      ],
                    },
                    {
                      $cond: [
                        {
                          $or: [
                            { $eq: ['$type', 'CREDIT'] },
                            { $gt: ['$amount', 0] },
                          ],
                        },
                        { $multiply: [{ $abs: '$amount' }, -1] }, // Reversal credit reduces dues!
                        { $abs: '$amount' },                      // Fee debit increases dues!
                      ],
                    },
                    0,
                  ],
                },
              },
            },
          },
        ]);

        const availableCredit = ledgerAgg?.availableOrderCredit || 0;
        escrowBalance = ledgerAgg?.heldEscrowBalance || 0;
        const refundDebit = ledgerAgg?.refundDebit || 0;
        const payoutDebit = ledgerAgg?.payoutDebit || 0;
        const codDues = ledgerAgg?.codDues || 0;

        const netCredit = availableCredit - refundDebit - payoutDebit;
        availablePayoutBalance = netCredit >= codDues ? netCredit - codDues : 0;
      }

      if (escrowBalance === 0 && availablePayoutBalance === 0) {
        const escrows = await this.escrowRepo.getAll({ sellingEntityId });
        for (const e of escrows) {
          if (e.status === EscrowStatusEnum.HELD) {
            escrowBalance += e.netAmount;
          } else if (e.status === EscrowStatusEnum.RELEASED) {
            availablePayoutBalance += e.netAmount;
          }
        }
      }
    }

    return {
      success: true,
      data: {
        entity,
        metrics: {
          totalSales: Math.round(totalSales * 100) / 100,
          pendingOrdersCount,
          activeProductsCount,
          escrowBalance: Math.round(escrowBalance * 100) / 100,
          availablePayoutBalance:
            Math.round(availablePayoutBalance * 100) / 100,
        },
        recentOrders,
      },
    };
  }

  async getEntityStatus(ownerIdStr: string) {
    if (!Types.ObjectId.isValid(ownerIdStr)) {
      throw new BadRequestException('Invalid owner ID format');
    }
    const ownerId = new Types.ObjectId(ownerIdStr);
    let entity = await this.sellingEntityRepo.getOne({
      primaryOwnerId: ownerId,
    });
    if (!entity) {
      const user = await this.userRepo.getOne({ _id: ownerId });
      if (user?.sellingEntityId) {
        entity = await this.sellingEntityRepo.getOne({
          _id: user.sellingEntityId,
        });
      }
    }
    if (!entity) {
      throw new NotFoundException('No selling entity found for this merchant');
    }

    const doc = (entity as any)?.toObject ? (entity as any).toObject() : entity;
    return {
      success: true,
      data: {
        entityId: doc._id,
        status: doc.status,
        legalName: doc.legalName,
        tradeName: doc.tradeName,
        type: doc.type,
        rejectionReason: doc.rejectionReason,
        suspensionReason: doc.suspensionReason,
      },
    };
  }

  async uploadOnboardingDocuments(
    ownerIdStr: string,
    body: { documentUrl?: string; taxOrCommercialNumber?: string },
  ) {
    if (!Types.ObjectId.isValid(ownerIdStr)) {
      throw new BadRequestException('Invalid owner ID format');
    }
    const ownerId = new Types.ObjectId(ownerIdStr);
    let entity = await this.sellingEntityRepo.getOne({
      primaryOwnerId: ownerId,
    });
    if (!entity) {
      const user = await this.userRepo.getOne({ _id: ownerId });
      if (user?.sellingEntityId) {
        entity = await this.sellingEntityRepo.getOne({
          _id: user.sellingEntityId,
        });
      }
    }
    if (!entity) {
      throw new NotFoundException('No selling entity found for this merchant');
    }

    const updatePayload: any = {};
    if (body.documentUrl) {
      updatePayload.documentUrl = body.documentUrl;
    }
    if (body.taxOrCommercialNumber) {
      updatePayload['businessDetails.taxNumber'] = body.taxOrCommercialNumber;
      updatePayload['businessDetails.commercialRegister'] = body.taxOrCommercialNumber;
    }

    const updated = await this.sellingEntityRepo.updateOne(
      { _id: entity._id },
      { $set: updatePayload },
    );

    return {
      success: true,
      message: 'تم تحديث وثائق التاجر بنجاح',
      data: updated,
    };
  }
}
