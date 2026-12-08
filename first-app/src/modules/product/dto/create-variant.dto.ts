import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Max,
  Min,
} from 'class-validator';

export class CreateVariantDto {
  @ApiProperty({
    description: 'Unique Stock Keeping Unit (immutable once created)',
    example: 'TSHIRT-RED-L',
  })
  @IsString()
  @IsNotEmpty()
  sku: string;

  @ApiProperty({
    description: 'Price of the variant in the base currency',
    example: 199.99,
    minimum: 0,
  })
  @IsNumber()
  @Min(0)
  price: number;

  @ApiProperty({
    description:
      'Initial stock quantity. Seeds availableStock upon variant creation only. Ignored during updates to existing variants (to adjust inventory for existing variants, use dedicated inventory endpoints such as PATCH /products/:id/inventory/:sku).',
    example: 50,
    minimum: 0,
  })
  @IsInt({ message: 'initialStock must be an integer' })
  @Min(0)
  @Max(Number.MAX_SAFE_INTEGER, {
    message: `initialStock cannot exceed ${Number.MAX_SAFE_INTEGER}`,
  })
  initialStock: number;

  @ApiPropertyOptional({
    description: 'Key-value attributes defining variant properties (e.g. color, size)',
    example: { color: 'red', size: 'L' },
  })
  @IsOptional()
  @IsObject()
  attributes?: Record<string, string>;

  @ApiPropertyOptional({
    description: 'Whether the variant is active and available for purchase',
    example: true,
    default: true,
  })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}
