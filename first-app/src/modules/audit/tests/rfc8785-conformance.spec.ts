import { Types } from 'mongoose';
import * as crypto from 'crypto';
import { canonicalizeJson } from '../audit.service';

/**
 * RFC 8785 (JSON Canonicalization Scheme - JCS) Reference Conformance Suite.
 * Validates deterministic canonical serialization across Unicode ordering,
 * numbers, negative zero, escaping, supplementary plane surrogate pairs,
 * nested structures, Dates, and MongoDB ObjectIds.
 */
describe('RFC 8785 JSON Canonicalization Scheme (JCS) Conformance Suite', () => {
  describe('1. Lexicographical Unicode Code Point Property Sorting', () => {
    it('should sort object properties strictly by UTF-16 code unit values', () => {
      // In UTF-16 code units: 'B' (0x42) < 'a' (0x61) < 'aa' < 'b' (0x62)
      const input = {
        b: 1,
        a: 2,
        aa: 3,
        B: 4,
      };
      const canonical = canonicalizeJson(input);
      expect(canonical).toBe('{"B":4,"a":2,"aa":3,"b":1}');
    });

    it('should correctly order properties with non-ASCII and symbol characters', () => {
      const input = {
        '#': 'hash',
        '1': 'one',
        A: 'upperA',
        a: 'lowerA',
        '\u00e9': 'e_acute',
        '~': 'tilde',
      };
      // UTF-16 code points:
      // '#' = 0x23 (35)
      // '1' = 0x31 (49)
      // 'A' = 0x41 (65)
      // 'a' = 0x61 (97)
      // '~' = 0x7E (126)
      // '\u00e9' = 0x00E9 (233)
      const canonical = canonicalizeJson(input);
      const expectedKeys = ['#', '1', 'A', 'a', '~', '\u00e9'].sort();
      // Extract keys directly from the serialized JSON string to verify wire-level canonical ordering
      // (avoiding V8 Object.keys integer-index reordering during JSON.parse)
      const serializedKeys = Array.from(canonical.matchAll(/"([^\\"]+)":/g), (m) => m[1]);
      expect(serializedKeys).toEqual(expectedKeys);
    });

    it('should sort deeply nested object properties recursively', () => {
      const input = {
        z: { d: 4, c: 3 },
        y: [{ b: 2, a: 1 }],
      };
      const canonical = canonicalizeJson(input);
      expect(canonical).toBe('{"y":[{"a":1,"b":2}],"z":{"c":3,"d":4}}');
    });
  });

  describe('2. Whitespace & Structural Formatting', () => {
    it('should eliminate all whitespace between structural tokens', () => {
      const input = {
        key1: 'value 1 with spaces',
        key2: [1, 2, 3],
      };
      const canonical = canonicalizeJson(input);
      // Spaces within string literals preserved; zero whitespace around delimiters
      expect(canonical).toBe('{"key1":"value 1 with spaces","key2":[1,2,3]}');
      expect(canonical.includes(' ')).toBe(true); // inside string
      expect(canonical.includes(': ')).toBe(false);
      expect(canonical.includes(', ')).toBe(false);
    });

    it('should handle empty objects and arrays without whitespace', () => {
      const input = {
        emptyObj: {},
        emptyArr: [],
      };
      const canonical = canonicalizeJson(input);
      expect(canonical).toBe('{"emptyArr":[],"emptyObj":{}}');
    });
  });

  describe('3. IEEE 754 Number Representations & Edge Cases', () => {
    it('should normalize negative zero (-0) to positive zero (0)', () => {
      const input = {
        negZero: -0,
        posZero: 0,
      };
      const canonical = canonicalizeJson(input);
      expect(canonical).toBe('{"negZero":0,"posZero":0}');
      expect(canonical.includes('-0')).toBe(false);
    });

    it('should normalize non-finite numbers (NaN, Infinity, -Infinity) to null', () => {
      const input = {
        nanVal: NaN,
        infVal: Infinity,
        negInfVal: -Infinity,
      };
      const canonical = canonicalizeJson(input);
      expect(canonical).toBe('{"infVal":null,"nanVal":null,"negInfVal":null}');
    });

    it('should format standard integers and floats unambiguously', () => {
      const input = {
        intVal: 42,
        floatVal: 3.14159,
        smallFloat: 0.000001,
      };
      const canonical = canonicalizeJson(input);
      expect(canonical).toBe('{"floatVal":3.14159,"intVal":42,"smallFloat":0.000001}');
    });
  });

  describe('4. String Escaping & Supplementary Plane (Surrogate Pairs)', () => {
    it('should escape quotes, backslashes, and control characters according to JSON rules', () => {
      const input = {
        escaped: 'Line 1\nLine 2\tTabbed "Quoted" \\Backslash\\',
      };
      const canonical = canonicalizeJson(input);
      expect(canonical).toBe('{"escaped":"Line 1\\nLine 2\\tTabbed \\"Quoted\\" \\\\Backslash\\\\"}');
    });

    it('should safely serialize supplementary-plane emoji and non-BMP surrogate pairs', () => {
      const input = {
        emoji: '😀 Rocket 🚀 Market سوقنا',
        arabic: 'سوقنا متعدد التجار',
      };
      const canonical = canonicalizeJson(input);
      expect(JSON.parse(canonical)).toEqual(input);
      expect(canonical).toBe('{"arabic":"سوقنا متعدد التجار","emoji":"😀 Rocket 🚀 Market سوقنا"}');
    });
  });

  describe('5. Date & BSON ObjectId Normalization Contracts', () => {
    it('should normalize Date objects to ISO-8601 UTC strings', () => {
      const date = new Date('2026-11-27T19:30:00.000Z');
      const input = {
        createdAt: date,
        name: 'AuditTest',
      };
      const canonical = canonicalizeJson(input);
      expect(canonical).toBe('{"createdAt":"2026-11-27T19:30:00.000Z","name":"AuditTest"}');
    });

    it('should normalize MongoDB Types.ObjectId to 24-character hexadecimal strings', () => {
      const objectId = new Types.ObjectId('6500000000000000000000aa');
      const input = {
        actorId: objectId,
        targetId: 'target-123',
      };
      const canonical = canonicalizeJson(input);
      expect(canonical).toBe('{"actorId":"6500000000000000000000aa","targetId":"target-123"}');
    });
  });

  describe('6. Canonicalization Determinism & Cryptographic Hash Stability', () => {
    it('should produce identical canonical output regardless of initial key insertion order', () => {
      const objA = { z: 1, a: 2, m: { y: 10, x: 20 } };
      const objB = { m: { x: 20, y: 10 }, a: 2, z: 1 };
      const objC = { a: 2, z: 1, m: { y: 10, x: 20 } };

      const canonA = canonicalizeJson(objA);
      const canonB = canonicalizeJson(objB);
      const canonC = canonicalizeJson(objC);

      expect(canonA).toBe(canonB);
      expect(canonB).toBe(canonC);
      expect(canonA).toBe('{"a":2,"m":{"x":20,"y":10},"z":1}');
    });

    it('should generate stable and identical HMAC-SHA256 digests from unordered inputs', () => {
      const secret = 'rfc8785-test-secret-key-3d6';
      const payload1 = {
        tenantScope: 'SELLING_ENTITY',
        action: 'UPDATE',
        targetEntity: 'Product',
        targetId: 'prod-99',
        actorId: 'user-1',
      };
      const payload2 = {
        actorId: 'user-1',
        targetId: 'prod-99',
        targetEntity: 'Product',
        action: 'UPDATE',
        tenantScope: 'SELLING_ENTITY',
      };

      const canon1 = canonicalizeJson(payload1);
      const canon2 = canonicalizeJson(payload2);

      const hmac1 = crypto.createHmac('sha256', secret).update(canon1).digest('hex');
      const hmac2 = crypto.createHmac('sha256', secret).update(canon2).digest('hex');

      expect(canon1).toBe(canon2);
      expect(hmac1).toBe(hmac2);
      expect(hmac1.length).toBe(64);
    });

    it('should satisfy canonicalization idempotency (canonicalizing a parsed canonical object produces identical string)', () => {
      const complexObject = {
        string: 'hello',
        number: 123.456,
        boolean: true,
        nullVal: null,
        array: [1, 'two', { three: 3 }],
        nested: { b: 'b', a: 'a' },
      };

      const pass1 = canonicalizeJson(complexObject);
      const pass2 = canonicalizeJson(JSON.parse(pass1));

      expect(pass1).toBe(pass2);
    });
  });
});
