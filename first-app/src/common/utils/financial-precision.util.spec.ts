import {
  validateMonetaryAmount,
  validateProviderAmountCents,
} from './financial-precision.util';
import { BadRequestException } from '@nestjs/common';

describe('FinancialPrecisionUtil', () => {
  describe('validateMonetaryAmount - 16 Edge Case Audit Suite', () => {
    // 1. 100
    it('1. should accept integer 100 and normalize to 10000 cents', () => {
      const resNum = validateMonetaryAmount(100, 'EGP');
      expect(resNum.amountCents).toBe(10000);
      expect(resNum.decimalAmount).toBe(100);

      const resStr = validateMonetaryAmount('100', 'EGP');
      expect(resStr.amountCents).toBe(10000);
      expect(resStr.decimalAmount).toBe(100);
    });

    // 2. 100.00
    it('2. should accept 100.00 and normalize to 10000 cents', () => {
      const res = validateMonetaryAmount('100.00', 'EGP');
      expect(res.amountCents).toBe(10000);
      expect(res.decimalAmount).toBe(100);
    });

    // 3. 100.5
    it('3. should accept 100.5 and normalize to 10050 cents', () => {
      const resNum = validateMonetaryAmount(100.5, 'EGP');
      expect(resNum.amountCents).toBe(10050);
      expect(resNum.decimalAmount).toBe(100.5);

      const resStr = validateMonetaryAmount('100.5', 'EGP');
      expect(resStr.amountCents).toBe(10050);
      expect(resStr.decimalAmount).toBe(100.5);
    });

    // 4. 100.50
    it('4. should accept 100.50 and normalize to 10050 cents', () => {
      const res = validateMonetaryAmount('100.50', 'EGP');
      expect(res.amountCents).toBe(10050);
      expect(res.decimalAmount).toBe(100.5);
    });

    // 5. 100.001
    it('5. should reject 100.001 (unsupported fractional precision > 2 decimals)', () => {
      expect(() => validateMonetaryAmount(100.001, 'EGP')).toThrow(BadRequestException);
      expect(() => validateMonetaryAmount('100.001', 'EGP')).toThrow(
        /Unsupported monetary precision: amount "100.001" has 3 decimal places/,
      );
    });

    // 6. 0
    it('6. should reject zero amount (positive amount strictly enforced)', () => {
      expect(() => validateMonetaryAmount(0, 'EGP')).toThrow(BadRequestException);
      expect(() => validateMonetaryAmount('0', 'EGP')).toThrow(BadRequestException);
      expect(() => validateMonetaryAmount('0.00', 'EGP')).toThrow(BadRequestException);
    });

    // 7. -100
    it('7. should reject negative amount -100', () => {
      expect(() => validateMonetaryAmount(-100, 'EGP')).toThrow(BadRequestException);
      expect(() => validateMonetaryAmount('-100', 'EGP')).toThrow(BadRequestException);
      expect(() => validateMonetaryAmount('-100.50', 'EGP')).toThrow(BadRequestException);
    });

    // 8. 1e3
    it('8. should reject scientific notation 1e3', () => {
      expect(() => validateMonetaryAmount('1e3', 'EGP')).toThrow(
        /Scientific notation is forbidden for monetary values: 1e3/,
      );
      expect(() => validateMonetaryAmount('1E3', 'EGP')).toThrow(BadRequestException);
    });

    // 9. .50
    it('9. should accept leading decimal separator .50 and normalize to 50 cents', () => {
      const res = validateMonetaryAmount('.50', 'EGP');
      expect(res.amountCents).toBe(50);
      expect(res.decimalAmount).toBe(0.5);
    });

    // 10. 100.
    it('10. should accept trailing decimal separator 100. and normalize to 10000 cents', () => {
      const res = validateMonetaryAmount('100.', 'EGP');
      expect(res.amountCents).toBe(10000);
      expect(res.decimalAmount).toBe(100);
    });

    // 11. +100
    it('11. should accept leading plus sign +100 and normalize to 10000 cents', () => {
      const res = validateMonetaryAmount('+100', 'EGP');
      expect(res.amountCents).toBe(10000);
      expect(res.decimalAmount).toBe(100);
    });

    // 12. 00100.50
    it('12. should accept leading zeros 00100.50 and normalize to 10050 cents (100.5 EGP)', () => {
      const res = validateMonetaryAmount('00100.50', 'EGP');
      expect(res.amountCents).toBe(10050);
      expect(res.decimalAmount).toBe(100.5);
    });

    // 13. whitespace
    it('13. should handle whitespace policy strictly', () => {
      // Literal 'whitespace' rejected
      expect(() => validateMonetaryAmount('whitespace', 'EGP')).toThrow(BadRequestException);
      // Empty / whitespace-only rejected
      expect(() => validateMonetaryAmount('   ', 'EGP')).toThrow(BadRequestException);
      expect(() => validateMonetaryAmount('', 'EGP')).toThrow(BadRequestException);
      // Internal whitespace rejected
      expect(() => validateMonetaryAmount('100 50', 'EGP')).toThrow(
        /Monetary amount must not contain whitespace/,
      );
      // Leading and trailing whitespace trimmed and accepted
      const res = validateMonetaryAmount('  100.50  ', 'EGP');
      expect(res.amountCents).toBe(10050);
      expect(res.decimalAmount).toBe(100.5);
    });

    // 14. very large integer values
    it('14. should handle very large integer values and reject values exceeding safe bounds', () => {
      const safeLarge = '90071992547400';
      const res = validateMonetaryAmount(safeLarge, 'EGP');
      expect(res.amountCents).toBe(9007199254740000);

      // Unsafely large integer
      expect(() => validateMonetaryAmount('10000000000000000000', 'EGP')).toThrow(
        /Monetary amount exceeds safe financial range/,
      );
    });

    // 15. maximum safe minor-unit value
    it('15. should accept exact maximum safe minor-unit boundary (90071992547409.91 EGP = 9007199254740991 cents)', () => {
      const maxSafeEGP = '90071992547409.91';
      const res = validateMonetaryAmount(maxSafeEGP, 'EGP');
      expect(res.amountCents).toBe(Number.MAX_SAFE_INTEGER); // 9007199254740991
      expect(Number.isSafeInteger(res.amountCents)).toBe(true);
    });

    // 16. one unit above safe limit
    it('16. should reject one unit above safe limit (90071992547409.92 EGP)', () => {
      const aboveSafeEGP = '90071992547409.92';
      expect(() => validateMonetaryAmount(aboveSafeEGP, 'EGP')).toThrow(
        /Monetary amount exceeds safe financial range/,
      );
    });
  });

  describe('validateProviderAmountCents', () => {
    it('should accept valid positive safe integer cents', () => {
      expect(validateProviderAmountCents(15000)).toBe(15000);
      expect(validateProviderAmountCents('25000')).toBe(25000);
    });

    it('should reject non-integer or fractional cents', () => {
      expect(() => validateProviderAmountCents(150.5)).toThrow(BadRequestException);
      expect(() => validateProviderAmountCents('150.5')).toThrow(BadRequestException);
    });

    it('should reject zero and negative cents', () => {
      expect(() => validateProviderAmountCents(0)).toThrow(BadRequestException);
      expect(() => validateProviderAmountCents(-500)).toThrow(BadRequestException);
      expect(() => validateProviderAmountCents('-500')).toThrow(BadRequestException);
    });

    it('should reject null, undefined, and non-numeric strings', () => {
      expect(() => validateProviderAmountCents(null)).toThrow(BadRequestException);
      expect(() => validateProviderAmountCents(undefined)).toThrow(BadRequestException);
      expect(() => validateProviderAmountCents('abc')).toThrow(BadRequestException);
      expect(() => validateProviderAmountCents('   ')).toThrow(BadRequestException);
    });
  });
});
