import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsEnum, IsNotEmpty, IsOptional, IsString, MinLength } from 'class-validator';

export enum ReviewActionEnum {
  APPROVE = 'APPROVE',
  REJECT = 'REJECT',
  RESUBMISSION_REQUIRED = 'RESUBMISSION_REQUIRED',
}

export class ReviewDocumentDto {
  @ApiPropertyOptional({
    enum: ReviewActionEnum,
    description: 'Review decision for the submitted verification document (APPROVE, REJECT, RESUBMISSION_REQUIRED)',
    example: ReviewActionEnum.APPROVE,
  })
  @Transform(({ value, obj }) => {
    const raw = value || obj?.status;
    if (typeof raw === 'string') {
      const upper = raw.toUpperCase().trim();
      if (upper === 'APPROVE' || upper === 'APPROVED') return ReviewActionEnum.APPROVE;
      if (upper === 'REJECT' || upper === 'REJECTED') return ReviewActionEnum.REJECT;
      if (upper === 'RESUBMISSION_REQUIRED') return ReviewActionEnum.RESUBMISSION_REQUIRED;
    }
    return value;
  })
  @IsEnum(ReviewActionEnum, {
    message: 'action must be one of: APPROVE, REJECT, RESUBMISSION_REQUIRED (or status: APPROVED, REJECTED)',
  })
  @IsNotEmpty({ message: 'action or status is required' })
  action: ReviewActionEnum;

  @ApiPropertyOptional({
    description: 'Status alias for action (APPROVED, REJECTED, RESUBMISSION_REQUIRED)',
    example: 'APPROVED',
  })
  @IsOptional()
  @IsString()
  status?: string;

  @ApiPropertyOptional({
    description:
      'Reason for rejection or resubmission request (mandatory if action is REJECT or RESUBMISSION_REQUIRED)',
    example: 'Image is blurry and national identification number is illegible.',
  })
  @IsOptional()
  @IsString()
  @MinLength(5, {
    message:
      'rejectionReason must be at least 5 characters long when rejecting a document',
  })
  rejectionReason?: string;
}
