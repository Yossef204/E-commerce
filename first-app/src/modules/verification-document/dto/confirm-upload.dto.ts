import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsEnum,
  IsIn,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  Min,
} from 'class-validator';
import { VerificationDocumentTypeEnum } from '../../../models/verification-document/verification-document.schema';

export class ConfirmUploadDto {
  @ApiProperty({
    description: 'Server-generated S3 storage key returned during upload request',
    example:
      'verification-docs/USER/66a123.../NATIONAL_ID_FRONT/1794000000_uuid.jpg',
  })
  @IsString()
  @IsNotEmpty()
  storageKey: string;

  @ApiProperty({
    enum: VerificationDocumentTypeEnum,
    description: 'Type of verification document being confirmed',
    example: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
  })
  @IsEnum(VerificationDocumentTypeEnum, {
    message:
      'documentType must be one of: NATIONAL_ID_FRONT, NATIONAL_ID_BACK, COMMERCIAL_REGISTER',
  })
  @IsNotEmpty()
  documentType: VerificationDocumentTypeEnum;

  @ApiProperty({
    description: 'Original name of the uploaded file for record keeping',
    example: 'my_id_front.jpg',
  })
  @IsString()
  @IsNotEmpty()
  originalFileName: string;

  @ApiPropertyOptional({
    description: 'File size in bytes (maximum 5MB = 5,242,880 bytes)',
    example: 1048576,
  })
  @IsOptional()
  @IsNumber()
  @Min(1, { message: 'fileSize must be at least 1 byte' })
  @Max(5 * 1024 * 1024, {
    message: 'fileSize cannot exceed 5MB (5,242,880 bytes)',
  })
  fileSize?: number;

  @ApiPropertyOptional({
    description: 'MIME content type of the file (JPEG, PNG, WebP, PDF only)',
    example: 'image/jpeg',
  })
  @IsOptional()
  @IsString()
  @IsIn(['image/jpeg', 'image/png', 'image/webp', 'application/pdf'], {
    message:
      'mimeType must be one of: image/jpeg, image/png, image/webp, application/pdf',
  })
  mimeType?: string;

  @ApiPropertyOptional({
    description: 'Optional SellingEntity ID for tenant context',
  })
  @IsOptional()
  @IsString()
  entityId?: string;

  @ApiPropertyOptional({
    description: 'Optional SellingEntity ID alias',
  })
  @IsOptional()
  @IsString()
  sellingEntityId?: string;
}
