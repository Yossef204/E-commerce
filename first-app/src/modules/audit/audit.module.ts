import { Global, Module } from '@nestjs/common';
import { AuditLogMongoModule } from '../../shared/modules/audit-log.mongo.module';
import { AuditService } from './audit.service';
import { AuditController } from './audit.controller';
import { AuditLogInterceptor } from '../../common/interceptors/audit-log.interceptor';
import { AuditLogRepo } from '../../models/audit-log/audit-log.repository';

@Global()
@Module({
  imports: [AuditLogMongoModule],
  controllers: [AuditController],
  providers: [AuditService, AuditLogInterceptor],
  exports: [AuditService, AuditLogInterceptor, AuditLogMongoModule],
})
export class AuditModule {}
