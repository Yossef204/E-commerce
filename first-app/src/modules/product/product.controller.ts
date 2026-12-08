import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  UseGuards,
  UsePipes,
  ValidationPipe,
  HttpCode,
  HttpStatus,
  Req,
  ForbiddenException,
  BadRequestException,
  Inject,
  Optional,
} from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, Types } from 'mongoose';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { ProductService } from './product.service';
import { CreateProductDto } from './dto/create-product.dto';
import { UpdateProductDto } from './dto/update-product.dto';
import { UpdateProductApprovalDto } from './dto/update-product-approval.dto';
import { UpdateInventoryDto } from './dto/update-inventory.dto';
import { ListProductsQueryDto } from './dto/list-products-query.dto';
import { ReserveInventoryDto } from './dto/reserve-inventory.dto';
import {
  AuthenticationGuard,
  AUTHENTICATED_REQUEST_SYMBOL,
} from '../../common/guards/authentication.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { permissions } from '../../common/decorators/permissions.decorator';
import { Roles } from '../../common/decorators/role.decorators';
import { Permission } from '../../common/enums/permission.enum';
import { RolesEnum } from '../../common/enums/roles';
import { ProductApprovalStatusEnum } from '../../common/enums/product-approval-status.enum';
import { Public } from '../../common/decorators/public.decorator';
import { ApiBearerAuth, ApiBody, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Auditable } from '../../common/decorators/auditable.decorator';
import { AuditActionEnum } from '../../common/enums/audit-action.enum';
import { ParseObjectIdPipe } from '../../common/pipes/parse-object-id.pipe';
import { CACHE_SERVICE, ICache } from '../../shared/cache/interfaces/cache-service.interface';
import {
  parseAndValidateTokenVersion,
  syncTokenVersionToCache,
  getCachedTokenVersion,
} from '../../common/utils/token-version.util';

@ApiTags('Products')
@ApiBearerAuth('JWT-auth')
@UsePipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }))
@Controller('products')
export class ProductController {
  constructor(
    private readonly productService: ProductService,
    @Optional() private readonly jwtService?: JwtService,
    @Optional() private readonly configService?: ConfigService,
    @Optional() @Inject(CACHE_SERVICE) private readonly cacheService?: ICache,
    @Optional() @InjectConnection() private readonly connection?: Connection,
  ) {}

  @Auditable({ targetEntity: 'Product', action: AuditActionEnum.CREATE })
  @UseGuards(AuthenticationGuard)
  @permissions(Permission.PRODUCT_CREATE)
  @Post()
  @ApiOperation({ summary: 'Create new product draft (Vendor only)' })
  @ApiResponse({ status: HttpStatus.CREATED, description: 'Product draft created' })
  async createProduct(
    @Body() createProductDto: CreateProductDto,
    @Req() req: any,
  ) {
    const userContext = req?.user;
    return this.productService.createProduct(userContext, createProductDto);
  }

  @UseGuards(AuthenticationGuard, RolesGuard)
  @Roles(RolesEnum.ADMIN, RolesEnum.SUPER_ADMIN)
  @permissions(Permission.PRODUCT_READ)
  @Get()
  @ApiOperation({ summary: 'List all products with filter (Admin only)' })
  @ApiResponse({ status: HttpStatus.OK, description: 'Products list' })
  async findAll(@Query() query?: ListProductsQueryDto) {
    return this.productService.findAllForAdmin(
      query?.approvalStatus || query?.status,
    );
  }

  @UseGuards(AuthenticationGuard, RolesGuard)
  @Roles(RolesEnum.ADMIN, RolesEnum.SUPER_ADMIN)
  @permissions(Permission.PRODUCT_APPROVE)
  @Get('admin/pending')
  @ApiOperation({ summary: 'List products pending approval (Admin only)' })
  @ApiResponse({ status: HttpStatus.OK, description: 'Pending products list' })
  async findPending() {
    return this.productService.findAllForAdmin(
      ProductApprovalStatusEnum.PENDING_APPROVAL,
    );
  }

