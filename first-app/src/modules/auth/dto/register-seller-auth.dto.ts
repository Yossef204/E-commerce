import {
  IsEmail,
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsPhoneNumber,
  IsString,
  IsStrongPassword,
  MinLength,
  IsIn,
  ValidateIf,
} from 'class-validator';
import { Transform } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { RolesEnum } from '../../../common/enums/roles';
import { GenderEnum } from '../../../common/enums/gender';

export class RegisterSellerAuthDto {
  @ApiPropertyOptional({ enum: GenderEnum, example: GenderEnum.male })
  @IsOptional()
  @Transform(({ value }) =>
    typeof value === 'string' ? value.toLowerCase().trim() : value,
  )
  @IsEnum(GenderEnum, { message: 'الجنس المحدد غير صالح (male أو female)' })
  gender?: GenderEnum;

  @ApiProperty({
    example: 'Ahmed Ali',
    description: 'Full name or username of the seller / company admin',
  })
  @IsString({ message: 'اسم المستخدم يجب أن يكون نصاً' })
  @IsNotEmpty({ message: 'اسم المستخدم مطلوب' })
  @MinLength(3, { message: 'اسم المستخدم يجب ألا يقل عن 3 أحرف' })
  userName: string;

  @ApiProperty({
    example: 'seller@example.com',
    description: 'Business or personal email address',
  })
  @Transform(({ value }) => (typeof value === 'string' ? value.toLowerCase().trim() : value))
  @IsEmail({}, { message: 'صيغة البريد الإلكتروني غير صحيحة' })
  @IsNotEmpty({ message: 'البريد الإلكتروني مطلوب' })
  email: string;

  @ApiProperty({
    example: 'Password@123',
    description: 'Strong password for account access',
  })
  @IsNotEmpty({ message: 'كلمة المرور مطلوبة' })
  @IsStrongPassword(
    {
      minLength: 8,
      minLowercase: 1,
      minUppercase: 1,
      minNumbers: 1,
      minSymbols: 1,
    },
    {
      message:
        'كلمة المرور يجب أن تكون 8 أحرف على الأقل، وتحتوي على حرف كبير، حرف صغير، رقم، ورمز خاص',
    },
  )
  password: string;

  @ApiProperty({
    example: '+201012345678',
    description: 'Contact phone number in Egyptian format',
  })
  @Transform(({ value, obj }) => (value || obj.phone || '').toString().trim())
  @IsNotEmpty({ message: 'رقم الهاتف مطلوب' })
  @IsPhoneNumber('EG', { message: 'رقم الهاتف يجب أن يكون رقم مصري صالح (مثال: 01012345678 أو +201012345678)' })
  phoneNumber: string;

  @ApiPropertyOptional({ example: '+201012345678', description: 'Alias for phoneNumber' })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  phone?: string;

  @ApiPropertyOptional({
    enum: [RolesEnum.SELLER, RolesEnum.COMPANY_ADMIN],
    example: RolesEnum.SELLER,
    description: 'Requested role: SELLER or COMPANY_ADMIN',
  })
  @Transform(({ value, obj }) => {
    const rawRole = value || obj?.accountType || obj?.businessType;
    if (typeof rawRole === 'string') {
      const lower = rawRole.toLowerCase().trim();
      if (lower === 'company_admin' || lower === 'company') return RolesEnum.COMPANY_ADMIN;
      if (
        lower === 'admin' ||
        lower === 'super_admin' ||
        lower === 'seller' ||
        lower === 'independent_seller' ||
        lower === 'individual'
      ) {
        return RolesEnum.SELLER;
      }
      return lower;
    }
    return rawRole;
  })
  @ValidateIf((o: RegisterSellerAuthDto) => !o.businessType && !o.accountType)
  @IsNotEmpty({ message: 'نوع الحساب (الدور) مطلوب' })
  @ValidateIf((o: RegisterSellerAuthDto) => o.role !== undefined)
  @IsIn([RolesEnum.SELLER, RolesEnum.COMPANY_ADMIN], {
    message: 'الدور المطلوب يجب أن يكون seller أو company_admin فقط',
  })
  role?: RolesEnum.SELLER | RolesEnum.COMPANY_ADMIN;

