import { MongoMemoryReplSet } from 'mongodb-memory-server';
import mongoose, { Connection, Model, Types } from 'mongoose';
import { ConflictException } from '@nestjs/common';
import { Inventory, InventorySchema, TInventory } from '../../../models/inventory/inventory.schema';
import {
  StockReservation,
  StockReservationSchema,
  StockReservationStatusEnum,
  TStockReservation,
} from '../../../models/inventory/stock-reservation.schema';
import {
  MainOrder,
  MainOrderSchema,
  TMainOrder,
} from '../../../models/order/main-order.schema';
import {
  EntityOrder,
  EntityOrderSchema,
  TEntityOrder,
} from '../../../models/order/entity-order.schema';
import {
  Payment,
  PaymentSchema,
  TPayment,
} from '../../../models/payment/payment.schema';
import {
  PaymentAttempt,
  PaymentAttemptSchema,
  TPaymentAttempt,
} from '../../../models/payment/payment-attempt.schema';
import { InventoryRepo } from '../../../models/inventory/inventory.repository';
import { StockReservationRepo } from '../../../models/inventory/stock-reservation.repository';
import { MainOrderRepo } from '../../../models/order/main-order.repository';
import { EntityOrderRepo } from '../../../models/order/entity-order.repository';
import { PaymentRepo } from '../../../models/payment/payment.repository';
import { PaymentAttemptRepo } from '../../../models/payment/payment-attempt.repository';
import { OrderService } from '../order.service';
import { OrderFactory } from '../factory/order.factory';
import { MainOrderStatusEnum } from '../../../common/enums/main-order-status.enum';
import { EntityOrderStatusEnum } from '../../../common/enums/entity-order-status.enum';
import { PaymentStatusEnum } from '../../../common/enums/payment-status.enum';
import { PaymentMethodEnum } from '../../../common/enums/payment-method.enum';
import { ProductApprovalStatusEnum } from '../../../common/enums/product-approval-status.enum';
import { runSafeTransaction } from '../../../common/utils/transaction.util';
import * as fs from 'fs';

const defaultWindowsBinary = 'C:\\Program Files\\MongoDB\\Server\\9.0\\bin\\mongod.exe';
const detectedBinary =
  process.env.MONGOMS_SYSTEM_BINARY ||
  (fs.existsSync(defaultWindowsBinary) ? defaultWindowsBinary : undefined);

if (detectedBinary) {
  process.env.MONGOMS_SYSTEM_BINARY = detectedBinary;
}

