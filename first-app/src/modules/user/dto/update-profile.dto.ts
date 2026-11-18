import { IsArray, IsEnum, IsOptional, IsString, MinLength } from 'class-validator';
import { Transform } from 'class-transformer';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { GenderEnum } from '../../../common/enums/gender';

export class UpdateProfileDto {
  @ApiPropertyOptional({ example: 'Ahmed Ali' })
  @IsOptional()
  @IsString({ message: 'الاسم يجب أن يكون نصاً' })
  @MinLength(2, { message: 'يجب ألا يقل الاسم عن حرفين' })
  userName?: string;

  @ApiPropertyOptional({ example: '01159139182' })
  @IsOptional()
  @IsString({ message: 'رقم الهاتف يجب أن يكون نصاً' })
  phoneNumber?: string;

  @ApiPropertyOptional({ example: 'Cairo, Egypt' })
  @IsOptional()
  @IsString({ message: 'العنوان يجب أن يكون نصاً' })
  address?: string;

  @ApiPropertyOptional({ type: [String], example: ['Cairo, Egypt'] })
  @IsOptional()
  @IsArray({ message: 'قائمة العناوين يجب أن تكون مصفوفة' })
  @IsString({ each: true, message: 'كل عنوان يجب أن يكون نصاً' })
  addresses?: string[];

  @ApiPropertyOptional({ enum: GenderEnum, example: GenderEnum.male })
  @IsOptional()
  @Transform(({ value }) =>
    typeof value === 'string' ? value.toLowerCase().trim() : value,
  )
  @IsEnum(GenderEnum, { message: 'الجنس المحدد غير صالح (male أو female)' })
  gender?: GenderEnum;
}
