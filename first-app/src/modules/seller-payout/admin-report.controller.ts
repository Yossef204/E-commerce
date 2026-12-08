import {
  BadRequestException,
  Controller,
  Get,
  Param,
  Query,
  Res,
  Req,
  UseGuards,
  UsePipes,
  ValidationPipe,
  ForbiddenException,
  UnauthorizedException,
  StreamableFile,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { AdminPayoutService } from './admin-payout.service';
import { AuthenticationGuard } from '../../common/guards/authentication.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { permissions } from '../../common/decorators/permissions.decorator';
import { Permission } from '../../common/enums/permission.enum';
import { RolesEnum } from '../../common/enums/roles';
import { ParseObjectIdPipe } from '../../common/pipes/parse-object-id.pipe';

@ApiTags('Admin Finance')
@ApiBearerAuth('JWT-auth')
@UseGuards(AuthenticationGuard, PermissionsGuard)
@UsePipes(new ValidationPipe({ whitelist: true, transform: true }))
@Controller(['admin', 'api/admin'])
export class AdminReportController {
  constructor(private readonly adminPayoutService: AdminPayoutService) {}

  /**
   * GET /admin/reports/vendors/:entityId
   * Return comprehensive financial report and decision-making analytics
   */
  @permissions(Permission.ANALYTICS_READ_OWN)
  @Get('reports/vendors/:entityId')
  @ApiOperation({
    summary: 'Get vendor financial analytics report',
    description: 'Generates comprehensive vendor statement, net payouts, platform fees, and escrow status. Supports JSON, CSV, and PDF export.',
  })
  @ApiParam({ name: 'entityId', description: 'Vendor SellingEntity ID' })
  @ApiQuery({ name: 'period', required: false, description: 'day, month, year, or custom (default: month)' })
  @ApiQuery({ name: 'startDate', required: false, description: 'ISO date or YYYY-MM-DD (required when period=custom)' })
  @ApiQuery({ name: 'endDate', required: false, description: 'ISO date or YYYY-MM-DD (optional when period=custom; date-only YYYY-MM-DD normalizes to 23:59:59.999 UTC)' })
  @ApiQuery({ name: 'format', required: false, description: 'json, csv, or pdf (default: json)' })
  @ApiResponse({ status: 200, description: 'Financial report generated' })
  async getVendorReport(
    @Param('entityId', ParseObjectIdPipe) entityId: string,
    @Res({ passthrough: true }) res: Response,
    @Req() req?: any,
    @Query('period') period?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('format') format?: string,
  ) {
    if (!req?.user) {
      throw new UnauthorizedException('Authentication required');
    }

    if (format && !['json', 'csv', 'pdf'].includes(format)) {
      throw new BadRequestException('Invalid format. Supported values: json, csv, pdf');
    }
    const role = (req.user.role || '').toLowerCase();
    if (role === RolesEnum.SELLER.toLowerCase()) {
      throw new ForbiddenException('Sellers cannot access admin financial reports');
    }
    const isSuperAdmin =
      role === 'super_admin' ||
      role === RolesEnum.SUPER_ADMIN.toLowerCase() ||
      req.user.isSuperAdmin === true;
    if (!isSuperAdmin) {
      const callerEntityId = req.user.sellingEntityId?.toString();
      if (!callerEntityId || callerEntityId !== entityId) {
        throw new ForbiddenException('غير مصرح لك باستعراض التقارير المالية لمتجر آخر');
      }
    }

    if (format === 'csv') {
      const csv = await this.adminPayoutService.generateVendorReportCsv(entityId, {
        period,
        startDate,
        endDate,
      });
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename=vendor-report-${entityId}.csv`,
      );
      return csv;
    }

    if (format === 'pdf') {
      const pdfBuffer = await this.adminPayoutService.generateVendorReportPdf(entityId, {
        period,
        startDate,
        endDate,
      });
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename=vendor-report-${entityId}.pdf`,
      );
      return new StreamableFile(pdfBuffer);
    }

    const data = await this.adminPayoutService.getFullVendorReportAndAnalytics(
      entityId,
      {
        period,
        startDate,
        endDate,
      },
    );

    return {
      success: true,
      data,
    };
  }
}
