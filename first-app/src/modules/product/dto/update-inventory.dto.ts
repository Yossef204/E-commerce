import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsString,
  Min,
} from 'class-validator';

export class UpdateInventoryDto {
  @IsString()
  @IsNotEmpty()
  sku: string;

  @IsInt()
  @Min(0)
  quantity: number;

  @IsIn(['ADD', 'SET'])
  @IsNotEmpty()
  operation: 'ADD' | 'SET';
}