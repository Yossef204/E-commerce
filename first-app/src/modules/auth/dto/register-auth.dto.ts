import {
  IsEmail,
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsPhoneNumber,
  IsStrongPassword,
  MinLength,
} from 'class-validator';
import { Transform } from 'class-transformer';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { RolesEnum } from '../../../common/enums/roles';
import { GenderEnum } from '../../../common/enums/gender';

export class RegisterAuthDto {
  @IsEmail()
  @IsNotEmpty()
  email: string;

  @IsNotEmpty()
  @IsStrongPassword()
  password: string;

  @IsPhoneNumber('EG')
  phoneNumber: string;

  @IsNotEmpty()
  @MinLength(3)
  userName: string;

  @IsOptional()
  @Transform(({ value }) =>
    typeof value === 'string' ? value.toLowerCase().trim() : value,
  )
  @IsEnum(RolesEnum, { message: 'الدور المحدد غير صالح' })
  role?: RolesEnum;

  @ApiPropertyOptional({ enum: GenderEnum, example: GenderEnum.male })
  @IsOptional()
  @Transform(({ value }) =>
    typeof value === 'string' ? value.toLowerCase().trim() : value,
  )
  @IsEnum(GenderEnum, { message: 'الجنس المحدد غير صالح (male أو female)' })
  gender?: GenderEnum;
}
