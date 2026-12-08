import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';
import { PaymentService } from '../payment.service';
import { MainOrderStatusEnum } from '../../../common/enums/main-order-status.enum';
import { PaymentStatusEnum } from '../../../common/enums/payment-status.enum';
import { EntityStatusEnum } from '../../../common/enums/entity-status.enum';

describe('Payment Initiation Merchant Restriction (BUG-3DB-006A)', () => {
  let paymentService: PaymentService;
  let mainOrderRepo: any;
  let entityOrderRepo: any;
  let paymentRepo: any;
  let paymentAttemptRepo: any;
  let merchantEligibilityService: any;
  let sellingEntityRepo: any;

  beforeEach(() => {
    mainOrderRepo = {
      getOne: jest.fn(),
    };
    entityOrderRepo = {
      getAll: jest.fn(),
    };
    paymentRepo = {
      getOne: jest.fn().mockResolvedValue(null),
    };
    paymentAttemptRepo = {
      getAll: jest.fn().mockResolvedValue([]),
    };
    sellingEntityRepo = {
      getOne: jest.fn(),
      model: {
        findById: jest.fn(),
        find: jest.fn(),
      },
    };
    merchantEligibilityService = {
      isEligible: jest.fn((status) => status === 'APPROVED' || status === 'ACTIVE'),
      assertEntitiesEligible: jest.fn(),
    };

    paymentService = new PaymentService(
      paymentRepo,
      {} as any, // escrowRepo
      {} as any, // payoutRepo
      mainOrderRepo,
      entityOrderRepo,
      {} as any, // inventoryRepo
      sellingEntityRepo,
      {} as any, // ledgerRepo
      {} as any, // userRepo
      {} as any, // paymentFactory
      {} as any, // eventEmitter
      undefined,  // connection
      paymentAttemptRepo,
      {} as any, // stockReservationRepo
      merchantEligibilityService,
    );
  });

  const setupMainOrderAndSubOrders = (
    orderStatus = MainOrderStatusEnum.PENDING_PAYMENT,
    sellers: { id: Types.ObjectId }[] = [{ id: new Types.ObjectId() }],
  ) => {
    const mainOrderId = new Types.ObjectId();
    const orderNumber = 'ORD-2026-INIT-01';

    mainOrderRepo.getOne.mockResolvedValue({
      _id: mainOrderId,
      orderNumber,
      status: orderStatus,
    });

    entityOrderRepo.getAll.mockResolvedValue(
      sellers.map((s) => ({
        _id: new Types.ObjectId(),
        mainOrderId,
        sellingEntityId: s.id,
        status: 'PENDING',
      })),
    );

    return { mainOrderId, orderNumber, sellers };
  };

  it('1. Succeeds when all merchants in order are APPROVED', async () => {
    const sellerId = new Types.ObjectId();
    const { orderNumber } = setupMainOrderAndSubOrders(MainOrderStatusEnum.PENDING_PAYMENT, [
      { id: sellerId },
    ]);

    merchantEligibilityService.assertEntitiesEligible.mockResolvedValue(new Map());

    await expect(
      paymentService.validatePaymentInitiation(orderNumber, 100),
    ).resolves.toBeUndefined();

    expect(merchantEligibilityService.assertEntitiesEligible).toHaveBeenCalledWith([
      sellerId.toString(),
    ]);
  });

  it('2. Succeeds when merchant is legacy ACTIVE', async () => {
    const sellerId = new Types.ObjectId();
    const { orderNumber } = setupMainOrderAndSubOrders(MainOrderStatusEnum.PENDING_PAYMENT, [
      { id: sellerId },
    ]);

    merchantEligibilityService.assertEntitiesEligible.mockResolvedValue(new Map());

    await expect(
      paymentService.validatePaymentInitiation(orderNumber, 100),
    ).resolves.toBeUndefined();

    expect(merchantEligibilityService.assertEntitiesEligible).toHaveBeenCalledWith([
      sellerId.toString(),
    ]);
  });

  it('3. Rejects initiation when one merchant is SUSPENDED', async () => {
    const sellerId = new Types.ObjectId();
    const { orderNumber } = setupMainOrderAndSubOrders(MainOrderStatusEnum.PENDING_PAYMENT, [
      { id: sellerId },
    ]);

    merchantEligibilityService.assertEntitiesEligible.mockRejectedValue(
      new BadRequestException('متجر البائع معلق حالياً من قبل الإدارة وغير متاح للشراء'),
    );

    await expect(
      paymentService.validatePaymentInitiation(orderNumber, 100),
    ).rejects.toThrow(BadRequestException);

    await expect(
      paymentService.validatePaymentInitiation(orderNumber, 100),
    ).rejects.toThrow('متجر البائع معلق حالياً من قبل الإدارة وغير متاح للشراء');
  });

  it('4. Rejects initiation when one merchant is REJECTED', async () => {
    const sellerId = new Types.ObjectId();
    const { orderNumber } = setupMainOrderAndSubOrders(MainOrderStatusEnum.PENDING_PAYMENT, [
      { id: sellerId },
    ]);

    merchantEligibilityService.assertEntitiesEligible.mockRejectedValue(
      new BadRequestException('متجر البائع غير معتمد أو محظور من قبل الإدارة'),
    );

    await expect(
      paymentService.validatePaymentInitiation(orderNumber, 100),
    ).rejects.toThrow('متجر البائع غير معتمد أو محظور من قبل الإدارة');
  });

  it('5. Rejects initiation when one merchant is DEACTIVATED', async () => {
    const sellerId = new Types.ObjectId();
    const { orderNumber } = setupMainOrderAndSubOrders(MainOrderStatusEnum.PENDING_PAYMENT, [
      { id: sellerId },
    ]);

    merchantEligibilityService.assertEntitiesEligible.mockRejectedValue(
      new BadRequestException('متجر البائع معلق حالياً من قبل الإدارة وغير متاح للشراء'),
    );

    await expect(
      paymentService.validatePaymentInitiation(orderNumber, 100),
    ).rejects.toThrow('متجر البائع معلق حالياً من قبل الإدارة وغير متاح للشراء');
  });

  it('6. Mixed multi-seller order: Rejects initiation when Seller A is APPROVED but Seller B is SUSPENDED', async () => {
    const sellerA = new Types.ObjectId();
    const sellerB = new Types.ObjectId();
    const { orderNumber } = setupMainOrderAndSubOrders(MainOrderStatusEnum.PENDING_PAYMENT, [
      { id: sellerA },
      { id: sellerB },
    ]);

    merchantEligibilityService.assertEntitiesEligible.mockRejectedValue(
      new BadRequestException('متجر البائع معلق حالياً من قبل الإدارة وغير متاح للشراء'),
    );

    await expect(
      paymentService.validatePaymentInitiation(orderNumber, 250),
    ).rejects.toThrow(BadRequestException);

    expect(merchantEligibilityService.assertEntitiesEligible).toHaveBeenCalledWith(
      expect.arrayContaining([sellerA.toString(), sellerB.toString()]),
    );
  });

  it('7. Rejects initiation when SellingEntity document is missing in DB', async () => {
    const sellerId = new Types.ObjectId();
    const { orderNumber } = setupMainOrderAndSubOrders(MainOrderStatusEnum.PENDING_PAYMENT, [
      { id: sellerId },
    ]);

    merchantEligibilityService.assertEntitiesEligible.mockRejectedValue(
      new NotFoundException('متجر البائع المطلوب غير موجود'),
    );

    await expect(
      paymentService.validatePaymentInitiation(orderNumber, 100),
    ).rejects.toThrow(NotFoundException);
  });

  it('8. Rejects initiation when sellingEntityId is malformed/invalid in EntityOrder', async () => {
    const { orderNumber } = setupMainOrderAndSubOrders(MainOrderStatusEnum.PENDING_PAYMENT, [
      { id: 'invalid-id' as any },
    ]);

    await expect(
      paymentService.validatePaymentInitiation(orderNumber, 100),
    ).rejects.toThrow(BadRequestException);
  });

  it('9. Rejects initiation when no EntityOrders exist for MainOrder', async () => {
    const mainOrderId = new Types.ObjectId();
    const orderNumber = 'ORD-EMPTY-SUB';

    mainOrderRepo.getOne.mockResolvedValue({
      _id: mainOrderId,
      orderNumber,
      status: MainOrderStatusEnum.PENDING_PAYMENT,
    });
    entityOrderRepo.getAll.mockResolvedValue([]);

    await expect(
      paymentService.validatePaymentInitiation(orderNumber, 100),
    ).rejects.toThrow(/No vendor sub-orders found/);
  });

  it('10. Rejects initiation when MainOrder is missing', async () => {
    mainOrderRepo.getOne.mockResolvedValue(null);

    await expect(
      paymentService.validatePaymentInitiation('NON-EXISTENT-ORDER', 100),
    ).rejects.toThrow(NotFoundException);
  });

  it('11. Rejects initiation when MainOrder is already PAID', async () => {
    const sellerId = new Types.ObjectId();
    const { orderNumber } = setupMainOrderAndSubOrders(MainOrderStatusEnum.PAID, [
      { id: sellerId },
    ]);

    await expect(
      paymentService.validatePaymentInitiation(orderNumber, 100),
    ).rejects.toThrow(/Order has already been paid and captured/);
  });

  it('12. Rejects initiation when MainOrder is CANCELLED', async () => {
    const sellerId = new Types.ObjectId();
    const { orderNumber } = setupMainOrderAndSubOrders(MainOrderStatusEnum.CANCELLED, [
      { id: sellerId },
    ]);

    await expect(
      paymentService.validatePaymentInitiation(orderNumber, 100),
    ).rejects.toThrow(/Order has been cancelled and cannot be paid/);
  });

  it('13. Rejects initiation when conflicting payment attempt exists', async () => {
    const sellerId = new Types.ObjectId();
    const { orderNumber } = setupMainOrderAndSubOrders(MainOrderStatusEnum.PENDING_PAYMENT, [
      { id: sellerId },
    ]);

    paymentAttemptRepo.getAll.mockResolvedValue([
      { status: 'CONFLICT', orderId: new Types.ObjectId() },
    ]);

    await expect(
      paymentService.validatePaymentInitiation(orderNumber, 100),
    ).rejects.toThrow(/discrepancy is currently pending manual financial review/);
  });
});
