/**
 * Origin Validator Utility (SEC-05 Hardening)
 * Strict validation and single target origin resolution for cross-window browser messaging (postMessage).
 */

export interface ValidateOriginOptions {
  isProduction?: boolean;
  allowLocalhostInDev?: boolean;
}

export class OriginValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OriginValidationError';
  }
}

/**
 * Validates and extracts canonical origin (scheme://hostname[:port]) from raw URL or origin string.
 * Strictly enforces HTTPS in production, rejects wildcard '*', and rejects malformed formats.
 * Rejects configuration values containing paths, queries, fragments, credentials, or unsupported protocols.
 * Does NOT silently strip invalid URL components.
 */
export function validateFrontendOrigin(
  rawOrigin: string | undefined | null,
  options: ValidateOriginOptions = {},
): string {
  const isProduction =
    options.isProduction !== undefined
      ? options.isProduction
      : process.env.NODE_ENV === 'production';

  if (!rawOrigin || typeof rawOrigin !== 'string' || !rawOrigin.trim()) {
    if (isProduction) {
      throw new OriginValidationError(
        'Missing required FRONTEND_URL or FRONTEND_ORIGIN configuration in production environment',
      );
    }
    // Safe default for local development / testing
    return 'http://localhost:5173';
  }

  const trimmed = rawOrigin.trim();

  // 1. Strictly reject wildcard
  if (trimmed === '*' || trimmed.includes('*')) {
    throw new OriginValidationError(
      'Wildcard origin "*" is strictly prohibited for payment postMessage target origin (SEC-05)',
    );
  }

  // 2. Parse as valid URL
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(trimmed);
  } catch {
    throw new OriginValidationError(
      `Malformed origin configuration: "${trimmed}" is not a valid absolute URL`,
    );
  }

  // 3. Reject credentials, queries, fragments, and paths (do NOT silently strip)
  if (parsedUrl.username || parsedUrl.password) {
    throw new OriginValidationError(
      `Origin must not contain user credentials: "${trimmed}"`,
    );
  }

  if (parsedUrl.search) {
    throw new OriginValidationError(
      `Origin must not contain query parameters: "${trimmed}"`,
    );
  }

  if (parsedUrl.hash) {
    throw new OriginValidationError(
      `Origin must not contain fragment/hash: "${trimmed}"`,
    );
  }

  // Standard URL parser sets pathname to '/' if only domain is given.
  // If input string has a non-root path (e.g. /checkout, /app), reject it!
  if (parsedUrl.pathname && parsedUrl.pathname !== '/') {
    throw new OriginValidationError(
      `Origin must not contain path components: "${trimmed}"`,
    );
  }

  // 4. Scheme enforcement
  if (isProduction) {
    if (parsedUrl.protocol !== 'https:') {
      throw new OriginValidationError(
        `Insecure scheme: Production FRONTEND_ORIGIN must use HTTPS (received "${parsedUrl.protocol}")`,
      );
    }

    const host = parsedUrl.hostname.toLowerCase();
    if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '0.0.0.0') {
      throw new OriginValidationError(
        `Localhost origin "${host}" is strictly prohibited in production environment`,
      );
    }
  } else {
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      throw new OriginValidationError(
        `Invalid scheme "${parsedUrl.protocol}": Origin must use http: or https:`,
      );
    }
  }

  // 5. Return exact canonical origin: scheme://host[:port]
  return parsedUrl.origin;
}

/**
 * Resolves exactly ONE canonical target origin for the payment callback session.
 * Never broadcasts to an allowlist of multiple origins.
 * Never derives from request headers, Referer, query params, or webhook body.
 */
export function resolveSessionTargetOrigin(
  configuredPrimaryOrigin: string | undefined | null,
  options: ValidateOriginOptions = {},
): string {
  return validateFrontendOrigin(configuredPrimaryOrigin, options);
}

/**
 * Parses and validates a comma-separated or array list of allowed frontend origins.
 * Ensures each item meets the strict origin validation standard.
 */
export function parseAndValidateAllowedOrigins(
  rawOrigins: string | string[] | undefined | null,
  options: ValidateOriginOptions = {},
): string[] {
  const isProduction =
    options.isProduction !== undefined
      ? options.isProduction
      : process.env.NODE_ENV === 'production';

  if (!rawOrigins || (Array.isArray(rawOrigins) && rawOrigins.length === 0)) {
    if (isProduction) {
      throw new OriginValidationError(
        'Missing required FRONTEND_URL or ALLOWED_FRONTEND_ORIGINS in production environment',
      );
    }
    return ['http://localhost:5173'];
  }

  const list = Array.isArray(rawOrigins)
    ? rawOrigins
    : rawOrigins
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);

  if (list.length === 0) {
    if (isProduction) {
      throw new OriginValidationError(
        'No valid origins configured in ALLOWED_FRONTEND_ORIGINS',
      );
    }
    return ['http://localhost:5173'];
  }

  const validatedSet = new Set<string>();
  for (const item of list) {
    const origin = validateFrontendOrigin(item, options);
    validatedSet.add(origin);
  }

  return Array.from(validatedSet);
}
