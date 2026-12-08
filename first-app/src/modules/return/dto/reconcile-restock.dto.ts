import { IsIn, IsInt, IsMongoId, IsNotEmpty, IsOptional, IsString, Min } from 'class-validator';

export class ReconcileRestockDto {
  @IsIn(['MANUALLY_RESTOCKED', 'RETIRED_CUSTODY', 'DISCARD'])
  @IsNotEmpty()
  action: 'MANUALLY_RESTOCKED' | 'RETIRED_CUSTODY' | 'DISCARD';

  @IsString()
  @IsNotEmpty()
  notes: string;

  @IsMongoId()
  @IsOptional()
  auditReference?: string;

  @IsInt({ message: 'verifiedStockCount must be an integer' })
  @Min(0, { message: 'verifiedStockCount must be a non-negative integer' })
  @IsOptional()
  verifiedStockCount?: number;
}
