import { BadRequestException } from '@nestjs/common';

/**
 * Currency configuration metadata: minor unit exponents
 * EGP, USD, EUR: 2 decimal places (cents / piastres)
 * JPY: 0, KWD: 3 decimal places
 */
export const SUPPORTED_CURRENCY_EXPONENTS: Record<string, number> = {
  EGP: 2,
  USD: 2,
  EUR: 2,
};

export interface MonetaryValidationResult {
  amountCents: number;
  decimalAmount: number;
  currency: string;
}

/**
 * Financial Precision Utility
 *
 * Guarantees:
 * 1. Strictly rejects non-finite, NaN, negative, zero, and out-of-safe-integer bounds.
 * 2. Enforces currency minor-unit exponent (2 for EGP, USD, EUR).
 * 3. Rejects unsupported precision (>2 decimal places) instead of silently rounding with toFixed().
 * 4. Converts decimal currency to integer minor units (cents) via deterministic string parsing,
 *    eliminating IEEE-754 floating-point multiplication errors (e.g. 19.99 * 100 = 1998.9999999999998).
 * 5. Strictly normalizes:
 *    - Leading zeros: e.g. "00100.50" -> integer part "100", minor units 10050.
 *    - Plus signs: e.g. "+100" -> normalized to "100", minor units 10000.
 *    - Whitespace: leading/trailing trimmed; empty, whitespace-only, or internal whitespace rejected.
 *    - Trailing decimal separators: e.g. "100." -> fractional "00", minor units 10000.
 *    - Leading decimal separators: e.g. ".50" -> integer "0", minor units 50.
 * 6. Asserts Number.isSafeInteger on the computed minor units and validates against Number.MAX_SAFE_INTEGER
 *    (Max safe EGP = 90,071,992,547,409.91; 90,071,992,547,409.92 rejected).
 */
export function validateMonetaryAmount(
  amount: number | string,
  currency = 'EGP',
): MonetaryValidationResult {
  const normCurrency = (currency || 'EGP').trim().toUpperCase();
  const exponent = SUPPORTED_CURRENCY_EXPONENTS[normCurrency];

  if (exponent === undefined) {
    throw new BadRequestException(
      `Unsupported financial currency "${currency}". Supported currencies: ${Object.keys(SUPPORTED_CURRENCY_EXPONENTS).join(', ')}`,
    );
  }

  if (amount === undefined || amount === null) {
    throw new BadRequestException('Monetary amount is required');
  }

  let strAmount: string;

  if (typeof amount === 'number') {
    if (!Number.isFinite(amount) || isNaN(amount)) {
      throw new BadRequestException(`Monetary amount must be a finite number, received: ${amount}`);
    }
    if (amount <= 0) {
      throw new BadRequestException(`Monetary amount must be strictly positive, received: ${amount}`);
    }
    strAmount = amount.toString();
  } else if (typeof amount === 'string') {
    strAmount = amount.trim();
    if (!strAmount) {
      throw new BadRequestException('Monetary amount is required');
    }
    if (/\s/.test(strAmount)) {
      throw new BadRequestException(`Monetary amount must not contain whitespace: "${amount}"`);
    }
  } else {
    throw new BadRequestException(`Invalid monetary amount type: ${typeof amount}`);
  }

  // Reject scientific notation (e.g. 1e3, 1e-7, 1E10)
  if (/[eE]/.test(strAmount)) {
    throw new BadRequestException(`Scientific notation is forbidden for monetary values: ${strAmount}`);
  }

  // Handle optional leading plus sign
  if (strAmount.startsWith('+')) {
    strAmount = strAmount.slice(1);
  }

  // Reject negative amounts
  if (strAmount.startsWith('-')) {
    throw new BadRequestException(`Monetary amount must be strictly positive, received: ${amount}`);
  }

  // Strict decimal string syntax validation:
  // Must match integer (100), decimal with leading int (100.5, 100.), or decimal without leading int (.50)
  const decimalRegex = /^(\d+(\.\d*)?|\.\d+)$/;
  if (!decimalRegex.test(strAmount)) {
    throw new BadRequestException(`Monetary amount contains invalid characters or formatting: "${amount}"`);
  }

  // Split into integer and fractional parts
  const parts = strAmount.split('.');
  let rawInt = parts[0] || '0';
  const rawFrac = parts.length > 1 ? parts[1] : '';

  // Enforce decimal precision limit
  if (rawFrac.length > exponent) {
    throw new BadRequestException(
      `Unsupported monetary precision: amount "${strAmount}" has ${rawFrac.length} decimal places. Currency "${normCurrency}" permits at most ${exponent} decimal places. Silent rounding is rejected.`,
    );
  }

  // Normalize integer part: strip leading zeros but keep at least '0'
  rawInt = rawInt.replace(/^0+(?=\d)/, '');
  if (!rawInt) {
    rawInt = '0';
  }

  // Pad fractional part to currency exponent (e.g. 2 for EGP)
  const fracPart = rawFrac.padEnd(exponent, '0').slice(0, exponent);

  // Minor unit string representation
  const centsStr = `${rawInt}${fracPart}`.replace(/^0+(?=\d)/, '');

  // Parse as BigInt first to prevent overflow before safe integer assertion
  let amountCentsBig: bigint;
  try {
    amountCentsBig = BigInt(centsStr);
  } catch {
    throw new BadRequestException(`Failed to parse monetary amount: "${amount}"`);
  }

  if (amountCentsBig <= 0n) {
    throw new BadRequestException(`Monetary amount must be strictly positive, received: ${amount}`);
  }

  if (amountCentsBig > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new BadRequestException(`Monetary amount exceeds safe financial range: ${amount}`);
  }

  const amountCents = Number(amountCentsBig);

  if (!Number.isSafeInteger(amountCents) || amountCents <= 0) {
    throw new BadRequestException(`Failed to compute safe minor units for amount: ${amount}`);
  }

  // Decimal representation strictly matching minor units
  const decimalAmount = amountCents / Math.pow(10, exponent);

  return {
    amountCents,
    decimalAmount,
    currency: normCurrency,
  };
}

/**
 * Asserts provider minor units (amount_cents) match expected safe integer bounds
 */
export function validateProviderAmountCents(
  rawAmountCents: any,
): number {
  if (rawAmountCents === undefined || rawAmountCents === null) {
    throw new BadRequestException('Provider amount_cents is required');
  }

  if (typeof rawAmountCents === 'string') {
    const trimmed = rawAmountCents.trim();
    if (!/^\d+$/.test(trimmed)) {
      throw new BadRequestException(
        `Provider amount_cents must be a positive integer string: "${rawAmountCents}"`,
      );
    }
  }

  const cents = Number(rawAmountCents);
  if (
    !Number.isSafeInteger(cents) ||
    cents <= 0 ||
    cents > Number.MAX_SAFE_INTEGER
  ) {
    throw new BadRequestException(
      `Invalid non-integer, non-safe, fractional, or non-positive amount_cents: "${rawAmountCents}". Must be a positive safe integer.`,
    );
  }

  return cents;
}
