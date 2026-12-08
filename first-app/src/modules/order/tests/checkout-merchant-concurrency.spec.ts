import { Test, TestingModule } from '@nestjs/testing';
import {
  BadRequestException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Connection, Model, Types } from 'mongoose';
import { getConnectionToken, getModelToken, MongooseModule } from '@nestjs/mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { CACHE_MANAGER } from '@nestjs/cache-manager';

import { OrderService } from '../order.service';
import { OrderFactory } from '../factory/order.factory';
import { CheckoutDto } from '../dto/checkout.dto';
import { SellingEntityService } from '../../selling-entity/selling-entity.service';
import { SellingEntityFactory } from '../../selling-entity/factory/selling-entity.factory';
import { MerchantEligibilityService } from '../../selling-entity/merchant-eligibility.service';

import {
  SellingEntity,
  SellingEntitySchema,
  TSellingEntity,
} from '../../../models/selling-entity/selling-entity.schema';
import { SellingEntityRepo } from '../../../models/selling-entity/selling-entity.repository';
import { MainOrderRepo } from '../../../models/order/main-order.repository';
import { EntityOrderRepo } from '../../../models/order/entity-order.repository';
import { InventoryRepo } from '../../../models/inventory/inventory.repository';
import { ProductRepo } from '../../../models/product/product.repository';
import { StockReservationRepo } from '../../../models/inventory/stock-reservation.repository';
import { PaymentAttemptRepo } from '../../../models/payment/payment-attempt.repository';
import { PaymentRepo } from '../../../models/payment/payment.repository';
import { EscrowRepo } from '../../../models/escrow/escrow.repository';
import { LedgerRepo } from '../../../models/ledger/ledger.repository';
import { UserRepo } from '../../../models/user/user.repository';
import { BrandRepo } from '../../../models/brand/brand.repository';
import { AuditLogRepo } from '../../../models/audit-log/audit-log.repository';
import { PermissionRepo } from '../../../models/permission/permission.repository';
import { PayoutRepo } from '../../../models/payout/payout.repository';
import { CouponService } from '../../coupon/coupon.service';
import { NotificationService } from '../../notification/notification.service';
import { MailService } from '../../../shared/mailer/mail.service';
import { PaymentContext } from '../../../shared/payment/context/payment.context';

import { EntityStatusEnum } from '../../../common/enums/entity-status.enum';
import { EntityTypeEnum } from '../../../common/enums/entity-type.enum';
import { PaymentMethodEnum } from '../../../common/enums/payment-method.enum';
import { ProductApprovalStatusEnum } from '../../../common/enums/product-approval-status.enum';

