import { ApiProperty } from '@nestjs/swagger';
import { IsEnum, IsNotEmpty, IsString } from 'class-validator';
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
}
