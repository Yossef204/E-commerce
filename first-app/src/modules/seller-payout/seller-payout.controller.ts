import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  RawBodyRequest,
  Req,
  UseGuards,
  UsePipes,
  ValidationPipe,
  UnauthorizedException,
  ForbiddenException,
} from '@nestjs/common';
import { Request } from 'express';
import { Public } from '../../common/decorators/public.decorator';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { SellerPayoutService } from './seller-payout.service';
import { CreatePayoutMethodDto } from './dto/create-payout-method.dto';
import { RequestSellerPayoutDto } from './dto/request-seller-payout.dto';
import { ProcessSellerPayoutDto } from './dto/process-seller-payout.dto';
import { AuthenticationGuard } from '../../common/guards/authentication.guard';
import { permissions } from '../../common/decorators/permissions.decorator';
import { Permission } from '../../common/enums/permission.enum';
import { RolesEnum } from '../../common/enums/roles';
import { Auditable } from '../../common/decorators/auditable.decorator';
import { AuditActionEnum } from '../../common/enums/audit-action.enum';
import { ParseObjectIdPipe } from '../../common/pipes/parse-object-id.pipe';

@ApiTags('Seller Payout & Ledger')
@ApiBearerAuth('JWT-auth')
@UsePipes(new ValidationPipe({ whitelist: true, transform: true }))
@Controller(['seller', 'api/seller', 'payouts', 'api/payouts'])
export class SellerPayoutController {
  constructor(private readonly sellerPayoutService: SellerPayoutService) {}

  private async getEntityId(req: any, queryEntityId?: string, bodyEntityId?: string) {
    if (!req.user) {
      throw new UnauthorizedException('Authentication required');
    }
    const role = (req.user.role || '').toLowerCase();
    const isSuperAdmin =
      req.user.isSuperAdmin === true ||
      req.user.role === RolesEnum.SUPER_ADMIN ||
      role === 'super_admin' ||
      role === RolesEnum.SUPER_ADMIN.toLowerCase();

    if (!isSuperAdmin) {
      const userEntityId = req.user.sellingEntityId ? req.user.sellingEntityId.toString() : null;
      if (!userEntityId) {
        throw new ForbiddenException('غير مصرح لك بالوصول: لا يوجد متجر مرتبط بحسابك');
      }
      if (queryEntityId && queryEntityId !== userEntityId) {
        throw new ForbiddenException('غير مصرح لك بالوصول إلى بيانات متجر آخر');
      }
      if (bodyEntityId && bodyEntityId !== userEntityId) {
        throw new ForbiddenException('غير مصرح لك بالوصول إلى بيانات متجر آخر');
      }
    }

    const requestedEntityId =
      (isSuperAdmin ? (queryEntityId || bodyEntityId) : null) ||
      req.user.sellingEntityId ||
      req.headers['x-selling-entity-id'];
    const ownerId = req.user?.sub || req.user?.id;
    return this.sellerPayoutService.resolveSellingEntityId(requestedEntityId, ownerId, req.user);
  }

