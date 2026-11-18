import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsNotEmpty, IsOptional, IsString, MinLength } from 'class-validator';

export enum ReviewActionEnum {
  APPROVE = 'APPROVE',
  REJECT = 'REJECT',
  RESUBMISSION_REQUIRED = 'RESUBMISSION_REQUIRED',
}

export class ReviewDocumentDto {
  @ApiProperty({
    enum: ReviewActionEnum,
    description: 'Review decision for the submitted verification document',
    example: ReviewActionEnum.APPROVE,
  })
  @IsEnum(ReviewActionEnum, {
    message: 'action must be one of: APPROVE, REJECT, RESUBMISSION_REQUIRED',
  })
  @IsNotEmpty()
  action: ReviewActionEnum;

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
