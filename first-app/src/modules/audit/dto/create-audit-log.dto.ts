import {
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsObject,
  IsString,
} from 'class-validator';
import { AuditActionEnum } from '../../../common/enums/audit-action.enum';

export class CreateAuditLogDto {
  @IsOptional()
  @IsString()
  actorId?: string | null;

  @IsOptional()
  @IsEnum(['USER', 'SYSTEM', 'WEBHOOK', 'ANONYMOUS'])
  actorType?: 'USER' | 'SYSTEM' | 'WEBHOOK' | 'ANONYMOUS';

  @IsNotEmpty()
  @IsEnum(AuditActionEnum)
  action: AuditActionEnum;

  @IsNotEmpty()
  @IsString()
  targetEntity: string;

  @IsNotEmpty()
  @IsString()
  targetId: string;

  @IsOptional()
  @IsObject()
  previousState?: Record<string, any>;

  @IsOptional()
  @IsObject()
  newState?: Record<string, any>;

  @IsOptional()
  @IsString()
  ipAddress?: string;

  @IsOptional()
  @IsString()
  tenantScope?: string;

  @IsOptional()
  @IsString()
  sellingEntityId?: string | null;

  @IsOptional()
  @IsString()
  idempotencyNamespace?: string;

  @IsOptional()
  @IsString()
  idempotencyKey?: string;

  @IsOptional()
  @IsString()
  correlationId?: string;

  @IsOptional()
  @IsString()
  origin?: string;

  @IsOptional()
  @IsString()
  hmacSignature?: string;

  @IsOptional()
  @IsString()
  keyVersion?: string;

  @IsOptional()
  @IsString()
  signatureAlgorithm?: string;

  @IsOptional()
  signedAt?: Date;
}
