import { ApiPropertyOptional, OmitType } from '@nestjs/swagger';
import { IsInt, IsMongoId, IsNumber, IsOptional, Max, Min } from 'class-validator';
import { CreateVariantDto } from './create-variant.dto';

export class UpdateVariantDto extends OmitType(CreateVariantDto, ['initialStock'] as const) {
  @ApiPropertyOptional({
    description:
      'Existing variant MongoDB ObjectId (omit for new variant or legacy SKU match)',
    example: '60d5ec49f1b2c8b1f8c8e1a1',
  })
  @IsOptional()
  @IsMongoId({ message: 'Variant _id must be a valid MongoDB ObjectId' })
  _id?: string;

  @ApiPropertyOptional({
    description:
      'Initial stock quantity (creation-only; ignored during updates to existing variants)',
    example: 50,
    minimum: 0,
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(Number.MAX_SAFE_INTEGER)
  initialStock?: number;
}