  @UseGuards(AuthenticationGuard, RolesGuard)
  @Roles(RolesEnum.ADMIN, RolesEnum.SUPER_ADMIN)
  @permissions(Permission.PRODUCT_READ)
  @Get('all')
  @ApiOperation({ summary: 'Get all platform products (Admin only)' })
  @ApiResponse({ status: HttpStatus.OK, description: 'All products returned' })
  async getAllProducts() {
    return this.productService.findAllForAdmin();
  }

  @Auditable({ targetEntity: 'Product', action: AuditActionEnum.STATUS_CHANGE })
  @UseGuards(AuthenticationGuard)
  @permissions(Permission.PRODUCT_APPROVE)
  @Patch([':id/approval', ':id/status'])
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Update product approval status (Admin only)',
    description:
      'Canonical route is PATCH /products/:id/approval. PATCH /products/:id/status is retained as a backwards-compatible alias.',
  })
  @ApiResponse({ status: HttpStatus.OK, description: 'Product approval status updated' })
  async updateApprovalStatus(
    @Param('id', ParseObjectIdPipe) id: string,
    @Body() updateApprovalDto: UpdateProductApprovalDto,
  ) {
    return this.productService.updateApprovalStatus(id, updateApprovalDto);
  }

  @Auditable({ targetEntity: 'Product', action: AuditActionEnum.APPROVE })
  @UseGuards(AuthenticationGuard)
  @permissions(Permission.PRODUCT_APPROVE)
  @Patch(':id/approve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Approve product (Admin only)' })
  @ApiResponse({ status: HttpStatus.OK, description: 'Product approved' })
  async approveProduct(@Param('id', ParseObjectIdPipe) id: string) {
    return this.productService.updateApprovalStatus(id, {
      approvalStatus: ProductApprovalStatusEnum.APPROVED,
    });
  }

  @Auditable({ targetEntity: 'Product', action: AuditActionEnum.REJECT })
  @UseGuards(AuthenticationGuard)
  @permissions(Permission.PRODUCT_APPROVE)
  @Patch(':id/reject')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Reject product (Admin only)' })
  @ApiResponse({ status: HttpStatus.OK, description: 'Product rejected' })
  async rejectProduct(
    @Param('id', ParseObjectIdPipe) id: string,
    @Body('rejectionReason') rejectionReason?: string,
  ) {
    return this.productService.updateApprovalStatus(id, {
      approvalStatus: ProductApprovalStatusEnum.REJECTED,
      rejectionReason: rejectionReason || 'المنتج غير مطابق للمواصفات المطلوبة',
    });
  }

  @Auditable({
    targetEntity: 'Inventory',
    action: AuditActionEnum.STOCK_UPDATE,
    targetIdExtractor: (req) => req.body?.productId || req.body?.sku,
  })
  @UseGuards(AuthenticationGuard)
  @permissions(Permission.INVENTORY_UPDATE)
  @Patch('inventory/stock')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Update product inventory stock' })
  @ApiResponse({ status: HttpStatus.OK, description: 'Inventory stock updated' })
  async updateInventoryStock(
    @Body() updateInventoryDto: UpdateInventoryDto,
    @Req() req: any,
  ) {
    const userContext = req?.user;
    return this.productService.updateInventoryStock(
      userContext,
      updateInventoryDto,
    );
  }

  @ApiBody({ type: ReserveInventoryDto })
  @UseGuards(AuthenticationGuard)
  @permissions(Permission.ORDER_CREATE)
  @Post('inventory/reserve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Atomic stock reservation for checkout order' })
  @ApiResponse({ status: HttpStatus.OK, description: 'Stock reserved successfully' })
  async reserveStockAtomic(@Body() body: ReserveInventoryDto) {
    return this.productService.reserveStockAtomic(body.sku, body.quantity);
  }

  @Public()
  @Get('public')
  @ApiOperation({ summary: 'Get approved products catalog for customers' })
  @ApiResponse({ status: HttpStatus.OK, description: 'Approved products catalog' })
  async findApprovedProducts(@Query('categoryId') categoryId?: string) {
    if (categoryId !== undefined) {
      if (!categoryId.trim()) {
        throw new BadRequestException('Category ID cannot be empty');
      }
      if (!Types.ObjectId.isValid(categoryId.trim())) {
        throw new BadRequestException('Invalid category ID format');
      }
    }
    return this.productService.findApprovedProducts(categoryId);
  }

  @UseGuards(AuthenticationGuard)
  @permissions(Permission.PRODUCT_READ)
  @Get('entity/:sellingEntityId')
  @ApiOperation({ summary: 'Get products belonging to selling entity' })
  @ApiResponse({ status: HttpStatus.OK, description: 'Entity products returned' })
  async findEntityProducts(
    @Param('sellingEntityId', ParseObjectIdPipe) sellingEntityId: string,
    @Req() req?: any,
  ) {
    const user = req?.user;
    if (user) {
      const roleUpper = (user.role || '').toString().toUpperCase().trim();
      const isPlatformAdmin =
        roleUpper === 'SUPER_ADMIN' ||
        roleUpper === 'SUPERADMIN' ||
        roleUpper === 'ADMIN';

      if (!isPlatformAdmin) {
        const isSeller =
          roleUpper === RolesEnum.SELLER.toUpperCase() ||
          roleUpper === 'VENDOR' ||
          roleUpper === RolesEnum.COMPANY_ADMIN.toUpperCase();

        if (!isSeller) {
          throw new ForbiddenException('غير مصرح لك باستعراض منتجات المتاجر');
        }

        const userEntityId = user.sellingEntityId
          ? user.sellingEntityId.toString()
          : null;
        if (!userEntityId || userEntityId !== sellingEntityId) {
          throw new ForbiddenException('غير مصرح لك باستعراض منتجات متجر آخر');
        }
      }
    }
    return this.productService.findEntityProducts(sellingEntityId);
  }

  @Auditable({ targetEntity: 'Product', action: AuditActionEnum.UPDATE })
  @UseGuards(AuthenticationGuard)
  @permissions(Permission.PRODUCT_UPDATE)
  @Patch(':id')
  @ApiOperation({ summary: 'Update product (Owner vendor or Admin)' })
  @ApiResponse({ status: HttpStatus.OK, description: 'Product updated' })
  async updateProduct(
    @Param('id', ParseObjectIdPipe) id: string,
    @Body() updateProductDto: UpdateProductDto,
    @Req() req: any,
  ) {
    const userContext = req?.user;
    return this.productService.updateProduct(id, updateProductDto, userContext);
  }

  @Auditable({ targetEntity: 'Product', action: AuditActionEnum.DELETE })
  @UseGuards(AuthenticationGuard)
  @permissions(Permission.PRODUCT_DELETE)
  @Delete(':id')
  @ApiOperation({ summary: 'Delete product (Owner vendor or Admin)' })
  @ApiResponse({ status: HttpStatus.OK, description: 'Product deleted' })
  async deleteProduct(@Param('id', ParseObjectIdPipe) id: string, @Req() req: any) {
    const userContext = req?.user;
    return this.productService.deleteProduct(id, userContext);
  }

  @Public()
  @Get(':id')
  @ApiOperation({ summary: 'Get product details by ID' })
  @ApiResponse({ status: HttpStatus.OK, description: 'Product details' })
  async findById(
    @Param('id', ParseObjectIdPipe) id: string,
    @Req() req?: any,
  ) {
    const userContext = await this.extractOptionalUserContext(req);
    return userContext
      ? this.productService.findById(id, userContext)
      : this.productService.findById(id);
  }

  private async extractOptionalUserContext(req?: any): Promise<any | null> {
    if (!req) return null;

    // 1. Never trust req.user blindly on this @Public() endpoint.
    // Only accept req.user if it was verified by AuthenticationGuard in this exact request lifecycle.
    if (
      req[AUTHENTICATED_REQUEST_SYMBOL] === true &&
      (req.user?.id || req.user?.sub)
    ) {
      return req.user;
    }

    // 2. Extract Authorization header (do not trust unverified req.user on @Public() routes)
    const authHeader = req.headers?.authorization;
    if (!authHeader || typeof authHeader !== 'string') {
      return null;
    }

    const parts = authHeader.trim().split(' ');
    if (parts.length !== 2 || parts[0].toLowerCase() !== 'bearer' || !parts[1]) {
      return null;
    }

    const token = parts[1];
    if (!this.jwtService || !this.configService) {
      return null;
    }

    try {
      const jwtConfig = this.configService.get<any>('jwt');
      const accessSecret =
        this.configService.get<string>('JWT_SECRET') ||
        jwtConfig?.accessSecret ||
        this.configService.get<string>('jwt.accessSecret') ||
        process.env.ACCESS_TOKEN_SECRET ||
        'default_secret';

      const decoded: any = await this.jwtService.verifyAsync(token, {
        secret: accessSecret,
      });

      if (!decoded) {
        return null;
      }

      // 2. Normalize JWT payload fields consistently
      // If only one of id/sub exists, copy it to the other for downstream code.
      if (!decoded.id && decoded.sub) {
        decoded.id = decoded.sub;
      }
      if (!decoded.sub && decoded.id) {
        decoded.sub = decoded.id;
      }

      const userId = decoded?.sub || decoded?.id;
      if (
        !userId ||
        typeof userId !== 'string' ||
        !Types.ObjectId.isValid(userId)
      ) {
        return null;
      }

      // 3. Authoritative tokenVersion & Account Status validation
      let currentRedisVersion: number | null = null;
      if (this.cacheService) {
        currentRedisVersion = await Promise.race([
          getCachedTokenVersion(this.cacheService, userId),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 150)),
        ]);
      }

      let dbUser: any = null;
      const isDbConnected =
        !this.connection ||
        this.connection.readyState === undefined ||
        this.connection.readyState === 1;

      if (this.connection && isDbConnected && Types.ObjectId.isValid(userId)) {
        try {
          const userModel = this.connection.models['User'];
          if (userModel) {
            dbUser = await userModel
              .findById(userId)
              .select('tokenVersion status')
              .lean();
          }
        } catch {
          return null; // DB failure -> fail closed to unauthenticated
        }
      }

      if (!dbUser) {
        return null; // User not found -> unauthenticated
      }

      // 4. Validate account status – must be exactly "ACTIVE"
        // Missing, null, or empty status results in failure (null)
        const rawStatus = (dbUser as any).status;
        if (!rawStatus) {
          return null;
        }
        const userStatus = rawStatus.toString().toUpperCase().trim();
        if (userStatus !== 'ACTIVE') {
          return null; // Non‑active accounts never receive owner/admin privileges
        }

      // 5. Authoritative tokenVersion validation
      const dbVersion = parseAndValidateTokenVersion(
        (dbUser as any).tokenVersion,
        'dbTokenVersion',
      );

      const incomingTokenVersion = parseAndValidateTokenVersion(
        decoded.tokenVersion,
        'incomingTokenVersion',
      );

      if (incomingTokenVersion !== dbVersion) {
        return null; // Revoked or stale session -> fail closed to unauthenticated
      }

      // Synchronize cache if missing or desynchronized
      if (currentRedisVersion !== dbVersion && this.cacheService) {
        await syncTokenVersionToCache(this.cacheService, userId, dbVersion);
      }

      return decoded;
    } catch {
      return null;
    }
  }
}
