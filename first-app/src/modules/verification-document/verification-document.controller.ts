import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { VerificationDocumentService } from './verification-document.service';
import { RequestUploadUrlDto } from './dto/request-upload-url.dto';
import { ConfirmUploadDto } from './dto/confirm-upload.dto';
import { ReviewDocumentDto } from './dto/review-document.dto';
import { VerificationQueryDto } from './dto/verification-query.dto';
import { AuthenticationGuard } from '../../common/guards/authentication.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { Roles } from '../../common/decorators/role.decorators';
import { Permissions } from '../../common/decorators/permissions.decorator';
import { AllowPendingEntity } from '../../common/decorators/allow-pending-entity.decorator';
import { ParseObjectIdPipe } from '../../common/pipes/parse-object-id.pipe';
import { RolesEnum } from '../../common/enums/roles';
import { PermissionEnum } from '../../common/enums/permissions.enum';

@ApiTags('Verification Documents')
@ApiBearerAuth('JWT-auth')
@UseGuards(AuthenticationGuard, RolesGuard, PermissionsGuard)
@AllowPendingEntity()
@Controller(['verification-documents', 'api/verification-documents'])
export class VerificationDocumentController {
  constructor(
    private readonly verificationDocumentService: VerificationDocumentService,
  ) {}

  @Post('upload-request')
  @HttpCode(HttpStatus.OK)
  @Roles(RolesEnum.SELLER, RolesEnum.COMPANY_ADMIN)
  @Permissions(PermissionEnum.VERIFICATION_DOCUMENT_UPLOAD)
  @ApiOperation({
    summary: 'Request presigned S3 upload URL for verification document',
    description:
      'Validates document ownership, file size (<= 5MB), and MIME whitelist. Returns a server-controlled deterministic S3 key and presigned PUT URL.',
  })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'Presigned upload URL generated successfully',
  })
  async requestUploadUrl(@Req() req: any, @Body() dto: RequestUploadUrlDto) {
    return this.verificationDocumentService.requestUploadUrl(req.user, dto);
  }

  @Post('confirm')
  @HttpCode(HttpStatus.CREATED)
  @Roles(RolesEnum.SELLER, RolesEnum.COMPANY_ADMIN)
  @Permissions(PermissionEnum.VERIFICATION_DOCUMENT_UPLOAD)
  @ApiOperation({
    summary: 'Confirm uploaded verification document',
    description:
      'Validates storage key prefix, verifies S3 object metadata via HeadObject, atomically demotes previous versions, and creates new document record in PENDING_REVIEW status.',
  })
  @ApiResponse({
    status: HttpStatus.CREATED,
    description: 'Verification document confirmed and queued for review',
  })
  async confirmUpload(@Req() req: any, @Body() dto: ConfirmUploadDto) {
    return this.verificationDocumentService.confirmUpload(req.user, dto);
  }

  @Get('my-status')
  @HttpCode(HttpStatus.OK)
  @Roles(RolesEnum.SELLER, RolesEnum.COMPANY_ADMIN)
  @Permissions(PermissionEnum.VERIFICATION_DOCUMENT_READ)
  @ApiOperation({
    summary: 'Get verification status of current merchant/company',
    description:
      'Returns safe status overview of submitted verification documents without exposing raw storage keys or permanent URLs.',
  })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'Verification status returned successfully',
  })
  async getMyStatus(@Req() req: any) {
    return this.verificationDocumentService.getMyStatus(req.user);
  }

  @Get('pending-queue')
  @HttpCode(HttpStatus.OK)
  @Roles(RolesEnum.ADMIN, RolesEnum.SUPER_ADMIN)
  @Permissions(PermissionEnum.VERIFICATION_DOCUMENT_REVIEW)
  @ApiOperation({
    summary: 'Get paginated pending verification review queue (Admin & Super Admin)',
  })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'Pending review queue retrieved successfully',
  })
  async getPendingReviewQueue(@Query() query: VerificationQueryDto) {
    return this.verificationDocumentService.getPendingReviewQueue(query);
  }

  @Get('admin/all')
  @HttpCode(HttpStatus.OK)
  @Roles(RolesEnum.ADMIN, RolesEnum.SUPER_ADMIN)
  @Permissions(PermissionEnum.VERIFICATION_DOCUMENT_REVIEW)
  @ApiOperation({
    summary: 'Get filterable verification documents for compliance review (Admin & Super Admin)',
    description:
      'Filterable by status (PENDING_REVIEW, APPROVED, REJECTED, or ALL), documentType, and ownerType with rich owner and entity projections.',
  })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'Filterable verification review queue retrieved successfully',
  })
  async getAllAdminQueue(@Query() query: VerificationQueryDto) {
    return this.verificationDocumentService.getPendingReviewQueue(query);
  }

  @Get(':id/view')
  @HttpCode(HttpStatus.OK)
  @Roles(RolesEnum.SELLER, RolesEnum.COMPANY_ADMIN, RolesEnum.ADMIN, RolesEnum.SUPER_ADMIN)
  @Permissions(PermissionEnum.VERIFICATION_DOCUMENT_READ)
  @ApiOperation({
    summary: 'Get short-lived presigned view URL for a verification document',
    description:
      'Accessible only by document owner or platform admin. Returns a 15-minute temporary GET URL.',
  })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'Presigned view URL generated successfully',
  })
  async getDocumentViewUrl(@Req() req: any, @Param('id', ParseObjectIdPipe) id: string) {
    return this.verificationDocumentService.getDocumentViewUrl(req.user, id);
  }

  @Patch(':id/review')
  @HttpCode(HttpStatus.OK)
  @Roles(RolesEnum.ADMIN, RolesEnum.SUPER_ADMIN)
  @Permissions(PermissionEnum.VERIFICATION_DOCUMENT_REVIEW)
  @ApiOperation({
    summary: 'Review and decide on a submitted verification document (Admin only)',
    description:
      'Enforces self-review protection (reviewers cannot approve their own documents). Automatically reconciles entity verification when all required documents are APPROVED.',
  })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'Document review decision saved successfully',
  })
  async reviewDocument(
    @Req() req: any,
    @Param('id', ParseObjectIdPipe) id: string,
    @Body() dto: ReviewDocumentDto,
  ) {
    return this.verificationDocumentService.reviewDocument(req.user, id, dto);
  }
}
