import { Injectable, Inject, BadRequestException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import {
  STORAGE_PROVIDER,
  IUploadProvider,
  PresignedUrlOptions,
  PresignedUrlResponse,
  PresignedPutOptions,
  PresignedGetOptions,
  HeadObjectResult,
} from './providers/upload.providers.interface';

@Injectable()
export class FileUploadsService {
  constructor(
    @Inject(STORAGE_PROVIDER)
    private readonly iUploadProvider: IUploadProvider,
  ) {}

  async getPresignedUrl(
    options: PresignedUrlOptions,
  ): Promise<PresignedUrlResponse> {
    return this.iUploadProvider.generatePresignedUploadUrl(options);
  }

  async generatePresignedPutUrl(
    options: PresignedPutOptions,
  ): Promise<string> {
    if (!this.iUploadProvider.generatePresignedPutUrl) {
      throw new BadRequestException('Storage provider does not support presigned PUT uploads');
    }
    return this.iUploadProvider.generatePresignedPutUrl(options);
  }

  async generatePresignedGetUrl(
    options: PresignedGetOptions,
  ): Promise<string> {
    if (!this.iUploadProvider.generatePresignedGetUrl) {
      throw new BadRequestException('Storage provider does not support presigned GET URLs');
    }
    return this.iUploadProvider.generatePresignedGetUrl(options);
  }

  async headObject(key: string): Promise<HeadObjectResult | null> {
    if (!this.iUploadProvider.headObject) {
      throw new BadRequestException('Storage provider does not support headObject validation');
    }
    return this.iUploadProvider.headObject(key);
  }

  generateVerificationDocKey(
    ownerType: string,
    ownerId: string,
    documentType: string,
    extension: string,
  ): string {
    const timestamp = Date.now();
    const uuid = randomUUID();
    const cleanExt = extension.replace(/^\./, '').toLowerCase();
    return `verification-docs/${ownerType}/${ownerId}/${documentType}/${timestamp}_${uuid}.${cleanExt}`;
  }

  async deleteFile(fileKey: string): Promise<void> {
    return this.iUploadProvider.deleteFile(fileKey);
  }
}
