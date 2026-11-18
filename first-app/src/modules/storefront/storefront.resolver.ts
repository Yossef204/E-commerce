import {
  Resolver,
  Query,
  Args,
  ID,
  Int,
  ResolveField,
  Parent,
  Context,
} from '@nestjs/graphql';
import { UseGuards, UnauthorizedException } from '@nestjs/common';
import { StorefrontService } from './storefront.service';
import { CategoryType } from './types/category.type';
import { BrandType } from './types/brand.type';
import { PaginatedProductsType, ProductType } from './types/product.type';
import { ViewerType } from './types/viewer.type';
import { CatalogFilterInput } from './dto/catalog-filter.input';
import { IDataloaders } from './dataloader/dataloader.service';
import { Public } from '../../common/decorators/public.decorator';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/role.decorators';
import { RolesEnum } from '../../common/enums/roles';

@UseGuards(RolesGuard)
@Resolver(() => ProductType)
export class StorefrontResolver {
  constructor(private readonly storefrontService: StorefrontService) {}

  @Public()
  @Query(() => [CategoryType], {
    name: 'getStorefrontCategories',
    description: 'جلب كافة التصنيفات النشطة للعملاء في واجهة المتجر',
  })
  async getStorefrontCategories(): Promise<CategoryType[]> {
    return this.storefrontService.getStorefrontCategories();
  }

  @Public()
  @Query(() => PaginatedProductsType, {
    name: 'getStorefrontProducts',
    description: 'جلب المنتجات المعتمدة فقط مع دعم البحث والفلترة والترتيب والترقيم',
  })
  async getStorefrontProducts(
    @Args('filter', { type: () => CatalogFilterInput, nullable: true })
    filter?: CatalogFilterInput,
  ): Promise<PaginatedProductsType> {
    return this.storefrontService.getStorefrontProducts(filter);
  }

  @Public()
  @Query(() => ProductType, {
    name: 'getProductDetails',
    description: 'جلب تفاصيل منتج معتمد بالمعرف الخاص به',
  })
  async getProductDetails(
    @Args('id', { type: () => ID }) id: string,
  ): Promise<ProductType> {
    return this.storefrontService.getProductDetails(id);
  }

  @Query(() => ViewerType, {
    name: 'getViewer',
    description: 'جلب بيانات الحساب الموثوق من سياق JWT النشط',
  })
  async getViewer(@Context() context: any): Promise<ViewerType> {
    const user = context.req?.user;
    if (!user) {
      throw new UnauthorizedException('User not authenticated');
    }
    return {
      id: (user.id || user.sub || user._id)?.toString(),
      email: user.email || null,
      role: user.role,
      sellingEntityId: user.sellingEntityId
        ? user.sellingEntityId.toString()
        : null,
    };
  }

  @Roles(
    RolesEnum.SELLER,
    RolesEnum.COMPANY_ADMIN,
    RolesEnum.ADMIN,
    RolesEnum.SUPER_ADMIN,
  )
  @Query(() => PaginatedProductsType, {
    name: 'getMyEntityProducts',
    description: 'جلب منتجات الكيان البائع الموثوق فقط مع عزل كامل للمستأجرين',
  })
  async getMyEntityProducts(
    @Context() context: any,
    @Args('filter', { type: () => CatalogFilterInput, nullable: true })
    filter?: CatalogFilterInput,
  ): Promise<PaginatedProductsType> {
    const user = context.req?.user;
    return this.storefrontService.getMyEntityProducts(user, filter);
  }

  @Public()
  @ResolveField(() => CategoryType, { nullable: true })
  async category(
    @Parent() product: ProductType,
    @Context('loaders') loaders?: IDataloaders,
  ): Promise<CategoryType | null> {
    if (!product.categoryId || !loaders?.categoryLoader) {
      return null;
    }
    const catDoc = await loaders.categoryLoader.load(product.categoryId);
    if (!catDoc) return null;
    return {
      id: catDoc._id.toString(),
      name: catDoc.name,
      slug: catDoc.slug,
      description: catDoc.description,
      image: catDoc.image,
    };
  }

  @Public()
  @ResolveField(() => BrandType, { nullable: true })
  async brand(
    @Parent() product: ProductType,
    @Context('loaders') loaders?: IDataloaders,
  ): Promise<BrandType | null> {
    if (!product.brandId || !loaders?.brandLoader) {
      return null;
    }
    const brandDoc = await loaders.brandLoader.load(product.brandId);
    if (!brandDoc) return null;
    return {
      id: brandDoc._id.toString(),
      name: brandDoc.name,
      slug: brandDoc.slug,
    };
  }

  @Public()
  @ResolveField(() => String, { nullable: true })
  async brandName(
    @Parent() product: ProductType,
    @Context('loaders') loaders?: IDataloaders,
  ): Promise<string> {
    if (product.brandName) {
      return product.brandName;
    }
    if (product.brandId && loaders?.brandLoader) {
      const brandDoc = await loaders.brandLoader.load(product.brandId);
      return brandDoc?.name || '';
    }
    return '';
  }

  @Public()
  @ResolveField(() => Int)
  async stock(
    @Parent() product: ProductType,
    @Context('loaders') loaders?: IDataloaders,
  ): Promise<number> {
    if (loaders?.productStockLoader && product.id) {
      const dbStock = await loaders.productStockLoader.load(product.id);
      if (typeof dbStock === 'number' && dbStock > 0) {
        return dbStock;
      }
    }
    return product.stock || 0;
  }
}
