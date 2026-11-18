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
 * Extracts and canonicalizes trusted payment callback origins from frontend environment.
 * Strictly trusts ONLY the backend callback origin executing the postMessage inside the iframe.
 * Does NOT include the frontend's own origin in the trusted sender list.
 */
export function getTrustedPaymentOrigins(): string[] {
  const envCallbackOrigin = (import.meta.env?.VITE_PAYMENT_CALLBACK_ORIGIN || '').trim();
  const apiBase = (import.meta.env?.VITE_API_BASE_URL || '').trim();

  const candidates = [envCallbackOrigin, apiBase].filter(Boolean);
  const origins = new Set<string>();

  for (const candidate of candidates) {
    try {
      const parsed = new URL(candidate);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        // Enforce canonical origin: scheme://host[:port]
        origins.add(parsed.origin);
      }
    } catch {
      // ignore invalid URLs in candidate list
    }
  }

  // Include backend local server origin in development mode if none set
  if (import.meta.env?.DEV) {
    origins.add('http://localhost:3000');
    origins.add('http://127.0.0.1:3000');
  }

  // Fallback to local 3000 if no origins were successfully parsed
  if (origins.size === 0) {
    origins.add('http://localhost:3000');
  }

  return Array.from(origins);
}

/**
 * Checks whether the incoming event origin strictly matches the configured trusted origin(s).
 * Strictly avoids substring, regex, prefix, or suffix matching.
 */
export function isAllowedOrigin(origin: string, allowedOrigins: string[]): boolean {
  if (!origin || typeof origin !== 'string') return false;
  return allowedOrigins.includes(origin);
}
