import { ClientSession } from 'mongoose';

export type SellingEntityWorkflowOrigin =
  | 'ADMIN_MANUAL'
  | 'KYC_VERIFICATION'
  | 'KYC_RESUBMISSION';

export interface InternalStatusUpdateOptions {
  /**
   * Trusted verification flag set exclusively by internal KYC reconciliation workflow.
   * Forbidden from public HTTP DTOs.
   */
  isVerified?: boolean;

  /**
   * Timestamp when verification was confirmed.
   * Forbidden from public HTTP DTOs.
   */
  verifiedAt?: Date | null;

  /**
   * Source workflow triggering status transition.
   * - 'ADMIN_MANUAL': Public administrative endpoint (Default if omitted).
   * - 'KYC_VERIFICATION': Automated reconciliation upon compliance review of required documents.
   * - 'KYC_RESUBMISSION': Merchant document re-upload after rejection.
   */
  workflowOrigin?: SellingEntityWorkflowOrigin;

  /**
   * Optional active MongoDB ClientSession for participating in parent atomic transactions.
   */
  session?: ClientSession;
}
