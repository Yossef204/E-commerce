import {
  Controller,
  Get,
  Post,
  Patch,
  Body,
  Param,
  Req,
  UseGuards,
  UsePipes,
  ValidationPipe,
  HttpCode,
  HttpStatus,
  ForbiddenException,
  UnauthorizedException,
  Logger,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiResponse, ApiTags } from '@nestjs/swagger';
import { SellingEntityService } from './selling-entity.service';
import { CreateCompanyDto } from './dto/create-company.dto';
import { CreateIndependentSellerDto } from './dto/create-independent-seller.dto';
import { UpdateEntityStatusDto } from './dto/update-entity-status.dto';
import { AuthenticationGuard } from '../../common/guards/authentication.guard';
import { permissions } from '../../common/decorators/permissions.decorator';
import { Permission } from '../../common/enums/permission.enum';
import { RolesEnum } from '../../common/enums/roles';
import { Auditable } from '../../common/decorators/auditable.decorator';
import { AuditActionEnum } from '../../common/enums/audit-action.enum';
import { ParseObjectIdPipe } from '../../common/pipes/parse-object-id.pipe';
import { Types } from 'mongoose';

@ApiTags('Selling Entities')
@ApiBearerAuth('JWT-auth')
@UsePipes(new ValidationPipe({ whitelist: true, transform: true }))
@Controller(['selling-entities', 'api/selling-entities'])
export class SellingEntityController {
  private readonly logger = new Logger(SellingEntityController.name);

  constructor(private readonly sellingEntityService: SellingEntityService) {}

  @Auditable({ targetEntity: 'SellingEntity', action: AuditActionEnum.CREATE })
  @UseGuards(AuthenticationGuard)
  @permissions(Permission.PROFILE_UPDATE)
  @Post('company')
  @ApiOperation({ summary: 'Register company merchant entity' })
  @ApiResponse({ status: HttpStatus.CREATED, description: 'Company registered' })
  async registerCompany(
    @Req() req: any,
    @Body() createCompanyDto: CreateCompanyDto,
  ) {
    const ownerId = req.user?.sub || req.user?.id || req.user?._id;
    this.logger.debug(
      `[REGISTER_COMPANY_CONTROLLER] Incoming POST /selling-entities/company from ownerId="${ownerId}": legalName="${createCompanyDto.legalName}", taxNumber="${createCompanyDto.taxNumber}", CR="${createCompanyDto.commercialRegister}", phone="${createCompanyDto.phone}"`,
    );
    try {
      const result = await this.sellingEntityService.registerCompany(ownerId, createCompanyDto);
      this.logger.debug(
        `[REGISTER_COMPANY_CONTROLLER] Successfully registered company for ownerId="${ownerId}", entityId="${result?.data?._id}"`,
      );
      return result;
    } catch (err: any) {
      this.logger.error(
        `[REGISTER_COMPANY_CONTROLLER] Error registering company for ownerId="${ownerId}": ${err.message} (code: ${err.code || 'N/A'})`,
        err.stack,
      );
      throw err;
    }
  }

  @Auditable({ targetEntity: 'SellingEntity', action: AuditActionEnum.CREATE })
  @UseGuards(AuthenticationGuard)
  @permissions(Permission.PROFILE_UPDATE)
  @Post('independent-seller')
  @ApiOperation({ summary: 'Register independent seller merchant entity' })
  @ApiResponse({ status: HttpStatus.CREATED, description: 'Seller registered' })
  async registerIndependentSeller(
    @Req() req: any,
    @Body() createIndependentSellerDto: CreateIndependentSellerDto,
  ) {
    const ownerId = req.user?.sub || req.user?.id || req.user?._id;
    this.logger.debug(
      `[REGISTER_INDEPENDENT_SELLER_CONTROLLER] Incoming POST /selling-entities/independent-seller from ownerId="${ownerId}": legalName="${createIndependentSellerDto.legalName}", phone="${createIndependentSellerDto.phone}", taxNumber="${createIndependentSellerDto.taxNumber}"`,
    );
    try {
      const result = await this.sellingEntityService.registerIndependentSeller(
        ownerId,
        createIndependentSellerDto,
      );
      this.logger.debug(
        `[REGISTER_INDEPENDENT_SELLER_CONTROLLER] Successfully registered independent seller for ownerId="${ownerId}", entityId="${result?.data?._id}"`,
      );
      return result;
    } catch (err: any) {
      this.logger.error(
        `[REGISTER_INDEPENDENT_SELLER_CONTROLLER] Error registering independent seller for ownerId="${ownerId}": ${err.message} (code: ${err.code || 'N/A'})`,
        err.stack,
      );
      throw err;
    }
  }

