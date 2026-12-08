export type VerificationDocumentType =
  | 'NATIONAL_ID_FRONT'
  | 'NATIONAL_ID_BACK'
  | 'COMMERCIAL_REGISTER';

export type VerificationDocumentStatus =
  | 'PENDING_REVIEW'
  | 'APPROVED'
  | 'REJECTED'
  | 'SUPERSEDED';

export type VerificationOwnerType = 'USER' | 'COMPANY';

export type ReviewAction = 'APPROVE' | 'REJECT';

export interface DocumentStatusItem {
  documentType: VerificationDocumentType;
  status: VerificationDocumentStatus;
  version: number;
  reviewedAt?: string | null;
  rejectionReason?: string | null;
  isLatest: boolean;
  documentId: string;
}

export interface UserVerificationStatus {
  isVerified: boolean;
  documents: DocumentStatusItem[];
}

export interface CompanyVerificationStatus {
  companyId: string;
  isVerified: boolean;
  documents: DocumentStatusItem[];
}

export interface MyVerificationStatusResponse {
  userVerification: UserVerificationStatus;
  companyVerification?: CompanyVerificationStatus;
  entityStatus?: string;
  entityType?: 'INDEPENDENT_SELLER' | 'COMPANY' | string;
  sellingEntityId?: string;
}

export interface RequestUploadUrlPayload {
  documentType: VerificationDocumentType;
  fileName: string;
  fileSize: number;
  mimeType: string;
}

export interface RequestUploadUrlResponse {
  uploadUrl: string;
  storageKey: string;
  expiresIn: number;
  ownerType: VerificationOwnerType;
  ownerId: string;
  documentType: VerificationDocumentType;
}

export interface ConfirmUploadPayload {
  documentType: VerificationDocumentType;
  storageKey: string;
  originalFileName: string;
  fileSize: number;
  mimeType: string;
}

export interface ConfirmUploadResponse {
  success: boolean;
  message: string;
  document: {
    _id: string;
    ownerType: VerificationOwnerType;
    ownerId: string;
    documentType: VerificationDocumentType;
    status: VerificationDocumentStatus;
    version: number;
    submittedAt: string;
  };
}

export interface DocumentViewResponse {
  viewUrl: string;
  expiresIn: number;
  documentType: VerificationDocumentType;
  status: VerificationDocumentStatus;
  version: number;
}

export interface PendingQueueItem {
  _id: string;
  ownerType: VerificationOwnerType;
  ownerId: string;
  documentType: VerificationDocumentType;
  status: VerificationDocumentStatus;
  version: number;
  originalFileName: string;
  fileSizeBytes: number;
  mimeType: string;
  submittedAt: string;
  createdAt: string;
  storageKey?: string;
  ownerDetails?: {
    userName?: string;
    name?: string;
    email?: string;
    phoneNumber?: string;
    phone?: string;
    role?: string;
    sellingEntityId?: string;
    tradeName?: string;
    sellerFullName?: string;
    companyLegalName?: string;
    type?: string;
    entityType?: string;
    entityStatus?: string;
    commercialRegister?: string;
    taxNumber?: string;
  };
}

export interface PendingQueueResponse {
  items: PendingQueueItem[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export interface ReviewDocumentPayload {
  action: ReviewAction;
  rejectionReason?: string;
}

export interface ReviewDocumentResponse {
  _id: string;
  status: VerificationDocumentStatus;
  reviewedBy: string;
  reviewedAt: string;
  rejectionReason?: string | null;
}
