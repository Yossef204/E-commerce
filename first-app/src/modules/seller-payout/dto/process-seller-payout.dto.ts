import { IsEnum, IsNotEmpty, IsOptional, IsString } from 'class-validator';

export class ProcessSellerPayoutDto {
  @IsNotEmpty({ message: 'إجراء المعالجة مطلوب' })
  @IsEnum(['APPROVE', 'REJECT'], { message: 'الإجراء يجب أن يكون إما APPROVE أو REJECT' })
  action: 'APPROVE' | 'REJECT';

  @IsOptional()
  @IsString()
  notes?: string;
}
