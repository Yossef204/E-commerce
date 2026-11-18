import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  DeleteObjectCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { randomUUID } from 'crypto';
import {
  IUploadProvider,
  PresignedUrlOptions,
  PresignedUrlResponse,
  PresignedPutOptions,
  PresignedGetOptions,
  HeadObjectResult,
} from './upload.providers.interface';

@Injectable()
export class S3StorageProvider implements IUploadProvider {
  private readonly bucketName: string;
  private readonly region: string;
  private readonly s3Client: S3Client;
  private readonly logger = new Logger(S3StorageProvider.name);

  constructor(private readonly configService: ConfigService) {
    const s3Config = this.configService.get('s3') || {};
    this.region = (s3Config.region as string) || 'us-east-1';
    this.bucketName = (s3Config.bucket as string) || 'test-bucket';

    this.s3Client = new S3Client({
      region: this.region,
      credentials: {
        accessKeyId: (s3Config.access as string) || 'mock_access',
        secretAccessKey: (s3Config.secret as string) || 'mock_secret',
      },
    });
  }

  async generatePresignedUploadUrl(
    options: PresignedUrlOptions,
  ): Promise<PresignedUrlResponse> {
    const extension = options.fileName.split('.').pop();
    const folderPath = options.folder ? `${options.folder}/` : '';
    const fileKey = `${folderPath}${randomUUID()}.${extension}`;

    const command = new PutObjectCommand({
      Bucket: this.bucketName,
      Key: fileKey,
      ContentType: options.contentType,
    });

    const uploadUrl = await getSignedUrl(this.s3Client, command, {
      expiresIn: options.expiresInSeconds ?? 900, // 15 دقيقة افتراضياً
    });

    const publicUrl = `https://${this.bucketName}.s3.${this.region}.amazonaws.com/${fileKey}`;

    return { uploadUrl, fileKey, publicUrl };
  }

  async generatePresignedPutUrl(
    options: PresignedPutOptions,
  ): Promise<string> {
    const command = new PutObjectCommand({
      Bucket: this.bucketName,
      Key: options.key,
      ContentType: options.contentType,
    });

    return getSignedUrl(this.s3Client, command, {
      expiresIn: options.expiresInSeconds ?? 900,
    });
  }

  async generatePresignedGetUrl(
    options: PresignedGetOptions,
  ): Promise<string> {
    const command = new GetObjectCommand({
      Bucket: this.bucketName,
      Key: options.key,
    });

    return getSignedUrl(this.s3Client, command, {
      expiresIn: options.expiresInSeconds ?? 900,
    });
  }

  async headObject(key: string): Promise<HeadObjectResult | null> {
    try {
      const command = new HeadObjectCommand({
        Bucket: this.bucketName,
        Key: key,
      });

      const response = await this.s3Client.send(command);
      return {
        contentLength: response.ContentLength,
        contentType: response.ContentType,
        eTag: response.ETag,
      };
    } catch (error: any) {
      if (
        error.name === 'NotFound' ||
        error.$metadata?.httpStatusCode === 404 ||
        error.name === 'NoSuchKey'
      ) {
        return null;
      }
      this.logger.error(`Error in headObject for key ${key}: ${error.message}`, error.stack);
      throw error;
    }
  }

  async deleteFile(fileKey: string): Promise<void> {
    try {
      const command = new DeleteObjectCommand({
        Bucket: this.bucketName,
        Key: fileKey,
      });

      await this.s3Client.send(command);
      this.logger.log(`File deleted successfully from S3: ${fileKey}`);
    } catch (error) {
      this.logger.error(`Error deleting file from S3: ${fileKey}`, error);
      throw error;
    }
  }
}
