import { Module, forwardRef } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { VerificationDocumentController } from './verification-document.controller';
import { VerificationDocumentService } from './verification-document.service';
import { VerificationDocumentMongoModule } from '../../shared/modules/verification-document.mongo.module';
import { UserMongoModule } from '../../shared/modules/user.mongo.module';
import { SellingEntityMongoModule } from '../../shared/modules/selling-entity.mongo.module';
import { FileUploadsModule } from '../../shared/file-uploads/file-uploads.module';
import { AuditModule } from '../audit/audit.module';
import { SellingEntityModule } from '../selling-entity/selling-entity.module';

@Module({
  imports: [
    ConfigModule,
    VerificationDocumentMongoModule,
    UserMongoModule,
    SellingEntityMongoModule,
    FileUploadsModule,
    AuditModule,
    forwardRef(() => SellingEntityModule),
  ],
  controllers: [VerificationDocumentController],
  providers: [VerificationDocumentService],
  exports: [VerificationDocumentService, VerificationDocumentMongoModule],
})
export class VerificationDocumentModule {}
