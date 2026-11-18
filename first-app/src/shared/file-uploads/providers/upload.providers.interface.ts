export interface PresignedUrlOptions {
  fileName: string;
  contentType: string;
  folder?: string;
  expiresInSeconds?: number;
}

export interface PresignedUrlResponse {
  uploadUrl: string;
  fileKey: string;
  publicUrl: string;
}

export interface PresignedPutOptions {
  key: string;
  contentType: string;
  expiresInSeconds?: number;
}

export interface PresignedGetOptions {
  key: string;
  expiresInSeconds?: number;
}

export interface HeadObjectResult {
  contentLength?: number;
  contentType?: string;
  eTag?: string;
}

export interface IUploadProvider {
  generatePresignedUploadUrl(
    options: PresignedUrlOptions,
  ): Promise<PresignedUrlResponse>;
  deleteFile(fileKey: string): Promise<void>;
  deleteFiles?(fileKeys: string[]): Promise<void>;
  generatePresignedPutUrl?(options: PresignedPutOptions): Promise<string>;
  generatePresignedGetUrl?(options: PresignedGetOptions): Promise<string>;
  headObject?(key: string): Promise<HeadObjectResult | null>;
}

export const STORAGE_PROVIDER = 'STORAGE_PROVIDER';
