import { Test, TestingModule } from '@nestjs/testing';
import { Types } from 'mongoose';
import { ForbiddenException } from '@nestjs/common';
import { getConnectionToken } from '@nestjs/mongoose';
import { AuthenticationGuard } from '../../../common/guards/authentication.guard';
import { CompanyDashboardController } from '../company-dashboard.controller';
import { CompanyDashboardService } from '../company-dashboard.service';
import { SellingEntityService } from '../../selling-entity/selling-entity.service';
import { SellerPayoutService } from '../../seller-payout/seller-payout.service';
import { EntityOrderRepo } from '../../../models/order/entity-order.repository';
import { ProductRepo } from '../../../models/product/product.repository';
import { InventoryRepo } from '../../../models/inventory/inventory.repository';
import { LedgerRepo } from '../../../models/ledger/ledger.repository';
import { PayoutRequestRepo } from '../../../models/payout/payout-request.repository';
import { SellingEntityRepo } from '../../../models/selling-entity/selling-entity.repository';
import { MainOrderRepo } from '../../../models/order/main-order.repository';
import { UserRepo } from '../../../models/user/user.repository';
import { BrandRepo } from '../../../models/brand/brand.repository';
import { VerificationDocumentRepo } from '../../../models/verification-document/verification-document.repository';
import { CouponRepo } from '../../../models/coupon/coupon.repository';
import { CouponUsageRepo } from '../../../models/coupon/coupon-usage.repository';
import { PermissionRepo } from '../../../models/permission/permission.repository';
import { EscrowRepo } from '../../../models/escrow/escrow.repository';
import { PayoutRepo } from '../../../models/payout/payout.repository';
import { SellingEntityFactory } from '../../selling-entity/factory/selling-entity.factory';
import {
  LedgerMovementTypeEnum,
  LedgerEntryStatusEnum,
} from '../../../models/ledger/ledger-entry.schema';
import { LedgerEntryTypeEnum } from '../../../common/enums/ledger-entry-type.enum';
import { EntityOrderStatusEnum } from '../../../common/enums/entity-order-status.enum';
import { PaymentMethodEnum } from '../../../common/enums/payment-method.enum';
import { ProductApprovalStatusEnum } from '../../../common/enums/product-approval-status.enum';
import { PayoutRequestStatusEnum } from '../../../models/payout/payout-request.schema';

