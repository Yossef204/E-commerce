import {
  IsNotEmpty,
  IsOptional,
  IsPhoneNumber,
  IsString,
  MinLength,
} from 'class-validator';
import { Transform } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class CreateIndependentSellerDto {
  @ApiPropertyOptional({ example: 'Ahmed Ali Electronics', description: 'Legal name or store name of independent seller' })
  @Transform(({ value, obj }) => (value || obj.tradeName || '').trim())
  @IsString({ message: 'الاسم القانوني أو اسم المتجر يجب أن يكون نصاً' })
  @IsNotEmpty({ message: 'الاسم القانوني أو اسم المتجر مطلوب' })
  @MinLength(2, { message: 'الاسم يجب ألا يقل عن حرفين' })
  legalName?: string;

  @ApiPropertyOptional({ example: 'Ahmed Ali Electronics', description: 'Trade name alias' })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  tradeName?: string;

  @ApiPropertyOptional({ example: '29501011234567', description: 'National ID number (14 digits)' })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  nationalId?: string;

  @ApiPropertyOptional({ example: '+201012345678', description: 'Contact phone (Egyptian number)' })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsPhoneNumber('EG', { message: 'رقم الهاتف يجب أن يكون رقم مصري صالح (مثال: 01012345678 أو +201012345678)' })
  phone?: string;

  @ApiPropertyOptional({ example: '123-456-789', description: 'Tax registration number (optional for individuals)' })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  taxNumber?: string;

  @ApiPropertyOptional({ example: '15 Tahrir St, Cairo', description: 'Seller location address' })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  address?: string;

  @ApiPropertyOptional({ description: 'S3 storage key for National ID verification document' })
  @IsOptional()
  @Transform(({ value, obj }) => (value || obj.documentKey || obj.documentUrl || '').trim() || undefined)
  @IsString()
  fileKey?: string;

  @ApiPropertyOptional({ description: 'Alias for fileKey' })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  documentKey?: string;

  @ApiPropertyOptional({ description: 'Alias for fileKey or document reference' })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  documentUrl?: string;
}
