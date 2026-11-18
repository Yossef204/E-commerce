import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsEnum, IsInt, IsOptional, Max, Min } from 'class-validator';
import {
  VerificationDocumentStatusEnum,
  VerificationDocumentTypeEnum,
  VerificationOwnerTypeEnum,
} from '../../../models/verification-document/verification-document.schema';

export class VerificationQueryDto {
  @ApiPropertyOptional({
    description: 'Page number for pagination',
    default: 1,
    example: 1,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({
    description: 'Items per page',
    default: 20,
    example: 20,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;

  @ApiPropertyOptional({
    enum: VerificationOwnerTypeEnum,
    description: 'Filter review queue by owner type (USER or COMPANY)',
  })
  @IsOptional()
  @IsEnum(VerificationOwnerTypeEnum)
  ownerType?: VerificationOwnerTypeEnum;

  @ApiPropertyOptional({
    enum: VerificationDocumentTypeEnum,
    description: 'Filter review queue by document type',
  })
  @IsOptional()
  @IsEnum(VerificationDocumentTypeEnum)
  documentType?: VerificationDocumentTypeEnum;

  @ApiPropertyOptional({
    enum: VerificationDocumentStatusEnum,
    description: 'Filter review queue by document status',
    default: VerificationDocumentStatusEnum.PENDING_REVIEW,
  })
  @IsOptional()
  @IsEnum(VerificationDocumentStatusEnum)
  status?: VerificationDocumentStatusEnum =
    VerificationDocumentStatusEnum.PENDING_REVIEW;
}
