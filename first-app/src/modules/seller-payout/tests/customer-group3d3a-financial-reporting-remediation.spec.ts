import { Test, TestingModule } from '@nestjs/testing';
import { Types } from 'mongoose';
import { AdminPayoutService } from '../admin-payout.service';
import { SellerPayoutService } from '../seller-payout.service';
import { AdminDashboardService } from '../../dashboard/admin-dashboard.service';
import { PaymentService } from '../../payment/payment.service';
import { LedgerRepo } from '../../../models/ledger/ledger.repository';
import { SellingEntityRepo } from '../../../models/selling-entity/selling-entity.repository';
import { EntityOrderRepo } from '../../../models/order/entity-order.repository';
import { ReturnRequestRepo } from '../../../models/return/return-request.repository';
import { PayoutRequestRepo } from '../../../models/payout/payout-request.repository';
import { EscrowRepo } from '../../../models/escrow/escrow.repository';
import { MainOrderRepo } from '../../../models/order/main-order.repository';
import { UserRepo } from '../../../models/user/user.repository';
import { ProductRepo } from '../../../models/product/product.repository';
import { PaymentRepo } from '../../../models/payment/payment.repository';
import { PayoutRepo } from '../../../models/payout/payout.repository';
import { InventoryRepo } from '../../../models/inventory/inventory.repository';
import { PaymentFactory } from '../../payment/factory/payment.factory';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { SellerPayoutMethodRepo } from '../../../models/payout/seller-payout-method.repository';
import {
  LedgerMovementTypeEnum,
  LedgerEntryStatusEnum,
} from '../../../models/ledger/ledger-entry.schema';
import { LedgerAccountEnum } from '../../../common/enums/ledger-account.enum';
import { LedgerEntryTypeEnum } from '../../../common/enums/ledger-entry-type.enum';
import { EntityOrderStatusEnum } from '../../../common/enums/entity-order-status.enum';
import { PaymentMethodEnum } from '../../../common/enums/payment-method.enum';
import { ReturnStatusEnum } from '../../../common/enums/return-status.enum';
import { PAYOUT_PROVIDER } from '../interfaces/payout-provider.interface';