  @ApiPropertyOptional({ example: 'SELLER', description: 'Alias for role' })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  accountType?: string;

  @ApiPropertyOptional({
    example: 'INDEPENDENT_SELLER',
    description: 'Business entity type alias (COMPANY or INDEPENDENT_SELLER)',
  })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toUpperCase() : value))
  @IsString()
  businessType?: string;

  @ApiProperty({
    example: 'Tech Hub Store',
    description: 'Store or company trade name',
  })
  @Transform(({ value, obj }) => (value || obj?.tradeName || obj?.legalName || obj?.companyLegalName || '').trim())
  @IsString({ message: 'اسم المتجر يجب أن يكون نصاً' })
  @IsNotEmpty({ message: 'اسم المتجر أو الكيان التجاري مطلوب' })
  @MinLength(2, { message: 'اسم المتجر يجب ألا يقل عن حرفين' })
  storeName: string;

  @ApiPropertyOptional({ example: 'Tech Hub Store', description: 'Alias for storeName' })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  tradeName?: string;

  @ApiPropertyOptional({ example: 'Tech Hub LLC', description: 'Legal company name alias for storeName' })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  legalName?: string;

  @ApiPropertyOptional({ example: 'Tech Hub LLC', description: 'Company legal name alias for storeName' })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  companyLegalName?: string;

  @ApiPropertyOptional({
    example: 'Leading electronics & gadget distributor in Egypt',
    description: 'Brief description of the business activity or store',
  })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  description?: string;

  @ApiPropertyOptional({ example: '123 Business St, Smart Village, Giza', description: 'Business address' })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  address?: string;

  @ApiPropertyOptional({ example: '29501011234567', description: 'National ID number' })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  nationalId?: string;

  @ApiPropertyOptional({ example: 'TechHub', description: 'Brand name' })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  brandName?: string;

  @ApiPropertyOptional({
    example: '123-456-789',
    description:
      'Tax registration number or commercial register number (Required strictly for company_admin)',
  })
  @Transform(({ value, obj }) => (value || obj?.taxNumber || obj?.commercialRegisterNumber || obj?.taxCardNumber || '').trim() || undefined)
  @ValidateIf(
    (o: RegisterSellerAuthDto) =>
      o.role === RolesEnum.COMPANY_ADMIN ||
      (typeof o.role === 'string' &&
        (o.role as string).toLowerCase() === 'company_admin') ||
      o.businessType === 'COMPANY' ||
      (typeof o.businessType === 'string' &&
        o.businessType.toUpperCase() === 'COMPANY'),
  )
  @IsNotEmpty({ message: 'الرقم الضريبي أو السجل التجاري مطلوب للشركات' })
  @IsString({ message: 'الرقم الضريبي أو السجل التجاري يجب أن يكون نصاً' })
  taxOrCommercialNumber?: string;

  @ApiPropertyOptional({ example: 'TAX-123456789', description: 'Alias for taxOrCommercialNumber' })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  taxNumber?: string;

  @ApiPropertyOptional({ example: 'CR-987654321', description: 'Alias for taxOrCommercialNumber' })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  commercialRegisterNumber?: string;

  @ApiPropertyOptional({ example: 'TAX-123456789', description: 'Alias for taxOrCommercialNumber' })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  taxCardNumber?: string;

  @ApiPropertyOptional({
    example: 'verification-docs/COMPANY/commercial_register.pdf',
    description: 'S3 storage key for commercial register verification document (Optional during registration; uploaded in KYC onboarding)',
  })
  @IsOptional()
  @Transform(({ value, obj }) => (value || obj?.fileKey || obj?.documentKey || '').trim() || undefined)
  @IsString({ message: 'رابط أو مفتاح الوثيقة يجب أن يكون نصاً' })
  documentUrl?: string;

  @ApiPropertyOptional({ description: 'S3 fileKey for verification document' })
  @IsOptional()
  @Transform(({ value, obj }) => (value || obj?.documentKey || obj?.documentUrl || '').trim() || undefined)
  @IsString()
  fileKey?: string;

  @ApiPropertyOptional({ description: 'Alias for fileKey' })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  documentKey?: string;
}
