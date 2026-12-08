import {
  IsNotEmpty,
  IsOptional,
  IsPhoneNumber,
  IsString,
  MinLength,
} from 'class-validator';
import { Transform } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class CreateCompanyDto {
  @ApiPropertyOptional({ example: 'Apex Global Trade LLC', description: 'Legal company name' })
  @Transform(({ value, obj }) => (value || obj.companyLegalName || '').trim())
  @IsString({ message: 'الاسم القانوني للشركة يجب أن يكون نصاً' })
  @IsNotEmpty({ message: 'الاسم القانوني للشركة مطلوب' })
  @MinLength(2, { message: 'الاسم القانوني للشركة يجب ألا يقل عن حرفين' })
  legalName?: string;

  @ApiPropertyOptional({ example: 'Apex Global Trade LLC', description: 'Alias for legalName' })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  companyLegalName?: string;

  @ApiPropertyOptional({ example: 'Apex Electronics', description: 'Store trade name' })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  tradeName?: string;

  @ApiPropertyOptional({ example: 'CR-987654321', description: 'Commercial register number' })
  @Transform(({ value, obj }) => (value || obj.commercialRegisterNumber || '').trim())
  @IsString({ message: 'رقم السجل التجاري يجب أن يكون نصاً' })
  @IsNotEmpty({ message: 'رقم السجل التجاري مطلوب' })
  commercialRegister?: string;

  @ApiPropertyOptional({ example: 'CR-987654321', description: 'Alias for commercialRegister' })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  commercialRegisterNumber?: string;

  @ApiPropertyOptional({ example: 'TAX-123456789', description: 'Tax registration card number' })
  @Transform(({ value, obj }) => (value || obj.taxCardNumber || '').trim())
  @IsString({ message: 'الرقم الضريبي / البطاقة الضريبية يجب أن يكون نصاً' })
  @IsNotEmpty({ message: 'الرقم الضريبي مطلوب' })
  taxNumber?: string;

  @ApiPropertyOptional({ example: 'TAX-123456789', description: 'Alias for taxNumber' })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  taxCardNumber?: string;

  @ApiPropertyOptional({ example: 'Apex', description: 'Brand name' })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  brandName?: string;

  @ApiPropertyOptional({ example: '+201012345678', description: 'Company contact phone (Egyptian number)' })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsPhoneNumber('EG', { message: 'رقم الهاتف يجب أن يكون رقم مصري صالح (مثال: 01012345678 أو +201012345678)' })
  phone?: string;

  @ApiPropertyOptional({ example: '123 Business St, Smart Village, Giza', description: 'Company address' })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  address?: string;

  @ApiPropertyOptional({ description: 'S3 storage key for commercial register verification document' })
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