describe('Customer Group 3D-3A — Financial Reporting & Ledger Remediation', () => {
  let adminPayoutService: AdminPayoutService;
  let sellerPayoutService: SellerPayoutService;
  let adminDashboardService: AdminDashboardService;
  let paymentService: PaymentService;

  const mockEntityId = new Types.ObjectId('650000000000000000000010');
  const otherEntityId = new Types.ObjectId('650000000000000000000099');

  // In-memory data stores
  let ledgerStore: any[] = [];
  let entityOrdersStore: any[] = [];
  let returnRequestsStore: any[] = [];
  let payoutRequestsStore: any[] = [];
  let escrowsStore: any[] = [];

  const mockSellingEntity = {
    _id: mockEntityId,
    legalName: 'Test Vendor Legal',
    tradeName: 'Test Vendor Store',
    commissionPercentage: 10,
    status: 'APPROVED',
  };

  beforeEach(async () => {
    ledgerStore = [];
    entityOrdersStore = [];
    returnRequestsStore = [];
    payoutRequestsStore = [];
    escrowsStore = [];

    const mockLedgerRepo = {
      model: {
        find: jest.fn().mockImplementation((filter: any) => ({
          sort: jest.fn().mockReturnThis(),
          lean: jest.fn().mockReturnThis(),
          exec: jest.fn().mockImplementation(async () => {
            return ledgerStore.filter((item) => {
              if (filter.sellingEntityId && item.sellingEntityId?.toString() !== filter.sellingEntityId.toString()) {
                return false;
              }
              if (filter.entryType && item.entryType !== filter.entryType) {
                return false;
              }
              if (filter.status && item.status !== filter.status) {
                return false;
              }
              if (filter.createdAt?.$gte && new Date(item.createdAt) < filter.createdAt.$gte) {
                return false;
              }
              if (filter.createdAt?.$lte && new Date(item.createdAt) > filter.createdAt.$lte) {
                return false;
              }
              return true;
            });
          }),
        })),
        aggregate: jest.fn().mockImplementation(async (pipeline: any[]) => {
          // Emulate pipeline aggregation for getWalletBalance, getLiveVendorFinancialSummary, and adminDashboard
          const matchStage = pipeline.find((p) => p.$match)?.$match || {};
          let filtered = ledgerStore.filter((item) => {
            if (matchStage.sellingEntityId && item.sellingEntityId?.toString() !== matchStage.sellingEntityId.toString()) {
              return false;
            }
            if (matchStage.entryType && item.entryType !== matchStage.entryType) {
              return false;
            }
            if (matchStage.status && item.status !== matchStage.status) {
              return false;
            }
            return true;
          });

          // Check if it's the AdminDashboardService commissionAgg
          if (matchStage.entryType === LedgerMovementTypeEnum.PLATFORM_FEE_DEBIT && matchStage.status === LedgerEntryStatusEnum.SETTLED) {
            let total = 0;
            for (const item of filtered) {
              const amt = Math.abs(item.amount || 0);
              if (item.type === LedgerEntryTypeEnum.CREDIT || item.amount > 0) {
                total -= amt;
              } else {
                total += amt;
              }
            }
            return [{ _id: null, totalCollectedCommissions: total }];
          }

          // Check if it's AdminDashboardService escrowAgg
          if (matchStage.entryType === LedgerMovementTypeEnum.ORDER_CREDIT && matchStage.status === LedgerEntryStatusEnum.HELD_ESCROW) {
            const total = filtered.reduce((sum, item) => sum + Math.abs(item.amount || 0), 0);
            return [{ _id: null, totalHeldEscrow: total }];
          }

          // Otherwise getWalletBalance / getLiveVendorFinancialSummary aggregation
          let availableOrderCredit = 0;
          let heldEscrowBalance = 0;
          let refundDebit = 0;
          let payoutDebit = 0;
          let payoutReserved = 0;
          let codDues = 0;
          let totalPlatformFees = 0;
          let totalCodPlatformFees = 0;

          for (const item of filtered) {
            const amt = Math.abs(item.amount || 0);
            if (item.entryType === LedgerMovementTypeEnum.ORDER_CREDIT) {
              if (item.status === LedgerEntryStatusEnum.AVAILABLE) {
                availableOrderCredit += amt;
              } else if (item.status === LedgerEntryStatusEnum.HELD_ESCROW) {
                heldEscrowBalance += amt;
              }
            } else if (item.entryType === LedgerMovementTypeEnum.REFUND_DEBIT) {
              refundDebit += amt;
            } else if (item.entryType === LedgerMovementTypeEnum.PAYOUT_DEBIT) {
              if (item.status === LedgerEntryStatusEnum.SETTLED || item.status === LedgerEntryStatusEnum.AVAILABLE) {
                payoutDebit += amt;
              } else if (item.status === LedgerEntryStatusEnum.HELD_ESCROW) {
                payoutReserved += amt;
              }
            } else if (item.entryType === LedgerMovementTypeEnum.PLATFORM_FEE_DEBIT) {
              const isCredit = item.type === LedgerEntryTypeEnum.CREDIT || item.amount > 0;
              const signedAmt = isCredit ? -amt : amt;

              if (item.status === LedgerEntryStatusEnum.SETTLED) {
                totalPlatformFees += signedAmt;
                const isCod =
                  item.paymentMethod === PaymentMethodEnum.COD ||
                  /cod/i.test(item.reference || '') ||
                  /cod|دفع عند الاستلام|كاش/i.test(item.description || '');
                if (isCod) {
                  codDues += signedAmt;
                  totalCodPlatformFees += signedAmt;
                }
              }
            }
          }

          return [
            {
              _id: null,
              totalGrossSales: availableOrderCredit + heldEscrowBalance,
              availableOrderCredit,
              availableOrderCredits: availableOrderCredit,
              heldEscrowBalance,
              totalPlatformFees,
              totalCodPlatformFees,
              totalRefundDebits: refundDebit,
              refundDebit,
              totalPayoutDebits: payoutDebit,
              payoutDebit,
              payoutReserved,
              codDues: Math.max(0, codDues),
            },
          ];
        }),
        countDocuments: jest.fn().mockImplementation(async (filter: any) => {
          return ledgerStore.filter((item) => {
            if (filter.sellingEntityId && item.sellingEntityId?.toString() !== filter.sellingEntityId.toString()) {
              return false;
            }
            return true;
          }).length;
        }),
      },
      getAll: jest.fn().mockImplementation(async (filter: any) => {
        return ledgerStore.filter((item) => {
          if (filter.sellingEntityId && item.sellingEntityId?.toString() !== filter.sellingEntityId.toString()) {
            return false;
          }
          if (filter.entryType && item.entryType !== filter.entryType) {
            return false;
          }
          if (filter.status && item.status !== filter.status) {
            return false;
          }
          return true;
        });
      }),
      create: jest.fn().mockImplementation(async (data: any) => {
        const doc = { _id: new Types.ObjectId(), createdAt: new Date(), ...data };
        ledgerStore.push(doc);
        return doc;
      }),
    };

    const mockEntityOrderRepo = {
      model: {
        find: jest.fn().mockImplementation((filter: any) => ({
          sort: jest.fn().mockReturnThis(),
          lean: jest.fn().mockReturnThis(),
          exec: jest.fn().mockImplementation(async () => {
            return entityOrdersStore.filter((item) => {
              if (filter.sellingEntityId && item.sellingEntityId?.toString() !== filter.sellingEntityId.toString()) {
                return false;
              }
              if (filter.status && item.status !== filter.status) {
                if (filter.status.$in && !filter.status.$in.includes(item.status)) {
                  return false;
                }
              }
              if (filter.createdAt?.$gte && new Date(item.createdAt) < filter.createdAt.$gte) {
                return false;
              }
              if (filter.createdAt?.$lte && new Date(item.createdAt) > filter.createdAt.$lte) {
                return false;
              }
              return true;
            });
          }),
        })),
        countDocuments: jest.fn().mockImplementation(async (filter: any) => {
          return entityOrdersStore.filter((item) => {
            if (filter.sellingEntityId && item.sellingEntityId?.toString() !== filter.sellingEntityId.toString()) {
              return false;
            }
            return true;
          }).length;
        }),
      },
      getAll: jest.fn().mockImplementation(async (filter: any) => {
        return entityOrdersStore.filter((item) => {
          if (filter.sellingEntityId && item.sellingEntityId?.toString() !== filter.sellingEntityId.toString()) {
            return false;
          }
          return true;
        });
      }),
    };

    const mockReturnRequestRepo = {
      model: {
        find: jest.fn().mockImplementation((filter: any) => ({
          sort: jest.fn().mockReturnThis(),
          lean: jest.fn().mockReturnThis(),
          exec: jest.fn().mockImplementation(async () => {
            return returnRequestsStore.filter((item) => {
              if (filter.sellingEntityId && item.sellingEntityId?.toString() !== filter.sellingEntityId.toString()) {
                return false;
              }
              if (filter.status && item.status !== filter.status) {
                return false;
              }
              if (filter.createdAt?.$gte && new Date(item.createdAt) < filter.createdAt.$gte) {
                return false;
              }
              if (filter.createdAt?.$lte && new Date(item.createdAt) > filter.createdAt.$lte) {
                return false;
              }
              return true;
            });
          }),
        })),
        countDocuments: jest.fn().mockImplementation(async (filter: any) => {
          return returnRequestsStore.filter((item) => {
            if (filter.sellingEntityId && item.sellingEntityId?.toString() !== filter.sellingEntityId.toString()) {
              return false;
            }
            return true;
          }).length;
        }),
      },
      getAll: jest.fn().mockImplementation(async (filter: any) => {
        return returnRequestsStore.filter((item) => {
          if (filter.sellingEntityId && item.sellingEntityId?.toString() !== filter.sellingEntityId.toString()) {
            return false;
          }
          return true;
        });
      }),
    };

    const mockSellingEntityRepo = {
      model: {
        countDocuments: jest.fn().mockResolvedValue(1),
      },
      getOne: jest.fn().mockImplementation(async (filter: any) => {
        if (filter._id?.toString() === mockEntityId.toString()) {
          return mockSellingEntity;
        }
        return null;
      }),
    };

    const mockPayoutRequestRepo = {
      model: {
        find: jest.fn().mockImplementation((filter: any) => ({
          sort: jest.fn().mockReturnThis(),
          lean: jest.fn().mockReturnThis(),
          exec: jest.fn().mockResolvedValue([]),
        })),
        countDocuments: jest.fn().mockResolvedValue(0),
        aggregate: jest.fn().mockResolvedValue([{ _id: null, pendingPayoutRequestsVolume: 0, pendingPayoutRequestsCount: 0 }]),
      },
      getAll: jest.fn().mockResolvedValue([]),
    };

    const mockEscrowRepo = {
      model: {
        countDocuments: jest.fn().mockResolvedValue(0),
      },
      getAll: jest.fn().mockResolvedValue([]),
    };

    const mockMainOrderRepo = {
      model: {
        countDocuments: jest.fn().mockResolvedValue(0),
        aggregate: jest.fn().mockResolvedValue([{ _id: null, gmv: 0, totalOrders: 0 }]),
      },
      getAll: jest.fn().mockResolvedValue([]),
    };

    const mockUserRepo = {
      model: {
        countDocuments: jest.fn().mockResolvedValue(0),
        aggregate: jest.fn().mockResolvedValue([]),
      },
      getOne: jest.fn().mockResolvedValue(null),
    };

    const mockProductRepo = {
      model: { countDocuments: jest.fn().mockResolvedValue(0) },
    };

    const mockPaymentRepo = {
      model: { countDocuments: jest.fn().mockResolvedValue(0) },
      getOne: jest.fn().mockResolvedValue(null),
    };

    const mockPayoutMethodRepo = {
      getAll: jest.fn().mockResolvedValue([]),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AdminPayoutService,
        SellerPayoutService,
        AdminDashboardService,
        PaymentService,
        { provide: LedgerRepo, useValue: mockLedgerRepo },
        { provide: EntityOrderRepo, useValue: mockEntityOrderRepo },
        { provide: ReturnRequestRepo, useValue: mockReturnRequestRepo },
        { provide: SellingEntityRepo, useValue: mockSellingEntityRepo },
        { provide: PayoutRequestRepo, useValue: mockPayoutRequestRepo },
        { provide: EscrowRepo, useValue: mockEscrowRepo },
        { provide: MainOrderRepo, useValue: mockMainOrderRepo },
        { provide: UserRepo, useValue: mockUserRepo },
        { provide: ProductRepo, useValue: mockProductRepo },
        { provide: PaymentRepo, useValue: mockPaymentRepo },
        { provide: PayoutRepo, useValue: { model: { countDocuments: jest.fn().mockResolvedValue(0) }, getAll: jest.fn().mockResolvedValue([]) } },
        { provide: InventoryRepo, useValue: { getOne: jest.fn().mockResolvedValue(null) } },
        { provide: PaymentFactory, useValue: {} },
        { provide: EventEmitter2, useValue: { emit: jest.fn() } },
        { provide: SellerPayoutMethodRepo, useValue: mockPayoutMethodRepo },
        { provide: 'DatabaseConnection', useValue: {} },
        { provide: PAYOUT_PROVIDER, useValue: {} },
      ],
    }).compile();

    adminPayoutService = module.get<AdminPayoutService>(AdminPayoutService);
    sellerPayoutService = module.get<SellerPayoutService>(SellerPayoutService);
    adminDashboardService = module.get<AdminDashboardService>(AdminDashboardService);
    paymentService = module.get<PaymentService>(PaymentService);
  });

  // =========================================================================
  // DEFECT 3D3-01: Gross vs. Net Accounting & Double Commission Deduction
  // =========================================================================

  it('Scenario 1: Single online order must report gross sales from order and NOT double-deduct commission', async () => {
    const orderId = new Types.ObjectId();
    const eoId = new Types.ObjectId();

    // 1. EntityOrder: subtotal 100 EGP, discount 0 EGP, status DELIVERED
    entityOrdersStore.push({
      _id: eoId,
      mainOrderId: orderId,
      sellingEntityId: mockEntityId,
      subtotal: 100,
      discountAmount: 0,
      status: EntityOrderStatusEnum.DELIVERED,
      paymentMethod: PaymentMethodEnum.CARD,
      createdAt: new Date(),
    });

    // 2. Ledger Entries on delivery:
    // ORDER_CREDIT (net payable = 90 EGP, AVAILABLE)
    ledgerStore.push({
      _id: new Types.ObjectId(),
      sellingEntityId: mockEntityId,
      orderId,
      entityOrderId: eoId,
      entryType: LedgerMovementTypeEnum.ORDER_CREDIT,
      account: LedgerAccountEnum.VENDOR_PAYABLE,
      type: LedgerEntryTypeEnum.CREDIT,
      amount: 90,
      status: LedgerEntryStatusEnum.AVAILABLE,
      paymentMethod: PaymentMethodEnum.CARD,
      createdAt: new Date(),
    });

    // PLATFORM_FEE_DEBIT (commission = 10 EGP, SETTLED)
    ledgerStore.push({
      _id: new Types.ObjectId(),
      sellingEntityId: mockEntityId,
      orderId,
      entityOrderId: eoId,
      entryType: LedgerMovementTypeEnum.PLATFORM_FEE_DEBIT,
      account: LedgerAccountEnum.PLATFORM_COMMISSION,
      type: LedgerEntryTypeEnum.DEBIT,
      amount: -10,
      status: LedgerEntryStatusEnum.SETTLED,
      paymentMethod: PaymentMethodEnum.CARD,
      createdAt: new Date(),
    });

    const report = await adminPayoutService.getVendorPeriodReport(mockEntityId, {
      period: 'month',
    });

    // Verified: Gross sales is 100 (from order), platform fees is 10, net vendor earnings is 90
    // Previously, grossSales was taken from ORDER_CREDIT (90) and subtracted platformFees (10), yielding 80!
    expect(report.grossSales).toBe(100);
    expect(report.platformFees).toBe(10);
    expect(report.totalRefundedAmount).toBe(0);
    expect(report.netVendorEarnings).toBe(90);
    expect(report.reconciliation?.isBalanced).toBe(true);
  });

  it('Scenario 2: Multiple online orders must correctly aggregate gross sales and net earnings', async () => {
    // Order 1: 200 EGP, comm 20
    const eoId1 = new Types.ObjectId();
    entityOrdersStore.push({
      _id: eoId1,
      sellingEntityId: mockEntityId,
      subtotal: 200,
      discountAmount: 0,
      status: EntityOrderStatusEnum.DELIVERED,
      paymentMethod: PaymentMethodEnum.CARD,
      createdAt: new Date(),
    });
    ledgerStore.push({
      _id: new Types.ObjectId(),
      sellingEntityId: mockEntityId,
      entityOrderId: eoId1,
      entryType: LedgerMovementTypeEnum.ORDER_CREDIT,
      account: LedgerAccountEnum.VENDOR_PAYABLE,
      type: LedgerEntryTypeEnum.CREDIT,
      amount: 180,
      status: LedgerEntryStatusEnum.AVAILABLE,
      createdAt: new Date(),
    });
    ledgerStore.push({
      _id: new Types.ObjectId(),
      sellingEntityId: mockEntityId,
      entityOrderId: eoId1,
      entryType: LedgerMovementTypeEnum.PLATFORM_FEE_DEBIT,
      account: LedgerAccountEnum.PLATFORM_COMMISSION,
      type: LedgerEntryTypeEnum.DEBIT,
      amount: -20,
      status: LedgerEntryStatusEnum.SETTLED,
      createdAt: new Date(),
    });

    // Order 2: 300 EGP, comm 30
    const eoId2 = new Types.ObjectId();
    entityOrdersStore.push({
      _id: eoId2,
      sellingEntityId: mockEntityId,
      subtotal: 300,
      discountAmount: 0,
      status: EntityOrderStatusEnum.DELIVERED,
      paymentMethod: PaymentMethodEnum.CARD,
      createdAt: new Date(),
    });
    ledgerStore.push({
      _id: new Types.ObjectId(),
      sellingEntityId: mockEntityId,
      entityOrderId: eoId2,
      entryType: LedgerMovementTypeEnum.ORDER_CREDIT,
      account: LedgerAccountEnum.VENDOR_PAYABLE,
      type: LedgerEntryTypeEnum.CREDIT,
      amount: 270,
      status: LedgerEntryStatusEnum.AVAILABLE,
      createdAt: new Date(),
    });
    ledgerStore.push({
      _id: new Types.ObjectId(),
      sellingEntityId: mockEntityId,
      entityOrderId: eoId2,
      entryType: LedgerMovementTypeEnum.PLATFORM_FEE_DEBIT,
      account: LedgerAccountEnum.PLATFORM_COMMISSION,
      type: LedgerEntryTypeEnum.DEBIT,
      amount: -30,
      status: LedgerEntryStatusEnum.SETTLED,
      createdAt: new Date(),
    });

    const report = await adminPayoutService.getVendorPeriodReport(mockEntityId, {
      period: 'month',
    });

    expect(report.grossSales).toBe(500);
    expect(report.platformFees).toBe(50);
    expect(report.netVendorEarnings).toBe(450);
    expect(report.completedOrdersCount).toBe(2);
    expect(report.reconciliation?.isBalanced).toBe(true);
  });

  // =========================================================================
  // DEFECT 3D3-03: Commission Reversal Sign Inversion on Returns
  // =========================================================================

  it('Scenario 3: Partial refund must correctly reduce platform fees and eliminate mathematical surplus', async () => {
    const eoId = new Types.ObjectId();
    const retId = new Types.ObjectId();

    // Original Order: 100 EGP gross, 10 EGP commission
    entityOrdersStore.push({
      _id: eoId,
      sellingEntityId: mockEntityId,
      subtotal: 100,
      discountAmount: 0,
      status: EntityOrderStatusEnum.DELIVERED,
      paymentMethod: PaymentMethodEnum.CARD,
      createdAt: new Date(),
    });
    ledgerStore.push({
      _id: new Types.ObjectId(),
      sellingEntityId: mockEntityId,
      entityOrderId: eoId,
      entryType: LedgerMovementTypeEnum.ORDER_CREDIT,
      account: LedgerAccountEnum.VENDOR_PAYABLE,
      type: LedgerEntryTypeEnum.CREDIT,
      amount: 90,
      status: LedgerEntryStatusEnum.AVAILABLE,
      createdAt: new Date(),
    });
    ledgerStore.push({
      _id: new Types.ObjectId(),
      sellingEntityId: mockEntityId,
      entityOrderId: eoId,
      entryType: LedgerMovementTypeEnum.PLATFORM_FEE_DEBIT,
      account: LedgerAccountEnum.PLATFORM_COMMISSION,
      type: LedgerEntryTypeEnum.DEBIT,
      amount: -10,
      status: LedgerEntryStatusEnum.SETTLED,
      createdAt: new Date(),
    });

    // 50% Refund: Customer refunded 50 EGP
    returnRequestsStore.push({
      _id: retId,
      entityOrderId: eoId,
      sellingEntityId: mockEntityId,
      refundAmount: 50,
      status: ReturnStatusEnum.REFUNDED,
      createdAt: new Date(),
    });
    // Ledger: REFUND_DEBIT (-45 EGP)
    ledgerStore.push({
      _id: new Types.ObjectId(),
      sellingEntityId: mockEntityId,
      entityOrderId: eoId,
      entryType: LedgerMovementTypeEnum.REFUND_DEBIT,
      account: LedgerAccountEnum.VENDOR_PAYABLE,
      type: LedgerEntryTypeEnum.DEBIT,
      amount: -45,
      status: LedgerEntryStatusEnum.SETTLED,
      reference: `REFUND-${retId}`,
      createdAt: new Date(),
    });
    // Ledger: Commission reversal (+5 EGP credit to seller)
    ledgerStore.push({
      _id: new Types.ObjectId(),
      sellingEntityId: mockEntityId,
      entityOrderId: eoId,
      entryType: LedgerMovementTypeEnum.PLATFORM_FEE_DEBIT,
      account: LedgerAccountEnum.PLATFORM_COMMISSION,
      type: LedgerEntryTypeEnum.CREDIT,
      amount: 5,
      status: LedgerEntryStatusEnum.SETTLED,
      reference: `REFUND-COMMISSION-${retId}`,
      createdAt: new Date(),
    });

    const report = await adminPayoutService.getVendorPeriodReport(mockEntityId, {
      period: 'month',
    });

    // Gross Sales = 100, Customer Refund = 50
    // Net Platform Fees = 10 (debit) - 5 (credit) = 5 EGP
    // Net Vendor Earnings = (100 - 50) - 5 = 45 EGP!
    // (Flawed math previously produced 50 EGP, creating an impossible 5 EGP surplus!)
    expect(report.grossSales).toBe(100);
    expect(report.totalRefundedAmount).toBe(50);
    expect(report.platformFees).toBe(5);
    expect(report.netVendorEarnings).toBe(45);
    expect(report.reconciliation?.isBalanced).toBe(true);

    // Also check PaymentService.getSellerFinancialSummary
    const paymentSummary = await paymentService.getSellerFinancialSummary(
      mockEntityId.toString(),
    );
    expect(paymentSummary.summary.totalPlatformFees).toBe(5);

    // Also check AdminDashboardService collected commissions
    const dashboardOverview = await adminDashboardService.getOverview();
    expect(dashboardOverview.data.financialHealth.totalCollectedCommissions).toBe(5);
  });

  it('Scenario 4: Full refund must result in exactly 0 EGP platform fees and 0 EGP net earnings', async () => {
    const eoId = new Types.ObjectId();
    const retId = new Types.ObjectId();

    // 100 EGP gross, 10 EGP commission
    entityOrdersStore.push({
      _id: eoId,
      sellingEntityId: mockEntityId,
      subtotal: 100,
      discountAmount: 0,
      status: EntityOrderStatusEnum.DELIVERED,
      paymentMethod: PaymentMethodEnum.CARD,
      createdAt: new Date(),
    });
    ledgerStore.push({
      _id: new Types.ObjectId(),
      sellingEntityId: mockEntityId,
      entityOrderId: eoId,
      entryType: LedgerMovementTypeEnum.ORDER_CREDIT,
      amount: 90,
      status: LedgerEntryStatusEnum.AVAILABLE,
      createdAt: new Date(),
    });
    ledgerStore.push({
      _id: new Types.ObjectId(),
      sellingEntityId: mockEntityId,
      entityOrderId: eoId,
      entryType: LedgerMovementTypeEnum.PLATFORM_FEE_DEBIT,
      type: LedgerEntryTypeEnum.DEBIT,
      amount: -10,
      status: LedgerEntryStatusEnum.SETTLED,
      createdAt: new Date(),
    });

    // 100% Refund
    returnRequestsStore.push({
      _id: retId,
      entityOrderId: eoId,
      sellingEntityId: mockEntityId,
      refundAmount: 100,
      status: ReturnStatusEnum.REFUNDED,
      createdAt: new Date(),
    });
    ledgerStore.push({
      _id: new Types.ObjectId(),
      sellingEntityId: mockEntityId,
      entityOrderId: eoId,
      entryType: LedgerMovementTypeEnum.REFUND_DEBIT,
      amount: -90,
      status: LedgerEntryStatusEnum.SETTLED,
      reference: `REFUND-${retId}`,
      createdAt: new Date(),
    });
    ledgerStore.push({
      _id: new Types.ObjectId(),
      sellingEntityId: mockEntityId,
      entityOrderId: eoId,
      entryType: LedgerMovementTypeEnum.PLATFORM_FEE_DEBIT,
      type: LedgerEntryTypeEnum.CREDIT,
      amount: 10,
      status: LedgerEntryStatusEnum.SETTLED,
      reference: `REFUND-COMMISSION-${retId}`,
      createdAt: new Date(),
    });

    const report = await adminPayoutService.getVendorPeriodReport(mockEntityId, {
      period: 'month',
    });

    expect(report.grossSales).toBe(100);
    expect(report.totalRefundedAmount).toBe(100);
    expect(report.platformFees).toBe(0);
    expect(report.netVendorEarnings).toBe(0);
    expect(report.reconciliation?.isBalanced).toBe(true);
  });

  // =========================================================================
  // DEFECT 3D3-04: COD Turnover Missing & Cancelled COD Leak Prevention
  // =========================================================================

  it('Scenario 5: Delivered COD order must report gross turnover and separate cash-in-hand from wallet', async () => {
    const eoId = new Types.ObjectId();

    // COD order: subtotal 100 EGP, delivered
    entityOrdersStore.push({
      _id: eoId,
      sellingEntityId: mockEntityId,
      subtotal: 100,
      discountAmount: 0,
      status: EntityOrderStatusEnum.DELIVERED,
      paymentMethod: PaymentMethodEnum.COD,
      createdAt: new Date(),
    });

    // COD Ledger: ORDER_CREDIT is 0 EGP, PLATFORM_FEE_DEBIT is -10 EGP (SETTLED)
    ledgerStore.push({
      _id: new Types.ObjectId(),
      sellingEntityId: mockEntityId,
      entityOrderId: eoId,
      entryType: LedgerMovementTypeEnum.ORDER_CREDIT,
      amount: 0,
      status: LedgerEntryStatusEnum.SETTLED,
      paymentMethod: PaymentMethodEnum.COD,
      createdAt: new Date(),
    });
    ledgerStore.push({
      _id: new Types.ObjectId(),
      sellingEntityId: mockEntityId,
      entityOrderId: eoId,
      entryType: LedgerMovementTypeEnum.PLATFORM_FEE_DEBIT,
      type: LedgerEntryTypeEnum.DEBIT,
      amount: -10,
      status: LedgerEntryStatusEnum.SETTLED,
      paymentMethod: PaymentMethodEnum.COD,
      reference: `COD-COMMISSION-${eoId}`,
      createdAt: new Date(),
    });

    const report = await adminPayoutService.getVendorPeriodReport(mockEntityId, {
      period: 'month',
    });

    // Gross committed sales = 100 EGP, Delivered COD Sales = 100 EGP (cash in hand)
    expect(report.grossSales).toBe(100);
    expect(report.deliveredCodSales).toBe(100);
    expect(report.platformFees).toBe(10);
    expect(report.netVendorEarnings).toBe(90);

    // Live Wallet: Available balance is 0 (seller has physical cash), platform dues = 10 EGP
    const wallet = await sellerPayoutService.getWalletBalance(mockEntityId);
    expect(wallet.availableBalance).toBe(0);
    expect(wallet.platformDues).toBe(10);
  });

  it('Scenario 6: Cancelled COD order in HELD_ESCROW must NOT appear in settled fees or dock wallet', async () => {
    const eoId = new Types.ObjectId();

    // Cancelled COD order
    entityOrdersStore.push({
      _id: eoId,
      sellingEntityId: mockEntityId,
      subtotal: 500,
      status: EntityOrderStatusEnum.CANCELLED,
      paymentMethod: PaymentMethodEnum.COD,
      createdAt: new Date(),
    });

    // Orphaned HELD_ESCROW platform fee debit
    ledgerStore.push({
      _id: new Types.ObjectId(),
      sellingEntityId: mockEntityId,
      entityOrderId: eoId,
      entryType: LedgerMovementTypeEnum.PLATFORM_FEE_DEBIT,
      type: LedgerEntryTypeEnum.DEBIT,
      amount: -50,
      status: LedgerEntryStatusEnum.HELD_ESCROW, // Unsettled because cancelled prior to delivery
      paymentMethod: PaymentMethodEnum.COD,
      reference: `COD-COMMISSION-${eoId}`,
      createdAt: new Date(),
    });

    const report = await adminPayoutService.getVendorPeriodReport(mockEntityId, {
      period: 'month',
    });

    // Cancelled order produces 0 gross sales, 0 platform fees, 0 net earnings
    expect(report.grossSales).toBe(0);
    expect(report.platformFees).toBe(0);
    expect(report.netVendorEarnings).toBe(0);

    // Live Wallet: The HELD_ESCROW fee must NOT be counted in codDues!
    const wallet = await sellerPayoutService.getWalletBalance(mockEntityId);
    expect(wallet.platformDues).toBe(0);
    expect(wallet.availableBalance).toBe(0);
  });

  it('Scenario 7: Mixed COD and Online orders must isolate spendable wallet funds from cash in hand', async () => {
    const onlineEoId = new Types.ObjectId();
    const codEoId = new Types.ObjectId();

    // 1. Online Order: 100 gross, 10 comm, delivered
    entityOrdersStore.push({
      _id: onlineEoId,
      sellingEntityId: mockEntityId,
      subtotal: 100,
      status: EntityOrderStatusEnum.DELIVERED,
      paymentMethod: PaymentMethodEnum.CARD,
      createdAt: new Date(),
    });
    ledgerStore.push({
      _id: new Types.ObjectId(),
      sellingEntityId: mockEntityId,
      entityOrderId: onlineEoId,
      entryType: LedgerMovementTypeEnum.ORDER_CREDIT,
      amount: 90,
      status: LedgerEntryStatusEnum.AVAILABLE,
      paymentMethod: PaymentMethodEnum.CARD,
      createdAt: new Date(),
    });
    ledgerStore.push({
      _id: new Types.ObjectId(),
      sellingEntityId: mockEntityId,
      entityOrderId: onlineEoId,
      entryType: LedgerMovementTypeEnum.PLATFORM_FEE_DEBIT,
      type: LedgerEntryTypeEnum.DEBIT,
      amount: -10,
      status: LedgerEntryStatusEnum.SETTLED,
      paymentMethod: PaymentMethodEnum.CARD,
      createdAt: new Date(),
    });

    // 2. COD Order: 200 gross, 20 comm, delivered
    entityOrdersStore.push({
      _id: codEoId,
      sellingEntityId: mockEntityId,
      subtotal: 200,
      status: EntityOrderStatusEnum.DELIVERED,
      paymentMethod: PaymentMethodEnum.COD,
      createdAt: new Date(),
    });
    ledgerStore.push({
      _id: new Types.ObjectId(),
      sellingEntityId: mockEntityId,
      entityOrderId: codEoId,
      entryType: LedgerMovementTypeEnum.ORDER_CREDIT,
      amount: 0,
      status: LedgerEntryStatusEnum.SETTLED,
      paymentMethod: PaymentMethodEnum.COD,
      createdAt: new Date(),
    });
    ledgerStore.push({
      _id: new Types.ObjectId(),
      sellingEntityId: mockEntityId,
      entityOrderId: codEoId,
      entryType: LedgerMovementTypeEnum.PLATFORM_FEE_DEBIT,
      type: LedgerEntryTypeEnum.DEBIT,
      amount: -20,
      status: LedgerEntryStatusEnum.SETTLED,
      paymentMethod: PaymentMethodEnum.COD,
      reference: `COD-COMMISSION-${codEoId}`,
      createdAt: new Date(),
    });

    const report = await adminPayoutService.getVendorPeriodReport(mockEntityId, {
      period: 'month',
    });

    expect(report.grossSales).toBe(300);
    expect(report.deliveredOnlineSales).toBe(100);
    expect(report.deliveredCodSales).toBe(200);
    expect(report.platformFees).toBe(30);
    expect(report.netVendorEarnings).toBe(270);

    // Live Wallet:
    // Available credit = 90 (from online sale)
    // COD dues = 20 (owed from COD sale)
    // Spendable available balance = 90 - 20 = 70 EGP!
    const wallet = await sellerPayoutService.getWalletBalance(mockEntityId);
    expect(wallet.availableBalance).toBe(70);
    expect(wallet.platformDues).toBe(0);
  });

  // =========================================================================
  // FAIL-VISIBLE DOUBLE-ENTRY RECONCILIATION ENGINE
  // =========================================================================

  it('Scenario 8: Reconciliation must detect online order conservation violations and flag them fail-visibly', async () => {
    const corruptedEoId = new Types.ObjectId();

    // Corrupted order: subtotal 100, but credit is 80 and fee is 10 (sum 90 !== 100)
    entityOrdersStore.push({
      _id: corruptedEoId,
      sellingEntityId: mockEntityId,
      subtotal: 100,
      status: EntityOrderStatusEnum.DELIVERED,
      paymentMethod: PaymentMethodEnum.CARD,
      createdAt: new Date(),
    });
    ledgerStore.push({
      _id: new Types.ObjectId(),
      sellingEntityId: mockEntityId,
      entityOrderId: corruptedEoId,
      entryType: LedgerMovementTypeEnum.ORDER_CREDIT,
      amount: 80, // 10 EGP missing
      status: LedgerEntryStatusEnum.AVAILABLE,
      createdAt: new Date(),
    });
    ledgerStore.push({
      _id: new Types.ObjectId(),
      sellingEntityId: mockEntityId,
      entityOrderId: corruptedEoId,
      entryType: LedgerMovementTypeEnum.PLATFORM_FEE_DEBIT,
      type: LedgerEntryTypeEnum.DEBIT,
      amount: -10,
      status: LedgerEntryStatusEnum.SETTLED,
      createdAt: new Date(),
    });

    const report = await adminPayoutService.getVendorPeriodReport(mockEntityId, {
      period: 'month',
    });

    expect(report.reconciliation?.isBalanced).toBe(false);
    expect(report.reconciliation?.discrepancies.length).toBeGreaterThan(0);
    const mismatch = report.reconciliation?.discrepancies.find(
      (d) => d.code === 'ONLINE_CONSERVATION_MISMATCH',
    );
    expect(mismatch).toBeDefined();
    expect(mismatch?.severity).toBe('CRITICAL');
  });

  it('Scenario 9: Reconciliation must detect missing ledger entries and report discrepancy', async () => {
    const missingCreditEoId = new Types.ObjectId();

    // Order exists but zero ledger entries created
    entityOrdersStore.push({
      _id: missingCreditEoId,
      sellingEntityId: mockEntityId,
      subtotal: 150,
      status: EntityOrderStatusEnum.DELIVERED,
      paymentMethod: PaymentMethodEnum.CARD,
      createdAt: new Date(),
    });

    const report = await adminPayoutService.getVendorPeriodReport(mockEntityId, {
      period: 'month',
    });

    expect(report.reconciliation?.isBalanced).toBe(false);
    const missingCredit = report.reconciliation?.discrepancies.find(
      (d) => d.code === 'MISSING_ORDER_CREDIT',
    );
    const missingFee = report.reconciliation?.discrepancies.find(
      (d) => d.code === 'MISSING_COMMISSION_DEBIT',
    );
    expect(missingCredit).toBeDefined();
    expect(missingFee).toBeDefined();
  });

  it('Scenario 10: Period report must include authoritative wallet summary matching SellerPayoutService', async () => {
    const eoId = new Types.ObjectId();

    entityOrdersStore.push({
      _id: eoId,
      sellingEntityId: mockEntityId,
      subtotal: 100,
      status: EntityOrderStatusEnum.DELIVERED,
      paymentMethod: PaymentMethodEnum.CARD,
      createdAt: new Date(),
    });
    ledgerStore.push({
      _id: new Types.ObjectId(),
      sellingEntityId: mockEntityId,
      entityOrderId: eoId,
      entryType: LedgerMovementTypeEnum.ORDER_CREDIT,
      amount: 90,
      status: LedgerEntryStatusEnum.AVAILABLE,
      createdAt: new Date(),
    });
    ledgerStore.push({
      _id: new Types.ObjectId(),
      sellingEntityId: mockEntityId,
      entityOrderId: eoId,
      entryType: LedgerMovementTypeEnum.PLATFORM_FEE_DEBIT,
      type: LedgerEntryTypeEnum.DEBIT,
      amount: -10,
      status: LedgerEntryStatusEnum.SETTLED,
      createdAt: new Date(),
    });

    const report = await adminPayoutService.getVendorPeriodReport(mockEntityId, {
      period: 'month',
    });

    expect(report.walletSummary).toBeDefined();
    expect(report.walletSummary?.availableBalance).toBe(90);
    expect(report.walletSummary?.platformDues).toBe(0);
    expect(report.walletSummary?.pendingBalance).toBe(0);
  });
});