  /**
   * POST /seller/payout-methods
   * Add a new payout method
   */
  @UseGuards(AuthenticationGuard)
  @Auditable({ targetEntity: 'SellerPayout', action: AuditActionEnum.CREATE })
  @permissions(Permission.PAYOUT_REQUEST)
  @Post('payout-methods')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Add vendor payout method',
    description: 'Registers bank account, InstaPay, or mobile wallet for withdrawal destinations',
  })
  @ApiResponse({ status: HttpStatus.CREATED, description: 'Payout method registered' })
  async addPayoutMethod(
    @Req() req: any,
    @Body() dto: CreatePayoutMethodDto,
  ) {
    const entityId = await this.getEntityId(req, undefined, dto.sellingEntityId);
    const data = await this.sellerPayoutService.addPayoutMethod(entityId, dto);
    return {
      success: true,
      message: 'تم إضافة وسيلة سحب الأرباح بنجاح',
      data,
    };
  }

  /**
   * GET /seller/payout-methods
   * Get all registered payout methods
   */
  @UseGuards(AuthenticationGuard)
  @permissions(Permission.PAYOUT_READ_OWN)
  @Get('payout-methods')
  @ApiOperation({
    summary: 'Get vendor payout methods',
    description: 'Lists all payout destination methods configured for the vendor',
  })
  @ApiQuery({ name: 'sellingEntityId', required: false, description: 'Optional entity override' })
  @ApiResponse({ status: HttpStatus.OK, description: 'Payout methods returned' })
  async getPayoutMethods(
    @Req() req: any,
    @Query('sellingEntityId') queryEntityId?: string,
  ) {
    const entityId = await this.getEntityId(req, queryEntityId);
    const data = await this.sellerPayoutService.getPayoutMethods(entityId);
    return {
      success: true,
      data,
    };
  }

  /**
   * PATCH /seller/payout-methods/:id/default
   * Set payout method as default
   */
  @UseGuards(AuthenticationGuard)
  @permissions(Permission.PAYOUT_REQUEST)
  @Patch('payout-methods/:id/default')
  @ApiOperation({
    summary: 'Set default payout method',
    description: 'Marks selected payout method as primary for future payouts',
  })
  @ApiParam({ name: 'id', description: 'Payout method ID' })
  @ApiResponse({ status: HttpStatus.OK, description: 'Default method updated' })
  async setDefaultPayoutMethod(
    @Req() req: any,
    @Param('id', ParseObjectIdPipe) methodId: string,
    @Query('sellingEntityId') queryEntityId?: string,
  ) {
    const entityId = await this.getEntityId(req, queryEntityId);
    const data = await this.sellerPayoutService.setDefaultPayoutMethod(
      entityId,
      methodId,
    );
    return {
      success: true,
      message: 'تم تعيين وسيلة السحب كوسيلة افتراضية',
      data,
    };
  }

  /**
   * GET /seller/wallet/balance
   * Return financial summary: pendingBalance, availableBalance, withdrawnBalance, reservedBalance
   */
  @UseGuards(AuthenticationGuard)
  @permissions(Permission.WALLET_READ_OWN)
  @Get('wallet/balance')
  @ApiOperation({
    summary: 'Get Seller Wallet Balance & Escrow Breakdown',
    description:
      'Calculates available balance, held escrow balance, reserved payouts, and COD debt from immutable double-entry ledger',
  })
  @ApiQuery({ name: 'sellingEntityId', required: false, description: 'Optional entity ID override' })
  @ApiResponse({ status: HttpStatus.OK, description: 'Wallet balance breakdown returned' })
  async getWalletBalance(
    @Req() req: any,
    @Query('sellingEntityId') queryEntityId?: string,
  ) {
    const entityId = await this.getEntityId(req, queryEntityId);
    const data = await this.sellerPayoutService.getWalletBalance(entityId);
    return {
      success: true,
      data,
    };
  }

  /**
   * GET /seller/wallet/ledger
   * Return paginated immutable ledger entries
   */
  @UseGuards(AuthenticationGuard)
  @permissions(Permission.WALLET_READ_OWN)
  @Get('wallet/ledger')
  @ApiOperation({
    summary: 'Get Seller Immutable Ledger History',
    description:
      'Returns paginated audit trail of financial ledger movements (ORDER_PAYMENT_CREDIT, PLATFORM_FEE_DEBIT, REFUND_DEBIT, PAYOUT_DEBIT)',
  })
  @ApiQuery({ name: 'page', required: false, description: 'Page number' })
  @ApiQuery({ name: 'limit', required: false, description: 'Page limit' })
  @ApiQuery({ name: 'status', required: false, description: 'LedgerEntryStatus filter' })
  @ApiQuery({ name: 'sellingEntityId', required: false, description: 'Optional entity override' })
  @ApiResponse({ status: HttpStatus.OK, description: 'Paginated ledger history returned' })
  async getLedger(
    @Req() req: any,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('status') status?: string,
    @Query('sellingEntityId') queryEntityId?: string,
  ) {
    const entityId = await this.getEntityId(req, queryEntityId);
    const pageNum = page ? parseInt(page, 10) : 1;
    const limitNum = limit ? parseInt(limit, 10) : 20;
    const data = await this.sellerPayoutService.getLedger(
      entityId,
      pageNum,
      limitNum,
      status,
    );
    return {
      success: true,
      ...data,
    };
  }

  /**
   * POST /seller/payouts/request or POST /payouts/request
   * Submit payout request with atomic reservation
   */
  @UseGuards(AuthenticationGuard)
  @Auditable({ targetEntity: 'SellerPayout', action: AuditActionEnum.PAYOUT_GENERATED })
  @permissions(Permission.PAYOUT_REQUEST)
  @Post(['payouts/request', 'request'])
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Request Vendor Payout',
    description:
      'Submits payout withdrawal request against available balance. Transactionally reserves funds and transitions to PENDING.',
  })
  @ApiResponse({ status: HttpStatus.OK, description: 'Payout request created and funds reserved' })
  @ApiResponse({ status: HttpStatus.BAD_REQUEST, description: 'Amount exceeds available balance or below minimum' })
  async requestPayout(
    @Req() req: any,
    @Body() dto: RequestSellerPayoutDto,
  ) {
    const entityId = await this.getEntityId(req, undefined, dto.sellingEntityId);
    const actorId = req.user?.id || req.user?.sub;
    return this.sellerPayoutService.requestPayout(entityId, dto, actorId);
  }

  /**
   * GET /seller/payouts
   * Get payout requests history for vendor
   */
  @UseGuards(AuthenticationGuard)
  @permissions(Permission.PAYOUT_READ_OWN)
  @Get('payouts')
  @ApiOperation({
    summary: 'Get vendor payout requests history',
    description: 'Lists all past and pending payout requests with status and settlement details',
  })
  @ApiQuery({ name: 'sellingEntityId', required: false, description: 'Optional entity override' })
  @ApiResponse({ status: HttpStatus.OK, description: 'Payout requests list' })
  async getPayoutHistory(
    @Req() req: any,
    @Query('sellingEntityId') queryEntityId?: string,
  ) {
    const entityId = await this.getEntityId(req, queryEntityId);
    const data = await this.sellerPayoutService.getPayoutHistory(entityId);
    return {
      success: true,
      data,
    };
  }

  /**
   * GET /seller/payouts/all
   * Super Admin endpoint to view all payout requests across merchants
   */
  @UseGuards(AuthenticationGuard)
  @permissions(Permission.PLATFORM_SUPER_ADMIN)
  @Get('payouts/all')
  @ApiOperation({
    summary: 'List all vendor payout requests (Super Admin only)',
    description: 'Returns all pending, processing, and finalized payout requests across the platform',
  })
  @ApiResponse({ status: HttpStatus.OK, description: 'All payout requests' })
  async getAllPayouts(@Req() req: any) {
    const role = (req.user?.role || '').toLowerCase();
    const isSuperAdmin =
      req.user?.isSuperAdmin === true ||
      req.user?.role === RolesEnum.SUPER_ADMIN ||
      role === 'super_admin' ||
      role === RolesEnum.SUPER_ADMIN.toLowerCase();
    if (!isSuperAdmin) {
      throw new ForbiddenException('فقط Super Admin يمكنه استعراض كافة طلبات السحب في المنصة');
    }
    const data = await this.sellerPayoutService.getAllPayoutRequests();
    return {
      success: true,
      data,
    };
  }

  /**
   * PATCH /seller/payouts/:id/process
   * Super Admin endpoint to approve or reject a payout request
   */
  @UseGuards(AuthenticationGuard)
  @permissions(Permission.PLATFORM_SUPER_ADMIN)
  @Patch('payouts/:id/process')
  @ApiOperation({
    summary: 'Process vendor payout request (Super Admin only)',
    description: 'Approves (disburses via provider) or rejects (releases reservation) a pending payout request',
  })
  @ApiParam({ name: 'id', description: 'Payout Request ID' })
  @ApiResponse({ status: HttpStatus.OK, description: 'Payout request processed' })
  async processPayout(
    @Req() req: any,
    @Param('id', ParseObjectIdPipe) id: string,
    @Body() dto: ProcessSellerPayoutDto,
  ) {
    const role = (req.user?.role || '').toLowerCase();
    const isSuperAdmin =
      req.user?.isSuperAdmin === true ||
      req.user?.role === RolesEnum.SUPER_ADMIN ||
      role === 'super_admin' ||
      role === RolesEnum.SUPER_ADMIN.toLowerCase();
    if (!isSuperAdmin) {
      throw new ForbiddenException('فقط Super Admin يمكنه اعتماد أو رفض طلبات السحب');
    }
    const actorId = req.user?.id || req.user?.sub;
    return this.sellerPayoutService.processPayout(id, dto.action, dto.notes, actorId);
  }

  /**
   * POST /seller/payouts/callback
   * Public webhook endpoint for Paymob Payout asynchronous disbursement updates
   */
  @Post('payouts/callback')
  @Public()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Paymob Payout webhook callback',
    description: 'Receives asynchronous bank/wallet disbursement confirmation and updates payout state idempotently',
  })
  async payoutCallback(
    @Body() body: any,
    @Headers('x-paymob-signature') signature?: string,
    @Req() req?: RawBodyRequest<Request>,
  ) {
    return this.sellerPayoutService.handleProviderCallback(body, signature, req?.rawBody);
  }
}
