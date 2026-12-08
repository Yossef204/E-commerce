import { Types } from 'mongoose';
import { BadRequestException, ForbiddenException, ServiceUnavailableException } from '@nestjs/common';
import { PaymentService } from '../payment.service';
import { EscrowStatusEnum } from '../../../common/enums/escrow-status.enum';
import { OrderService } from '../../order/order.service';
import { EntityOrderStatusEnum } from '../../../common/enums/entity-order-status.enum';
import { LedgerAccountEnum } from '../../../common/enums/ledger-account.enum';
import {
  LedgerMovementTypeEnum,
  LedgerEntryStatusEnum,
} from '../../../models/ledger/ledger-entry.schema';
import { PaymentMethodEnum } from '../../../common/enums/payment-method.enum';

describe('Part B — Fail-Closed Escrow Release & Delivery Separation', () => {
  describe('B2: PaymentService.releaseEscrow Fail-Closed Guard', () => {
    let paymentService: PaymentService;
    let escrowRepo: any;
    let sellingEntityRepo: any;
    let merchantEligibilityService: any;
    let eventEmitter: any;

    beforeEach(() => {
      escrowRepo = {
        getOne: jest.fn(),
        updateOne: jest.fn(),
      };
      sellingEntityRepo = {
        getOne: jest.fn(),
      };
      merchantEligibilityService = {
        assertEntityEligible: jest.fn(),
      };
      eventEmitter = {
        emit: jest.fn(),
      };

      paymentService = new PaymentService(
        {} as any, // 0: paymentRepo
        escrowRepo, // 1: escrowRepo
        {} as any, // 2: payoutRepo
        {} as any, // 3: mainOrderRepo
        {} as any, // 4: entityOrderRepo
        {} as any, // 5: inventoryRepo
        sellingEntityRepo, // 6: sellingEntityRepo
        {} as any, // 7: ledgerRepo
        {} as any, // 8: userRepo
        {} as any, // 9: paymentFactory
        eventEmitter, // 10: eventEmitter
        {} as any, // 11: connection
        {} as any, // 12: paymentAttemptRepo
        {} as any, // 13: stockReservationRepo
        merchantEligibilityService, // 14: merchantEligibilityService
      );
    });

    it('B1: Escrow missing sellingEntityId: release blocked with BadRequestException', async () => {
      const entityOrderId = new Types.ObjectId().toString();
      escrowRepo.getOne.mockResolvedValue({
        _id: new Types.ObjectId(),
        entityOrderId: new Types.ObjectId(entityOrderId),
        sellingEntityId: null, // MISSING SELLER
        status: EscrowStatusEnum.HELD,
        netAmount: 500,
      });

      await expect(
        paymentService.releaseEscrow({ entityOrderId }),
      ).rejects.toThrow(BadRequestException);

      expect(escrowRepo.updateOne).not.toHaveBeenCalled();
      expect(eventEmitter.emit).not.toHaveBeenCalled();
    });

    it('B2: Eligibility service unavailable: release blocked with ServiceUnavailableException', async () => {
      // Re-instantiate paymentService without merchantEligibilityService
      const serviceWithoutEligibility = new PaymentService(
        {} as any, // 0: paymentRepo
        escrowRepo, // 1: escrowRepo
        {} as any, // 2: payoutRepo
        {} as any, // 3: mainOrderRepo
        {} as any, // 4: entityOrderRepo
        {} as any, // 5: inventoryRepo
        sellingEntityRepo, // 6: sellingEntityRepo
        {} as any, // 7: ledgerRepo
        {} as any, // 8: userRepo
        {} as any, // 9: paymentFactory
        eventEmitter, // 10: eventEmitter
        {} as any, // 11: connection
        {} as any, // 12: paymentAttemptRepo
        {} as any, // 13: stockReservationRepo
        undefined, // 14: merchantEligibilityService missing!
      );

      const entityOrderId = new Types.ObjectId().toString();
      escrowRepo.getOne.mockResolvedValue({
        _id: new Types.ObjectId(),
        entityOrderId: new Types.ObjectId(entityOrderId),
        sellingEntityId: new Types.ObjectId(),
        status: EscrowStatusEnum.HELD,
        netAmount: 500,
      });

      await expect(
        serviceWithoutEligibility.releaseEscrow({ entityOrderId }),
      ).rejects.toThrow(ServiceUnavailableException);

      expect(escrowRepo.updateOne).not.toHaveBeenCalled();
    });

    it('B3: Merchant SUSPENDED: release blocked with ForbiddenException', async () => {
      const entityOrderId = new Types.ObjectId().toString();
      const sellingEntityId = new Types.ObjectId();
      escrowRepo.getOne.mockResolvedValue({
        _id: new Types.ObjectId(),
        entityOrderId: new Types.ObjectId(entityOrderId),
        sellingEntityId,
        status: EscrowStatusEnum.HELD,
        netAmount: 500,
      });

      merchantEligibilityService.assertEntityEligible.mockRejectedValue(
        new ForbiddenException('حساب التاجر موقوف مؤقتاً من قبل الإدارة'),
      );

      await expect(
        paymentService.releaseEscrow({ entityOrderId }),
      ).rejects.toThrow(ForbiddenException);

      expect(escrowRepo.updateOne).not.toHaveBeenCalled();
      expect(eventEmitter.emit).not.toHaveBeenCalled();
    });

    it('B4: Merchant REJECTED: release blocked with ForbiddenException', async () => {
      const entityOrderId = new Types.ObjectId().toString();
      const sellingEntityId = new Types.ObjectId();
      escrowRepo.getOne.mockResolvedValue({
        _id: new Types.ObjectId(),
        entityOrderId: new Types.ObjectId(entityOrderId),
        sellingEntityId,
        status: EscrowStatusEnum.HELD,
        netAmount: 500,
      });

      merchantEligibilityService.assertEntityEligible.mockRejectedValue(
        new ForbiddenException('تم رفض طلب تسجيل المتجر من قبل الإدارة'),
      );

      await expect(
        paymentService.releaseEscrow({ entityOrderId }),
      ).rejects.toThrow(ForbiddenException);

      expect(escrowRepo.updateOne).not.toHaveBeenCalled();
    });

    it('B5: Merchant DEACTIVATED: release blocked with ForbiddenException', async () => {
      const entityOrderId = new Types.ObjectId().toString();
      const sellingEntityId = new Types.ObjectId();
      escrowRepo.getOne.mockResolvedValue({
        _id: new Types.ObjectId(),
        entityOrderId: new Types.ObjectId(entityOrderId),
        sellingEntityId,
        status: EscrowStatusEnum.HELD,
        netAmount: 500,
      });

      merchantEligibilityService.assertEntityEligible.mockRejectedValue(
        new ForbiddenException('المتجر غير نشط حالياً'),
      );

      await expect(
        paymentService.releaseEscrow({ entityOrderId }),
      ).rejects.toThrow(ForbiddenException);

      expect(escrowRepo.updateOne).not.toHaveBeenCalled();
    });

    it('B6: Merchant APPROVED: release succeeds and transitions escrow to RELEASED', async () => {
      const entityOrderId = new Types.ObjectId().toString();
      const sellingEntityId = new Types.ObjectId();
      const escrowId = new Types.ObjectId();

      escrowRepo.getOne.mockResolvedValue({
        _id: escrowId,
        entityOrderId: new Types.ObjectId(entityOrderId),
        sellingEntityId,
        status: EscrowStatusEnum.HELD,
        netAmount: 500,
      });

      merchantEligibilityService.assertEntityEligible.mockResolvedValue(true);
      escrowRepo.updateOne.mockResolvedValue({
        _id: escrowId,
        status: EscrowStatusEnum.RELEASED,
        releasedAt: new Date(),
      });
      sellingEntityRepo.getOne.mockResolvedValue({
        _id: sellingEntityId,
        primaryOwnerId: new Types.ObjectId(),
      });

      const result = await paymentService.releaseEscrow({ entityOrderId });

      expect(result).toBeDefined();
      expect(merchantEligibilityService.assertEntityEligible).toHaveBeenCalledWith(sellingEntityId);
      expect(escrowRepo.updateOne).toHaveBeenCalledWith(
        { _id: escrowId },
        expect.objectContaining({ status: EscrowStatusEnum.RELEASED }),
      );
      expect(eventEmitter.emit).toHaveBeenCalledWith('escrow.released', expect.any(Object));
    });

    it('B7: Repeated release request: idempotent response with no duplicate update', async () => {
      const entityOrderId = new Types.ObjectId().toString();
      const existingEscrow = {
        _id: new Types.ObjectId(),
        entityOrderId: new Types.ObjectId(entityOrderId),
        sellingEntityId: new Types.ObjectId(),
        status: EscrowStatusEnum.RELEASED, // Already released
        netAmount: 500,
      };

      escrowRepo.getOne.mockResolvedValue(existingEscrow);

      const result = await paymentService.releaseEscrow({ entityOrderId });

      expect(result.message).toBe('Escrow already released');
      expect(escrowRepo.updateOne).not.toHaveBeenCalled();
      expect(merchantEligibilityService.assertEntityEligible).not.toHaveBeenCalled();
    });

    it('B8: Escrow status mismatch (not HELD): rejected with BadRequestException', async () => {
      const entityOrderId = new Types.ObjectId().toString();
      escrowRepo.getOne.mockResolvedValue({
        _id: new Types.ObjectId(),
        entityOrderId: new Types.ObjectId(entityOrderId),
        sellingEntityId: new Types.ObjectId(),
        status: 'REFUNDED',
        netAmount: 500,
      });

      await expect(
        paymentService.releaseEscrow({ entityOrderId }),
      ).rejects.toThrow(BadRequestException);

      expect(escrowRepo.updateOne).not.toHaveBeenCalled();
    });
  });

  describe('B3: OrderService Delivery and Escrow Release Separation', () => {
    let orderService: any;
    let entityOrderRepo: any;
    let sellingEntityRepo: any;
    let escrowRepo: any;
    let paymentRepo: any;
    let ledgerRepo: any;
    let mainOrderRepo: any;
    let merchantEligibilityService: any;

    beforeEach(() => {
      mainOrderRepo = {
        updateOne: jest.fn().mockResolvedValue({}),
        getOne: jest.fn(),
      };
      entityOrderRepo = {
        getOne: jest.fn(),
        getAll: jest.fn().mockResolvedValue([]),
        updateOne: jest.fn(),
      };
      sellingEntityRepo = {
        getOne: jest.fn(),
      };
      escrowRepo = {
        getOne: jest.fn(),
        updateOne: jest.fn(),
      };
      paymentRepo = {
        getOne: jest.fn(),
      };
      ledgerRepo = {
        model: {
          updateMany: jest.fn().mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
        },
        create: jest.fn(),
      };
      merchantEligibilityService = {
        assertEntityEligible: jest.fn(),
      };

      orderService = new OrderService(
        {} as any, // 0: connection
        mainOrderRepo, // 1: mainOrderRepo
        entityOrderRepo, // 2: entityOrderRepo
        {} as any, // 3: inventoryRepo
        {} as any, // 4: productRepo
        sellingEntityRepo, // 5: sellingEntityRepo
        {} as any, // 6: userRepo
        escrowRepo, // 7: escrowRepo
        ledgerRepo, // 8: ledgerRepo
        paymentRepo, // 9: paymentRepo
        {} as any, // 10: paymentContext
        {} as any, // 11: orderFactory
        {} as any, // 12: eventEmitter
        {} as any, // 13: couponService
        {} as any, // 14: notificationService
        {} as any, // 15: paymentAttemptRepo
        {} as any, // 16: stockReservationRepo
        undefined, // 17: cacheService
        undefined, // 18: cacheManagerInstance
        undefined, // 19: mailerService
        undefined, // 20: mailServiceInstance
        undefined, // 21: paymentOutboxRepo
        undefined, // 22: redisClient
        merchantEligibilityService, // 23: merchantEligibilityService
      );
    });

    it('B9: Delivery recorded while merchant is SUSPENDED: delivery is recorded, but escrow remains HELD and ledger remains HELD_ESCROW', async () => {
      const entityOrderId = new Types.ObjectId();
      const sellingEntityId = new Types.ObjectId();
      const sellerUserId = new Types.ObjectId();

      const entityOrder = {
        _id: entityOrderId,
        mainOrderId: new Types.ObjectId(),
        sellingEntityId,
        status: EntityOrderStatusEnum.SHIPPED,
        statusHistory: [],
      };

      const escrow = {
        _id: new Types.ObjectId(),
        entityOrderId,
        sellingEntityId,
        status: EscrowStatusEnum.HELD,
        netAmount: 450,
      };

      entityOrderRepo.getOne.mockResolvedValue(entityOrder);
      sellingEntityRepo.getOne.mockResolvedValue({
        _id: sellingEntityId,
        primaryOwnerId: sellerUserId,
        status: 'SUSPENDED',
      });
      escrowRepo.getOne.mockResolvedValue(escrow);
      paymentRepo.getOne.mockResolvedValue({
        paymentMethod: PaymentMethodEnum.CARD,
      });

      // Merchant is suspended: eligibility check throws ForbiddenException
      merchantEligibilityService.assertEntityEligible.mockRejectedValue(
        new ForbiddenException('حساب التاجر موقوف مؤقتاً من قبل الإدارة'),
      );

      entityOrderRepo.updateOne.mockResolvedValue({
        ...entityOrder,
        status: EntityOrderStatusEnum.DELIVERED,
      });

      const currentUser = { id: sellerUserId.toString(), role: 'SELLER' };
      const result = await orderService.updateEntityOrderStatus(
        sellerUserId.toString(),
        entityOrderId.toString(),
        { status: EntityOrderStatusEnum.DELIVERED },
        currentUser,
      );

      expect(result).toBeDefined();

      // 1. Delivery status WAS recorded (the delivery genuinely happened)
      expect(entityOrderRepo.updateOne).toHaveBeenCalledWith(
        { _id: entityOrderId },
        expect.objectContaining({ status: EntityOrderStatusEnum.DELIVERED }),
      );

      // 2. Financial release was BLOCKED: escrow was NEVER marked RELEASED
      expect(escrowRepo.updateOne).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ status: EscrowStatusEnum.RELEASED }),
      );

      // 3. Ledger was NEVER converted to AVAILABLE
      expect(ledgerRepo.model.updateMany).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          $set: expect.objectContaining({ status: LedgerEntryStatusEnum.AVAILABLE }),
        }),
      );

      // 4. Auditable note recorded in statusHistory
      expect(entityOrderRepo.updateOne).toHaveBeenCalledWith(
        { _id: entityOrderId },
        expect.objectContaining({
          $push: {
            statusHistory: expect.objectContaining({
              status: EntityOrderStatusEnum.DELIVERED,
              note: expect.stringContaining('تم تجميد تحرير أموال الضمان لعدم أهلية المتجر'),
            }),
          },
        }),
      );
    });

    it('B10: Delivery recorded when merchant is APPROVED: normal delivery and escrow release succeed', async () => {
      const entityOrderId = new Types.ObjectId();
      const sellingEntityId = new Types.ObjectId();
      const sellerUserId = new Types.ObjectId();

      const entityOrder = {
        _id: entityOrderId,
        mainOrderId: new Types.ObjectId(),
        sellingEntityId,
        status: EntityOrderStatusEnum.SHIPPED,
        statusHistory: [],
      };

      const escrow = {
        _id: new Types.ObjectId(),
        entityOrderId,
        sellingEntityId,
        status: EscrowStatusEnum.HELD,
        netAmount: 450,
      };

      entityOrderRepo.getOne.mockResolvedValue(entityOrder);
      sellingEntityRepo.getOne.mockResolvedValue({
        _id: sellingEntityId,
        primaryOwnerId: sellerUserId,
        status: 'APPROVED',
      });
      escrowRepo.getOne.mockResolvedValue(escrow);
      paymentRepo.getOne.mockResolvedValue({
        paymentMethod: PaymentMethodEnum.CARD,
      });

      merchantEligibilityService.assertEntityEligible.mockResolvedValue(true);
      entityOrderRepo.updateOne.mockResolvedValue({
        ...entityOrder,
        status: EntityOrderStatusEnum.DELIVERED,
      });

      const currentUser = { id: sellerUserId.toString(), role: 'SELLER' };
      const result = await orderService.updateEntityOrderStatus(
        sellerUserId.toString(),
        entityOrderId.toString(),
        { status: EntityOrderStatusEnum.DELIVERED },
        currentUser,
      );

      expect(result).toBeDefined();

      // Escrow released
      expect(escrowRepo.updateOne).toHaveBeenCalledWith(
        { _id: escrow._id },
        expect.objectContaining({ status: EscrowStatusEnum.RELEASED }),
      );

      // Ledger marked AVAILABLE
      expect(ledgerRepo.model.updateMany).toHaveBeenCalledWith(
        {
          entityOrderId: entityOrder._id,
          entryType: LedgerMovementTypeEnum.ORDER_CREDIT,
          status: LedgerEntryStatusEnum.HELD_ESCROW,
        },
        expect.objectContaining({
          $set: expect.objectContaining({ status: LedgerEntryStatusEnum.AVAILABLE }),
        }),
      );
    });
  });
});
