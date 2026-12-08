import { BadRequestException, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { Types } from 'mongoose';
import { Reflector } from '@nestjs/core';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { PaymentService } from './payment.service';
import { PaymentController } from './payment.controller';
import { AdminReportController } from '../seller-payout/admin-report.controller';
import { PaymentAttemptStatusEnum } from '../../models/payment/payment-attempt.schema';
import { IS_PUBLIC } from '../../common/decorators/public.decorator';
import { PERMISSIONS_KEY } from '../../common/decorators/permissions.decorator';
import { Permission } from '../../common/enums/permission.enum';
import { PermissionsGuard } from '../../common/guards/permissions.guard';

describe('Hotfix: PAY-03 & ADMIN-21', () => {
  describe('PAY-03: /payments/paymob/initiate security & validation', () => {
    it('initiatePaymob should NOT have @Public() metadata', () => {
      const isPublic = Reflect.getMetadata(
        IS_PUBLIC,
        PaymentController.prototype.initiatePaymob,
      );
      expect(isPublic).toBeUndefined();
    });

    const makeSvc = (
      mainOrderRepo: any = {},
      paymentRepo: any = {},
      paymentAttemptRepo: any = undefined,
    ) =>
      new PaymentService(
        paymentRepo,
        {} as any,
        {} as any,
        mainOrderRepo,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        undefined,
        undefined,
        undefined,
        paymentAttemptRepo,
      );

    it('validatePaymentInitiation rejects unauthenticated user when options provided', async () => {
      const svc = makeSvc();
      await expect(
        svc.validatePaymentInitiation('ORD-1', 100, { user: undefined }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('validatePaymentInitiation rejects non-owner user', async () => {
      const orderId = new Types.ObjectId();
      const mainOrderRepo = {
        getOne: jest.fn().mockResolvedValue({
          _id: orderId,
          orderNumber: 'ORD-1',
          customerId: new Types.ObjectId(),
          totalAmount: 100,
          currency: 'EGP',
          status: 'PENDING_PAYMENT',
        }),
      };
      const svc = makeSvc(mainOrderRepo);
      await expect(
        svc.validatePaymentInitiation('ORD-1', 100, {
          user: { _id: new Types.ObjectId().toString(), role: 'user' },
        }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('validatePaymentInitiation rejects mismatched amount or currency', async () => {
      const userId = new Types.ObjectId();
      const orderId = new Types.ObjectId();
      const mainOrderRepo = {
        getOne: jest.fn().mockResolvedValue({
          _id: orderId,
          orderNumber: 'ORD-1',
          customerId: userId,
          totalAmount: 250,
          currency: 'EGP',
          status: 'PENDING_PAYMENT',
        }),
      };
      const svc = makeSvc(mainOrderRepo);
      await expect(
        svc.validatePaymentInitiation('ORD-1', 100, {
          user: { _id: userId.toString(), role: 'user' },
        }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        svc.validatePaymentInitiation('ORD-1', 250, {
          user: { _id: userId.toString(), role: 'user' },
          currency: 'USD',
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('validatePaymentInitiation rejects session reuse when fresh active attempt exists', async () => {
      const userId = new Types.ObjectId();
      const orderId = new Types.ObjectId();
      const mainOrderRepo = {
        getOne: jest.fn().mockResolvedValue({
          _id: orderId,
          orderNumber: 'ORD-1',
          customerId: userId,
          totalAmount: 250,
          currency: 'EGP',
          status: 'PENDING_PAYMENT',
        }),
      };
      const paymentRepo = { getOne: jest.fn().mockResolvedValue(null) };
      const paymentAttemptRepo = {
        getAll: jest
          .fn()
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce([
            {
              _id: new Types.ObjectId(),
              status: PaymentAttemptStatusEnum.INITIATED,
              createdAt: new Date(),
            },
          ]),
      };
      const svc = makeSvc(mainOrderRepo, paymentRepo, paymentAttemptRepo);
      (svc as any).paymentAttemptRepo = paymentAttemptRepo;

      await expect(
        svc.validatePaymentInitiation('ORD-1', 250, {
          user: { _id: userId.toString(), role: 'user' },
          currency: 'EGP',
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('validatePaymentInitiation expires stale (>15m) attempt and allows decimal 199.99', async () => {
      const userId = new Types.ObjectId();
      const orderId = new Types.ObjectId();
      const mainOrderRepo = {
        getOne: jest.fn().mockResolvedValue({
          _id: orderId,
          orderNumber: 'ORD-1',
          customerId: userId,
          totalAmount: 199.99,
          currency: 'EGP',
          status: 'PENDING_PAYMENT',
        }),
      };
      const paymentRepo = { getOne: jest.fn().mockResolvedValue(null) };
      const staleAttemptId = new Types.ObjectId();
      const paymentAttemptRepo = {
        getAll: jest
          .fn()
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce([
            {
              _id: staleAttemptId,
              status: PaymentAttemptStatusEnum.INITIATED,
              createdAt: new Date(Date.now() - 20 * 60 * 1000),
            },
          ]),
        updateOne: jest.fn().mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
      };
      const entityOrderRepo = {
        getAll: jest.fn().mockResolvedValue([{ sellingEntityId: new Types.ObjectId() }]),
      };
      const svc = makeSvc(mainOrderRepo, paymentRepo, paymentAttemptRepo);
      (svc as any).paymentAttemptRepo = paymentAttemptRepo;
      (svc as any).entityOrderRepo = entityOrderRepo;
      (svc as any).merchantEligibilityService = undefined;

      await expect(
        svc.validatePaymentInitiation('ORD-1', 199.99, {
          user: { _id: userId.toString(), role: 'user' },
          currency: 'EGP',
        }),
      ).resolves.toBeUndefined();
      expect(paymentAttemptRepo.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({ _id: staleAttemptId }),
        { $set: { status: PaymentAttemptStatusEnum.EXPIRED } },
      );
    });
  });

  describe('ADMIN-21: AdminReportController PermissionsGuard & entityId scoping', () => {
    it('AdminReportController has PermissionsGuard in @UseGuards', () => {
      const guards = Reflect.getMetadata(GUARDS_METADATA, AdminReportController) || [];
      expect(guards).toContain(PermissionsGuard);
    });

    it('AdminReportController.getVendorReport has ANALYTICS_READ_ALL permission metadata', () => {
      const perms = Reflect.getMetadata(
        PERMISSIONS_KEY,
        AdminReportController.prototype.getVendorReport,
      );
      expect(perms).toEqual([Permission.ANALYTICS_READ_ALL]);
    });

    it('PermissionsGuard rejects user without ANALYTICS_READ_ALL with ForbiddenException', async () => {
      const reflector = new Reflector();
      const userRepo = {
        getOne: jest.fn().mockResolvedValue({ _id: 'u1', role: 'user', permissions: [] }),
      };
      const guard = new PermissionsGuard(reflector, userRepo as any);
      const ctx: any = {
        getHandler: () => AdminReportController.prototype.getVendorReport,
        getClass: () => AdminReportController,
        switchToHttp: () => ({
          getRequest: () => ({
            user: { id: 'u1', role: 'user', permissions: [] },
          }),
        }),
      };
      await expect(guard.canActivate(ctx)).rejects.toThrow(ForbiddenException);
    });

    it('rejects missing req.user with UnauthorizedException', async () => {
      const ctrl = new AdminReportController({} as any);
      await expect(
        ctrl.getVendorReport(new Types.ObjectId().toString(), {} as any, {}),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('company admin can read ONLY their own entity and gets 403 for another', async () => {
      const entityA = new Types.ObjectId().toString();
      const entityB = new Types.ObjectId().toString();
      const adminService = {
        getFullVendorReportAndAnalytics: jest.fn().mockResolvedValue({ ok: true }),
      };
      const ctrl = new AdminReportController(adminService as any);
      const res: any = { setHeader: jest.fn() };
      await expect(
        ctrl.getVendorReport(entityA, res, {
          user: { role: 'company_admin', sellingEntityId: entityA },
        }),
      ).resolves.toEqual({ success: true, data: { ok: true } });
      await expect(
        ctrl.getVendorReport(entityB, res, {
          user: { role: 'company_admin', sellingEntityId: entityA },
        }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('super admin can read any entity', async () => {
      const entityB = new Types.ObjectId().toString();
      const adminService = {
        getFullVendorReportAndAnalytics: jest.fn().mockResolvedValue({ ok: true }),
      };
      const ctrl = new AdminReportController(adminService as any);
      const res: any = { setHeader: jest.fn() };
      await expect(
        ctrl.getVendorReport(entityB, res, {
          user: { role: 'super_admin' },
        }),
      ).resolves.toEqual({ success: true, data: { ok: true } });
    });
  });
});
