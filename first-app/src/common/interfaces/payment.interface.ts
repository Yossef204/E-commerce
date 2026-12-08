import { Types } from 'mongoose';
import { PaymentMethodEnum } from '../enums/payment-method.enum';
import { PaymentStatusEnum } from '../enums/payment-status.enum';
import { EscrowStatusEnum } from '../enums/escrow-status.enum';
import { PayoutStatusEnum } from '../enums/payout-status.enum';

export interface IDuplicateCapture {
  providerTransactionId: string;
  amountCents: number;
  currency: string;
  capturedAt: Date;
  refundStatus:
    | 'REQUIRES_REFUND'
    | 'CLAIMED'
    | 'DISPATCHING'
    | 'DISPATCHING_LOCKED'
    | 'REFUND_PENDING'
    | 'REFUNDED'
    | 'VOIDED'
    | 'REFUND_FAILED'
    | 'MANUAL_REVIEW_REQUIRED'
    | 'RECONCILIATION_REQUIRED'
    | 'UNKNOWN';
  providerRefundId?: string;
  refundedAt?: Date;
  dispatchedAt?: Date;
  refundAttempts?: number;
  claimOwner?: string;
  claimExpiresAt?: Date;
  refundFencingToken?: number;
  refundHistory?: Array<{
    attempt: number;
    timestamp: Date;
    status: string;
    error?: string;
  }>;
  lastAttemptAt?: Date;
  lastError?: string;
  reason?: string;
  rawRefundResponse?: Record<string, any>;
  reconciliationEvidence?: Record<string, any>;
}

export interface IPayment {
  _id?: Types.ObjectId;
  mainOrderId: Types.ObjectId;
  customerId: Types.ObjectId;
  amount: number;
  currency: string;
  paymentMethod: PaymentMethodEnum;
  status: PaymentStatusEnum;
  transactionId: string;
  providerOrderId?: string;
  providerTransactionId?: string;
  activeAttemptId?: string;
  idempotencyKey: string;
  duplicateCaptures?: IDuplicateCapture[];
  providerMetadata?: Record<string, any>;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface IEscrowLedger {
  _id?: Types.ObjectId;
  mainOrderId?: Types.ObjectId;
  entityOrderId: Types.ObjectId;
  sellingEntityId: Types.ObjectId;
  grossAmount: number;
  subtotal?: number;
  commissionRate?: number;
  commissionPercentage?: number;
  commissionFixedFee?: number;
  platformFee: number;
  commissionAmount?: number;
  netAmount: number;
  status: EscrowStatusEnum;
  releasedAt?: Date;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface IVendorPayout {
  _id?: Types.ObjectId;
  sellingEntityId: Types.ObjectId;
  escrowIds: Types.ObjectId[];
  totalAmount: number;
  status: PayoutStatusEnum;
  payoutReference: string;
  processedAt?: Date;
  createdAt?: Date;
  updatedAt?: Date;
}
