import { Type } from 'class-transformer';
import {
  IsArray,
  IsEnum,
  IsInt,
  IsMongoId,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { ProductTypeEnum } from '../../../common/enums/product-type.enum';
import { CreateVariantDto } from './create-variant.dto';

export class CreateProductDto {
  @IsString()
  @Matches(/\S/, { message: 'Title cannot be empty or pure whitespace' })
  @IsNotEmpty()
  title: string;

  @IsString()
  @IsOptional()
  desc?: string;

  @IsMongoId()
  @IsOptional()
  sellingEntityId?: string;

  @IsMongoId()
  @IsNotEmpty()
  categoryId: string;

  @IsMongoId()
  @IsOptional()
  subCategoryId?: string;

  @IsMongoId()
  @IsOptional()
  brandId?: string;

  @IsEnum(ProductTypeEnum)
  @IsOptional()
  productType?: ProductTypeEnum;

  @IsNumber()
  @Min(0)
  @IsOptional()
  price?: number;

  @IsInt({ message: 'initialStock must be an integer' })
  @Min(0)
  @Max(Number.MAX_SAFE_INTEGER, {
    message: `initialStock cannot exceed ${Number.MAX_SAFE_INTEGER}`,
  })
  @IsOptional()
  initialStock?: number;

  @IsArray()
  @IsOptional()
  @ValidateNested({ each: true })
  @Type(() => CreateVariantDto)
  variants?: CreateVariantDto[];

  @IsString()
  @IsOptional()
  description?: string;

  @IsString()
  @Matches(/^(https?:\/\/|[a-zA-Z0-9_\-\/]+\.(jpg|jpeg|png|webp|gif|svg)(\?.*)?$)/i, {
    message: 'image must be a valid URL or image path',
  })
  @IsOptional()
  image?: string;

  @IsArray()
  @IsString({ each: true })
  @Matches(/^(https?:\/\/|[a-zA-Z0-9_\-\/]+\.(jpg|jpeg|png|webp|gif|svg)(\?.*)?$)/i, {
    each: true,
    message: 'Each image must be a valid URL or image path',
  })
  @IsOptional()
  images?: string[];

  @IsArray()
  @IsString({ each: true })
  @Matches(/^(https?:\/\/|[a-zA-Z0-9_\-\/]+\.(jpg|jpeg|png|webp|gif|svg)(\?.*)?$)/i, {
    each: true,
    message: 'Each subImage must be a valid URL or image path',
  })
  @IsOptional()
  subImages?: string[];
}
