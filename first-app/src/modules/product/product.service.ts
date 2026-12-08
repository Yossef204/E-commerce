import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable, 
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Connection, Types, ClientSession } from 'mongoose';
import { InjectConnection } from '@nestjs/mongoose';
import { ProductRepo } from '../../models/product/product.repository';
import { InventoryRepo } from '../../models/inventory/inventory.repository';
import { SellingEntityRepo } from '../../models/selling-entity/selling-entity.repository';
import { UserRepo } from '../../models/user/user.repository';
import { BrandRepo } from '../../models/brand/brand.repository';
import { CategoryRepo } from '../../models/category/category.repository';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ProductFactory } from './factory/product.factory';
import { CreateProductDto } from './dto/create-product.dto';
import { UpdateProductDto } from './dto/update-product.dto';
import { UpdateProductApprovalDto } from './dto/update-product-approval.dto';
import { UpdateInventoryDto } from './dto/update-inventory.dto';
import { ProductApprovalStatusEnum } from '../../common/enums/product-approval-status.enum';
import { ProductTypeEnum } from '../../common/enums/product-type.enum';
import { EntityStatusEnum } from '../../common/enums/entity-status.enum';
import { EntityOrderStatusEnum } from '../../common/enums/entity-order-status.enum';
import { ReturnStatusEnum } from '../../common/enums/return-status.enum';
import { normalizeImageUrl } from '../storefront/mappers/product.mapper';
import { Permission } from '../../common/enums/permission.enum';
import { MerchantEligibilityService } from '../selling-entity/merchant-eligibility.service';
import {
  runSafeTransaction,
  getTopologyDescription,
} from '../../common/utils/transaction.util';

@Injectable()
export class ProductService {
  private readonly logger = new Logger(ProductService.name);

  constructor(
    private readonly productRepo: ProductRepo,
    private readonly inventoryRepo: InventoryRepo,
    private readonly sellingEntityRepo: SellingEntityRepo,
    private readonly userRepo: UserRepo,
    private readonly brandRepo: BrandRepo,
    private readonly productFactory: ProductFactory,
    @Optional() private readonly categoryRepo?: CategoryRepo,
    @Optional() private readonly eventEmitter?: EventEmitter2,
    @Optional() private readonly merchantEligibilityService?: MerchantEligibilityService,
    @Optional() @InjectConnection() private readonly connection?: Connection,
  ) {}

  private getConnection(): Connection | undefined {
    return (
      this.connection ||
      (this.productRepo.model?.db as Connection) ||
      undefined
    );
  }

  async createProduct(userContext: any, createProductDto: CreateProductDto) {
    const userId =
      typeof userContext === 'string'
        ? userContext
        : userContext?.sub || userContext?.id;
    let entityIdStr =
      typeof userContext === 'object' ? userContext?.sellingEntityId : null;

    if (!entityIdStr && userId && Types.ObjectId.isValid(userId)) {
      const userDoc = await this.userRepo.getOne({
        _id: new Types.ObjectId(userId),
      });
      entityIdStr = (userDoc as any)?.sellingEntityId?.toString();
      if (!entityIdStr) {
        const entityByOwner = await this.sellingEntityRepo.getOne({
          primaryOwnerId: new Types.ObjectId(userId),
        });
        if (entityByOwner) {
          entityIdStr = entityByOwner._id.toString();
          await this.userRepo.updateOne(
            { _id: new Types.ObjectId(userId) },
            { sellingEntityId: entityByOwner._id },
          );
        }
      }
    }

    let isPlatformAdmin = false;
    if (typeof userContext === 'object') {
      const roleUpper = (userContext.role || '').toUpperCase().trim();
      isPlatformAdmin =
        roleUpper === 'SUPER_ADMIN' ||
        roleUpper === 'SUPERADMIN' ||
        roleUpper === 'ADMIN';
    }

    if (!entityIdStr && isPlatformAdmin && createProductDto.sellingEntityId) {
      entityIdStr = createProductDto.sellingEntityId.toString();
    }

    if (!entityIdStr) {
      throw new ForbiddenException(
        'User does not belong to an active selling entity',
      );
    }

    if (
      createProductDto.sellingEntityId &&
      createProductDto.sellingEntityId.toString() !== entityIdStr
    ) {
      if (!isPlatformAdmin) {
        throw new ForbiddenException(
          'Cannot create products for another selling entity',
        );
      }
      entityIdStr = createProductDto.sellingEntityId.toString();
    }

    const sellingEntityId = new Types.ObjectId(entityIdStr);

    const sellingEntity = await this.sellingEntityRepo.getOne({
      _id: sellingEntityId,
    });
    if (!sellingEntity) {
      throw new NotFoundException('Selling entity not found');
    }

    if (
      sellingEntity.status !== EntityStatusEnum.APPROVED &&
      sellingEntity.status !== EntityStatusEnum.ACTIVE
    ) {
      if (sellingEntity.status === EntityStatusEnum.PENDING_APPROVAL) {
        throw new ForbiddenException(
          'حساب التاجر قيد المراجعة والاعتماد من الإدارة',
        );
      }
      throw new ForbiddenException(
        'Selling entity must be APPROVED or ACTIVE to register products',
      );
    }

    if (!createProductDto.categoryId) {
      throw new BadRequestException('Category ID is required');
    }

    if (!Types.ObjectId.isValid(createProductDto.categoryId)) {
      throw new BadRequestException('Invalid category ID format');
    }

    if (this.categoryRepo) {
      const category = await this.categoryRepo.getOne({
        _id: new Types.ObjectId(createProductDto.categoryId),
      });
      if (!category) {
        throw new BadRequestException('Category does not exist');
      }
    }

    if (createProductDto.brandId) {
      if (!Types.ObjectId.isValid(createProductDto.brandId)) {
        throw new BadRequestException('Invalid brand ID format');
      }

      const brand = await this.brandRepo.getOne({
        _id: new Types.ObjectId(createProductDto.brandId),
        isDeleted: { $ne: true },
      });

      if (!brand) {
        throw new NotFoundException('Specified brand not found');
      }

      if (
        brand.sellingEntityId &&
        brand.sellingEntityId.toString() !== entityIdStr
      ) {
        throw new ForbiddenException(
          'Specified brand does not belong to your selling entity',
        );
      }
    } else {
      let brand = await this.brandRepo.getOne({
        sellingEntityId: sellingEntityId,
      });
      if (!brand) {
        const brandName = sellingEntity.legalName || 'علامة تجارية';
        const brandSlug =
          brandName
            .toLowerCase()
            .trim()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/(^-|-$)+/g, '') || `brand-${Date.now()}`;
        brand = await this.brandRepo.create({
          name: brandName,
          slug: brandSlug,
          sellingEntityId: sellingEntityId,
          isActive: true,
        } as any);
      }
      createProductDto.brandId = brand._id.toString();
    }

    createProductDto.sellingEntityId = entityIdStr;

    // Explicitly resolve effective ProductType (defaults to SIMPLE when omitted)
    const effectiveProductType =
      createProductDto.productType || ProductTypeEnum.SIMPLE;
    createProductDto.productType = effectiveProductType;

