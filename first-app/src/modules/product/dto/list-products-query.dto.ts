import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsIn, IsOptional, IsString } from 'class-validator';
import { ProductApprovalStatusEnum } from '../../../common/enums/product-approval-status.enum';

export const VALID_APPROVAL_STATUSES = [
  ...Object.values(ProductApprovalStatusEnum),
  'ALL',
] as const;

export const VALID_STATUS_QUERY_VALUES = [
  'ACTIVE',
  'INACTIVE',
  ...Object.values(ProductApprovalStatusEnum),
  'ALL',
] as const;

export class ListProductsQueryDto {
  @ApiPropertyOptional({
    enum: VALID_APPROVAL_STATUSES,
    description: 'Filter products by approval status (e.g. APPROVED, PENDING_APPROVAL, REJECTED, DRAFT, ALL)',
  })
  @IsOptional()
  @IsString()
  @Transform(({ value }) => (typeof value === 'string' ? value.toUpperCase().trim() : value))
  @IsIn(VALID_APPROVAL_STATUSES, {
    message: `approvalStatus must be one of the following values: ${VALID_APPROVAL_STATUSES.join(', ')}`,
  })
  approvalStatus?: string;

  @ApiPropertyOptional({
    enum: VALID_STATUS_QUERY_VALUES,
    description: 'Filter products by status (e.g. ACTIVE, INACTIVE, APPROVED, PENDING_APPROVAL, REJECTED, DRAFT, ALL)',
  })
  @IsOptional()
  @IsString()
  @Transform(({ value }) => (typeof value === 'string' ? value.toUpperCase().trim() : value))
  @IsIn(VALID_STATUS_QUERY_VALUES, {
    message: `status must be one of the following values: ${VALID_STATUS_QUERY_VALUES.join(', ')}`,
  })
  status?: string;
}
