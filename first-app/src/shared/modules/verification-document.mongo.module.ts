import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import {
  VerificationDocument,
  VerificationDocumentSchema,
} from '../../models/verification-document/verification-document.schema';
import { VerificationDocumentRepo } from '../../models/verification-document/verification-document.repository';

@Module({
  imports: [
    MongooseModule.forFeature([
      {
        name: VerificationDocument.name,
        schema: VerificationDocumentSchema,
      },
    ]),
  ],
  providers: [VerificationDocumentRepo],
  exports: [MongooseModule, VerificationDocumentRepo],
})
export class VerificationDocumentMongoModule {}
