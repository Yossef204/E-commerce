import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  MinLength,
} from 'class-validator';
import { EntityStatusEnum } from '../../../common/enums/entity-status.enum';

export class UpdateEntityStatusDto {
  @ApiProperty({
    enum: EntityStatusEnum,
    description: 'Status of the selling entity',
    example: EntityStatusEnum.APPROVED,
  })
  @IsEnum(EntityStatusEnum, { message: 'حالة الكيان غير صالحة' })
  @IsNotEmpty({ message: 'حالة الكيان مطلوبة' })
  status: EntityStatusEnum;

  @ApiPropertyOptional({
    example: 'مستندات السجل التجاري غير واضحة ومنتهية الصلاحية',
    description: 'سبب تغيير الحالة (مطلوب عند الرفض والتجميد والحظر النهائي)',
  })
  @IsOptional()
  @Transform(({ value, obj }) => {
    const raw =
      value ||
      obj?.rejectionReason ||
      obj?.suspensionReason ||
      obj?.reactivationReason;
    return typeof raw === 'string' ? raw.trim() : raw;
  })
  @IsString({ message: 'السبب يجب أن يكون نصاً' })
  @MinLength(5, { message: 'يجب كتابة توضيح أو سبب لا يقل عن 5 أحرف' })
  reason?: string;

  @ApiPropertyOptional({ description: 'Legacy alias for reason' })
  @IsOptional()
  @IsString()
  rejectionReason?: string;

  @ApiPropertyOptional({ description: 'Legacy alias for reason' })
  @IsOptional()
  @IsString()
  suspensionReason?: string;

  @ApiPropertyOptional({ description: 'Legacy alias for reason' })
  @IsOptional()
  @IsString()
  reactivationReason?: string;
}

