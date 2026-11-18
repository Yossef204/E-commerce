import { BadRequestException } from '@nestjs/common';
import { ParseObjectIdPipe } from './parse-object-id.pipe';

describe('ParseObjectIdPipe', () => {
  let pipe: ParseObjectIdPipe;

  beforeEach(() => {
    pipe = new ParseObjectIdPipe();
  });

  it('should be defined', () => {
    expect(pipe).toBeDefined();
  });

  describe('valid ObjectId inputs', () => {
    it('should accept lowercase 24-character hex string: 673a1f8c9d2e4b6a7c8d9012', () => {
      const input = '673a1f8c9d2e4b6a7c8d9012';
      expect(pipe.transform(input)).toBe(input);
    });

    it('should accept uppercase 24-character hex string: ABCDEF1234567890ABCDEF12', () => {
      const input = 'ABCDEF1234567890ABCDEF12';
      expect(pipe.transform(input)).toBe(input);
    });

    it('should accept mixed-case 24-character hex string', () => {
      const input = '6500000000000000000000Ab';
      expect(pipe.transform(input)).toBe(input);
    });
  });

  describe('invalid ObjectId inputs', () => {
    it('should reject short numeric input "14" with BadRequestException', () => {
      expect(() => pipe.transform('14')).toThrow(BadRequestException);
      expect(() => pipe.transform('14')).toThrow('Invalid ObjectId');
    });

    it('should reject short alphabetic input "abc" with BadRequestException', () => {
      expect(() => pipe.transform('abc')).toThrow(BadRequestException);
      expect(() => pipe.transform('abc')).toThrow('Invalid ObjectId');
    });

    it('should reject numeric input "123456" with BadRequestException', () => {
      expect(() => pipe.transform('123456')).toThrow(BadRequestException);
      expect(() => pipe.transform('123456')).toThrow('Invalid ObjectId');
    });

    it('should reject 23-character hex string "12345678901234567890123" (too short)', () => {
      expect(() => pipe.transform('12345678901234567890123')).toThrow(BadRequestException);
      expect(() => pipe.transform('12345678901234567890123')).toThrow('Invalid ObjectId');
    });

    it('should reject 25-character hex string "1234567890123456789012345" (too long)', () => {
      expect(() => pipe.transform('1234567890123456789012345')).toThrow(BadRequestException);
      expect(() => pipe.transform('1234567890123456789012345')).toThrow('Invalid ObjectId');
    });

    it('should reject empty string ""', () => {
      expect(() => pipe.transform('')).toThrow(BadRequestException);
      expect(() => pipe.transform('')).toThrow('Invalid ObjectId');
    });

    it('should reject special characters', () => {
      expect(() => pipe.transform('673a1f8c9d2e4b6a7c8d901$')).toThrow(BadRequestException);
      expect(() => pipe.transform('!@#$%^&*()_+{}[]:;<>?,./')).toThrow(BadRequestException);
      expect(() => pipe.transform('673a1f8c9d2e4b6a7c8d9012\n')).toThrow(BadRequestException);
      expect(() => pipe.transform(' 673a1f8c9d2e4b6a7c8d9012 ')).toThrow(BadRequestException);
    });

    it('should reject non-hex characters with valid length (24 chars)', () => {
      expect(() => pipe.transform('673a1f8c9d2e4b6a7c8d901g')).toThrow(BadRequestException);
      expect(() => pipe.transform('zzzzzzzzzzzzzzzzzzzzzzzz')).toThrow(BadRequestException);
    });

    it('should reject null, undefined, and non-string inputs', () => {
      expect(() => pipe.transform(undefined as any)).toThrow(BadRequestException);
      expect(() => pipe.transform(null as any)).toThrow(BadRequestException);
      expect(() => pipe.transform(12345 as any)).toThrow(BadRequestException);
      expect(() => pipe.transform({} as any)).toThrow(BadRequestException);
    });
  });
});
