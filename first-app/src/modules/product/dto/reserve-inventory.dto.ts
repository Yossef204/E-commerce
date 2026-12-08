import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsInt, IsNotEmpty, IsString, Max, Min } from 'class-validator';

export class ReserveInventoryDto {
  @ApiProperty({
    description: 'Variant SKU to reserve inventory stock for',
    example: 'SKU-SHIRT-BLK-M',
  })
  @IsString()
  @IsNotEmpty({ message: 'SKU must not be empty' })
  sku: string;

  @ApiProperty({
    description: 'Quantity of stock to reserve (must be a positive safe integer)',
    example: 2,
    type: Number,
    minimum: 1,
    maximum: Number.MAX_SAFE_INTEGER,
  })
  @Transform(({ value }) => {
    if (typeof value === 'number') {
      return value;
    }
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (/^-?\d+$/.test(trimmed) || /^-?\d+\.\d+$/.test(trimmed)) {
        return Number(trimmed);
      }
      return NaN;
    }
    // Strict type rejection: booleans, arrays, objects, null, undefined coerce to NaN
    return NaN;
  })
  @IsInt({ message: 'Quantity must be an integer' })
  @Min(1, { message: 'Quantity must be at least 1' })
  @Max(Number.MAX_SAFE_INTEGER, {
    message: `Quantity must not exceed ${Number.MAX_SAFE_INTEGER}`,
  })
  quantity: number;
}
