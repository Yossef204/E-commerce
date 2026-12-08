import apiClient from './client';
import type {
  MyVerificationStatusResponse,
  RequestUploadUrlPayload,
  RequestUploadUrlResponse,
  ConfirmUploadPayload,
  ConfirmUploadResponse,
  DocumentViewResponse,
  PendingQueueResponse,
  ReviewDocumentPayload,
  ReviewDocumentResponse,
} from '../types/verification';

export const verificationApi = {
  /**
   * Retrieves the current merchant/company verification status.
   */
  async getMyStatus(): Promise<MyVerificationStatusResponse> {
    const response = await apiClient.get<MyVerificationStatusResponse>(
      '/verification-documents/my-status',
    );
    return response.data;
  },

  /**
   * Requests a deterministic presigned S3 PUT upload URL.
   */
  async requestUploadUrl(
    payload: RequestUploadUrlPayload,
  ): Promise<RequestUploadUrlResponse> {
    const response = await apiClient.post<RequestUploadUrlResponse>(
      '/verification-documents/upload-request',
      payload,
    );
    return response.data;
  },

  /**
   * Directly uploads binary file to S3 using presigned PUT URL.
   * Uses standard fetch to prevent attaching backend Authorization Bearer headers.
   */
  async uploadFileToS3(
    uploadUrl: string,
    file: File | Blob,
    mimeType: string,
  ): Promise<void> {
    const response = await fetch(uploadUrl, {
      method: 'PUT',
      headers: {
        'Content-Type': mimeType,
      },
      body: file,
    });

    if (!response.ok) {
      throw new Error(
        `Failed to upload document to storage provider (HTTP ${response.status})`,
      );
    }
  },

  /**
   * Confirms successful upload to S3 and queues document for review.
   */
  async confirmUpload(
    payload: ConfirmUploadPayload,
  ): Promise<ConfirmUploadResponse> {
    const response = await apiClient.post<ConfirmUploadResponse>(
      '/verification-documents/confirm',
      payload,
    );
    return response.data;
  },

  /**
   * Complete multi-step upload pipeline:
   * 1. requestUploadUrl -> 2. S3 PUT -> 3. confirmUpload
   */
  async uploadAndConfirmDocument(
    documentType: RequestUploadUrlPayload['documentType'],
    file: File,
  ): Promise<ConfirmUploadResponse> {
    // 1. Request presigned URL
    const presigned = await this.requestUploadUrl({
      documentType,
      fileName: file.name,
      fileSize: file.size,
      mimeType: file.type || 'application/octet-stream',
    });

    // 2. Direct upload to S3
    await this.uploadFileToS3(presigned.uploadUrl, file, file.type);

    // 3. Confirm with backend
    const confirmed = await this.confirmUpload({
      documentType,
      storageKey: presigned.storageKey,
      originalFileName: file.name,
      fileSize: file.size,
      mimeType: file.type || 'application/octet-stream',
    });

    return confirmed;
  },

  /**
   * Fetches short-lived presigned GET view URL for a document.
   */
  async getDocumentViewUrl(documentId: string): Promise<DocumentViewResponse> {
    const response = await apiClient.get<any>(
      `/verification-documents/${documentId}/view`,
    );
    const data = response.data?.data || response.data;
    return data;
  },

  /**
   * Retrieves pending verification review queue (Super Admin only).
   */
  async getPendingQueue(params?: {
    page?: number;
    limit?: number;
    documentType?: string;
    ownerType?: string;
    status?: string;
  }): Promise<PendingQueueResponse> {
    const response = await apiClient.get<any>(
      '/verification-documents/pending-queue',
      { params },
    );
    return response.data?.data || response.data;
  },

  /**
   * Retrieves all verification documents for compliance review (Admin & Super Admin).
   */
  async getAllAdminQueue(params?: {
    page?: number;
    limit?: number;
    documentType?: string;
    ownerType?: string;
    status?: string;
  }): Promise<PendingQueueResponse> {
    const response = await apiClient.get<any>(
      '/verification-documents/admin/all',
      { params },
    );
    return response.data?.data || response.data;
  },

  /**
   * Reviews a submitted verification document (Super Admin only).
   */
  async reviewDocument(
    documentId: string,
    payload: ReviewDocumentPayload & { status?: string },
  ): Promise<ReviewDocumentResponse> {
    const status =
      payload.status ||
      (payload.action === 'APPROVE' ? 'APPROVED' : payload.action === 'REJECT' ? 'REJECTED' : undefined);
    const body = {
      ...payload,
      status,
    };
    const response = await apiClient.patch<any>(
      `/verification-documents/${documentId}/review`,
      body,
    );
    return response.data?.data || response.data;
  },
};

export default verificationApi;
