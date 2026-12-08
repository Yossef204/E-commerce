import { ForbiddenException, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, SaveOptions } from 'mongoose';
import { AbstractRepo } from '../abstract.repository';
import { AuditLog, TAuditLog } from './audit-log.schema';

const AUDIT_WRITE_CAPABILITY = Symbol('AUDIT_WRITE_CAPABILITY');

export function acquireAuditWriteCapability(caller: unknown): symbol {
  if (!caller || typeof caller !== 'object' || caller.constructor?.name !== 'AuditService') {
    throw new ForbiddenException('Only AuditService may acquire the audit write capability.');
  }
  return AUDIT_WRITE_CAPABILITY;
}

@Injectable()
export class AuditLogRepo extends AbstractRepo<TAuditLog> {
  constructor(@InjectModel(AuditLog.name) auditLogModel: Model<TAuditLog>) {
    super(auditLogModel);
  }

  override async create(
    data: Partial<TAuditLog>,
    options?: SaveOptions & { _auditCapability?: symbol },
  ): Promise<TAuditLog> {
    if (options?._auditCapability !== AUDIT_WRITE_CAPABILITY) {
      throw new ForbiddenException(
        'Direct AuditLogRepo.create is prohibited; use AuditService.logAction.',
      );
    }
    const { _auditCapability: _, ...saveOptions } = options;
    return super.create(data, saveOptions);
  }

  override async updateOne(): Promise<any> {
    throw new ForbiddenException('AuditLog records are immutable and cannot be updated.');
  }

  override async updateMany(): Promise<any> {
    throw new ForbiddenException('AuditLog records are immutable and cannot be updated.');
  }

  override async deleteOne(): Promise<any> {
    throw new ForbiddenException('AuditLog records are immutable and cannot be deleted.');
  }

  override async deleteMany(): Promise<any> {
    throw new ForbiddenException('AuditLog records are immutable and cannot be deleted.');
  }

  async findOneAndUpdate(): Promise<any> {
    throw new ForbiddenException('AuditLog records are immutable and cannot be updated.');
  }

  async replaceOne(): Promise<any> {
    throw new ForbiddenException('AuditLog records are immutable and cannot be replaced.');
  }

  async findOneAndReplace(): Promise<any> {
    throw new ForbiddenException('AuditLog records are immutable and cannot be replaced.');
  }

  async bulkWrite(): Promise<any> {
    throw new ForbiddenException('AuditLog records are immutable and bulk write operations are prohibited.');
  }

  async findOneAndDelete(): Promise<any> {
    throw new ForbiddenException('AuditLog records are immutable and cannot be deleted.');
  }
}