  @UseGuards(AuthenticationGuard)
  @permissions(Permission.PLATFORM_SUPER_ADMIN)
  @Patch(':id/status')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Update merchant approval status (Admin only)' })
  @ApiParam({ name: 'id', description: 'Selling Entity ID' })
  @ApiResponse({ status: HttpStatus.OK, description: 'Merchant status updated' })
  async updateStatus(
    @Param('id', ParseObjectIdPipe) id: string,
    @Body() updateStatusDto: UpdateEntityStatusDto,
    @Req() req: any,
  ) {
    const actorId = req.user?.sub || req.user?.id || req.user?._id;
    const clientIp =
      req.ip || req.connection?.remoteAddress || req.headers?.['x-forwarded-for'];
    return this.sellingEntityService.updateStatus(
      id,
      updateStatusDto,
      actorId,
      clientIp,
    );
  }

  @UseGuards(AuthenticationGuard)
  @permissions(Permission.SELLING_ENTITY_READ_OWN)
  @Get('profile/:ownerId')
  @ApiOperation({ summary: 'Get merchant profile' })
  @ApiParam({ name: 'ownerId', description: 'Primary Owner User ID' })
  @ApiResponse({ status: HttpStatus.OK, description: 'Merchant profile returned' })
  async getProfile(@Req() req: any, @Param('ownerId', ParseObjectIdPipe) ownerId: string) {
    const role = (req.user?.role || '').toLowerCase();
    const isSuperAdmin =
      role === 'admin' ||
      role === 'super_admin' ||
      role === RolesEnum.SUPER_ADMIN.toLowerCase();
    const currentUserId = (req.user?.sub || req.user?.id || req.user?._id)?.toString();
    if (!isSuperAdmin && currentUserId !== ownerId) {
      throw new ForbiddenException('You can only view your own entity profile');
    }
    return this.sellingEntityService.getProfile(ownerId);
  }

  @UseGuards(AuthenticationGuard)
  @permissions(Permission.ANALYTICS_READ_OWN)
  @Get(':id/dashboard-metrics')
  @ApiOperation({ summary: 'Get merchant operational metrics' })
  @ApiParam({ name: 'id', description: 'Selling Entity ID' })
  @ApiResponse({ status: HttpStatus.OK, description: 'Dashboard metrics returned' })
  async getDashboardMetrics(@Param('id', ParseObjectIdPipe) id: string, @Req() req?: any) {
    const user = req?.user;
    if (!user) {
      throw new UnauthorizedException('Authentication required');
    }
    const isSuperAdmin = Boolean(
      user.isSuperAdmin === true ||
      (Array.isArray(user.permissions) &&
        (user.permissions.includes(Permission.PLATFORM_SUPER_ADMIN) ||
         user.permissions.includes('platform.super_admin')))
    );
    if (!isSuperAdmin) {
      const userEntityId = user.sellingEntityId ? user.sellingEntityId.toString() : '';
      if (!userEntityId || !Types.ObjectId.isValid(userEntityId) || userEntityId !== id) {
        throw new ForbiddenException('غير مصرح لك باستعراض مقاييس متجر آخر');
      }
    }
    return this.sellingEntityService.getDashboardMetrics(id);
  }

  @UseGuards(AuthenticationGuard)
  @permissions(Permission.SELLING_ENTITY_READ_ALL)
  @Get()
  @ApiOperation({ summary: 'List all selling entities (Admin only)' })
  @ApiResponse({ status: HttpStatus.OK, description: 'Entities list returned' })
  async findAll() {
    return this.sellingEntityService.findAll();
  }
}