    // A VARIABLE product must have at least one variant provided explicitly
    if (effectiveProductType === ProductTypeEnum.VARIABLE) {
      if (!createProductDto.variants || createProductDto.variants.length === 0) {
        throw new BadRequestException(
          'A VARIABLE product must have at least one variant',
        );
      }
    } else if (
      effectiveProductType === ProductTypeEnum.SIMPLE &&
      (!createProductDto.variants || createProductDto.variants.length === 0)
    ) {
      // For SIMPLE products without variants, generate a single standard default variant
      const defaultSku = `SKU-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
      createProductDto.variants = [
        {
          sku: defaultSku,
          price: createProductDto.price ?? 100,
          attributes: { default: 'standard' },
          initialStock: createProductDto.initialStock ?? 10,
        },
      ];
    }

    // Validate variant SKUs (cannot be empty, cannot duplicate within request)
    const variantSkus = createProductDto.variants.map((v) =>
      (v.sku || '').trim(),
    );
    for (const sku of variantSkus) {
      if (!sku) {
        throw new BadRequestException('Variant SKU cannot be empty');
      }
    }
    const uniqueSkus = new Set(variantSkus);
    if (uniqueSkus.size !== variantSkus.length) {
      throw new ConflictException(
        'Duplicate SKU detected across variants in creation request',
      );
    }

    // Reject duplicate variant attribute combinations after robust normalization
    this.assertNoDuplicateAttributes(createProductDto.variants);

    // Validate effective ProductType and variant count consistency (SIMPLE <= 1, VARIABLE >= 1)
    this.assertProductTypeVariantConsistency(
      effectiveProductType,
      createProductDto.variants.length,
      'create',
    );

    for (const sku of variantSkus) {
      const existingSku = await this.inventoryRepo.getOne({
        sku,
      });
      if (existingSku) {
        throw new ConflictException(`SKU "${sku}" is already in use`);
      }
    }

    const productEntity =
      this.productFactory.createProductEntity(createProductDto);

    productEntity.approvalStatus = ProductApprovalStatusEnum.PENDING_APPROVAL;

    const conn = this.getConnection();
    const hasTopology = conn && getTopologyDescription(conn);
    const shouldRunTxn =
      conn && (hasTopology || process.env.NODE_ENV === 'production');

    const executeCreate = async (session?: ClientSession) => {
      const prod = session
        ? await this.productRepo.create(productEntity, { session })
        : await this.productRepo.create(productEntity);

      for (const variant of prod.variants) {
        const vDto = createProductDto.variants.find(
          (v) => v.sku.trim() === variant.sku,
        );
        const stock = vDto?.initialStock ?? 10;
        const invPayload = {
          productId: prod._id,
          sku: variant.sku,
          variantId: variant._id.toString(),
          availableStock: stock,
          reservedStock: 0,
        };

        if (session) {
          await this.inventoryRepo.create(invPayload, { session });
        } else {
          await this.inventoryRepo.create(invPayload);
        }
      }
      return prod;
    };

    let createdProduct: any;
    try {
      createdProduct = shouldRunTxn
        ? await runSafeTransaction(conn!, executeCreate, this.logger)
        : await executeCreate(undefined);
    } catch (err: any) {
      if (err?.code === 11000 || err?.message?.includes('E11000')) {
        throw new ConflictException('SKU is already in use');
      }
      throw err;
    }

    return {
      message: 'Product created successfully and submitted for approval',
      data: createdProduct,
    };
  }

  async updateApprovalStatus(
    productIdStr: string,
    updateApprovalDto: UpdateProductApprovalDto,
  ) {
    if (!Types.ObjectId.isValid(productIdStr)) {
      throw new BadRequestException('Invalid product ID format');
    }

    const product = await this.productRepo.getOne({
      _id: new Types.ObjectId(productIdStr),
    });
    if (!product) {
      throw new NotFoundException('Product not found');
    }

    const approvalStatus = updateApprovalDto?.approvalStatus;
    if (!approvalStatus) {
      throw new BadRequestException('Approval status is required');
    }

    if (
      !Object.values(ProductApprovalStatusEnum).includes(approvalStatus as any)
    ) {
      throw new BadRequestException(`Invalid approval status: ${approvalStatus}`);
    }

    if (
      approvalStatus === ProductApprovalStatusEnum.REJECTED &&
      (!updateApprovalDto.rejectionReason ||
        !updateApprovalDto.rejectionReason.trim())
    ) {
      throw new BadRequestException(
        'Rejection reason is mandatory when rejecting a product',
      );
    }

    const isRejected = approvalStatus === ProductApprovalStatusEnum.REJECTED;

    const updateFields: any = {
      approvalStatus: approvalStatus,
      rejectionReason:
        isRejected ? updateApprovalDto.rejectionReason.trim() : null,
    };

    const updatedProduct = await this.productRepo.updateOne(
      { _id: product._id },
      { $set: updateFields },
    );

    if (this.eventEmitter) {
      this.eventEmitter.emit('product.approval_updated', {
        productId: product._id,
        approvalStatus,
        rejectionReason: updateFields.rejectionReason,
      });
    }

    return {
      message: `Product approval status updated to ${approvalStatus}`,
      success: true,
      data: updatedProduct,
    };
  }

  async findAllForAdmin(status?: string) {
    const filter: any = {};
    if (status && status !== 'ALL' && status !== 'all') {
      const upper = status.toUpperCase().trim();
      let normalizedStatus: string;
      if (upper === 'ACTIVE') {
        normalizedStatus = ProductApprovalStatusEnum.APPROVED;
      } else if (upper === 'INACTIVE') {
        normalizedStatus = ProductApprovalStatusEnum.REJECTED;
      } else if (Object.values(ProductApprovalStatusEnum).includes(upper as any)) {
        normalizedStatus = upper;
      } else {
        throw new BadRequestException(`Invalid approval status or status: ${status}`);
      }
      filter.approvalStatus = normalizedStatus;
    }

    const products = await this.productRepo.model
      .find(filter)
      .populate('categoryId')
      .populate('brandId')
      .populate('sellingEntityId')
      .sort({ createdAt: -1 })
      .exec();

    // Batch-fetch all inventory records for every product in one query (avoids N+1)
    const productIds = products.map((p: any) => p._id);
    const allInventories = productIds.length > 0
      ? await this.inventoryRepo.findByProductIds(productIds)
      : [];
    const inventoryByProductId = this.groupInventoryByProductId(allInventories);

    const formatted = products.map((product: any) => {
      const doc = product.toObject ? product.toObject() : product;
      const rawImages = [
        doc.image,
        ...(doc.subImages || []),
        ...(doc.images || []),
      ];
      const allImages = rawImages
        .map(normalizeImageUrl)
        .filter((u): u is string => Boolean(u));

      const categoryObj = doc.categoryId;
      const brandObj = doc.brandId;
      const entityObj = doc.sellingEntityId;

      const productInventories = inventoryByProductId.get(doc._id.toString()) || [];
      const { totalStock, variants: enrichedVariants } =
        this.enrichVariantsWithInventory(doc.variants || [], productInventories);

      const firstVariant = enrichedVariants[0] || doc.variants?.[0];

      return {
        ...doc,
        image: allImages[0] || doc.image,
        description: doc.desc || doc.description || '',
        images: allImages.length ? allImages : doc.images || [],
        sellingEntityName:
          entityObj?.tradeName || entityObj?.legalName || 'غير محدد',
        tradeName: entityObj?.tradeName || entityObj?.legalName || 'غير محدد',
        brandName: brandObj?.name || 'غير محدد',
        categoryName: categoryObj?.name || 'غير محدد',
        price: firstVariant?.price || 0,
        stock: totalStock,
        variants: enrichedVariants,
      };
    });

    return {
      success: true,
      data: formatted,
    };
  }

  async findPublicProducts(query: any = {}) {
    const { categoryId, brandId, search, page = 1, limit = 10 } = query;

    const filter: any = {
      approvalStatus: ProductApprovalStatusEnum.APPROVED,
    };

    if (this.merchantEligibilityService) {
      const eligibleEntityIds =
        await this.merchantEligibilityService.getEligibleEntityIds();
      const eligibleIdStrings = new Set(
        eligibleEntityIds.map((id) => id.toString()),
      );

      if (query.sellingEntityId && Types.ObjectId.isValid(query.sellingEntityId)) {
        const requestedId = query.sellingEntityId.toString();
        if (eligibleIdStrings.has(requestedId)) {
          filter.sellingEntityId = new Types.ObjectId(requestedId);
        } else {
          filter.sellingEntityId = { $in: [] };
        }
      } else {
        filter.sellingEntityId = { $in: eligibleEntityIds };
      }
    } else if (query.sellingEntityId && Types.ObjectId.isValid(query.sellingEntityId)) {
      filter.sellingEntityId = new Types.ObjectId(query.sellingEntityId);
    }

    if (categoryId && Types.ObjectId.isValid(categoryId)) {
      filter.categoryId = new Types.ObjectId(categoryId);
    }

    if (brandId && Types.ObjectId.isValid(brandId)) {
      filter.brandId = new Types.ObjectId(brandId);
    }

    if (search && typeof search === 'string' && search.trim()) {
      const searchRegex = { $regex: search.trim(), $options: 'i' };
      filter.$or = [
        { name: searchRegex },
        { title: searchRegex },
        { description: searchRegex },
        { desc: searchRegex },
        { slug: searchRegex },
      ];
    }

    const pageNum = Math.max(1, Number(page) || 1);
    const limitNum = Math.max(1, Math.min(100, Number(limit) || 10));

    const products = await this.productRepo.getAll(filter, undefined, {
      skip: (pageNum - 1) * limitNum,
      limit: limitNum,
      sort: { createdAt: -1 },
    });

    const formattedProducts = products.map((product: any) => {
      const doc = product.toObject ? product.toObject() : product;
      const rawImages = [
        doc.image,
        ...(Array.isArray(doc.subImages) ? doc.subImages : []),
        ...(Array.isArray(doc.images) ? doc.images : []),
      ];
      const normalizedImages = rawImages
        .map(normalizeImageUrl)
        .filter((u): u is string => Boolean(u));

      const activeVariants = (doc.variants || []).filter(
        (v: any) => v.isActive !== false,
      );
      const formatted: any = {
        ...doc,
        image: normalizedImages[0] || doc.image,
        images: normalizedImages.length ? normalizedImages : doc.images,
        variants: activeVariants,
      };
      delete formatted.rejectionReason;
      return formatted;
    });

    return {
      success: true,
      page: pageNum,
      limit: limitNum,
      data: formattedProducts,
    };
  }

  async findApprovedProducts(categoryIdStr?: string) {
    return this.findPublicProducts({ categoryId: categoryIdStr });
  }

  async findEntityProducts(sellingEntityIdStr: string) {
    if (!Types.ObjectId.isValid(sellingEntityIdStr)) {
      throw new BadRequestException('Invalid selling entity ID format');
    }
    const sellingEntityId = new Types.ObjectId(sellingEntityIdStr);

    const products = await this.productRepo.getAll({ sellingEntityId });

    // Batch-fetch inventory for all products (avoids N+1)
    const productIds = products.map((p: any) => p._id);
    const allInventories = productIds.length > 0
      ? await this.inventoryRepo.findByProductIds(productIds)
      : [];
    const inventoryByProductId = this.groupInventoryByProductId(allInventories);

    const formatted = products.map((product: any) => {
      const doc = product.toObject ? product.toObject() : product;
      const rawImages = [
        doc.image,
        ...(Array.isArray(doc.subImages) ? doc.subImages : []),
        ...(Array.isArray(doc.images) ? doc.images : []),
      ];
      const normalizedImages = rawImages
        .map(normalizeImageUrl)
        .filter((u): u is string => Boolean(u));

      const productInventories = inventoryByProductId.get(doc._id.toString()) || [];
      const { totalStock, variants: enrichedVariants } =
        this.enrichVariantsWithInventory(doc.variants || [], productInventories);

      return {
        ...doc,
        image: normalizedImages[0] || doc.image,
        images: normalizedImages.length ? normalizedImages : doc.images,
        variants: enrichedVariants,
        stock: totalStock,
      };
    });

    return {
      success: true,
      data: formatted,
    };
  }

  public formatProductDoc(
    product: any,
    inventoryRecords: any[] = [],
    userContext?: any,
  ) {
    if (!product) return null;
    const doc = product.toObject ? product.toObject() : { ...product };

    const variantImages: string[] = [];
    const formattedVariants = (doc.variants || []).map((v: any) => {
      const vImages = Array.isArray(v.images)
        ? v.images.map(normalizeImageUrl).filter((u): u is string => Boolean(u))
        : [];
      const vImage = v.image ? normalizeImageUrl(v.image) : null;
      if (vImage) variantImages.push(vImage);
      if (vImages.length) variantImages.push(...vImages);
      return {
        ...v,
        image: vImage || v.image,
        images: vImages.length ? vImages : v.images,
      };
    });

    // Enrich variants with inventory data
    const { totalStock, variants: enrichedVariants } =
      this.enrichVariantsWithInventory(formattedVariants, inventoryRecords);

    const rawImages = [
      doc.image,
      ...(Array.isArray(doc.subImages) ? doc.subImages : []),
      ...(Array.isArray(doc.images) ? doc.images : []),
      ...variantImages,
    ];
    const normalizedImages = rawImages
      .map(normalizeImageUrl)
      .filter((u): u is string => Boolean(u));

    const categoryObj = doc.categoryId;
    const brandObj = doc.brandId;
    const entityObj = doc.sellingEntityId;
    const firstVariant = enrichedVariants[0] || formattedVariants[0] || doc.variants?.[0];

    // Sanitize SellingEntity: Remove private financial & legal data (commission, documents, businessDetails, rejectionReason)
    let sanitizedSellingEntity: any = entityObj;
    if (entityObj && typeof entityObj === 'object' && entityObj._id) {
      sanitizedSellingEntity = {
        _id: entityObj._id,
        tradeName: entityObj.tradeName,
        legalName: entityObj.legalName,
      };
    }

    // Sanitize Brand: Remove internal metadata (folderId, isDeleted, deletedAt, sellingEntityId)
    let sanitizedBrand: any = brandObj;
    if (brandObj && typeof brandObj === 'object' && brandObj._id) {
      sanitizedBrand = {
        _id: brandObj._id,
        name: brandObj.name,
        slug: brandObj.slug,
        image: brandObj.image,
      };
    }

    // Determine if viewer is privileged (Platform Admin or Product Owner)
    let isPrivilegedViewer = false;
    if (userContext && typeof userContext === 'object') {
      const roleUpper = (userContext.role || '').toString().toUpperCase().trim();
      const isPlatformAdmin =
        roleUpper === 'SUPER_ADMIN' ||
        roleUpper === 'SUPERADMIN' ||
        roleUpper === 'ADMIN';

      const productEntityId = entityObj?._id
        ? entityObj._id.toString()
        : doc.sellingEntityId?.toString();
      const userEntityId = userContext.sellingEntityId?.toString();
      const isOwner = Boolean(
        userEntityId && productEntityId && userEntityId === productEntityId,
      );

      isPrivilegedViewer = isPlatformAdmin || isOwner;
    }

    const formattedDoc: any = {
      ...doc,
      sellingEntityId: sanitizedSellingEntity,
      brandId: sanitizedBrand,
      image: normalizedImages[0] || doc.image,
      images: normalizedImages.length ? normalizedImages : doc.images || [],
      variants: enrichedVariants,
      description: doc.desc || doc.description || '',
      sellingEntityName:
        entityObj?.tradeName || entityObj?.legalName || doc.sellingEntityName || 'غير محدد',
      tradeName: entityObj?.tradeName || entityObj?.legalName || doc.tradeName || 'غير محدد',
      brandName: brandObj?.name || doc.brandName || 'غير محدد',
      categoryName: categoryObj?.name || doc.categoryName || 'غير محدد',
      price: firstVariant?.price || doc.price || 0,
      stock: totalStock,
    };

    if (!isPrivilegedViewer) {
      delete formattedDoc.rejectionReason;
    }

    return formattedDoc;
  }

  async findById(id: string, userContext?: any) {
    if (!Types.ObjectId.isValid(id)) {
      throw new BadRequestException('معرف المنتج غير صالح');
    }
    const product = await this.productRepo.model
      .findById(id)
      .populate('categoryId')
      .populate('brandId')
      .populate('sellingEntityId')
      .exec();

    if (!product) {
      throw new NotFoundException('المنتج المطلوب غير موجود');
    }

    let isAuthorized = false;
    if (userContext && typeof userContext === 'object') {
      const roleUpper = (userContext.role || '').toString().toUpperCase().trim();
      const isPlatformAdmin =
        roleUpper === 'SUPER_ADMIN' ||
        roleUpper === 'SUPERADMIN' ||
        roleUpper === 'ADMIN';

      const productEntityId = product.sellingEntityId?._id
        ? product.sellingEntityId._id.toString()
        : product.sellingEntityId?.toString();
      const userEntityId = userContext.sellingEntityId?.toString();
      const isOwner = Boolean(
        userEntityId && productEntityId && userEntityId === productEntityId,
      );

      isAuthorized = isPlatformAdmin || isOwner;
    }

    if (!isAuthorized) {
      if (product.approvalStatus !== ProductApprovalStatusEnum.APPROVED) {
        throw new NotFoundException('المنتج المطلوب غير موجود');
      }

      if (this.merchantEligibilityService) {
        if (!product.sellingEntityId) {
          throw new NotFoundException('المنتج المطلوب غير موجود');
        }

        const entityStatus = (product.sellingEntityId as any)?.status;
        if (entityStatus) {
          if (!this.merchantEligibilityService.isEligible(entityStatus)) {
            throw new NotFoundException('المنتج المطلوب غير موجود');
          }
        } else {
          const entityId =
            (product.sellingEntityId as any)?._id || product.sellingEntityId;
          const { isEligible } =
            await this.merchantEligibilityService.validateEntity(entityId);
          if (!isEligible) {
            throw new NotFoundException('المنتج المطلوب غير موجود');
          }
        }
      }
    }

    // Fetch inventory records for this product
    const inventoryRecords = await this.inventoryRepo.findByProductIds([product._id]);

    return {
      success: true,
      data: this.formatProductDoc(product, inventoryRecords, userContext),
    };
  }

  /**
   * Groups inventory records by productId string for O(1) lookup.
   */
  private groupInventoryByProductId(inventories: any[]): Map<string, any[]> {
    const map = new Map<string, any[]>();
    for (const inv of inventories) {
      const key = inv.productId?.toString();
      if (!key) continue;
      const arr = map.get(key);
      if (arr) {
        arr.push(inv);
      } else {
        map.set(key, [inv]);
      }
    }
    return map;
  }

  /**
   * Enriches product variants with their inventory data (availableStock, reservedStock)
   * and computes totalStock as the sum of availableStock for active variants only.
   *
   * Variants without matching inventory records default to 0/0.
   * Inactive variants (isActive === false) are excluded from the total stock sum.
   */
  private enrichVariantsWithInventory(
    variants: any[],
    inventoryRecords: any[],
  ): { totalStock: number; variants: any[] } {
    // Build a lookup map: SKU → inventory record
    const inventoryBySku = new Map<string, any>();
    for (const inv of inventoryRecords) {
      if (inv.sku) {
        inventoryBySku.set(inv.sku, inv);
      }
    }

    let totalStock = 0;
    const enrichedVariants = variants.map((v: any) => {
      const inv = inventoryBySku.get(v.sku);
      const availableStock = inv?.availableStock ?? 0;
      const reservedStock = inv?.reservedStock ?? 0;
      const isActive = v.isActive !== false;

      if (isActive) {
        totalStock += availableStock;
      }

      return {
        ...v,
        availableStock,
        reservedStock,
      };
    });

    return { totalStock, variants: enrichedVariants };
  }

  async assertProductOwnership(product: any, userContext: any): Promise<void> {
    if (!userContext) {
      throw new ForbiddenException('Authentication required to modify products');
    }

    let roleUpper = '';
    let userSellingEntityId: string | null = null;
    let userId: string | null = null;
    let userPermissions: string[] = [];

    if (typeof userContext === 'object') {
      roleUpper = (userContext.role || '').toUpperCase().trim();
      userSellingEntityId = userContext.sellingEntityId
        ? userContext.sellingEntityId.toString()
        : null;
      userId = (
        userContext.id ||
        userContext.sub ||
        userContext._id
      )?.toString() || null;
      userPermissions = Array.isArray(userContext.permissions)
        ? userContext.permissions
        : [];
    } else {
      userId = String(userContext);
    }

    const isSuperAdmin =
      roleUpper === 'SUPER_ADMIN' ||
      roleUpper === 'SUPERADMIN';
    const isAdmin =
      roleUpper === 'ADMIN' &&
      (userPermissions.includes(Permission.PRODUCT_UPDATE) ||
        userPermissions.includes(Permission.PRODUCT_DELETE) ||
        userPermissions.includes(Permission.PRODUCT_APPROVE) ||
        userPermissions.includes('products.update') ||
        userPermissions.includes('products.delete') ||
        userPermissions.includes('products.approve'));

    if (isSuperAdmin || isAdmin) {
      return; // Platform admin bypasses multi-tenant scoping
    }

    const productEntityId = product.sellingEntityId?.toString();

    // 1. Direct match on sellingEntityId
    if (
      userSellingEntityId &&
      productEntityId &&
      userSellingEntityId === productEntityId
    ) {
      return;
    }

    // 2. Fallback check: check if userId owns the product's selling entity
    if (userId && productEntityId) {
      const sellingEntity = await this.sellingEntityRepo.getOne({
        _id: new Types.ObjectId(productEntityId),
      });
      if (
        sellingEntity &&
        sellingEntity.primaryOwnerId &&
        sellingEntity.primaryOwnerId.toString() === userId
      ) {
        return;
      }
    }

    throw new ForbiddenException(
      'Access denied: You cannot modify or delete a product belonging to another commercial entity',
    );
  }

  async updateProduct(
    id: string,
    updateProductDto: UpdateProductDto,
    userContext: any,
  ) {
    if (!Types.ObjectId.isValid(id)) {
      throw new BadRequestException('Invalid product ID format');
    }
    const product = await this.productRepo.getOne({
      _id: new Types.ObjectId(id),
    });
    if (!product) {
      throw new NotFoundException('Product not found');
    }

    await this.assertProductOwnership(product, userContext);

    const updateData: any = {};
    if (updateProductDto.title) {
      updateData.title = updateProductDto.title.trim();
      updateData.slug =
        updateProductDto.title
          .toLowerCase()
          .trim()
          .replace(/[^a-z0-9\u0600-\u06FF]+/g, '-')
          .replace(/(^-|-$)+/g, '') || `product-${Date.now()}`;
    }

    const descValue =
      updateProductDto.desc !== undefined
        ? updateProductDto.desc
        : updateProductDto.description;
    if (descValue !== undefined) {
      updateData.desc = descValue;
    }

    if (updateProductDto.categoryId) {
      if (!Types.ObjectId.isValid(updateProductDto.categoryId)) {
        throw new BadRequestException('Invalid category ID format');
      }
      if (this.categoryRepo) {
        const category = await this.categoryRepo.getOne({
          _id: new Types.ObjectId(updateProductDto.categoryId),
        });
        if (!category) {
          throw new BadRequestException('Category does not exist');
        }
      }
      updateData.categoryId = new Types.ObjectId(updateProductDto.categoryId);
    }

    if (updateProductDto.brandId) {
      if (!Types.ObjectId.isValid(updateProductDto.brandId)) {
        throw new BadRequestException('Invalid brand ID format');
      }
      const brand = await this.brandRepo.getOne({
        _id: new Types.ObjectId(updateProductDto.brandId),
        isDeleted: { $ne: true },
      });
      if (!brand) {
        throw new NotFoundException('Specified brand not found');
      }
      if (
        brand.sellingEntityId &&
        brand.sellingEntityId.toString() !== product.sellingEntityId.toString()
      ) {
        throw new ForbiddenException(
          'Specified brand does not belong to your selling entity',
        );
      }
      updateData.brandId = new Types.ObjectId(updateProductDto.brandId);
    }

    if (updateProductDto.image !== undefined) {
      updateData.image = updateProductDto.image;
    }
    if (updateProductDto.subImages !== undefined) {
      updateData.subImages = updateProductDto.subImages;
    } else if ((updateProductDto as any).images !== undefined) {
      updateData.subImages = (updateProductDto as any).images;
    }

    // Resolve effective product type and handle productType update
    const effectiveProductType: ProductTypeEnum =
      updateProductDto.productType !== undefined
        ? updateProductDto.productType
        : (product.productType || ProductTypeEnum.SIMPLE);

    if (updateProductDto.productType !== undefined) {
      updateData.productType = updateProductDto.productType;
    }

    const hasVariantsInDto = updateProductDto.variants !== undefined;
    let reconciledVariants: any[] = [];
    let omittedVariants: any[] = [];

    if (hasVariantsInDto) {
      const submittedVariants = updateProductDto.variants!;

      // 1. Validate SKU format and uniqueness across submitted variants
      const updateVariantSkus = submittedVariants.map((v) =>
        (v.sku || '').trim(),
      );
      for (const sku of updateVariantSkus) {
        if (!sku) {
          throw new BadRequestException('Variant SKU cannot be empty');
        }
      }
      const uniqueSkus = new Set(updateVariantSkus);
      if (uniqueSkus.size !== updateVariantSkus.length) {
        throw new ConflictException(
          'Duplicate SKU detected across variants in update request',
        );
      }

      // 2. Validate explicit _id values (format and duplicate check within request)
      const submittedIds = submittedVariants
        .map((v) => (v as any)._id)
        .filter((id) => id !== undefined && id !== null);
      const seenSubmittedIds = new Set<string>();
      for (const rawId of submittedIds) {
        const idStr = String(rawId).trim();
        if (!idStr || !Types.ObjectId.isValid(idStr)) {
          throw new BadRequestException(`Invalid variant ID format: ${rawId}`);
        }
        if (seenSubmittedIds.has(idStr)) {
          throw new BadRequestException(
            `Duplicate variant ID detected in update request: ${idStr}`,
          );
        }
        seenSubmittedIds.add(idStr);
      }

      // 3. Reconcile variants deterministically
      const existingVariants: any[] = product.variants || [];
      const claimedExistingIds = new Set<string>();
      reconciledVariants = new Array(submittedVariants.length);

      // Pass 1: Explicit _id resolution
      for (let i = 0; i < submittedVariants.length; i++) {
        const vDto = submittedVariants[i];
        const rawId = (vDto as any)._id;

        if (rawId !== undefined && rawId !== null) {
          const idStr = String(rawId).trim();
          const matchedExisting = existingVariants.find(
            (ev) => ev._id && ev._id.toString() === idStr,
          );

          if (!matchedExisting) {
            throw new BadRequestException(
              `Variant with ID "${idStr}" not found on this product`,
            );
          }

          const trimmedSku = vDto.sku.trim();
          const existingSku = (matchedExisting.sku || '').trim();

          // PT-04: Existing variant SKU immutability
          if (trimmedSku !== existingSku) {
            throw new ConflictException(
              `Cannot change SKU for existing variant "${idStr}" from "${existingSku}" to "${trimmedSku}". Variant SKUs are immutable once created.`,
            );
          }

          // Reject if the SKU belongs to a different existing variant on this product,
          // even if that other variant is omitted from the submitted variants array.
          const conflictingExisting = existingVariants.find(
            (ev) =>
              ev._id &&
              ev._id.toString() !== idStr &&
              (ev.sku || '').trim() === trimmedSku,
          );
          if (conflictingExisting) {
            throw new ConflictException(
              `Cannot assign SKU "${trimmedSku}" to variant "${idStr}": SKU is already owned by another variant on this product`,
            );
          }

          claimedExistingIds.add(idStr);

          const mergedAttributes =
            vDto.attributes !== undefined
              ? vDto.attributes
              : (matchedExisting.attributes || {});

          const mergedIsActive =
            vDto.isActive !== undefined
              ? vDto.isActive
              : (matchedExisting.isActive !== undefined
                  ? matchedExisting.isActive
                  : true);

          const targetId = matchedExisting._id
            ? (Types.ObjectId.isValid(matchedExisting._id.toString())
                ? (matchedExisting._id instanceof Types.ObjectId
                    ? matchedExisting._id
                    : new Types.ObjectId(matchedExisting._id.toString()))
                : matchedExisting._id)
            : new Types.ObjectId(idStr);

          reconciledVariants[i] = {
            _id: targetId,
            sku: trimmedSku,
            price: vDto.price,
            attributes: mergedAttributes,
            isActive: mergedIsActive,
          };
        }
      }

      // Pass 2: Fallback resolution for variants where _id is omitted (match by SKU)
      for (let i = 0; i < submittedVariants.length; i++) {
        const vDto = submittedVariants[i];
        const rawId = (vDto as any)._id;

        if (rawId === undefined || rawId === null) {
          const trimmedSku = vDto.sku.trim();
          const matches = existingVariants.filter(
            (ev) => (ev.sku || '').trim() === trimmedSku,
          );

          if (matches.length > 1) {
            throw new ConflictException(
              `Ambiguous variant reconciliation: multiple existing variants share SKU "${trimmedSku}"`,
            );
          }

          const matchedBySku = matches[0];

          if (matchedBySku) {
            const matchedIdStr = matchedBySku._id
              ? matchedBySku._id.toString()
              : '';

            if (matchedIdStr && claimedExistingIds.has(matchedIdStr)) {
              throw new ConflictException(
                `Ambiguous variant reconciliation: SKU "${trimmedSku}" matches an existing variant that is already claimed by ID`,
              );
            }

            if (matchedIdStr) {
              claimedExistingIds.add(matchedIdStr);
            }

            const mergedAttributes =
              vDto.attributes !== undefined
                ? vDto.attributes
                : (matchedBySku.attributes || {});

            const mergedIsActive =
              vDto.isActive !== undefined
                ? vDto.isActive
                : (matchedBySku.isActive !== undefined
                    ? matchedBySku.isActive
                    : true);

            const targetId = matchedBySku._id
              ? (Types.ObjectId.isValid(matchedBySku._id.toString())
                  ? (matchedBySku._id instanceof Types.ObjectId
                      ? matchedBySku._id
                      : new Types.ObjectId(matchedBySku._id.toString()))
                  : matchedBySku._id)
              : new Types.ObjectId();

            reconciledVariants[i] = {
              _id: targetId,
              sku: trimmedSku,
              price: vDto.price,
              attributes: mergedAttributes,
              isActive: mergedIsActive,
            };
          } else {
            // New variant: assign fresh ObjectId
            reconciledVariants[i] = {
              _id: new Types.ObjectId(),
              sku: trimmedSku,
              price: vDto.price,
              attributes:
                vDto.attributes !== undefined ? vDto.attributes : {},
              isActive: vDto.isActive !== undefined ? vDto.isActive : true,
            };
          }
        }
      }

      // 4. Reject duplicate variant attribute combinations after normalization
      this.assertNoDuplicateAttributes(reconciledVariants);

      // Track A Group 3D: Identify omitted variants for transactional soft-retirement & reservation fencing
      omittedVariants = existingVariants.filter((ev) => {
        const evIdStr = ev._id ? ev._id.toString() : '';
        const evSku = (ev.sku || '').trim();
        const isClaimed =
          (evIdStr && claimedExistingIds.has(evIdStr)) ||
          reconciledVariants.some((rv) => (rv.sku || '').trim() === evSku);
        return !isClaimed;
      });
    }

    // Validate effective ProductType and variant count consistency (SIMPLE <= 1, VARIABLE >= 1)
    const effectiveVariantCount = hasVariantsInDto
      ? reconciledVariants.length
      : (product.variants || []).length;

    this.assertProductTypeVariantConsistency(
      effectiveProductType,
      effectiveVariantCount,
      'update',
    );

    if (hasVariantsInDto) {
      for (const variant of reconciledVariants) {
        const sku = variant.sku;
        const existingInventory = await this.inventoryRepo.getOne({ sku });
        if (
          existingInventory &&
          existingInventory.productId.toString() !== product._id.toString()
        ) {
          throw new ConflictException(
            `SKU "${sku}" is already in use by another product`,
          );
        }
      }

      updateData.variants = reconciledVariants;
    } else if (updateProductDto.price !== undefined) {
      // TC-P164: If top-level price is supplied without variants on a product with a single variant,
      // update that variant's price accordingly.
      const currentVariants = product.variants || [];
      if (currentVariants.length === 1) {
        const v = currentVariants[0];
        const vObj = typeof (v as any).toObject === 'function' ? (v as any).toObject() : { ...v };
        vObj.price = updateProductDto.price;
        updateData.variants = [vObj];
      }
    }

    // Resets approval status to pending if updated by seller
    let isPlatformAdmin = false;
    if (typeof userContext === 'object') {
      const roleUpper = (userContext.role || '').toUpperCase().trim();
      isPlatformAdmin =
        roleUpper === 'SUPER_ADMIN' ||
        roleUpper === 'SUPERADMIN' ||
        roleUpper === 'ADMIN';
    }
    if (!isPlatformAdmin) {
      updateData.approvalStatus = ProductApprovalStatusEnum.PENDING_APPROVAL;
      updateData.rejectionReason = null;
    }

    const conn = this.getConnection();
    const hasTopology = conn && getTopologyDescription(conn);
    const shouldRunTxn =
      conn && (hasTopology || process.env.NODE_ENV === 'production');

    const executeUpdate = async (session?: ClientSession) => {
      // 1. Process omitted variants retirement fence
      if (omittedVariants.length > 0) {
        for (const ov of omittedVariants) {
          const trimmedSku = (ov.sku || '').trim();
          const inv = session
            ? await this.inventoryRepo.getOne({ sku: trimmedSku }, null, { session })
            : await this.inventoryRepo.getOne({ sku: trimmedSku });
          if (!inv) {
            throw new NotFoundException(
              `Inventory record for variant SKU "${ov.sku}" not found. Cannot safely verify stock reservations or reconcile variant removal.`,
            );
          }

          // Concurrency fence: conditional update ensures reservedStock === 0
          const fenceFilter = {
            _id: inv._id,
            reservedStock: 0,
          };
          const fenceUpdate = {
            $set: {
              variantId: null,
              availableStock: 0,
            },
            $inc: { __v: 1 },
          };
          if (this.inventoryRepo.model?.updateOne) {
            const fenceResult = session
              ? await this.inventoryRepo.model.updateOne(fenceFilter, fenceUpdate, { session })
              : await this.inventoryRepo.model.updateOne(fenceFilter, fenceUpdate);

            if (fenceResult.matchedCount === 0) {
              throw new ConflictException(
                `Cannot delete variant with SKU "${ov.sku}" because it has active order reservations (reservedStock > 0). Wait for pending orders to be fulfilled or cancelled.`,
              );
            }
          } else if (typeof this.inventoryRepo.updateOne === 'function') {
            await (this.inventoryRepo as any).updateOne(fenceFilter, fenceUpdate, session ? { session } : undefined);
          }
        }
      }

      // 2. Process kept/new variants
      if (hasVariantsInDto) {
        for (let i = 0; i < reconciledVariants.length; i++) {
          const variant = reconciledVariants[i];
          const vDto = updateProductDto.variants![i];
          const trimmedSku = variant.sku;
          const existingInv = session
            ? await this.inventoryRepo.getOne({ sku: trimmedSku }, null, { session })
            : await this.inventoryRepo.getOne({ sku: trimmedSku });
          if (!existingInv) {
            const newInvPayload = {
              productId: product._id,
              sku: trimmedSku,
              variantId: variant._id.toString(),
              availableStock: (vDto as any).initialStock ?? 10,
              reservedStock: 0,
            };
            if (session) {
              await this.inventoryRepo.create(newInvPayload, { session });
            } else {
              await this.inventoryRepo.create(newInvPayload);
            }
          } else {
            // PT-06 & PT-10 / Remediation F: Verify ownership and protect non-null variantId associations
            if (existingInv.productId.toString() !== product._id.toString()) {
              throw new ConflictException(
                `Inventory record for SKU "${trimmedSku}" belongs to a different product (${existingInv.productId}). Cross-product SKU reuse is prohibited.`,
              );
            }

            if (existingInv.variantId === variant._id.toString()) {
              // Correct non-null variantId is preserved without writes
            } else if (
              existingInv.variantId === null ||
              existingInv.variantId === undefined ||
              existingInv.variantId === ''
            ) {
              // Safe alignment for legacy null/missing/empty variantId with exact parent+SKU match
              const alignFilter = {
                _id: existingInv._id,
                productId: product._id,
                $or: [
                  { variantId: null },
                  { variantId: { $exists: false } },
                  { variantId: '' },
                ],
              };
              const alignUpdate = { $set: { variantId: variant._id.toString() } };
              if (this.inventoryRepo.model?.updateOne) {
                if (session) {
                  await this.inventoryRepo.model.updateOne(alignFilter, alignUpdate, { session });
                } else {
                  await this.inventoryRepo.model.updateOne(alignFilter, alignUpdate);
                }
              } else if (typeof this.inventoryRepo.updateOne === 'function') {
                await (this.inventoryRepo as any).updateOne(alignFilter, alignUpdate, session ? { session } : undefined);
              }
            } else {
              // Reject silent overwrite of non-null mismatched variantId
              throw new ConflictException(
                `Inventory record for SKU "${trimmedSku}" is already associated with another variant ID (${existingInv.variantId}). Cannot overwrite existing variant association with ${variant._id}.`,
              );
            }
          }
        }
      }

      const updated = session
        ? await this.productRepo.updateOne(
            { _id: new Types.ObjectId(id) },
            { $set: updateData },
            { session },
          )
        : await this.productRepo.updateOne(
            { _id: new Types.ObjectId(id) },
            { $set: updateData },
          );

      return updated;
    };

    let updatedProduct: any;
    try {
      updatedProduct = shouldRunTxn
        ? await runSafeTransaction(conn!, executeUpdate, this.logger)
        : await executeUpdate(undefined);
    } catch (err: any) {
      if (err?.code === 11000 || err?.message?.includes('E11000')) {
        throw new ConflictException(
          'A product or inventory record with this SKU already exists',
        );
      }
      throw err;
    }

    return {
      message: 'Product updated successfully and submitted for approval',
      data: updatedProduct,
    };
  }

  async deleteProduct(id: string, userContext: any) {
    if (!Types.ObjectId.isValid(id)) {
      throw new BadRequestException('Invalid product ID format');
    }
    const product = await this.productRepo.getOne({
      _id: new Types.ObjectId(id),
    });
    if (!product) {
      throw new NotFoundException('Product not found');
    }

    await this.assertProductOwnership(product, userContext);

    const productObjectId = new Types.ObjectId(id);
    const skus: string[] = (product.variants || [])
      .map((v: any) => (v.sku || '').trim())
      .filter((s: string) => Boolean(s));

    const conn = this.getConnection();
    const hasTopology = conn && getTopologyDescription(conn);
    const shouldRunTxn =
      conn && (hasTopology || process.env.NODE_ENV === 'production');

    const entityOrdersCol =
      conn && typeof conn.collection === 'function'
        ? conn.collection('entityorders')
        : null;
    const returnRequestsCol =
      conn && typeof conn.collection === 'function'
        ? conn.collection('returnrequests')
        : null;

    const executeDelete = async (session?: ClientSession) => {
      // 1. Check for active unfulfilled orders referencing any variant of this product
      if (entityOrdersCol && skus.length > 0) {
        const activeOrder = await entityOrdersCol.findOne(
          {
            'items.sku': { $in: skus },
            status: {
              $in: [
                EntityOrderStatusEnum.PENDING_COD_VERIFICATION,
                EntityOrderStatusEnum.PENDING,
                EntityOrderStatusEnum.CONFIRMED,
                EntityOrderStatusEnum.PROCESSING,
                EntityOrderStatusEnum.SHIPPED,
              ],
            },
          },
          session ? { session } : undefined,
        );

        if (activeOrder) {
          throw new ConflictException(
            'Cannot delete product because it has active, unfulfilled orders',
          );
        }
      }

      // 2. Check for in-progress return requests
      if (returnRequestsCol && (skus.length > 0 || product._id)) {
        const inProgressReturn = await returnRequestsCol.findOne(
          {
            $or: [
              ...(skus.length > 0 ? [{ 'items.sku': { $in: skus } }] : []),
              { 'items.productId': productObjectId },
            ],
            status: {
              $in: [
                ReturnStatusEnum.REQUESTED,
                ReturnStatusEnum.APPROVED,
                ReturnStatusEnum.APPROVED_PENDING_SHIPMENT,
                ReturnStatusEnum.ITEM_RECEIVED,
                ReturnStatusEnum.INSPECTED,
              ],
            },
          },
          session ? { session } : undefined,
        );

        if (inProgressReturn) {
          throw new ConflictException(
            'Cannot delete product because it has in-progress return requests',
          );
        }
      }

      // 3. Fetch current inventory records and check for reservations
      const inventories = session
        ? await this.inventoryRepo.getAll({ productId: productObjectId }, null, { session })
        : await this.inventoryRepo.getAll({ productId: productObjectId });

      const hasActiveReservations = inventories.some(
        (inv: any) => (inv.reservedStock || 0) > 0,
      );
      if (hasActiveReservations) {
        throw new ConflictException(
          'Cannot delete product with active order reservations',
        );
      }

      // 4. Check if any historical orders or returns exist that depend on these inventory records
      let hasHistoricalRecords = false;
      if (entityOrdersCol && skus.length > 0) {
        const historicalOrder = await entityOrdersCol.findOne(
          { 'items.sku': { $in: skus } },
          session ? { session } : undefined,
        );
        if (historicalOrder) hasHistoricalRecords = true;
      }
      if (!hasHistoricalRecords && returnRequestsCol && (skus.length > 0 || product._id)) {
        const historicalReturn = await returnRequestsCol.findOne(
          {
            $or: [
              ...(skus.length > 0 ? [{ 'items.sku': { $in: skus } }] : []),
              { 'items.productId': productObjectId },
            ],
          },
          session ? { session } : undefined,
        );
        if (historicalReturn) hasHistoricalRecords = true;
      }

      // 5. Concurrency fence & inventory cleanup:
      // Protect against concurrent checkout reservation races by conditionally updating on reservedStock: 0
      for (const inv of inventories) {
        const fenceFilter = {
          _id: inv._id,
          reservedStock: 0,
        };

        if (hasHistoricalRecords) {
          // Do NOT permanently hard-delete inventory records when historical orders or returns depend on them.
          // Soft-retire the inventory by decoupling from variant and zeroing available stock.
          const retireUpdate = {
            $set: {
              variantId: null,
              availableStock: 0,
            },
            $inc: { __v: 1 },
          };
          if (this.inventoryRepo.model?.updateOne) {
            const fenceResult = session
              ? await this.inventoryRepo.model.updateOne(fenceFilter, retireUpdate, { session })
              : await this.inventoryRepo.model.updateOne(fenceFilter, retireUpdate);

            if (fenceResult.matchedCount === 0) {
              throw new ConflictException(
                `Cannot delete product: variant SKU "${inv.sku}" was concurrently reserved by checkout`,
              );
            }
          } else if (typeof this.inventoryRepo.updateOne === 'function') {
            await (this.inventoryRepo as any).updateOne(fenceFilter, retireUpdate, session ? { session } : undefined);
          }
        } else {
          // No historical orders or returns ever existed (e.g. fresh draft): safe to delete inventory record
          if (this.inventoryRepo.model?.deleteOne) {
            const fenceResult = session
              ? await this.inventoryRepo.model.deleteOne(fenceFilter, { session })
              : await this.inventoryRepo.model.deleteOne(fenceFilter);

            if (fenceResult.deletedCount === 0) {
              throw new ConflictException(
                `Cannot delete product: variant SKU "${inv.sku}" was concurrently reserved by checkout`,
              );
            }
          } else if (typeof this.inventoryRepo.deleteOne === 'function') {
            await (this.inventoryRepo as any).deleteOne(fenceFilter, session ? { session } : undefined);
          }
        }
      }

      if (typeof (this.inventoryRepo as any).deleteMany === 'function' && !hasHistoricalRecords) {
        if (session) {
          await (this.inventoryRepo as any).deleteMany({ productId: productObjectId }, { session });
        } else {
          await (this.inventoryRepo as any).deleteMany({ productId: productObjectId });
        }
      }

      // 6. Delete product document
      if (session) {
        await this.productRepo.deleteOne({ _id: productObjectId }, { session });
      } else {
        await this.productRepo.deleteOne({ _id: productObjectId });
      }

      return {
        success: true,
        message: 'Product deleted successfully',
      };
    };

    if (shouldRunTxn) {
      return await runSafeTransaction(conn!, executeDelete, this.logger);
    } else {
      return await executeDelete(undefined);
    }
  }

  async updateInventoryStock(
    userContext: any,
    updateInventoryDto: UpdateInventoryDto,
  ) {
    const { sku, quantity, operation } = updateInventoryDto;

    const inventory = await this.inventoryRepo.getOne({ sku: sku.trim() });
    if (!inventory) {
      throw new NotFoundException(`Inventory for SKU "${sku}" not found`);
    }

    const product = await this.productRepo.getOne({ _id: inventory.productId });
    if (!product) {
      throw new NotFoundException('Associated product not found');
    }

    await this.assertProductOwnership(product, userContext);

    // Group 3C: Assert SKU exists as a variant on the owning product
    const variant = (product.variants || []).find(
      (v: any) => (v.sku || '').trim() === sku.trim(),
    );
    if (!variant) {
      throw new BadRequestException(
        `Cannot update stock for SKU "${sku}": variant does not exist on this product`,
      );
    }

    if (variant.isActive === false) {
      throw new BadRequestException(
        `Cannot update stock for SKU "${sku}": variant is inactive`,
      );
    }

    if (quantity < 0) {
      throw new BadRequestException('Stock quantity cannot be negative');
    }

    if (operation === 'ADD') {
      if (inventory.availableStock + quantity > Number.MAX_SAFE_INTEGER) {
        throw new BadRequestException(
          'Adding specified quantity would exceed maximum safe inventory stock',
        );
      }
      await this.inventoryRepo.addStockAtomic(inventory._id, quantity);
    } else if (operation === 'SET') {
      const currentVersion = (inventory as any).__v ?? 0;
      const result: any = await this.inventoryRepo.setStockAtomic(
        inventory._id,
        currentVersion,
        quantity,
      );
      if (result === false || (typeof result === 'object' && result?.modifiedCount === 0)) {
        throw new ConflictException(
          'Inventory stock was modified concurrently. Please refresh and try again.',
        );
      }
    } else {
      throw new BadRequestException(
        'Invalid inventory operation. Must be ADD or SET',
      );
    }

    const updatedInventory = await this.inventoryRepo.getOne({
      _id: inventory._id,
    });

    if (this.eventEmitter) {
      this.eventEmitter.emit('inventory.stock_updated', {
        sku,
        availableStock: updatedInventory?.availableStock,
      });
    }

    return {
      message: 'Inventory stock updated successfully',
      data: updatedInventory,
    };
  }

  async reserveStock(
    items: Array<{ productId?: string; variantSku?: string; sku?: string; quantity: number }>,
  ) {
    if (!items || !Array.isArray(items) || items.length === 0) {
      throw new BadRequestException('Reservation items array must be provided');
    }

    const reservedItems: Array<{ sku: string; quantity: number }> = [];

    for (const item of items) {
      const sku = (item.variantSku || item.sku || '').trim();
      const quantity = Number(item.quantity);

      if (!sku || isNaN(quantity) || quantity <= 0) {
        throw new BadRequestException(`Invalid SKU or quantity for item`);
      }

      // Remediation C.1: Resolve Inventory record using authoritative lookup
      const inv = await this.inventoryRepo.getOne({ sku });
      if (!inv) {
        throw new NotFoundException(`Inventory record for SKU "${sku}" not found`);
      }

      // Remediation C.2 & C.3: Resolve parent Product using productId
      const product = await this.productRepo.getOne({ _id: inv.productId });
      if (!product) {
        throw new NotFoundException(
          `Parent product for SKU "${sku}" (ID: ${inv.productId}) not found`,
        );
      }

      // Remediation C.4: Verify parent Product is approved and active
      if (
        product.approvalStatus !== ProductApprovalStatusEnum.APPROVED ||
        (product as any).isActive === false
      ) {
        throw new BadRequestException(
          `Product "${product.title}" is not approved or inactive for reservation`,
        );
      }

      // Remediation C.5: Resolve exactly one variant matching the Inventory's association
      const matchingVariants = (product.variants || []).filter(
        (v: any) => v.sku === sku,
      );
      if (matchingVariants.length === 0) {
        throw new NotFoundException(
          `Variant for SKU "${sku}" does not exist on product "${product.title}"`,
        );
      }
      if (matchingVariants.length > 1) {
        throw new ConflictException(
          `Ambiguous variant reference: multiple variants have SKU "${sku}" on product "${product.title}"`,
        );
      }

      const variant = matchingVariants[0];

      // Remediation C.6: Verify variantId alignment if inventory has variantId populated
      if (inv.variantId && inv.variantId.toString() !== variant._id.toString()) {
        throw new ConflictException(
          `Inventory variantId mismatch for SKU "${sku}": expected ${variant._id}, found ${inv.variantId}`,
        );
      }

      // Remediation C.7: Verify variant is active (isActive !== false)
      if (variant.isActive === false) {
        throw new BadRequestException(
          `Variant with SKU "${sku}" is deactivated and cannot be reserved`,
        );
      }

      // Remediation C.8: Execute atomic inventory reservation
      const success = await this.inventoryRepo.reserveStockAtomic(sku, quantity);
      if (!success) {
        for (const prev of reservedItems) {
          await this.inventoryRepo.releaseStockAtomic(prev.sku, prev.quantity);
        }
        throw new ConflictException(`Insufficient stock for SKU: ${sku}`);
      }

      reservedItems.push({ sku, quantity });
    }

    return {
      success: true,
      message: `Stock reserved successfully for ${reservedItems.length} item(s)`,
    };
  }

  async reserveStockAtomic(sku: string, quantity: number) {
    return this.reserveStock([{ sku, quantity }]);
  }

  async releaseStock(
    items: Array<{ variantSku?: string; sku?: string; quantity: number }>,
  ) {
    if (!items || !Array.isArray(items) || items.length === 0) {
      throw new BadRequestException('Release items array must be provided');
    }

    for (const item of items) {
      const sku = (item.variantSku || item.sku || '').trim();
      const quantity = Number(item.quantity);

      if (!sku || isNaN(quantity) || quantity <= 0) {
        throw new BadRequestException(`Invalid SKU or quantity for item`);
      }

      await this.inventoryRepo.releaseStockAtomic(sku, quantity);
    }

    return {
      success: true,
      message: `Stock released successfully for ${items.length} item(s)`,
    };
  }

  async releaseStockAtomic(sku: string, quantity: number) {
    return this.releaseStock([{ sku, quantity }]);
  }

  async commitStock(
    items: Array<{ variantSku?: string; sku?: string; quantity: number }>,
  ) {
    if (!items || !Array.isArray(items) || items.length === 0) {
      throw new BadRequestException('Commit items array must be provided');
    }

    for (const item of items) {
      const sku = (item.variantSku || item.sku || '').trim();
      const quantity = Number(item.quantity);

      if (!sku || isNaN(quantity) || quantity <= 0) {
        throw new BadRequestException(`Invalid SKU or quantity for item`);
      }

      await this.inventoryRepo.commitStockAtomic(sku, quantity);
    }

    return {
      success: true,
      message: `Stock committed successfully for ${items.length} item(s)`,
    };
  }

  async commitStockAtomic(sku: string, quantity: number) {
    return this.commitStock([{ sku, quantity }]);
  }

  async restock(sku: string, quantity: number) {
    if (!sku || typeof sku !== 'string' || !sku.trim()) {
      throw new BadRequestException('Valid SKU is required');
    }
    const qty = Number(quantity);
    if (isNaN(qty) || qty <= 0) {
      throw new BadRequestException('Restock quantity must be greater than zero');
    }
    const result: any = await this.inventoryRepo.restockAtomic(sku.trim(), qty);
    if (result === false || (typeof result === 'object' && (result?.matchedCount === 0 || result?.modifiedCount === 0))) {
      throw new NotFoundException(`Inventory for SKU "${sku}" not found`);
    }
    return {
      success: true,
      message: `Stock restocked successfully for SKU "${sku}"`,
    };
  }

  // ---------------------------------------------------------------------------
  // Group 3A: ProductType & Variant Integrity helpers
  // ---------------------------------------------------------------------------

  /**
   * Produces a canonical, collision-safe, order-independent JSON string key
   * for a variant's attributes object so that duplicate attribute combinations
   * can be detected without delimiter framing collisions.
   *
   * Enforces the variant attribute contract:
   *  - null / undefined / empty object ({}) → canonical key: ""
   *  - Non-object or array attributes → throws BadRequestException
   *  - Attribute keys must be non-empty strings after trimming
   *  - Attribute values must be strictly strings (rejects number, boolean, null, undefined, array, object)
   *  - Keys that collide after case-folding and trimming within the same object are rejected
   *  - Keys are sorted deterministically before JSON.stringify()
   */
  public normalizeAttributeKey(attrs: any): string {
    if (attrs === null || attrs === undefined) {
      return '';
    }

    if (typeof attrs !== 'object' || Array.isArray(attrs)) {
      throw new BadRequestException('Variant attributes must be an object');
    }

    const rawEntries = Object.entries(attrs);
    if (rawEntries.length === 0) {
      return '';
    }

    const seenKeysInObject = new Set<string>();
    const normalizedEntries: [string, string][] = [];

    for (const [rawKey, rawValue] of rawEntries) {
      if (typeof rawKey !== 'string') {
        throw new BadRequestException('Attribute key must be a string');
      }

      const trimmedKey = rawKey.trim();
      if (!trimmedKey) {
        throw new BadRequestException(
          'Attribute key cannot be empty or whitespace only',
        );
      }

      const normalizedKey = trimmedKey.toLowerCase();
      if (seenKeysInObject.has(normalizedKey)) {
        throw new BadRequestException(
          `Duplicate attribute key "${normalizedKey}" detected within the same variant attributes object`,
        );
      }
      seenKeysInObject.add(normalizedKey);

      if (typeof rawValue !== 'string') {
        const valueTypeDesc =
          rawValue === null
            ? 'null'
            : Array.isArray(rawValue)
            ? 'array'
            : typeof rawValue === 'object'
            ? 'nested object'
            : typeof rawValue;
        throw new BadRequestException(
          `Attribute value for key "${rawKey}" must be a string (received ${valueTypeDesc})`,
        );
      }

      const normalizedValue = rawValue.trim().toLowerCase();
      normalizedEntries.push([normalizedKey, normalizedValue]);
    }

    normalizedEntries.sort((a, b) =>
      a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0,
    );
    return JSON.stringify(normalizedEntries);
  }

  /**
   * Validates that a list of variants contains no duplicate attribute
   * combinations after normalisation.
   *
   * Throws ConflictException on the first duplicate found, naming the
   * normalised key and the two colliding SKUs.
   */
  public assertNoDuplicateAttributes(
    variants: Array<{ sku?: string; attributes?: Record<string, string> }>,
  ): void {
    const seen = new Map<string, string>(); // normalised key → first SKU
    for (const v of variants) {
      const key = this.normalizeAttributeKey(v.attributes);
      const sku = (v.sku || '').trim();
      if (seen.has(key)) {
        const firstSku = seen.get(key);
        throw new ConflictException(
          `Duplicate variant attribute combination detected` +
          (key ? ` ("${key}")` : ' (empty attributes)') +
          `: SKUs "${firstSku}" and "${sku}" share the same attributes`,
        );
      }
      seen.set(key, sku);
    }
  }

  /**
   * Validates that the effective (productType, variantCount) combination
   * satisfies the business rules:
   *
   *  SIMPLE  → at most 1 variant   (0 or 1)
   *  VARIABLE → at least 1 variant  (1 or more)
   *
   * @param effectiveType     The resolved ProductType (never undefined/null here).
   * @param effectiveCount    The number of variants that will be persisted.
   * @param context           'create' | 'update' – used only in error messages.
   */
  public assertProductTypeVariantConsistency(
    effectiveType: ProductTypeEnum,
    effectiveCount: number,
    context: 'create' | 'update' = 'create',
  ): void {
    if (effectiveType === ProductTypeEnum.SIMPLE && effectiveCount > 1) {
      throw new BadRequestException(
        `A SIMPLE product cannot have more than one variant` +
        ` (got ${effectiveCount} on ${context})`,
      );
    }
    if (effectiveType === ProductTypeEnum.VARIABLE && effectiveCount < 1) {
      throw new BadRequestException(
        `A VARIABLE product must have at least one variant` +
        ` (got ${effectiveCount} on ${context})`,
      );
    }
  }
}
