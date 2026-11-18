import mongoose, { Types } from 'mongoose';
import {
  StockReservationSchema,
  StockReservationStatusEnum,
} from '../stock-reservation.schema';

describe('StockReservationSchema Validation and Indexes', () => {
  let TestModel: mongoose.Model<any>;

  beforeAll(() => {
    // Prevent overwrite if model was already compiled
    TestModel =
      mongoose.models.StockReservationTest ||
      mongoose.model('StockReservationTest', StockReservationSchema);
  });

  describe('1. Quantity Validation (Safe Positive Integer)', () => {
    it('should accept valid positive integer quantity', async () => {
      const doc = new TestModel({
        reservationId: 'RES-001',
        orderId: new Types.ObjectId(),
        productId: new Types.ObjectId(),
        sku: 'SKU-VALID',
        quantity: 5,
      });

      const err = doc.validateSync();
      expect(err).toBeUndefined();
      expect(doc.quantity).toBe(5);
    });

    it('should reject quantity = 0', () => {
      const doc = new TestModel({
        reservationId: 'RES-002',
        orderId: new Types.ObjectId(),
        productId: new Types.ObjectId(),
        sku: 'SKU-ZERO',
        quantity: 0,
      });

      const err = doc.validateSync();
      expect(err).toBeDefined();
      expect(err?.errors?.quantity).toBeDefined();
    });

    it('should reject negative quantity', () => {
      const doc = new TestModel({
        reservationId: 'RES-003',
        orderId: new Types.ObjectId(),
        productId: new Types.ObjectId(),
        sku: 'SKU-NEG',
        quantity: -2,
      });

      const err = doc.validateSync();
      expect(err).toBeDefined();
      expect(err?.errors?.quantity).toBeDefined();
    });

    it('should reject non-integer / floating-point quantity', () => {
      const doc = new TestModel({
        reservationId: 'RES-004',
        orderId: new Types.ObjectId(),
        productId: new Types.ObjectId(),
        sku: 'SKU-FLOAT',
        quantity: 2.75,
      });

      const err = doc.validateSync();
      expect(err).toBeDefined();
      expect(err?.errors?.quantity?.message).toContain(
        'Quantity must be a positive safe integer',
      );
    });
  });

  describe('2. SKU Normalization (Trimming)', () => {
    it('should trim surrounding whitespace from sku', () => {
      const doc = new TestModel({
        reservationId: 'RES-005',
        orderId: new Types.ObjectId(),
        productId: new Types.ObjectId(),
        sku: '   SKU-TRIMMED-01   ',
        quantity: 1,
      });

      expect(doc.sku).toBe('SKU-TRIMMED-01');
    });

    it('should trim surrounding whitespace from reservationId', () => {
      const doc = new TestModel({
        reservationId: '   RES-TRIMMED-01   ',
        orderId: new Types.ObjectId(),
        productId: new Types.ObjectId(),
        sku: 'SKU-01',
        quantity: 1,
      });

      expect(doc.reservationId).toBe('RES-TRIMMED-01');
    });
  });

  describe('3. Expiration Date (expiresAt) Lifecycle Behavior', () => {
    it('should default expiresAt to approximately 15 minutes in the future when omitted', () => {
      const beforeTime = Date.now() + 15 * 60 * 1000 - 1000;
      const doc = new TestModel({
        reservationId: 'RES-006',
        orderId: new Types.ObjectId(),
        productId: new Types.ObjectId(),
        sku: 'SKU-EXP-DEFAULT',
        quantity: 1,
      });
      const afterTime = Date.now() + 15 * 60 * 1000 + 1000;

      expect(doc.expiresAt).toBeDefined();
      expect(doc.expiresAt.getTime()).toBeGreaterThanOrEqual(beforeTime);
      expect(doc.expiresAt.getTime()).toBeLessThanOrEqual(afterTime);
    });

    it('should strictly preserve explicitly supplied expiresAt date', () => {
      const customExpiry = new Date(Date.now() + 60 * 60 * 1000); // 1 hour
      const doc = new TestModel({
        reservationId: 'RES-007',
        orderId: new Types.ObjectId(),
        productId: new Types.ObjectId(),
        sku: 'SKU-EXP-CUSTOM',
        quantity: 1,
        expiresAt: customExpiry,
      });

      expect(doc.expiresAt.getTime()).toBe(customExpiry.getTime());
    });
  });

  describe('4. Status Enum & Defaults', () => {
    it('should default status to RESERVED', () => {
      const doc = new TestModel({
        reservationId: 'RES-008',
        orderId: new Types.ObjectId(),
        productId: new Types.ObjectId(),
        sku: 'SKU-STATUS-DEF',
        quantity: 1,
      });

      expect(doc.status).toBe(StockReservationStatusEnum.RESERVED);
    });

    it('should reject invalid status strings', () => {
      const doc = new TestModel({
        reservationId: 'RES-009',
        orderId: new Types.ObjectId(),
        productId: new Types.ObjectId(),
        sku: 'SKU-INVALID-STATUS',
        quantity: 1,
        status: 'BOGUS_STATUS',
      });

      const err = doc.validateSync();
      expect(err).toBeDefined();
      expect(err?.errors?.status).toBeDefined();
    });
  });

  describe('5. Schema Indexes Verification', () => {
    it('should contain exactly the required compound and unique indexes without redundancy', () => {
      const indexes = StockReservationSchema.indexes();

      // Check unique reservationId index
      const reservationIdIndex = indexes.find(
        ([fields, options]) => fields.reservationId === 1 && options?.unique === true,
      );
      expect(reservationIdIndex).toBeDefined();

      // Check unique compound { orderId: 1, sku: 1 } index
      const compoundOrderSkuIndex = indexes.find(
        ([fields, options]) =>
          fields.orderId === 1 && fields.sku === 1 && options?.unique === true,
      );
      expect(compoundOrderSkuIndex).toBeDefined();

      // Check compound { status: 1, expiresAt: 1 } lifecycle index
      const compoundStatusExpiresIndex = indexes.find(
        ([fields]) => fields.status === 1 && fields.expiresAt === 1,
      );
      expect(compoundStatusExpiresIndex).toBeDefined();

      // Verify NO redundant single-field indexes exist
      const redundantOrderId = indexes.find(
        ([fields]) => Object.keys(fields).length === 1 && fields.orderId === 1,
      );
      expect(redundantOrderId).toBeUndefined();

      const redundantSku = indexes.find(
        ([fields]) => Object.keys(fields).length === 1 && fields.sku === 1,
      );
      expect(redundantSku).toBeUndefined();

      const redundantStatus = indexes.find(
        ([fields]) => Object.keys(fields).length === 1 && fields.status === 1,
      );
      expect(redundantStatus).toBeUndefined();

      const redundantExpiresAt = indexes.find(
        ([fields]) => Object.keys(fields).length === 1 && fields.expiresAt === 1,
      );
      expect(redundantExpiresAt).toBeUndefined();

      // Verify NO TTL deletion index exists (expireAfterSeconds must NOT be present on any index)
      for (const [, options] of indexes) {
        expect((options as any)?.expireAfterSeconds).toBeUndefined();
      }
    });
  });
});
