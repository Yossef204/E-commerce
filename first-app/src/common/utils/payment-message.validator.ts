/**
 * Payment Message & Origin Validator (SEC-05 Hardening)
 * Strict validation of cross-window postMessage payloads and sender origins for Paymob iFrame callbacks.
 */

export interface PaymentCompletedMessage {
  type: 'PAYMOB_PAYMENT_COMPLETED';
  orderIdentifier: string;
  attemptId: string;
  isAuthoritative: false;
  success?: boolean;
}

export interface ValidationResult {
  valid: boolean;
  message?: PaymentCompletedMessage;
  reason?: string;
}

/**
 * Validates the runtime shape of incoming payment messages.
 * Requires strictly: type, orderIdentifier (string), attemptId (string), isAuthoritative (false).
 * Rejects unexpected types, non-boolean success values (when supplied), missing attemptId/orderIdentifier,
 * or claims of authoritative fulfillment.
 */
export function validatePaymentCompletedMessage(data: any): ValidationResult {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { valid: false, reason: 'Payload must be a non-null object' };
  }

  if (data.type !== 'PAYMOB_PAYMENT_COMPLETED') {
    return { valid: false, reason: `Unexpected message type: ${data.type}` };
  }

  if (data.success !== undefined && typeof data.success !== 'boolean') {
    return { valid: false, reason: 'Field "success" must be a boolean when present' };
  }

  const orderIdentifier =
    typeof data.orderIdentifier === 'string' && data.orderIdentifier.trim()
      ? data.orderIdentifier.trim()
      : typeof data.orderId === 'string' && data.orderId.trim()
        ? data.orderId.trim()
        : '';

  if (!orderIdentifier) {
    return {
      valid: false,
      reason: 'Missing or empty order identifier in payload',
    };
  }

  // SEC-05 & SEC-06: Strict attempt identifier validation
  const attemptId =
    typeof data.attemptId === 'string' && data.attemptId.trim()
      ? data.attemptId.trim()
      : '';

  if (!attemptId) {
    return {
      valid: false,
      reason: 'Missing or empty attemptId in payload',
    };
  }

  if (data.isAuthoritative !== false) {
    return {
      valid: false,
      reason: 'Field "isAuthoritative" must be explicitly false (notification only)',
    };
  }

  return {
    valid: true,
    message: {
      type: 'PAYMOB_PAYMENT_COMPLETED',
      orderIdentifier,
      attemptId,
      isAuthoritative: false,
      success: data.success !== false,
    },
  };
}

/**
 * Checks whether the incoming event origin strictly matches the configured trusted origin(s).
 * Strictly avoids substring, regex, prefix, or suffix matching.
 */
export function isAllowedOrigin(origin: string, allowedOrigins: string[]): boolean {
  if (!origin || typeof origin !== 'string') return false;
  return allowedOrigins.includes(origin);
}