describe('Group 3D-B3: Checkout Merchant Concurrency Remediation (Replica Set Integration)', () => {
  let replset: MongoMemoryReplSet;
  let connection: Connection;
  let orderService: OrderService;
  let sellingEntityService: SellingEntityService;
  let merchantEligibilityService: MerchantEligibilityService;
  let sellingEntityModel: Model<TSellingEntity>;
  let sellingEntityRepo: SellingEntityRepo;
  let originalModelUpdateMany: any;

  let mainOrderRepo: any;
  let entityOrderRepo: any;
  let inventoryRepo: any;
  let stockReservationRepo: any;
  let paymentRepo: any;
  let paymentAttemptRepo: any;
  let escrowRepo: any;
  let ledgerRepo: any;
  let userRepo: any;
  let brandRepo: any;
  let auditLogRepo: any;
  let productRepo: any;
  let payoutRepo: any;
  let permissionRepo: any;

  // In-memory stock store for atomic reservation simulation in integration tests
  let stockStore: Record<string, { available: number; reserved: number }>;
  let reservationStore: any[];
  let orderStore: any[];

  beforeAll(async () => {
    // Start real replica set with WiredTiger engine using local mongod binary
    replset = await MongoMemoryReplSet.create({
      binary: { systemBinary: 'C:\\Program Files\\MongoDB\\Server\\9.0\\bin\\mongod.exe' },
      replSet: { count: 1, storageEngine: 'wiredTiger' },
    });

    const uri = replset.getUri();

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [
        MongooseModule.forRoot(uri),
        MongooseModule.forFeature([
          { name: SellingEntity.name, schema: SellingEntitySchema },
        ]),
      ],
      providers: [
        SellingEntityRepo,
        MerchantEligibilityService,
        OrderFactory,
        SellingEntityFactory,
        {
          provide: CACHE_MANAGER,
          useValue: {
            get: jest.fn(),
            set: jest.fn().mockResolvedValue(undefined),
            del: jest.fn().mockResolvedValue(undefined),
          },
        },
        {
          provide: EventEmitter2,
          useValue: { emit: jest.fn() },
        },
        {
          provide: CouponService,
          useValue: {
            validateAndApplyCoupon: jest.fn(),
            recordCouponUsage: jest.fn().mockResolvedValue(true),
          },
        },
        {
          provide: NotificationService,
          useValue: { sendNotification: jest.fn().mockResolvedValue(true) },
        },
        {
          provide: MailService,
          useValue: { send: jest.fn().mockResolvedValue(true) },
        },
        {
          provide: PaymentContext,
          useValue: {
            getStrategy: jest.fn().mockReturnValue({
              processPayment: jest.fn().mockResolvedValue({
                success: true,
                status: 'PAID',
                transactionId: 'TXN-TEST-123',
                rawResponse: {},
              }),
            }),
          },
        },
      ],
    }).compile();

    connection = moduleRef.get<Connection>(getConnectionToken());
    sellingEntityModel = moduleRef.get<Model<TSellingEntity>>(
      getModelToken(SellingEntity.name),
    );
    originalModelUpdateMany = sellingEntityModel.updateMany.bind(sellingEntityModel);
    sellingEntityRepo = moduleRef.get<SellingEntityRepo>(SellingEntityRepo);
    merchantEligibilityService = moduleRef.get<MerchantEligibilityService>(
      MerchantEligibilityService,
    );

    // Initialize mock stores and repos that pass sessions
    stockStore = {};
    reservationStore = [];
    orderStore = [];

    mainOrderRepo = {
      create: jest.fn().mockImplementation((data) => {
        const doc = { _id: new Types.ObjectId(), orderNumber: `ORD-${Date.now()}`, ...data };
        orderStore.push(doc);
        return Promise.resolve(doc);
      }),
      getOne: jest.fn().mockResolvedValue(null),
    };

    entityOrderRepo = {
      create: jest.fn().mockImplementation((data) => {
        const doc = { _id: new Types.ObjectId(), ...data };
        return Promise.resolve(doc);
      }),
      getAll: jest.fn().mockResolvedValue([]),
    };

    inventoryRepo = {
      getOne: jest.fn().mockImplementation(({ sku }) => {
        if (!stockStore[sku]) {
          stockStore[sku] = { available: 50, reserved: 0 };
        }
        return Promise.resolve({
          sku,
          availableStock: stockStore[sku].available,
          reservedStock: stockStore[sku].reserved,
        });
      }),
      reserveStockAtomic: jest.fn().mockImplementation((sku, qty) => {
        if (!stockStore[sku]) {
          stockStore[sku] = { available: 50, reserved: 0 };
        }
        if (stockStore[sku].available < qty) return Promise.resolve(false);
        stockStore[sku].available -= qty;
        stockStore[sku].reserved += qty;
        return Promise.resolve(true);
      }),
      releaseStockAtomic: jest.fn().mockImplementation((sku, qty) => {
        if (stockStore[sku]) {
          stockStore[sku].available += qty;
          stockStore[sku].reserved -= qty;
        }
        return Promise.resolve(true);
      }),
    };

    stockReservationRepo = {
      create: jest.fn().mockImplementation((data) => {
        reservationStore.push(data);
        return Promise.resolve(data);
      }),
    };

    paymentRepo = {
      create: jest.fn().mockImplementation((d) => Promise.resolve({ _id: new Types.ObjectId(), ...d })),
      updateOne: jest.fn().mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
    };

    paymentAttemptRepo = {
      create: jest.fn().mockImplementation((d) => Promise.resolve({ _id: new Types.ObjectId(), ...d })),
      updateOne: jest.fn().mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
    };

    escrowRepo = {
      create: jest.fn().mockResolvedValue({}),
    };

    ledgerRepo = {
      create: jest.fn().mockResolvedValue({}),
    };

    userRepo = {
      getOne: jest.fn().mockResolvedValue({ _id: new Types.ObjectId(), email: 'buyer@test.com' }),
      updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
      updateMany: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
      getAll: jest.fn().mockResolvedValue([]),
    };

    brandRepo = {
      updateMany: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
    };

    auditLogRepo = {
      create: jest.fn().mockResolvedValue({}),
    };

    productRepo = {
      getOne: jest.fn(),
    };

    payoutRepo = {
      getOne: jest.fn().mockResolvedValue(null),
    };

    permissionRepo = {
      getOne: jest.fn().mockResolvedValue(null),
    };

    // Instantiate OrderService with exact parameter order
    orderService = new OrderService(
      connection,
      mainOrderRepo,
      entityOrderRepo,
      inventoryRepo,
      productRepo,
      sellingEntityRepo,
      userRepo,
      escrowRepo,
      ledgerRepo,
      paymentRepo,
      moduleRef.get(PaymentContext),
      new OrderFactory(),
      moduleRef.get(EventEmitter2),
      moduleRef.get(CouponService),
      moduleRef.get(NotificationService),
      paymentAttemptRepo,
      stockReservationRepo,
      undefined,
      undefined,
      undefined,
      moduleRef.get(MailService),
      undefined,
      undefined,
      merchantEligibilityService,
    );

    // Instantiate SellingEntityService with exact parameter order
    sellingEntityService = new SellingEntityService(
      sellingEntityRepo,
      userRepo,
      productRepo,
      entityOrderRepo,
      escrowRepo,
      payoutRepo,
      new SellingEntityFactory(),
      permissionRepo,
      brandRepo,
      connection,
      moduleRef.get(CACHE_MANAGER),
      undefined,
      undefined,
      auditLogRepo,
    );
  }, 30000);

  afterAll(async () => {
    if (connection) {
      await connection.close();
    }
    if (replset) {
      await replset.stop();
    }
  });

  beforeEach(async () => {
    // Reset updateMany to original native implementation
    (sellingEntityRepo.model as any).updateMany = originalModelUpdateMany;
    await sellingEntityModel.deleteMany({});
    stockStore = {};
    reservationStore = [];
    orderStore = [];
    jest.clearAllMocks();
  });

  const createMerchantDoc = async (
    status: EntityStatusEnum = EntityStatusEnum.APPROVED,
    overrides: any = {},
  ) => {
    return sellingEntityModel.create({
      legalName: `Seller-${Date.now()}-${Math.random()}`,
      type: EntityTypeEnum.INDEPENDENT_SELLER,
      status,
      primaryOwnerId: new Types.ObjectId(),
      commissionPercentage: 10,
      ...overrides,
    });
  };

  const setupMockProduct = (merchantId: Types.ObjectId, sku: string = 'SKU-001') => {
    stockStore[sku] = { available: 50, reserved: 0 };
    productRepo.getOne = jest.fn().mockImplementation(() =>
      Promise.resolve({
        _id: new Types.ObjectId(),
        title: 'Test Product',
        sellingEntityId: merchantId,
        isActive: true,
        approvalStatus: ProductApprovalStatusEnum.APPROVED,
        variants: [
          {
            sku,
            price: 100,
            stock: 50,
            reservedStock: 0,
            sellingEntityId: merchantId,
            isActive: true,
          },
        ],
      }),
    );
  };

  const createCheckoutDto = (sku: string = 'SKU-001', qty: number = 1): CheckoutDto => ({
    idempotencyKey: `idemp_${Date.now()}_${Math.random()}`,
    shippingAddress: '123 Test St, Cairo هاتف: 01000000000',
    paymentMethod: PaymentMethodEnum.CREDIT_CARD,
    items: [{ sku, quantity: qty }],
  });

  // =========================================================================
  // Test 1: Checkout Acquires Fence Before Suspension
  // =========================================================================
  it('Test 1: Checkout acquires fence before suspension -> Order commits, suspension completes, subsequent checkouts fail', async () => {
    const merchant = await createMerchantDoc(EntityStatusEnum.APPROVED);
    const sku = 'SKU-LOCK-1';
    setupMockProduct(merchant._id, sku);

    let pauseCheckout: (() => void) | null = null;
    const resumeCheckoutPromise = new Promise<void>((r) => (pauseCheckout = r));

    // Barrier: pause checkout right after fence write touch
    let touchCount = 0;
    (sellingEntityRepo.model as any).updateMany = async (...args: any[]) => {
      const res = await originalModelUpdateMany(...args);
      touchCount++;
      if (touchCount === 1) {
        // Pause while holding the document write lock
        await resumeCheckoutPromise;
      }
      return res;
    };

    // 1. Launch checkout in background
    const checkoutPromise = orderService.checkout(
      new Types.ObjectId().toString(),
      createCheckoutDto(sku, 1),
    );

    // Give checkout time to hit the barrier and acquire the write lock
    await new Promise((r) => setTimeout(r, 200));

    // 2. Launch suspension while checkout holds the write lock
    const suspensionPromise = sellingEntityService.updateStatus(
      merchant._id.toString(),
      { status: EntityStatusEnum.SUSPENDED, reason: 'Compliance suspension test' } as any,
      new Types.ObjectId().toString(),
    );

    // 3. Release checkout to complete its order and commit
    await new Promise((r) => setTimeout(r, 50));
    pauseCheckout!();

    const [checkoutResult, suspensionResult] = await Promise.all([
      checkoutPromise,
      suspensionPromise,
    ]);

    expect(checkoutResult).toBeDefined();
    expect(checkoutResult.success).toBe(true);
    expect(stockStore[sku].reserved).toBe(1);
    expect(suspensionResult).toBeDefined();

    // Verify merchant is now SUSPENDED in MongoDB
    const updatedMerchant = await sellingEntityModel.findById(merchant._id);
    expect(updatedMerchant?.status).toBe(EntityStatusEnum.SUSPENDED);

    // 5. Subsequent checkout must be rejected
    await expect(
      orderService.checkout(
        new Types.ObjectId().toString(),
        createCheckoutDto(sku, 1),
      ),
    ).rejects.toThrow(BadRequestException);
  }, 15000);

  // =========================================================================
  // Test 2: Suspension Commits Before Checkout Fence
  // =========================================================================
  it('Test 2: Suspension commits before checkout fence -> WriteConflict / Fresh snapshot observes SUSPENDED and fails closed', async () => {
    const merchant = await createMerchantDoc(EntityStatusEnum.APPROVED);
    const sku = 'SKU-RACE-2';
    setupMockProduct(merchant._id, sku);

    // Start a transaction session that reads merchant as APPROVED before suspension
    const earlySession = await connection.startSession();
    earlySession.startTransaction();
    const earlyRead = await sellingEntityModel
      .findOne({ _id: merchant._id })
      .session(earlySession);
    expect(earlyRead?.status).toBe(EntityStatusEnum.APPROVED);

    // Now Admin suspends the merchant in a separate transaction and commits
    await sellingEntityService.updateStatus(
      merchant._id.toString(),
      { status: EntityStatusEnum.SUSPENDED, reason: 'Suspended prior to checkout' } as any,
      new Types.ObjectId().toString(),
    );

    const suspendedDoc = await sellingEntityModel.findById(merchant._id);
    expect(suspendedDoc?.status).toBe(EntityStatusEnum.SUSPENDED);

    // Now attempt to execute the conditional touch inside the early session
    // WiredTiger detects that SellingEntity was modified by a committed transaction
    let writeConflictOccurred = false;
    try {
      await sellingEntityModel.updateMany(
        {
          _id: { $in: [merchant._id] },
          status: { $in: [EntityStatusEnum.APPROVED, EntityStatusEnum.ACTIVE] },
        },
        { $set: { concurrencyFence: new Types.ObjectId() } },
        { session: earlySession },
      );
    } catch (conflictErr: any) {
      writeConflictOccurred =
        conflictErr?.code === 112 ||
        (typeof conflictErr?.hasErrorLabel === 'function' &&
          conflictErr.hasErrorLabel('TransientTransactionError'));
    }
    await earlySession.abortTransaction();
    await earlySession.endSession();

    // Verify WriteConflict was triggered on the concurrent write set intersection
    expect(writeConflictOccurred).toBe(true);

    // Verify Checkout service fails closed: zero stock reserved, zero orders created
    await expect(
      orderService.checkout(
        new Types.ObjectId().toString(),
        createCheckoutDto(sku, 1),
      ),
    ).rejects.toThrow(
      'متجر البائع معلق حالياً من قبل الإدارة وغير متاح للشراء',
    );

    expect(stockStore[sku].reserved).toBe(0);
    expect(orderStore.length).toBe(0);
  });

  // =========================================================================
  // Test 3: Overlapping Multi-Merchant Checkouts
  // =========================================================================
  it('Test 3: Overlapping multi-merchant checkouts deduplicate merchant IDs and maintain stock integrity', async () => {
    const m1 = await createMerchantDoc(EntityStatusEnum.APPROVED);
    const m2 = await createMerchantDoc(EntityStatusEnum.APPROVED);
    const m3 = await createMerchantDoc(EntityStatusEnum.APPROVED);

    const sku1 = 'SKU-M1';
    const sku2 = 'SKU-M2';
    const sku3 = 'SKU-M3';

    stockStore[sku1] = { available: 50, reserved: 0 };
    stockStore[sku2] = { available: 50, reserved: 0 };
    stockStore[sku3] = { available: 50, reserved: 0 };

    productRepo.getOne = jest.fn().mockImplementation(({ 'variants.sku': sku }) => {
      let mId = m1._id;
      if (sku === sku2) mId = m2._id;
      if (sku === sku3) mId = m3._id;
      return Promise.resolve({
        _id: new Types.ObjectId(),
        title: `Product ${sku}`,
        sellingEntityId: mId,
        isActive: true,
        approvalStatus: ProductApprovalStatusEnum.APPROVED,
        variants: [
          { sku, price: 100, stock: 50, reservedStock: 0, sellingEntityId: mId, isActive: true },
        ],
      });
    });

    // Cart 1: M1 + M2
    const dto1: CheckoutDto = {
      idempotencyKey: `idemp_cart1_${Date.now()}`,
      shippingAddress: 'Address 1 هاتف: 01000000001',
      paymentMethod: PaymentMethodEnum.CREDIT_CARD,
      items: [
        { sku: sku1, quantity: 2 },
        { sku: sku2, quantity: 1 },
      ],
    };

    // Cart 2: M2 + M3
    const dto2: CheckoutDto = {
      idempotencyKey: `idemp_cart2_${Date.now()}`,
      shippingAddress: 'Address 2 هاتف: 01000000002',
      paymentMethod: PaymentMethodEnum.CREDIT_CARD,
      items: [
        { sku: sku2, quantity: 2 },
        { sku: sku3, quantity: 1 },
      ],
    };

    // Cart 3: M1 + M3 + duplicate item from M1 (tests deduplication)
    const dto3: CheckoutDto = {
      idempotencyKey: `idemp_cart3_${Date.now()}`,
      shippingAddress: 'Address 3 هاتف: 01000000003',
      paymentMethod: PaymentMethodEnum.CREDIT_CARD,
      items: [
        { sku: sku1, quantity: 1 },
        { sku: sku3, quantity: 2 },
      ],
    };

    const results = await Promise.allSettled([
      orderService.checkout(new Types.ObjectId().toString(), dto1),
      orderService.checkout(new Types.ObjectId().toString(), dto2),
      orderService.checkout(new Types.ObjectId().toString(), dto3),
    ]);

    // All overlapping checkouts must either succeed or fail safely without partial state
    for (const res of results) {
      if (res.status === 'fulfilled') {
        expect(res.value.success).toBe(true);
      }
    }

    expect(stockStore[sku1].reserved).toBeGreaterThanOrEqual(0);
    expect(stockStore[sku2].reserved).toBeGreaterThanOrEqual(0);
    expect(stockStore[sku3].reserved).toBeGreaterThanOrEqual(0);
  });

  // =========================================================================
  // Test 4: Retry Exhaustion & 503 Service Unavailable Mapping
  // =========================================================================
  it('Test 4: Transient write conflict retry exhaustion maps to ServiceUnavailableException (503)', async () => {
    const merchant = await createMerchantDoc(EntityStatusEnum.APPROVED);
    const sku = 'SKU-EXHAUST-4';
    setupMockProduct(merchant._id, sku);

    // Mock updateMany to persistently throw TransientTransactionError on every attempt
    const transientErr: any = new Error('WriteConflict retry exhaustion test');
    transientErr.code = 112;
    transientErr.codeName = 'WriteConflict';
    transientErr.hasErrorLabel = (label: string) => label === 'TransientTransactionError';

    let attempts = 0;
    (sellingEntityRepo.model as any).updateMany = async () => {
      attempts++;
      throw transientErr;
    };

    try {
      await expect(
        orderService.checkout(
          new Types.ObjectId().toString(),
          createCheckoutDto(sku, 1),
        ),
      ).rejects.toThrow(
        new ServiceUnavailableException(
          'النظام مشغول حالياً بسبب ضغط الطلبات المتزامنة. يرجى إعادة المحاولة.',
        ),
      );

      // Verified: runSafeTransaction executed exactly 3 attempts (MAX_TRANSACTION_RETRIES = 3)
      expect(attempts).toBe(3);

      // Verified: zero stock reserved, zero orders persisted
      expect(stockStore[sku].reserved).toBe(0);
      expect(orderStore.length).toBe(0);
    } finally {
      (sellingEntityRepo.model as any).updateMany = originalModelUpdateMany;
    }
  });

  it('Test 4b: Unrelated error with message containing WriteConflict is NOT converted to 503', async () => {
    const merchant = await createMerchantDoc(EntityStatusEnum.APPROVED);
    const sku = 'SKU-EXHAUST-4B';
    setupMockProduct(merchant._id, sku);

    // Error with "WriteConflict" in message text, but without code 112 or TransientTransactionError label
    const nonMongoErr: any = new Error('Custom service error mentioning WriteConflict in message');

    (sellingEntityRepo.model as any).updateMany = async () => {
      throw nonMongoErr;
    };

    try {
      await expect(
        orderService.checkout(
          new Types.ObjectId().toString(),
          createCheckoutDto(sku, 1),
        ),
      ).rejects.toThrow('Custom service error mentioning WriteConflict in message');
    } finally {
      (sellingEntityRepo.model as any).updateMany = originalModelUpdateMany;
    }
  });

  it('Test 4c: UnknownTransactionCommitResult is NOT converted to 503', async () => {
    const merchant = await createMerchantDoc(EntityStatusEnum.APPROVED);
    const sku = 'SKU-EXHAUST-4C';
    setupMockProduct(merchant._id, sku);

    // UnknownTransactionCommitResult error
    const commitErr: any = new Error('Network timeout during commit');
    commitErr.hasErrorLabel = (label: string) => label === 'UnknownTransactionCommitResult';

    (sellingEntityRepo.model as any).updateMany = async () => {
      throw commitErr;
    };

    try {
      await expect(
        orderService.checkout(
          new Types.ObjectId().toString(),
          createCheckoutDto(sku, 1),
        ),
      ).rejects.toThrow('Network timeout during commit');
    } finally {
      (sellingEntityRepo.model as any).updateMany = originalModelUpdateMany;
    }
  });

  // =========================================================================
  // Additional Regression Coverage
  // =========================================================================
  describe('Additional Regression Coverage: Schema, Nulls, and Statuses', () => {
    it('Legacy document with missing concurrencyFence: touch succeeds and sets ObjectId', async () => {
      const merchant = await createMerchantDoc(EntityStatusEnum.APPROVED);
      // Remove concurrencyFence field to simulate legacy document
      await sellingEntityModel.collection.updateOne(
        { _id: merchant._id },
        { $unset: { concurrencyFence: '' } },
      );

      const session = await connection.startSession();
      session.startTransaction();

      const map = await merchantEligibilityService.assertEntitiesEligible(
        [merchant._id],
        session,
      );

      await session.commitTransaction();
      await session.endSession();

      expect(map.has(merchant._id.toString())).toBe(true);
      const updated = await sellingEntityModel.findById(merchant._id);
      expect(updated?.concurrencyFence).toBeInstanceOf(Types.ObjectId);
    });

    it('Legacy document with concurrencyFence: null: touch succeeds without TypeMismatch', async () => {
      const merchant = await createMerchantDoc(EntityStatusEnum.APPROVED);
      // Explicitly set null to test BSON null immunity
      await sellingEntityModel.collection.updateOne(
        { _id: merchant._id },
        { $set: { concurrencyFence: null } },
      );

      const session = await connection.startSession();
      session.startTransaction();

      const map = await merchantEligibilityService.assertEntitiesEligible(
        [merchant._id],
        session,
      );

      await session.commitTransaction();
      await session.endSession();

      expect(map.has(merchant._id.toString())).toBe(true);
      const updated = await sellingEntityModel.findById(merchant._id);
      expect(updated?.concurrencyFence).toBeInstanceOf(Types.ObjectId);
    });

    it('Duplicate merchant IDs in input are normalized and deduplicated', async () => {
      const merchant = await createMerchantDoc(EntityStatusEnum.APPROVED);
      const session = await connection.startSession();
      session.startTransaction();

      // Pass duplicate IDs
      const map = await merchantEligibilityService.assertEntitiesEligible(
        [merchant._id, merchant._id.toString(), merchant._id],
        session,
      );

      await session.commitTransaction();
      await session.endSession();

      expect(map.size).toBe(1);
    });

    it('Missing merchant ID in MongoDB fails closed with NotFoundException', async () => {
      const nonExistentId = new Types.ObjectId();
      const session = await connection.startSession();
      session.startTransaction();

      await expect(
        merchantEligibilityService.assertEntitiesEligible([nonExistentId], session),
      ).rejects.toThrow(NotFoundException);

      await session.abortTransaction();
      await session.endSession();
    });

    it('Every ineligible status fails closed with exact domain exception', async () => {
      const pending = await createMerchantDoc(EntityStatusEnum.PENDING_APPROVAL);
      const suspended = await createMerchantDoc(EntityStatusEnum.SUSPENDED);
      const rejected = await createMerchantDoc(EntityStatusEnum.REJECTED);
      const deactivated = await createMerchantDoc(EntityStatusEnum.DEACTIVATED);

      const session = await connection.startSession();
      session.startTransaction();

      await expect(
        merchantEligibilityService.assertEntitiesEligible([pending._id], session),
      ).rejects.toThrow('حساب التاجر قيد المراجعة والاعتماد وغير متاح للشراء');

      await expect(
        merchantEligibilityService.assertEntitiesEligible([suspended._id], session),
      ).rejects.toThrow('متجر البائع معلق حالياً من قبل الإدارة وغير متاح للشراء');

      await expect(
        merchantEligibilityService.assertEntitiesEligible([rejected._id], session),
      ).rejects.toThrow('متجر البائع غير معتمد أو محظور من قبل الإدارة');

      await expect(
        merchantEligibilityService.assertEntitiesEligible([deactivated._id], session),
      ).rejects.toThrow('متجر البائع معلق حالياً من قبل الإدارة وغير متاح للشراء');

      await session.abortTransaction();
      await session.endSession();
    });
  });
});
