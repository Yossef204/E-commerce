import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsString,
  Max,
  Min,
} from 'class-validator';

export class UpdateInventoryDto {
  @IsString()
  @IsNotEmpty()
  sku: string;

  @IsInt()
  @Min(0)
  @Max(Number.MAX_SAFE_INTEGER)
  quantity: number;

  @IsIn(['ADD', 'SET'])
  @IsNotEmpty()
  operation: 'ADD' | 'SET';
}