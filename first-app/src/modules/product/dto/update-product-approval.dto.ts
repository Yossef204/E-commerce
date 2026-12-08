import { IsEnum, IsNotEmpty, IsOptional, IsString } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ProductApprovalStatusEnum } from '../../../common/enums/product-approval-status.enum';

export class UpdateProductApprovalDto {
  @ApiProperty({
    description: 'Product approval status',
    enum: ProductApprovalStatusEnum,
    example: ProductApprovalStatusEnum.APPROVED,
  })
  @IsEnum(ProductApprovalStatusEnum)
  @IsNotEmpty()
  approvalStatus: ProductApprovalStatusEnum;

  @ApiPropertyOptional({
    description: 'Mandatory reason when rejecting a product',
    example: 'المنتج غير مطابق للمواصفات المطلوبة',
  })
  @IsOptional()
  @IsString()
  rejectionReason?: string;
}
