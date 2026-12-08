import { IsNotEmpty, IsOptional, IsString } from 'class-validator';

export class ConfirmCashRefundDto {
  @IsString()
  @IsNotEmpty()
  receiptNumber: string;

  @IsString()
  @IsOptional()
  notes?: string;
}
