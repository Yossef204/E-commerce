import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  Min,
  Matches,
} from 'class-validator';
import { VerificationDocumentTypeEnum } from '../../../models/verification-document/verification-document.schema';

export class RequestUploadUrlDto {
  @ApiProperty({
    enum: VerificationDocumentTypeEnum,
    description: 'Type of verification document to upload',
    example: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
  })
  @IsEnum(VerificationDocumentTypeEnum, {
    message:
      'documentType must be one of: NATIONAL_ID_FRONT, NATIONAL_ID_BACK, COMMERCIAL_REGISTER',
  })
  @IsNotEmpty()
  documentType: VerificationDocumentTypeEnum;

  @ApiProperty({
    description: 'Original name of the file being uploaded (sanitized)',
    example: 'national_id_front.jpg',
  })
  @IsString()
  @IsNotEmpty()
  @Matches(/^[a-zA-Z0-9_\-. ]+$/, {
    message: 'fileName contains invalid characters',
  })
  fileName: string;

  @ApiProperty({
    description: 'MIME content type of the file (JPEG, PNG, WebP, PDF only)',
    example: 'image/jpeg',
  })
  @IsString()
  @IsNotEmpty()
  mimeType: string;

  @ApiProperty({
    description: 'File size in bytes (maximum 5MB = 5,242,880 bytes)',
    example: 1048576,
  })
  @IsInt()
  @Min(1, { message: 'fileSize must be at least 1 byte' })
  @Max(5 * 1024 * 1024, {
    message: 'fileSize cannot exceed 5MB (5,242,880 bytes)',
  })
  fileSize: number;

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