describe('Real MongoDB Replica Set Transaction & Concurrency Integration Suite', () => {
  let replSet: MongoMemoryReplSet;
  let connection: Connection;

  let inventoryModel: Model<TInventory>;
  let reservationModel: Model<TStockReservation>;
  let mainOrderModel: Model<TMainOrder>;
  let entityOrderModel: Model<TEntityOrder>;
  let paymentModel: Model<TPayment>;
  let paymentAttemptModel: Model<TPaymentAttempt>;

  let inventoryRepo: InventoryRepo;
  let stockReservationRepo: StockReservationRepo;
  let mainOrderRepo: MainOrderRepo;
  let entityOrderRepo: EntityOrderRepo;
  let paymentRepo: PaymentRepo;
  let paymentAttemptRepo: PaymentAttemptRepo;

  let service: OrderService;
  let distributedLockStore: Map<string, string>;

  const mockCustomerId = new Types.ObjectId('650000000000000000000010');
  const mockVendorId = new Types.ObjectId('650000000000000000000020');
  const mockProductId = new Types.ObjectId('650000000000000000000030');

  beforeAll(async () => {
    replSet = await MongoMemoryReplSet.create({
      replSet: { count: 1 },
      ...(detectedBinary ? { binary: { systemBinary: detectedBinary } } : {}),
    });

    const uri = replSet.getUri();
    await mongoose.connect(uri);
    connection = mongoose.connection;

    inventoryModel = connection.model<TInventory>(Inventory.name, InventorySchema);
    reservationModel = connection.model<TStockReservation>(
      StockReservation.name,
      StockReservationSchema,
    );
    mainOrderModel = connection.model<TMainOrder>(MainOrder.name, MainOrderSchema);
    entityOrderModel = connection.model<TEntityOrder>(EntityOrder.name, EntityOrderSchema);
    paymentModel = connection.model<TPayment>(Payment.name, PaymentSchema);
    paymentAttemptModel = connection.model<TPaymentAttempt>(
      PaymentAttempt.name,
      PaymentAttemptSchema,
    );

    inventoryRepo = new InventoryRepo(inventoryModel);
    stockReservationRepo = new StockReservationRepo(reservationModel);
    mainOrderRepo = new MainOrderRepo(mainOrderModel);
    entityOrderRepo = new EntityOrderRepo(entityOrderModel);
    paymentRepo = new PaymentRepo(paymentModel);
    paymentAttemptRepo = new PaymentAttemptRepo(paymentAttemptModel);

    // Mock dependencies for OrderService
    const mockProductRepo: any = {
      getOne: jest.fn().mockImplementation(async (query: any) => {
        return {
          _id: mockProductId,
          title: 'Integration Test Product',
          approvalStatus: ProductApprovalStatusEnum.APPROVED,
          sellingEntityId: mockVendorId,
          variants: [
            { sku: 'SKU-REPL-A', price: 100, isActive: true },
            { sku: 'SKU-REPL-B', price: 200, isActive: true },
            { sku: 'SKU-SOLO', price: 150, isActive: true },
          ],
        };
      }),
    };

    const mockSellingEntityRepo: any = {
      getOne: jest.fn().mockResolvedValue({
        commissionPercentage: 10,
        commissionFixedFee: 0,
      }),
    };

    const mockUserRepo: any = {
      getOne: jest.fn().mockResolvedValue({
        _id: mockCustomerId,
        userName: 'Replica Customer',
        email: 'replica@test.com',
        phoneNumber: '01012345678',
      }),
    };

    const mockEscrowRepo: any = {
      create: jest.fn().mockResolvedValue({ _id: new Types.ObjectId() }),
    };

    const mockLedgerRepo: any = {
      create: jest.fn().mockResolvedValue({ _id: new Types.ObjectId() }),
    };

    const mockPaymentContext: any = {
      getStrategy: jest.fn().mockReturnValue({
        processPayment: jest.fn().mockResolvedValue({
          success: true,
          status: 'PENDING',
          transactionId: 'TRX-REPLICA-TEST',
        }),
      }),
    };

    const mockOrderFactory = new OrderFactory();

    const mockEventEmitter: any = {
      emit: jest.fn(),
    };

    const mockCouponService: any = {
      validateAndApplyCoupon: jest.fn(),
      recordCouponUsage: jest.fn(),
    };

    const mockNotificationService: any = {
      sendNotification: jest.fn().mockResolvedValue(true),
    };

    const mockCacheManager: any = {
      get: jest.fn().mockResolvedValue(null),
      set: jest.fn().mockResolvedValue(true),
      del: jest.fn().mockResolvedValue(true),
    };

    // Shared redis-like in-memory mutex store for locks
    distributedLockStore = new Map<string, string>();
    const mockRedisClient: any = {
      isOpen: true,
      connect: jest.fn().mockResolvedValue(undefined),
      set: jest.fn().mockImplementation(async (key: string, val: string, opts?: any) => {
        if (opts?.NX && distributedLockStore.has(key)) {
          return null;
        }
        distributedLockStore.set(key, val);
        return 'OK';
      }),
      eval: jest.fn().mockImplementation(async (script: string, opts: { keys: string[]; arguments: string[] }) => {
        const key = opts.keys[0];
        if (script.includes('if redis.call("get", KEYS[1]) == ARGV[1] then')) {
          if (distributedLockStore.get(key) === opts.arguments[0]) {
            distributedLockStore.delete(key);
            return 1;
          }
          return 0;
        }
        return 1;
      }),
      del: jest.fn().mockImplementation(async (key: string) => {
        const existed = distributedLockStore.delete(key);
        return existed ? 1 : 0;
      }),
    };

    service = new OrderService(
      connection,
      mainOrderRepo,
      entityOrderRepo,
      inventoryRepo,
      mockProductRepo,
      mockSellingEntityRepo,
      mockUserRepo,
      mockEscrowRepo,
      mockLedgerRepo,
      paymentRepo,
      mockPaymentContext,
      mockOrderFactory,
      mockEventEmitter,
      mockCouponService,
      mockNotificationService,
      paymentAttemptRepo,
      stockReservationRepo,
      undefined,
      mockCacheManager,
      undefined,
      undefined,
      undefined, // paymentOutboxRepo
      mockRedisClient,
    );
  }, 60000);

  afterAll(async () => {
    await mongoose.disconnect();
    if (replSet) {
      await replSet.stop();
    }
  });

  beforeEach(async () => {
    if (distributedLockStore) {
      distributedLockStore.clear();
    }
    await inventoryModel.deleteMany({});
    await reservationModel.deleteMany({});
    await mainOrderModel.deleteMany({});
    await entityOrderModel.deleteMany({});
    await paymentModel.deleteMany({});
    await paymentAttemptModel.deleteMany({});
  });

  describe('1. Real MongoDB Replica Set Transaction Rollback', () => {
    it('MUST atomically rollback all stock reservations and order documents in real MongoDB if any reservation fails', async () => {
      // Setup Item A with 5 units, Item B with 5 units
      await inventoryModel.create({
        sku: 'SKU-REPL-A',
        productId: mockProductId,
        availableStock: 5,
        reservedStock: 0,
      });

      await inventoryModel.create({
        sku: 'SKU-REPL-B',
        productId: mockProductId,
        availableStock: 5,
        reservedStock: 0,
      });

      // Spy on reserveStockAtomic: Item A succeeds, Item B fails inside the transaction
      const origReserve = inventoryRepo.reserveStockAtomic.bind(inventoryRepo);
      jest.spyOn(inventoryRepo, 'reserveStockAtomic').mockImplementation(async (sku, qty, opts) => {
        if (sku === 'SKU-REPL-B') {
          return false; // Simulates concurrent stock exhaustion during transaction
        }
        return origReserve(sku, qty, opts);
      });

      // Checkout attempting to buy Item A (2 units) and Item B (1 unit)
      await expect(
        service.checkout(mockCustomerId.toString(), {
          items: [
            { sku: 'SKU-REPL-A', quantity: 2 },
            { sku: 'SKU-REPL-B', quantity: 1 },
          ],
          shippingAddress: '123 Cairo St',
          paymentMethod: PaymentMethodEnum.COD,
          idempotencyKey: 'IDEMP-ROLLBACK-TEST',
        } as any),
      ).rejects.toThrow(ConflictException);

      // Verify in real MongoDB: Item A stock is completely rolled back (5 available, 0 reserved)
      const itemA = await inventoryModel.findOne({ sku: 'SKU-REPL-A' }).lean();
      expect(itemA?.availableStock).toBe(5);
      expect(itemA?.reservedStock).toBe(0);

      const itemB = await inventoryModel.findOne({ sku: 'SKU-REPL-B' }).lean();
      expect(itemB?.availableStock).toBe(5);
      expect(itemB?.reservedStock).toBe(0);

      // Verify in real MongoDB: Zero reservations created
      const reservations = await reservationModel.find({}).lean();
      expect(reservations.length).toBe(0);

      // Verify in real MongoDB: Zero orders created
      const mainOrders = await mainOrderModel.find({}).lean();
      expect(mainOrders.length).toBe(0);

      jest.restoreAllMocks();
    });
  });

  describe('2. Real Concurrent Checkouts Against MongoDB Replica Set (Promise.all)', () => {
    it('MUST allow exactly 1 winner when two concurrent checkouts compete for the last stock unit', async () => {
      // Exactly 1 unit available in real MongoDB
      await inventoryModel.create({
        sku: 'SKU-SOLO',
        productId: mockProductId,
        availableStock: 1,
        reservedStock: 0,
      });

      const customer1 = new Types.ObjectId();
      const customer2 = new Types.ObjectId();

      const checkout1 = service.checkout(customer1.toString(), {
        items: [{ sku: 'SKU-SOLO', quantity: 1 }],
        shippingAddress: 'Customer 1 Address',
        paymentMethod: PaymentMethodEnum.COD,
        idempotencyKey: 'CONCURRENT-1',
      } as any);

      const checkout2 = service.checkout(customer2.toString(), {
        items: [{ sku: 'SKU-SOLO', quantity: 1 }],
        shippingAddress: 'Customer 2 Address',
        paymentMethod: PaymentMethodEnum.COD,
        idempotencyKey: 'CONCURRENT-2',
      } as any);

      // Fire both checkouts concurrently
      const results = await Promise.allSettled([checkout1, checkout2]);

      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter((r) => r.status === 'rejected');

      expect(fulfilled.length).toBe(1);
      expect(rejected.length).toBe(1);

      // Inspect real database state: availableStock MUST be exactly 0, reservedStock MUST be exactly 1
      const soloItem = await inventoryModel.findOne({ sku: 'SKU-SOLO' }).lean();
      expect(soloItem?.availableStock).toBe(0);
      expect(soloItem?.reservedStock).toBe(1);

      // Inspect real database: Exactly 1 reservation document exists
      const reservations = await reservationModel.find({ sku: 'SKU-SOLO' }).lean();
      expect(reservations.length).toBe(1);
      expect(reservations[0].status).toBe(StockReservationStatusEnum.RESERVED);

      // Inspect real database: Exactly 1 MainOrder exists
      const orders = await mainOrderModel.find({}).lean();
      expect(orders.length).toBe(1);
    });
  });

  describe('3. Schema-Level Safe Integer Validation on Inventory', () => {
    it('MUST reject negative numbers at the Mongoose schema level', async () => {
      const invalidDoc = new inventoryModel({
        sku: 'SKU-NEGATIVE',
        productId: mockProductId,
        availableStock: -5,
        reservedStock: 0,
      });

      await expect(invalidDoc.save()).rejects.toThrow();
    });

    it('MUST reject floating-point non-safe-integer stock values at the Mongoose schema level', async () => {
      const invalidDoc = new inventoryModel({
        sku: 'SKU-FLOAT',
        productId: mockProductId,
        availableStock: 5.75,
        reservedStock: 0,
      });

      await expect(invalidDoc.save()).rejects.toThrow();
    });
  });

  describe('4. Real MongoDB Replica Set Rollback on COD Verification Failure (F-04)', () => {
    it('MUST rollback MainOrder and EntityOrder confirmation if any reservation commit fails in real MongoDB', async () => {
      // 1. Setup real Inventory in MongoDB
      await inventoryModel.create({
        sku: 'SKU-REPL-A',
        productId: mockProductId,
        availableStock: 10,
        reservedStock: 5,
      });
      await inventoryModel.create({
        sku: 'SKU-REPL-B',
        productId: mockProductId,
        availableStock: 10,
        reservedStock: 5,
      });

      // 2. Setup real MainOrder in MongoDB
      const createdMain: any = await mainOrderModel.create({
        orderNumber: 'ORD-VERIFY-FAIL-001',
        customerId: mockCustomerId,
        status: MainOrderStatusEnum.PENDING_COD_VERIFICATION,
        totalAmount: 500,
        subtotal: 500,
        shippingFee: 0,
        tax: 0,
        discountAmount: 0,
        shippingAddress: 'Real Mongo Replica St',
        idempotencyKey: 'IDEMP-VERIFY-FAIL-001',
      } as any);

      // 3. Setup real EntityOrder in MongoDB
      const createdEntity: any = await entityOrderModel.create({
        mainOrderId: createdMain._id,
        sellingEntityId: mockVendorId,
        status: EntityOrderStatusEnum.PENDING_COD_VERIFICATION,
        items: [
          {
            variantId: 'VAR-1',
            sku: 'SKU-REPL-A',
            titleSnapshot: 'Item A',
            quantity: 2,
            unitPrice: 100,
            totalPrice: 200,
          },
          {
            variantId: 'VAR-2',
            sku: 'SKU-REPL-B',
            titleSnapshot: 'Item B',
            quantity: 3,
            unitPrice: 100,
            totalPrice: 300,
          },
        ],
        subtotal: 500,
        shippingFee: 0,
        tax: 0,
        discountAmount: 0,
        totalAmount: 500,
      } as any);

      // 4. Setup real StockReservations in MongoDB
      await reservationModel.create({
        reservationId: `RES-${createdMain._id}-SKU-REPL-A`,
        orderId: createdMain._id,
        sku: 'SKU-REPL-A',
        productId: mockProductId,
        quantity: 2,
        status: StockReservationStatusEnum.RESERVED,
        expiresAt: new Date(Date.now() + 60000),
      });
      await reservationModel.create({
        reservationId: `RES-${createdMain._id}-SKU-REPL-B`,
        orderId: createdMain._id,
        sku: 'SKU-REPL-B',
        productId: mockProductId,
        quantity: 3,
        status: StockReservationStatusEnum.RESERVED,
        expiresAt: new Date(Date.now() + 60000),
      });

      // 5. Mock evaluateOtpAttempt to return success
      jest.spyOn(service, 'evaluateOtpAttempt').mockResolvedValue({ status: 1, attempts: 1 });

      // 6. Force commitReservationAtomic for SKU-REPL-B to fail
      const origCommit = stockReservationRepo.commitReservationAtomic.bind(stockReservationRepo);
      jest.spyOn(stockReservationRepo, 'commitReservationAtomic').mockImplementation(async (orderId, sku, opts) => {
        if (sku === 'SKU-REPL-B') {
          return false; // Triggers rollback
        }
        return origCommit(orderId, sku, opts);
      });

      // Verify COD OTP verification rejects with ConflictException
      await expect(
        service.verifyCodOtp(mockCustomerId.toString(), createdMain._id.toString(), '123456'),
      ).rejects.toThrow(ConflictException);

      // Verify in REAL MongoDB: MainOrder status is strictly rolled back to PENDING_COD_VERIFICATION
      const mainAfter = await mainOrderModel.findById(createdMain._id).lean();
      expect(mainAfter?.status).toBe(MainOrderStatusEnum.PENDING_COD_VERIFICATION);

      // Verify in REAL MongoDB: EntityOrder status is strictly rolled back to PENDING_COD_VERIFICATION
      const entityAfter = await entityOrderModel.findById(createdEntity._id).lean();
      expect(entityAfter?.status).toBe(EntityOrderStatusEnum.PENDING_COD_VERIFICATION);

      // Verify in REAL MongoDB: StockReservation for Item A was NOT committed (remains RESERVED)
      const resA = await reservationModel.findOne({ orderId: createdMain._id, sku: 'SKU-REPL-A' }).lean();
      expect(resA?.status).toBe(StockReservationStatusEnum.RESERVED);

      // Verify in REAL MongoDB: Inventory reserved stock was NOT decremented
      const invA = await inventoryModel.findOne({ sku: 'SKU-REPL-A' }).lean();
      expect(invA?.reservedStock).toBe(5);

      jest.restoreAllMocks();
    });
  });

  describe('5. Real MongoDB Replica Set Rollback on Cancellation Failure (F-03)', () => {
    it('MUST rollback MainOrder cancellation and stock reservation release if inventory release fails in real MongoDB', async () => {
      // 1. Setup real Inventory in MongoDB
      await inventoryModel.create({
        sku: 'SKU-REPL-A',
        productId: mockProductId,
        availableStock: 8,
        reservedStock: 2,
      });

      // 2. Setup real MainOrder in MongoDB
      const createdMain: any = await mainOrderModel.create({
        orderNumber: 'ORD-CANCEL-FAIL-001',
        customerId: mockCustomerId,
        status: MainOrderStatusEnum.PENDING_COD_VERIFICATION,
        totalAmount: 200,
        subtotal: 200,
        shippingFee: 0,
        tax: 0,
        discountAmount: 0,
        shippingAddress: 'Real Mongo Replica St',
        idempotencyKey: 'IDEMP-CANCEL-FAIL-001',
      } as any);

      // 3. Setup real EntityOrder in MongoDB
      const createdEntity: any = await entityOrderModel.create({
        mainOrderId: createdMain._id,
        sellingEntityId: mockVendorId,
        status: EntityOrderStatusEnum.PENDING_COD_VERIFICATION,
        items: [
          {
            variantId: 'VAR-1',
            sku: 'SKU-REPL-A',
            titleSnapshot: 'Item A',
            quantity: 2,
            unitPrice: 100,
            totalPrice: 200,
          },
        ],
        subtotal: 200,
        shippingFee: 0,
        tax: 0,
        discountAmount: 0,
        totalAmount: 200,
      } as any);

      // 4. Setup real StockReservation in MongoDB
      await reservationModel.create({
        reservationId: `RES-${createdMain._id}-SKU-REPL-A`,
        orderId: createdMain._id,
        sku: 'SKU-REPL-A',
        productId: mockProductId,
        quantity: 2,
        status: StockReservationStatusEnum.RESERVED,
        expiresAt: new Date(Date.now() + 60000),
      });

      // 5. Spy on inventoryRepo.releaseStockAtomic to fail inside the transaction
      jest.spyOn(inventoryRepo, 'releaseStockAtomic').mockResolvedValueOnce(false);

      // Attempt to cancel order
      await expect(
        service.cancelOrder(mockCustomerId.toString(), createdMain._id.toString()),
      ).rejects.toThrow(ConflictException);

      // Verify in REAL MongoDB: MainOrder status is strictly rolled back to PENDING_COD_VERIFICATION
      const mainAfter = await mainOrderModel.findById(createdMain._id).lean();
      expect(mainAfter?.status).toBe(MainOrderStatusEnum.PENDING_COD_VERIFICATION);

      // Verify in REAL MongoDB: EntityOrder status is strictly rolled back to PENDING_COD_VERIFICATION
      const entityAfter = await entityOrderModel.findById(createdEntity._id).lean();
      expect(entityAfter?.status).toBe(EntityOrderStatusEnum.PENDING_COD_VERIFICATION);

      // Verify in REAL MongoDB: StockReservation remains RESERVED (not RELEASED)
      const resAfter = await reservationModel.findOne({ orderId: createdMain._id, sku: 'SKU-REPL-A' }).lean();
      expect(resAfter?.status).toBe(StockReservationStatusEnum.RESERVED);

      // Verify in REAL MongoDB: Inventory reserved stock remains unchanged (2)
      const invAfter = await inventoryModel.findOne({ sku: 'SKU-REPL-A' }).lean();
      expect(invAfter?.reservedStock).toBe(2);

      jest.restoreAllMocks();
    });
  });

  describe('6. Real Webhook Dual-Key Transaction Rollback with MongoDB Replica Set (F-05)', () => {
    it('MUST atomically rollback dual-key stock commits if payment update fails inside transaction', async () => {
      // 1. Setup real Inventory in MongoDB
      await inventoryModel.create({
        sku: 'SKU-WEBHOOK-A',
        productId: mockProductId,
        availableStock: 5,
        reservedStock: 2,
      });

      const orderId = new Types.ObjectId();

      // 2. Setup real StockReservation in MongoDB
      await reservationModel.create({
        reservationId: `RES-${orderId}-SKU-WEBHOOK-A`,
        orderId,
        sku: 'SKU-WEBHOOK-A',
        productId: mockProductId,
        quantity: 2,
        status: StockReservationStatusEnum.RESERVED,
        expiresAt: new Date(Date.now() + 60000),
      });

      // 3. Execute dual-key commit inside real MongoDB transaction where post-commit step fails
      await expect(
        runSafeTransaction(connection, async (session) => {
          const passOptions = [{ session }];

          // Commit reservation
          const commRes = await stockReservationRepo.commitReservationAtomic(
            orderId,
            'SKU-WEBHOOK-A',
            ...passOptions,
          );
          expect(commRes).toBeTruthy();

          // Commit stock
          const commStock = await inventoryRepo.commitStockAtomic(
            'SKU-WEBHOOK-A',
            2,
            ...passOptions,
          );
          expect(commStock).toBe(true);

          // Simulate database error during payment attempt update
          throw new ConflictException('Payment attempt concurrent modification');
        }),
      ).rejects.toThrow(ConflictException);

      // Verify in REAL MongoDB: Reservation is still RESERVED
      const resAfter = await reservationModel.findOne({ orderId, sku: 'SKU-WEBHOOK-A' }).lean();
      expect(resAfter?.status).toBe(StockReservationStatusEnum.RESERVED);

      // Verify in REAL MongoDB: Inventory reserved stock is still 2
      const invAfter = await inventoryModel.findOne({ sku: 'SKU-WEBHOOK-A' }).lean();
      expect(invAfter?.reservedStock).toBe(2);
      expect(invAfter?.availableStock).toBe(5);
    });
  });
});
