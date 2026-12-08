import {
  Injectable,
  NotFoundException,
  BadRequestException,
  UnauthorizedException,
  ForbiddenException,
  Optional,
} from '@nestjs/common';
import { Types } from 'mongoose';
import { ProductRepo } from '../../models/product/product.repository';
import { CategoryRepo } from '../../models/category/category.repository';
import { ProductApprovalStatusEnum } from '../../common/enums/product-approval-status.enum';
import { RolesEnum } from '../../common/enums/roles';
import { CatalogFilterInput } from './dto/catalog-filter.input';
import { CategoryType } from './types/category.type';
import { PaginatedProductsType, ProductType } from './types/product.type';
import { SortStrategyFactory } from './strategies/sort-strategy';
import { ProductMapper } from './mappers/product.mapper';
import { MerchantEligibilityService } from '../selling-entity/merchant-eligibility.service';

@Injectable()
export class StorefrontService {
  constructor(
    private readonly productRepo: ProductRepo,
    private readonly categoryRepo: CategoryRepo,
    @Optional() private readonly merchantEligibilityService?: MerchantEligibilityService,
  ) {}

  async getStorefrontCategories(): Promise<CategoryType[]> {
    const categories = await this.categoryRepo.getAll({});
    return categories.map((c: any) => {
      const doc = c.toObject ? c.toObject() : c;
      return {
        id: doc._id.toString(),
        name: doc.name,
        slug: doc.slug,
        description: doc.description,
        image: doc.image,
      };
    });
  }

  async getStorefrontProducts(filter?: CatalogFilterInput): Promise<PaginatedProductsType> {
    const queryFilter: any = {
      approvalStatus: ProductApprovalStatusEnum.APPROVED,
    };

    if (this.merchantEligibilityService) {
      const eligibleEntityIds =
        await this.merchantEligibilityService.getEligibleEntityIds();
      queryFilter.sellingEntityId = { $in: eligibleEntityIds };
    }

    if (filter?.categoryId && Types.ObjectId.isValid(filter.categoryId)) {
      queryFilter.categoryId = new Types.ObjectId(filter.categoryId);
    }

    if (filter?.brandId && Types.ObjectId.isValid(filter.brandId)) {
      queryFilter.brandId = new Types.ObjectId(filter.brandId);
    }

    if (filter?.search && filter.search.trim()) {
      const searchRegex = { $regex: filter.search.trim(), $options: 'i' };
      queryFilter.$or = [
        { name: searchRegex },
        { title: searchRegex },
        { description: searchRegex },
        { desc: searchRegex },
        { slug: searchRegex },
      ];
    }

    const page = Math.max(1, Number(filter?.page) || 1);
    const limit = Math.max(1, Math.min(50, Number(filter?.limit) || 12));
    const skip = (page - 1) * limit;

    const sortOption = SortStrategyFactory.getStrategy(
      filter?.sortBy,
      filter?.sortOrder,
    ).applySort();

    const [total, products] = await Promise.all([
      this.productRepo.model.countDocuments(queryFilter).exec(),
      this.productRepo.model
        .find(queryFilter)
        .sort(sortOption)
        .skip(skip)
        .limit(limit)
        .exec(),
    ]);

    const items = products.map((p) => ProductMapper.toGraphQL(p));
    const totalPages = Math.ceil(total / limit) || 1;

    return {
      items,
      total,
      page,
      totalPages,
    };
  }

  async getProductDetails(id: string): Promise<ProductType> {
    if (!Types.ObjectId.isValid(id)) {
      throw new BadRequestException('معرف المنتج غير صالح');
    }

    const product = await this.productRepo.model
      .findOne({
        _id: new Types.ObjectId(id),
        approvalStatus: ProductApprovalStatusEnum.APPROVED,
      })
      .exec();

    if (!product) {
      throw new NotFoundException('المنتج المطلوب غير موجود أو لم يتم اعتماده بعد');
    }

    if (this.merchantEligibilityService) {
      if (!product.sellingEntityId) {
        throw new NotFoundException('المنتج المطلوب غير موجود أو لم يتم اعتماده بعد');
      }
      const entityId =
        (product.sellingEntityId as any)?._id || product.sellingEntityId;
      const { isEligible } = await this.merchantEligibilityService.validateEntity(
        entityId,
      );
      if (!isEligible) {
        throw new NotFoundException('المنتج المطلوب غير موجود أو لم يتم اعتماده بعد');
      }
    }

    return ProductMapper.toGraphQL(product);
  }

  async getMyEntityProducts(
    currentUser: any,
    filter?: CatalogFilterInput,
  ): Promise<PaginatedProductsType> {
    if (!currentUser) {
      throw new UnauthorizedException('User not authenticated');
    }

    const roleLower = (currentUser.role || '').toLowerCase().trim();
    const isPlatformAdmin =
      roleLower === RolesEnum.ADMIN.toLowerCase() ||
      roleLower === RolesEnum.SUPER_ADMIN.toLowerCase();

    const queryFilter: any = {};

    // Strict multi-tenant isolation:
    // Tenants can ONLY query products of their own trusted sellingEntityId from JWT
    if (!isPlatformAdmin) {
      if (!currentUser.sellingEntityId) {
        throw new ForbiddenException(
          'Selling entity ID is required for vendor product catalog',
        );
      }
      queryFilter.sellingEntityId = new Types.ObjectId(
        currentUser.sellingEntityId.toString(),
      );
    }

    if (filter?.categoryId && Types.ObjectId.isValid(filter.categoryId)) {
      queryFilter.categoryId = new Types.ObjectId(filter.categoryId);
    }

    if (filter?.brandId && Types.ObjectId.isValid(filter.brandId)) {
      queryFilter.brandId = new Types.ObjectId(filter.brandId);
    }

    if (filter?.search && filter.search.trim()) {
      const searchRegex = { $regex: filter.search.trim(), $options: 'i' };
      queryFilter.$or = [
        { name: searchRegex },
        { title: searchRegex },
        { description: searchRegex },
        { desc: searchRegex },
        { slug: searchRegex },
      ];
    }

    const page = Math.max(1, Number(filter?.page) || 1);
    const limit = Math.max(1, Math.min(50, Number(filter?.limit) || 12));
    const skip = (page - 1) * limit;

    const sortOption = SortStrategyFactory.getStrategy(
      filter?.sortBy,
      filter?.sortOrder,
    ).applySort();

    const [total, products] = await Promise.all([
      this.productRepo.model.countDocuments(queryFilter).exec(),
      this.productRepo.model
        .find(queryFilter)
        .sort(sortOption)
        .skip(skip)
        .limit(limit)
        .exec(),
    ]);

    const items = products.map((p) => ProductMapper.toGraphQL(p));
    const totalPages = Math.ceil(total / limit) || 1;

    return {
      items,
      total,
      page,
      totalPages,
    };
  }
}