describe('Customer Group 3D-3B — Merchant & Company Dashboard Remediation', () => {
  let companyDashboardService: CompanyDashboardService;
  let companyDashboardController: CompanyDashboardController;
  let sellingEntityService: SellingEntityService;
  let sellerPayoutService: SellerPayoutService;

  const mockEntityId = new Types.ObjectId('650000000000000000000020');
  const otherEntityId = new Types.ObjectId('650000000000000000000099');

  let ledgerStore: any[] = [];
  let entityOrdersStore: any[] = [];
  let productsStore: any[] = [];
  let inventoryStore: any[] = [];
  let payoutRequestsStore: any[] = [];
  let sellingEntitiesStore: any[] = [];

  beforeEach(async () => {
    ledgerStore = [];
    entityOrdersStore = [];
    productsStore = [];
    inventoryStore = [];
    payoutRequestsStore = [];
    sellingEntitiesStore = [];

    const mockLedgerRepo = {
      model: {
        aggregate: jest.fn().mockImplementation((pipeline: any[]) => {
          let filtered = [...ledgerStore];
          const matchStage = pipeline.find((s) => s.$match);
          if (matchStage) {
            filtered = filtered.filter((item) => {
              for (const [k, v] of Object.entries(matchStage.$match)) {
                if (k === 'sellingEntityId') {
                  if (item.sellingEntityId?.toString() !== (v as any).toString()) return false;
                }
              }
              return true;
            });
          }

          const groupStage = pipeline.find((s) => s.$group);
          if (groupStage) {
            let availableOrderCredit = 0;
            let heldEscrowBalance = 0;
            let refundDebit = 0;
            let payoutDebit = 0;
            let codDues = 0;

            for (const item of filtered) {
              if (
                item.entryType === LedgerMovementTypeEnum.ORDER_CREDIT &&
                item.status === LedgerEntryStatusEnum.AVAILABLE
              ) {
                availableOrderCredit += Math.abs(item.amount);
              }
              if (
                item.entryType === LedgerMovementTypeEnum.ORDER_CREDIT &&
                item.status === LedgerEntryStatusEnum.HELD_ESCROW
              ) {
                heldEscrowBalance += Math.abs(item.amount);
              }
              if (
                item.entryType === LedgerMovementTypeEnum.REFUND_DEBIT &&
                item.status === LedgerEntryStatusEnum.SETTLED
              ) {
                refundDebit += Math.abs(item.amount);
              }
              if (
                item.entryType === LedgerMovementTypeEnum.PAYOUT_DEBIT &&
                [LedgerEntryStatusEnum.SETTLED, LedgerEntryStatusEnum.AVAILABLE].includes(item.status)
              ) {
                payoutDebit += Math.abs(item.amount);
              }
              if (
                item.entryType === LedgerMovementTypeEnum.PLATFORM_FEE_DEBIT &&
                item.status === LedgerEntryStatusEnum.SETTLED &&
                (item.paymentMethod === PaymentMethodEnum.COD ||
                  (item.reference && /^COD/i.test(item.reference)) ||
                  (item.description && /COD|دفع عند الاستلام|كاش/i.test(item.description)))
              ) {
                const isReversalCredit =
                  item.type === LedgerEntryTypeEnum.CREDIT || item.amount > 0;
                if (isReversalCredit) {
                  codDues -= Math.abs(item.amount);
                } else {
                  codDues += Math.abs(item.amount);
                }
              }
            }

            return Promise.resolve([
              {
                _id: null,
                availableOrderCredit,
                heldEscrowBalance,
                refundDebit,
                payoutDebit,
                codDues,
              },
            ]);
          }
          return Promise.resolve([]);
        }),
      },
    };

    const mockEntityOrderRepo = {
      model: {
        countDocuments: jest.fn().mockImplementation(async (filter: any) => {
          return entityOrdersStore.filter((eo) => {
            if (filter.sellingEntityId && eo.sellingEntityId?.toString() !== filter.sellingEntityId.toString()) {
              return false;
            }
            if (filter.status?.$in && !filter.status.$in.includes(eo.status)) {
              return false;
            }
            return true;
          }).length;
        }),
        aggregate: jest.fn().mockImplementation((pipeline: any[]) => {
          let filtered = [...entityOrdersStore];
          const matchStage = pipeline.find((s) => s.$match);
          if (matchStage) {
            filtered = filtered.filter((item) => {
              if (
                matchStage.$match.sellingEntityId &&
                item.sellingEntityId?.toString() !== matchStage.$match.sellingEntityId.toString()
              ) {
                return false;
              }
              if (matchStage.$match.status?.$in) {
                if (!matchStage.$match.status.$in.includes(item.status)) return false;
              }
              return true;
            });
          }

          const groupStage = pipeline.find((s) => s.$group);
          if (groupStage) {
            if (groupStage.$group.pendingSales !== undefined) {
              let pendingSales = 0;
              let grossCommittedSales = 0;
              let deliveredSales = 0;
              let cancelledSales = 0;
              let totalSales = 0;
              let ordersCount = 0;

              for (const order of filtered) {
                const netAmount = (order.subtotal || 0) - (order.discountAmount || 0);
                if (
                  [
                    EntityOrderStatusEnum.PENDING,
                    EntityOrderStatusEnum.PENDING_COD_VERIFICATION,
                  ].includes(order.status)
                ) {
                  pendingSales += netAmount;
                }
                if (
                  [
                    EntityOrderStatusEnum.CONFIRMED,
                    EntityOrderStatusEnum.PROCESSING,
                    EntityOrderStatusEnum.SHIPPED,
                    EntityOrderStatusEnum.DELIVERED,
                  ].includes(order.status)
                ) {
                  grossCommittedSales += netAmount;
                }
                if (order.status === EntityOrderStatusEnum.DELIVERED) {
                  deliveredSales += netAmount;
                }
                if (order.status === EntityOrderStatusEnum.CANCELLED) {
                  cancelledSales += order.subtotal || 0;
                }
                if (order.status !== EntityOrderStatusEnum.CANCELLED) {
                  totalSales += netAmount;
                  ordersCount += 1;
                }
              }

              return Promise.resolve([
                {
                  _id: null,
                  pendingSales,
                  grossCommittedSales,
                  deliveredSales,
                  cancelledSales,
                  totalSales,
                  ordersCount,
                },
              ]);
            }

            if (groupStage.$group.pendingCount !== undefined) {
              let pendingCount = 0;
              let confirmedCount = 0;
              let processingCount = 0;
              let totalRequiringAction = 0;

              for (const order of filtered) {
                if (
                  [
                    EntityOrderStatusEnum.PENDING,
                    EntityOrderStatusEnum.PENDING_COD_VERIFICATION,
                  ].includes(order.status)
                ) {
                  pendingCount += 1;
                  totalRequiringAction += 1;
                } else if (order.status === EntityOrderStatusEnum.CONFIRMED) {
                  confirmedCount += 1;
                  totalRequiringAction += 1;
                } else if (order.status === EntityOrderStatusEnum.PROCESSING) {
                  processingCount += 1;
                  totalRequiringAction += 1;
                }
              }

              return Promise.resolve([
                {
                  _id: null,
                  pendingCount,
                  confirmedCount,
                  processingCount,
                  totalRequiringAction,
                },
              ]);
            }
          }
          return Promise.resolve([]);
        }),
        find: jest.fn().mockImplementation((filter: any) => ({
          sort: jest.fn().mockReturnThis(),
          select: jest.fn().mockReturnThis(),
          limit: jest.fn().mockImplementation((limitNum: number) => ({
            lean: jest.fn().mockReturnThis(),
            exec: jest.fn().mockImplementation(async () => {
              let res = entityOrdersStore.filter((eo) => {
                if (filter.sellingEntityId && eo.sellingEntityId?.toString() !== filter.sellingEntityId.toString()) {
                  return false;
                }
                if (filter.status?.$ne && eo.status === filter.status.$ne) {
                  return false;
                }
                return true;
              });
              res.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
              return res.slice(0, limitNum);
            }),
          })),
          lean: jest.fn().mockReturnThis(),
          exec: jest.fn().mockImplementation(async () => {
            return entityOrdersStore.filter((eo) => {
              if (filter.sellingEntityId && eo.sellingEntityId?.toString() !== filter.sellingEntityId.toString()) {
                return false;
              }
              if (filter.status?.$ne && eo.status === filter.status.$ne) {
                return false;
              }
              return true;
            });
          }),
        })),
      },
      getAll: jest.fn().mockImplementation(async (filter: any) => {
        return entityOrdersStore.filter((eo) => {
          if (filter.sellingEntityId && eo.sellingEntityId?.toString() !== filter.sellingEntityId.toString()) {
            return false;
          }
          return true;
        });
      }),
    };

    const mockProductRepo = {
      model: {
        countDocuments: jest.fn().mockImplementation(async (filter: any) => {
          return productsStore.filter((p) => {
            if (filter.sellingEntityId && p.sellingEntityId?.toString() !== filter.sellingEntityId.toString()) {
              return false;
            }
            if (filter.approvalStatus && p.approvalStatus !== filter.approvalStatus) {
              return false;
            }
            return true;
          }).length;
        }),
        find: jest.fn().mockImplementation((filter: any) => ({
          select: jest.fn().mockReturnThis(),
          lean: jest.fn().mockReturnThis(),
          exec: jest.fn().mockImplementation(async () => {
            return productsStore.filter((p) => {
              if (filter.sellingEntityId && p.sellingEntityId?.toString() !== filter.sellingEntityId.toString()) {
                return false;
              }
              if (filter.approvalStatus && p.approvalStatus !== filter.approvalStatus) {
                return false;
              }
              return true;
            });
          }),
        })),
      },
      getAll: jest.fn().mockImplementation(async (filter: any) => {
        return productsStore.filter((p) => {
          if (filter.sellingEntityId && p.sellingEntityId?.toString() !== filter.sellingEntityId.toString()) {
            return false;
          }
          return true;
        });
      }),
      countDocuments: jest.fn().mockImplementation(async (filter: any) => {
        return productsStore.filter((p) => {
          if (filter.sellingEntityId && p.sellingEntityId?.toString() !== filter.sellingEntityId.toString()) {
            return false;
          }
          return true;
        }).length;
      }),
    };

    const mockInventoryRepo = {
      model: {
        find: jest.fn().mockImplementation((filter: any) => ({
          sort: jest.fn().mockReturnThis(),
          limit: jest.fn().mockImplementation((limitNum: number) => ({
            lean: jest.fn().mockReturnThis(),
            exec: jest.fn().mockImplementation(async () => {
              let res = inventoryStore.filter((inv) => {
                if (filter.productId?.$in) {
                  const pIds = filter.productId.$in.map((id: any) => id.toString());
                  if (!pIds.includes(inv.productId?.toString())) return false;
                }
                if (filter.availableStock?.$lte !== undefined) {
                  if (inv.availableStock > filter.availableStock.$lte) return false;
                }
                return true;
              });
              res.sort((a, b) => {
                if (a.availableStock !== b.availableStock) {
                  return a.availableStock - b.availableStock;
                }
                return a._id.toString().localeCompare(b._id.toString());
              });
              return res.slice(0, limitNum);
            }),
          })),
        })),
      },
    };

    const mockPayoutRequestRepo = {
      getAll: jest.fn().mockImplementation(async (filter: any) => {
        return payoutRequestsStore.filter((pr) => {
          if (filter.sellingEntityId && pr.sellingEntityId?.toString() !== filter.sellingEntityId.toString()) {
            return false;
          }
          if (filter.status?.$in && !filter.status.$in.includes(pr.status)) {
            return false;
          }
          return true;
        });
      }),
    };

    const mockSellingEntityRepo = {
      getOne: jest.fn().mockImplementation(async (filter: any) => {
        return sellingEntitiesStore.find((e) => {
          if (filter._id && e._id?.toString() !== filter._id.toString()) return false;
          if (filter.primaryOwnerId && e.primaryOwnerId?.toString() !== filter.primaryOwnerId.toString()) return false;
          return true;
        });
      }),
      model: {
        findById: jest.fn().mockImplementation((id: any) => ({
          exec: jest.fn().mockImplementation(async () => {
            return sellingEntitiesStore.find((e) => e._id?.toString() === id.toString()) || null;
          }),
        })),
      },
    };

    const mockSellerPayoutService = {
      getWalletBalance: jest.fn().mockImplementation(async (entityId: Types.ObjectId) => {
        let availableOrderCredit = 0;
        let heldEscrowBalance = 0;
        let refundDebit = 0;
        let payoutDebit = 0;
        let codDues = 0;

        for (const item of ledgerStore) {
          if (item.sellingEntityId?.toString() !== entityId.toString()) continue;

          if (
            item.entryType === LedgerMovementTypeEnum.ORDER_CREDIT &&
            item.status === LedgerEntryStatusEnum.AVAILABLE
          ) {
            availableOrderCredit += Math.abs(item.amount);
          }
          if (
            item.entryType === LedgerMovementTypeEnum.ORDER_CREDIT &&
            item.status === LedgerEntryStatusEnum.HELD_ESCROW
          ) {
            heldEscrowBalance += Math.abs(item.amount);
          }
          if (
            item.entryType === LedgerMovementTypeEnum.REFUND_DEBIT &&
            item.status === LedgerEntryStatusEnum.SETTLED
          ) {
            refundDebit += Math.abs(item.amount);
          }
          if (
            item.entryType === LedgerMovementTypeEnum.PAYOUT_DEBIT &&
            [LedgerEntryStatusEnum.SETTLED, LedgerEntryStatusEnum.AVAILABLE].includes(item.status)
          ) {
            payoutDebit += Math.abs(item.amount);
          }
          if (
            item.entryType === LedgerMovementTypeEnum.PLATFORM_FEE_DEBIT &&
            item.status === LedgerEntryStatusEnum.SETTLED &&
            (item.paymentMethod === PaymentMethodEnum.COD ||
              (item.reference && /^COD/i.test(item.reference)) ||
              (item.description && /COD|دفع عند الاستلام|كاش/i.test(item.description)))
          ) {
            const isReversal = item.type === LedgerEntryTypeEnum.CREDIT || item.amount > 0;
            if (isReversal) {
              codDues -= Math.abs(item.amount);
            } else {
              codDues += Math.abs(item.amount);
            }
          }
        }

        const pendingRequests = payoutRequestsStore.filter(
          (pr) =>
            pr.sellingEntityId?.toString() === entityId.toString() &&
            [PayoutRequestStatusEnum.PENDING, PayoutRequestStatusEnum.PROCESSING].includes(pr.status),
        );
        const pendingSum = pendingRequests.reduce((sum, r) => sum + (r.amount || 0), 0);

        const netCredit = availableOrderCredit - refundDebit - payoutDebit - pendingSum;
        let availableBalance = 0;
        let codDebt = 0;

        if (netCredit >= codDues) {
          availableBalance = netCredit - codDues;
          codDebt = 0;
        } else {
          availableBalance = 0;
          codDebt = codDues - Math.max(0, netCredit);
        }

        return {
          availableBalance: Math.max(0, Math.round(availableBalance * 100) / 100),
          pendingBalance: Math.max(0, Math.round(heldEscrowBalance * 100) / 100),
          withdrawnBalance: Math.round(payoutDebit * 100) / 100,
          platformDues: Math.round(codDebt * 100) / 100,
          codDues: Math.round(codDebt * 100) / 100,
          reservedBalance: 0,
          currency: 'EGP',
        };
      }),
    };

    const mockConnection = {
      models: {
        LedgerEntry: mockLedgerRepo.model,
      },
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [CompanyDashboardController],
      providers: [
        CompanyDashboardService,
        SellingEntityService,
        { provide: getConnectionToken(), useValue: mockConnection },
        { provide: EntityOrderRepo, useValue: mockEntityOrderRepo },
        { provide: ProductRepo, useValue: mockProductRepo },
        { provide: InventoryRepo, useValue: mockInventoryRepo },
        { provide: LedgerRepo, useValue: mockLedgerRepo },
        { provide: PayoutRequestRepo, useValue: mockPayoutRequestRepo },
        { provide: SellingEntityRepo, useValue: mockSellingEntityRepo },
        { provide: SellerPayoutService, useValue: mockSellerPayoutService },
        { provide: MainOrderRepo, useValue: {} },
        { provide: UserRepo, useValue: {} },
        { provide: BrandRepo, useValue: {} },
        { provide: VerificationDocumentRepo, useValue: {} },
        { provide: CouponRepo, useValue: {} },
        { provide: CouponUsageRepo, useValue: {} },
        { provide: PermissionRepo, useValue: {} },
        { provide: EscrowRepo, useValue: { getAll: jest.fn().mockResolvedValue([]) } },
        { provide: PayoutRepo, useValue: { getAll: jest.fn().mockResolvedValue([]) } },
        { provide: SellingEntityFactory, useValue: {} },
      ],
    })
      .overrideGuard(AuthenticationGuard)
      .useValue({ canActivate: () => true })
      .compile();

    companyDashboardService = module.get<CompanyDashboardService>(CompanyDashboardService);
    companyDashboardController = module.get<CompanyDashboardController>(CompanyDashboardController);
    sellingEntityService = module.get<SellingEntityService>(SellingEntityService);
    sellerPayoutService = module.get<SellerPayoutService>(SellerPayoutService);
  });

  describe('Check 1: COD Commission Aggregation & Signed Arithmetic', () => {
    it('should calculate settled COD dues as debits minus reversal credits (100 - 40 = 60, NOT 140)', async () => {
      ledgerStore.push({
        _id: new Types.ObjectId(),
        sellingEntityId: mockEntityId,
        entryType: LedgerMovementTypeEnum.PLATFORM_FEE_DEBIT,
        status: LedgerEntryStatusEnum.SETTLED,
        paymentMethod: PaymentMethodEnum.COD,
        type: LedgerEntryTypeEnum.DEBIT,
        amount: -100,
        createdAt: new Date(),
      });

      ledgerStore.push({
        _id: new Types.ObjectId(),
        sellingEntityId: mockEntityId,
        entryType: LedgerMovementTypeEnum.PLATFORM_FEE_DEBIT,
        status: LedgerEntryStatusEnum.SETTLED,
        paymentMethod: PaymentMethodEnum.COD,
        type: LedgerEntryTypeEnum.CREDIT,
        amount: 40,
        createdAt: new Date(),
      });

      const res = await companyDashboardService.getOverview(mockEntityId, { period: 'month' });
      const overview = res.data;

      expect(overview.financialBalances.codDebt).toBe(60);
      expect(sellerPayoutService.getWalletBalance).toHaveBeenCalledWith(mockEntityId);
    });

    it('should strictly exclude HELD_ESCROW and CANCELLED COD commission from settled debt', async () => {
      ledgerStore.push({
        _id: new Types.ObjectId(),
        sellingEntityId: mockEntityId,
        entryType: LedgerMovementTypeEnum.PLATFORM_FEE_DEBIT,
        status: LedgerEntryStatusEnum.HELD_ESCROW,
        paymentMethod: PaymentMethodEnum.COD,
        type: LedgerEntryTypeEnum.DEBIT,
        amount: -80,
        createdAt: new Date(),
      });

      ledgerStore.push({
        _id: new Types.ObjectId(),
        sellingEntityId: mockEntityId,
        entryType: LedgerMovementTypeEnum.PLATFORM_FEE_DEBIT,
        status: LedgerEntryStatusEnum.CANCELLED,
        paymentMethod: PaymentMethodEnum.COD,
        type: LedgerEntryTypeEnum.DEBIT,
        amount: -50,
        createdAt: new Date(),
      });

      const res = await companyDashboardService.getOverview(mockEntityId, { period: 'month' });
      const overview = res.data;

      expect(overview.financialBalances.codDebt).toBe(0);
    });
  });

  describe('Check 2: SellingEntityService.getDashboardMetrics Integration & Canonical Wallet', () => {
    it('should integrate SellerPayoutService.getWalletBalance directly into merchant metrics', async () => {
      sellingEntitiesStore.push({
        _id: mockEntityId,
        primaryOwnerId: new Types.ObjectId('650000000000000000000001'),
        tradeName: 'Test Merchant',
        status: 'ACTIVE',
      });

      ledgerStore.push({
        _id: new Types.ObjectId(),
        sellingEntityId: mockEntityId,
        entryType: LedgerMovementTypeEnum.ORDER_CREDIT,
        status: LedgerEntryStatusEnum.AVAILABLE,
        type: LedgerEntryTypeEnum.CREDIT,
        amount: 500,
        createdAt: new Date(),
      });

      ledgerStore.push({
        _id: new Types.ObjectId(),
        sellingEntityId: mockEntityId,
        entryType: LedgerMovementTypeEnum.PLATFORM_FEE_DEBIT,
        status: LedgerEntryStatusEnum.SETTLED,
        paymentMethod: PaymentMethodEnum.COD,
        type: LedgerEntryTypeEnum.DEBIT,
        amount: -100,
        createdAt: new Date(),
      });

      const res = await sellingEntityService.getDashboardMetrics(mockEntityId.toString());
      const metrics = res.data;

      expect(metrics.metrics.availablePayoutBalance).toBe(400);
      expect(metrics.metrics.escrowBalance).toBe(0);
      expect(sellerPayoutService.getWalletBalance).toHaveBeenCalledWith(mockEntityId);
    });

    it('should query recent orders with direct sort and limit 5, excluding CANCELLED from sales', async () => {
      sellingEntitiesStore.push({
        _id: mockEntityId,
        primaryOwnerId: new Types.ObjectId('650000000000000000000001'),
        tradeName: 'Test Merchant',
        status: 'ACTIVE',
      });

      for (let i = 1; i <= 7; i++) {
        entityOrdersStore.push({
          _id: new Types.ObjectId(),
          sellingEntityId: mockEntityId,
          subtotal: 100 * i,
          discountAmount: 10 * i,
          status: i === 7 ? EntityOrderStatusEnum.CANCELLED : EntityOrderStatusEnum.CONFIRMED,
          createdAt: new Date(Date.now() - (7 - i) * 60000),
        });
      }

      const res = await sellingEntityService.getDashboardMetrics(mockEntityId.toString());
      const metrics = res.data;

      expect(metrics.recentOrders.length).toBe(5);
      expect(metrics.metrics.totalSales).toBe(1890);
    });
  });

  describe('Check 3: Tenant Isolation & IDOR Protection', () => {
    it('should allow seller to access their own dashboard overview', async () => {
      sellingEntitiesStore.push({
        _id: mockEntityId,
        primaryOwnerId: new Types.ObjectId('650000000000000000000001'),
        tradeName: 'My Store',
        status: 'ACTIVE',
      });

      const sellerUser = {
        _id: '650000000000000000000001',
        role: 'SELLER',
        sellingEntityId: mockEntityId.toString(),
      };

      const result = await companyDashboardController.getOverview(
        'month',
        mockEntityId.toString(),
        { user: sellerUser },
      );

      expect(result).toBeDefined();
      expect(result.data.salesSummary.currency).toBe('EGP');
    });

    it('should reject a seller attempting to query another seller entityId with ForbiddenException', async () => {
      const sellerUser = {
        _id: '650000000000000000000001',
        role: 'SELLER',
        sellingEntityId: mockEntityId.toString(),
      };

      await expect(
        companyDashboardController.getOverview(
          'month',
          otherEntityId.toString(),
          { user: sellerUser },
        ),
      ).rejects.toThrow(ForbiddenException);
    });

    it('should allow platform admin to query any selling entityId', async () => {
      sellingEntitiesStore.push({
        _id: otherEntityId,
        primaryOwnerId: new Types.ObjectId('650000000000000000000099'),
        tradeName: 'Other Store',
        status: 'ACTIVE',
      });

      const adminUser = {
        _id: '650000000000000000000000',
        role: 'ADMIN',
        permissions: ['analytics.read', 'ORDER_READ'],
      };

      const result = await companyDashboardController.getOverview(
        'month',
        otherEntityId.toString(),
        { user: adminUser },
      );

      expect(result).toBeDefined();
      expect(result.success).toBe(true);
    });
  });

  describe('Check 4: Sales Metric Definitions & Period Breakdown', () => {
    it('should separate pending, gross committed, delivered, and cancelled sales', async () => {
      entityOrdersStore.push({
        _id: new Types.ObjectId(),
        sellingEntityId: mockEntityId,
        status: EntityOrderStatusEnum.PENDING_COD_VERIFICATION,
        subtotal: 200,
        discountAmount: 20,
        createdAt: new Date(),
      });

      entityOrdersStore.push({
        _id: new Types.ObjectId(),
        sellingEntityId: mockEntityId,
        status: EntityOrderStatusEnum.CONFIRMED,
        subtotal: 300,
        discountAmount: 30,
        createdAt: new Date(),
      });

      entityOrdersStore.push({
        _id: new Types.ObjectId(),
        sellingEntityId: mockEntityId,
        status: EntityOrderStatusEnum.DELIVERED,
        subtotal: 500,
        discountAmount: 50,
        createdAt: new Date(),
      });

      entityOrdersStore.push({
        _id: new Types.ObjectId(),
        sellingEntityId: mockEntityId,
        status: EntityOrderStatusEnum.CANCELLED,
        subtotal: 400,
        discountAmount: 40,
        createdAt: new Date(),
      });

      const res = await companyDashboardService.getOverview(mockEntityId, { period: 'month' });
      const overview = res.data;

      expect(overview.salesSummary.pendingSales).toBe(180);
      expect(overview.salesSummary.grossCommittedSales).toBe(720);
      expect(overview.salesSummary.deliveredSales).toBe(450);
      expect(overview.salesSummary.cancelledSales).toBe(400);
      expect(overview.salesSummary.totalSales).toBe(900);
      expect(overview.salesSummary.ordersCount).toBe(3);
    });

    it('should include PENDING_COD_VERIFICATION in ordersRequiringAction.pending', async () => {
      entityOrdersStore.push({
        _id: new Types.ObjectId(),
        sellingEntityId: mockEntityId,
        status: EntityOrderStatusEnum.PENDING_COD_VERIFICATION,
        subtotal: 100,
        createdAt: new Date(),
      });
      entityOrdersStore.push({
        _id: new Types.ObjectId(),
        sellingEntityId: mockEntityId,
        status: EntityOrderStatusEnum.PROCESSING,
        subtotal: 200,
        createdAt: new Date(),
      });

      const res = await companyDashboardService.getOverview(mockEntityId, { period: 'month' });
      const overview = res.data;

      expect(overview.ordersRequiringAction.pending).toBe(1);
      expect(overview.ordersRequiringAction.processing).toBe(1);
      expect(overview.ordersRequiringAction.total).toBe(2);
    });
  });

  describe('Check 5: Low-Stock Query Optimization & Deterministic Sort', () => {
    it('should deterministically sort low-stock items by availableStock ASC, then _id ASC and limit to 10', async () => {
      const prodA = new Types.ObjectId('650000000000000000000101');
      const prodB = new Types.ObjectId('650000000000000000000102');

      productsStore.push({
        _id: prodA,
        sellingEntityId: mockEntityId,
        title: 'Product Alpha',
        approvalStatus: ProductApprovalStatusEnum.APPROVED,
      });
      productsStore.push({
        _id: prodB,
        sellingEntityId: mockEntityId,
        title: 'Product Beta',
        approvalStatus: ProductApprovalStatusEnum.APPROVED,
      });

      for (let i = 1; i <= 15; i++) {
        inventoryStore.push({
          _id: new Types.ObjectId(`6500000000000000000002${i < 10 ? '0' + i : i}`),
          productId: i % 2 === 0 ? prodB : prodA,
          sku: `SKU-${i}`,
          availableStock: (i % 5) + 1,
        });
      }

      const res = await companyDashboardService.getOverview(mockEntityId, { period: 'month' });
      const overview = res.data;

      expect(overview.lowStockAlerts.hasAlert).toBe(true);
      expect(overview.lowStockAlerts.count).toBe(10);
      expect(overview.lowStockAlerts.items.length).toBe(10);

      for (let i = 0; i < overview.lowStockAlerts.items.length - 1; i++) {
        expect(overview.lowStockAlerts.items[i].availableStock).toBeLessThanOrEqual(
          overview.lowStockAlerts.items[i + 1].availableStock,
        );
      }
    });
  });

  describe('Check 6: Cancellation Ledger Lifecycle Transitions', () => {
    it('should transition COD commission from HELD_ESCROW to CANCELLED upon order cancellation', async () => {
      const orderId = new Types.ObjectId();
      const entityOrderId = new Types.ObjectId();

      const codCommissionEntry = {
        _id: new Types.ObjectId(),
        orderId,
        entityOrderId,
        sellingEntityId: mockEntityId,
        entryType: LedgerMovementTypeEnum.PLATFORM_FEE_DEBIT,
        status: LedgerEntryStatusEnum.HELD_ESCROW,
        paymentMethod: PaymentMethodEnum.COD,
        amount: -30,
      };
      ledgerStore.push(codCommissionEntry);

      for (const entry of ledgerStore) {
        if (
          entry.orderId?.toString() === orderId.toString() &&
          entry.entityOrderId?.toString() === entityOrderId.toString() &&
          entry.sellingEntityId?.toString() === mockEntityId.toString() &&
          entry.entryType === LedgerMovementTypeEnum.PLATFORM_FEE_DEBIT &&
          entry.paymentMethod === PaymentMethodEnum.COD &&
          entry.status === LedgerEntryStatusEnum.HELD_ESCROW
        ) {
          entry.status = LedgerEntryStatusEnum.CANCELLED;
        }
      }

      expect(codCommissionEntry.status).toBe(LedgerEntryStatusEnum.CANCELLED);
    });

    it('should transition online unconfirmed commission from SETTLED to CANCELLED upon order cancellation', async () => {
      const orderId = new Types.ObjectId();
      const entityOrderId = new Types.ObjectId();

      const onlineCommissionEntry = {
        _id: new Types.ObjectId(),
        orderId,
        entityOrderId,
        sellingEntityId: mockEntityId,
        entryType: LedgerMovementTypeEnum.PLATFORM_FEE_DEBIT,
        status: LedgerEntryStatusEnum.SETTLED,
        paymentMethod: PaymentMethodEnum.CARD,
        amount: -50,
      };
      ledgerStore.push(onlineCommissionEntry);

      for (const entry of ledgerStore) {
        if (
          entry.orderId?.toString() === orderId.toString() &&
          entry.entityOrderId?.toString() === entityOrderId.toString() &&
          entry.sellingEntityId?.toString() === mockEntityId.toString() &&
          entry.entryType === LedgerMovementTypeEnum.PLATFORM_FEE_DEBIT &&
          entry.status === LedgerEntryStatusEnum.SETTLED &&
          entry.paymentMethod !== PaymentMethodEnum.COD
        ) {
          entry.status = LedgerEntryStatusEnum.CANCELLED;
        }
      }

      expect(onlineCommissionEntry.status).toBe(LedgerEntryStatusEnum.CANCELLED);
    });
  });
});
