// eslint-disable-next-line @typescript-eslint/no-require-imports
const PDFDocument = require('pdfkit');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const ArabicReshaper = require('arabic-reshaper');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const bidiFactory = require('bidi-js');
import * as fs from 'fs';
import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  Inject,
  forwardRef,
} from '@nestjs/common';
import { Types } from 'mongoose';
import { LedgerRepo } from '../../models/ledger/ledger.repository';
import { SellingEntityRepo } from '../../models/selling-entity/selling-entity.repository';
import { EntityOrderRepo } from '../../models/order/entity-order.repository';
import { ReturnRequestRepo } from '../../models/return/return-request.repository';
import { PayoutRequestRepo } from '../../models/payout/payout-request.repository';
import { EscrowRepo } from '../../models/escrow/escrow.repository';
import {
  LedgerMovementTypeEnum,
  LedgerEntryStatusEnum,
} from '../../models/ledger/ledger-entry.schema';
import { EntityOrderStatusEnum } from '../../common/enums/entity-order-status.enum';
import { PayoutRequestStatusEnum } from '../../models/payout/payout-request.schema';
import { EscrowStatusEnum } from '../../common/enums/escrow-status.enum';
import { LedgerAccountEnum } from '../../common/enums/ledger-account.enum';
import { LedgerEntryTypeEnum } from '../../common/enums/ledger-entry-type.enum';
import { PaymentMethodEnum } from '../../common/enums/payment-method.enum';
import { ReturnStatusEnum } from '../../common/enums/return-status.enum';
import { SellerPayoutService } from './seller-payout.service';

export interface VendorFinancialSummaryLive {
  sellingEntityId: string;
  tradeName: string;
  currency: string;
  summary: {
    totalGrossSales: number;
    totalPlatformFees: number;
    heldEscrowBalance: number;
    availablePayoutBalance: number;
    totalRefundDebits: number;
    totalPayoutDebits: number;
    totalCodPlatformFees: number;
    outstandingCodDebt: number;
    totalEscrowRecords: number;
    totalPayoutBatches: number;
    totalLedgerEntries: number;
  };
  payoutHistory: any[];
}

export interface VendorPeriodReport {
  sellingEntityId: string;
  tradeName: string;
  currency: string;
  period: string;
  startDate: string;
  endDate: string;
  grossSales: number;
  platformFees: number;
  totalRefundedAmount: number;
  netVendorEarnings: number;
  completedOrdersCount: number;
  refundsCount: number;
  totalOrdersCount: number;
  orders: Array<{
    entityOrderId: string;
    subtotal: number;
    commissionAmount?: number;
    status: string;
    createdAt: string;
    paymentMethod?: string;
  }>;
  grossCommittedSales?: number;
  deliveredSales?: number;
  deliveredCodSales?: number;
  deliveredOnlineSales?: number;
  merchantEconomicEntitlement?: number;
  reconciliation?: {
    isBalanced: boolean;
    totalOrdersAudited: number;
    discrepancies: Array<{
      orderId?: string;
      entityOrderId?: string;
      code: string;
      message: string;
      severity: 'CRITICAL' | 'WARNING';
    }>;
  };
  walletSummary?: {
    pendingBalance: number;
    availableBalance: number;
    withdrawnBalance: number;
    platformDues: number;
    reservedBalance: number;
    currency: string;
  };
}

export interface VendorDecisionAnalytics {
  returnRate: {
    totalOrders: number;
    returnOrders: number;
    ratePercentage: number;
    status: 'NORMAL' | 'WARNING';
    badge: string;
    decision: string;
    isAlert: boolean;
  };
  codDebt: {
    totalCodSales: number;
    totalCodPlatformFees: number;
    availableBalance: number;
    outstandingCodDebt: number;
    threshold: number;
    status: 'SAFE' | 'CRITICAL';
    badge: string;
    decision: string;
    recommendSuspendCod: boolean;
    isAlert: boolean;
  };
  fulfillmentVelocity: {
    deliveredOrdersAnalyzed: number;
    averageDeliveryHours: number;
    averageDeliveryDays: number;
    status: 'EXCELLENT' | 'GOOD' | 'SLOW' | 'INSUFFICIENT_DATA';
    badge: string;
    decision: string;
    isTopSellerPriority: boolean;
  };
}

@Injectable()
export class AdminPayoutService {
  private readonly logger = new Logger(AdminPayoutService.name);

  constructor(
    private readonly ledgerRepo: LedgerRepo,
    private readonly sellingEntityRepo: SellingEntityRepo,
    private readonly entityOrderRepo: EntityOrderRepo,
    private readonly returnRequestRepo: ReturnRequestRepo,
    private readonly payoutRequestRepo: PayoutRequestRepo,
    private readonly escrowRepo: EscrowRepo,
    @Optional()
    @Inject(forwardRef(() => SellerPayoutService))
    private readonly sellerPayoutService?: SellerPayoutService,
  ) {}

  /**
   * Helper to resolve entity ObjectId
   */
  private resolveObjectId(idOrStr: string | Types.ObjectId): Types.ObjectId {
    if (!idOrStr) {
      throw new BadRequestException('معرف الكيان التجاري مطلوب');
    }
    const str = idOrStr.toString();
    if (!Types.ObjectId.isValid(str)) {
      throw new BadRequestException(`معرف الكيان التجاري غير صالح: ${str}`);
    }
    return new Types.ObjectId(str);
  }

  /**
   * 1. Live Accounting Calculation from LedgerEntry
   */
  async getLiveVendorFinancialSummary(
    entityIdOrStr: string | Types.ObjectId,
  ): Promise<VendorFinancialSummaryLive> {
    const entityId = this.resolveObjectId(entityIdOrStr);
    const entity = await this.sellingEntityRepo.getOne({ _id: entityId });
    if (!entity) {
      throw new NotFoundException('الكيان التجاري غير موجود');
    }
    const tradeName = (entity as any).tradeName || entity.legalName || 'المتجر';

    // 1. Live Aggregation Pipeline directly from LedgerEntry
    const [ledgerAgg] = await this.ledgerRepo.model.aggregate([
      { $match: { sellingEntityId: entityId } },
      {
        $group: {
          _id: null,
          totalGrossSales: {
            $sum: {
              $cond: [
                { $eq: ['$entryType', LedgerMovementTypeEnum.ORDER_CREDIT] },
                { $abs: '$amount' },
                0,
              ],
            },
          },
          availableOrderCredits: {
            $sum: {
              $cond: [
                {
                  $and: [
                    { $eq: ['$entryType', LedgerMovementTypeEnum.ORDER_CREDIT] },
                    { $eq: ['$status', LedgerEntryStatusEnum.AVAILABLE] },
                  ],
                },
                { $abs: '$amount' },
                0,
              ],
            },
          },
          heldEscrowBalance: {
            $sum: {
              $cond: [
                {
                  $and: [
                    { $eq: ['$entryType', LedgerMovementTypeEnum.ORDER_CREDIT] },
                    { $eq: ['$status', LedgerEntryStatusEnum.HELD_ESCROW] },
                  ],
                },
                { $abs: '$amount' },
                0,
              ],
            },
          },
          totalPlatformFees: {
            $sum: {
              $cond: [
                {
                  $and: [
                    { $eq: ['$entryType', LedgerMovementTypeEnum.PLATFORM_FEE_DEBIT] },
                    { $eq: ['$status', LedgerEntryStatusEnum.SETTLED] },
                  ],
                },
                {
                  $cond: [
                    {
                      $or: [
                        { $eq: ['$type', LedgerEntryTypeEnum.CREDIT] },
                        { $gt: ['$amount', 0] },
                      ],
                    },
                    { $multiply: [{ $abs: '$amount' }, -1] },
                    { $abs: '$amount' },
                  ],
                },
                0,
              ],
            },
          },
          totalCodPlatformFees: {
            $sum: {
              $cond: [
                {
                  $and: [
                    { $eq: ['$entryType', LedgerMovementTypeEnum.PLATFORM_FEE_DEBIT] },
                    { $eq: ['$status', LedgerEntryStatusEnum.SETTLED] },
                    {
                      $or: [
                        { $eq: ['$paymentMethod', 'COD'] },
                        { $regexMatch: { input: { $ifNull: ['$reference', ''] }, regex: /^COD/i } },
                        { $regexMatch: { input: { $ifNull: ['$description', ''] }, regex: /COD|دفع عند الاستلام|كاش/i } },
                      ],
                    },
                  ],
                },
                {
                  $cond: [
                    {
                      $or: [
                        { $eq: ['$type', LedgerEntryTypeEnum.CREDIT] },
                        { $gt: ['$amount', 0] },
                      ],
                    },
                    { $multiply: [{ $abs: '$amount' }, -1] },
                    { $abs: '$amount' },
                  ],
                },
                0,
              ],
            },
          },
          totalRefundDebits: {
            $sum: {
              $cond: [
                { $eq: ['$entryType', LedgerMovementTypeEnum.REFUND_DEBIT] },
                { $abs: '$amount' },
                0,
              ],
            },
          },
          totalPayoutDebits: {
            $sum: {
              $cond: [
                {
                  $and: [
                    { $eq: ['$entryType', LedgerMovementTypeEnum.PAYOUT_DEBIT] },
                    {
                      $in: [
                        '$status',
                        [LedgerEntryStatusEnum.SETTLED, LedgerEntryStatusEnum.AVAILABLE],
                      ],
                    },
                  ],
                },
                { $abs: '$amount' },
                0,
              ],
            },
          },
        },
      },
    ]);

    let totalGrossSales = ledgerAgg?.totalGrossSales || 0;
    let availableOrderCredits = ledgerAgg?.availableOrderCredits || 0;
    let heldEscrowBalance = ledgerAgg?.heldEscrowBalance || 0;
    const totalPlatformFees = ledgerAgg?.totalPlatformFees || 0;
    const totalCodPlatformFees = ledgerAgg?.totalCodPlatformFees || 0;
    const totalRefundDebits = ledgerAgg?.totalRefundDebits || 0;
    const totalPayoutDebits = ledgerAgg?.totalPayoutDebits || 0;

    // Fallback: If no order credit ledger entries exist yet, inspect Escrow collection
    if (totalGrossSales === 0 && heldEscrowBalance === 0) {
      const escrows = await this.escrowRepo.getAll({ sellingEntityId: entityId });
      for (const e of escrows) {
        totalGrossSales += e.grossAmount || 0;
        if (e.status === EscrowStatusEnum.HELD) {
          heldEscrowBalance += e.netAmount || 0;
        } else if (e.status === EscrowStatusEnum.RELEASED) {
          availableOrderCredits += e.netAmount || 0;
        }
      }
    }

    // Pending payout requests holding funds
    const pendingRequests = await this.payoutRequestRepo.getAll({
      sellingEntityId: entityId,
      status: {
        $in: [
          PayoutRequestStatusEnum.PENDING,
          PayoutRequestStatusEnum.PROCESSING,
        ],
      },
    });
    const pendingRequestsSum = pendingRequests.reduce(
      (sum, r) => sum + (r.amount || 0),
      0,
    );

    // Precise Available Balance formula:
    // Available Balance = SUM(AVAILABLE ORDER_CREDIT) - SUM(REFUND_DEBIT) - SUM(PAYOUT_DEBIT) - SUM(COD Dues)
    const netCreditEarnings =
      availableOrderCredits - totalRefundDebits - totalPayoutDebits - pendingRequestsSum;

    let availablePayoutBalance = 0;
    let outstandingCodDebt = 0;

    if (netCreditEarnings >= totalCodPlatformFees) {
      availablePayoutBalance = netCreditEarnings - totalCodPlatformFees;
      outstandingCodDebt = 0;
    } else {
      availablePayoutBalance = 0;
      outstandingCodDebt = totalCodPlatformFees - Math.max(0, netCreditEarnings);
    }

    // Reuse authoritative wallet balance from SellerPayoutService if available
    if (this.sellerPayoutService) {
      try {
        const wallet = await this.sellerPayoutService.getWalletBalance(entityId);
        availablePayoutBalance = wallet.availableBalance;
        outstandingCodDebt = wallet.platformDues;
        heldEscrowBalance = wallet.pendingBalance;
      } catch (err: any) {
        this.logger.warn(
          `Could not sync live wallet with sellerPayoutService: ${err?.message}`,
        );
      }
    }

    // Payout History
    const payoutHistory = await this.payoutRequestRepo.model
      .find({ sellingEntityId: entityId })
      .sort({ createdAt: -1 })
      .lean()
      .exec();

    const totalEscrowRecords = await this.escrowRepo.model.countDocuments({
      sellingEntityId: entityId,
    });

    const totalLedgerEntries = await this.ledgerRepo.model.countDocuments({
      sellingEntityId: entityId,
    });

    return {
      sellingEntityId: entityId.toString(),
      tradeName,
      currency: 'EGP',
      summary: {
        totalGrossSales: Math.round(totalGrossSales * 100) / 100,
        totalPlatformFees: Math.round(totalPlatformFees * 100) / 100,
        heldEscrowBalance: Math.round(heldEscrowBalance * 100) / 100,
        availablePayoutBalance: Math.round(availablePayoutBalance * 100) / 100,
        totalRefundDebits: Math.round(totalRefundDebits * 100) / 100,
        totalPayoutDebits: Math.round(totalPayoutDebits * 100) / 100,
        totalCodPlatformFees: Math.round(totalCodPlatformFees * 100) / 100,
        outstandingCodDebt: Math.round(outstandingCodDebt * 100) / 100,
        totalEscrowRecords,
        totalPayoutBatches: payoutHistory.length,
        totalLedgerEntries,
      },
      payoutHistory,
    };
  }

  /**
   * 2. Vendor Financial Reports with Time Filtering
   */
  async getVendorPeriodReport(
    entityIdOrStr: string | Types.ObjectId,
    query: {
      period?: string;
      startDate?: string;
      endDate?: string;
    },
  ): Promise<VendorPeriodReport> {
    const entityId = this.resolveObjectId(entityIdOrStr);
    const entity = await this.sellingEntityRepo.getOne({ _id: entityId });
    if (!entity) {
      throw new NotFoundException('الكيان التجاري غير موجود');
    }
    const tradeName = (entity as any).tradeName || entity.legalName || 'المتجر';

    // Parse date window
    const now = new Date();
    let start: Date;
    let end: Date;

    const period = (query.period || 'month').toLowerCase();
    if (!['day', 'month', 'year', 'custom'].includes(period)) {
      throw new BadRequestException('Invalid period. Supported values: day, month, year, custom');
    }
    if (period === 'day') {
      start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
      end = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
    } else if (period === 'year') {
      start = new Date(now.getFullYear(), 0, 1, 0, 0, 0, 0);
      end = new Date(now.getFullYear(), 11, 31, 23, 59, 59, 999);
    } else if (period === 'custom') {
      if (!query.startDate) {
        throw new BadRequestException('startDate is required when period is custom');
      }
      start = new Date(query.startDate);
      end = query.endDate ? new Date(query.endDate) : new Date();
      if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
        throw new BadRequestException('Invalid startDate or endDate');
      }
      if (query.endDate && /^\d{4}-\d{2}-\d{2}$/.test(query.endDate.trim())) {
        end.setUTCHours(23, 59, 59, 999);
      }
      if (start > end) {
        throw new BadRequestException('startDate must not be after endDate');
      }
    } else {
      // default: month
      start = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
      end = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999);
    }

    const dateFilter = {
      createdAt: { $gte: start, $lte: end },
    };

    // 1. Orders within period
    const orders = await this.entityOrderRepo.model
      .find({
        sellingEntityId: entityId,
        ...dateFilter,
      })
      .sort({ createdAt: -1 })
      .lean()
      .exec();

    const totalOrdersCount = orders.length;
    const completedOrdersCount = orders.filter(
      (o) => o.status === EntityOrderStatusEnum.DELIVERED,
    ).length;

    // 2. Orders Turnover Metrics
    const eligibleStatuses = [
      EntityOrderStatusEnum.CONFIRMED,
      EntityOrderStatusEnum.PROCESSING,
      EntityOrderStatusEnum.SHIPPED,
      EntityOrderStatusEnum.DELIVERED,
    ];

    const eligibleOrders = orders.filter((o) =>
      eligibleStatuses.includes(o.status as any),
    );

    const round2 = (val: number) => Math.round(val * 100) / 100;

    // Gross Committed Sales (Trading Turnover across all payment methods)
    const grossCommittedSales = round2(
      eligibleOrders.reduce(
        (sum, o) => sum + ((o.subtotal || 0) - (o.discountAmount || 0)),
        0,
      ),
    );

    // Delivered Sales (Realized merchandise turnover)
    const deliveredOrders = orders.filter(
      (o) => o.status === EntityOrderStatusEnum.DELIVERED,
    );

    const deliveredSales = round2(
      deliveredOrders.reduce(
        (sum, o) => sum + ((o.subtotal || 0) - (o.discountAmount || 0)),
        0,
      ),
    );

    // Delivered COD Sales (Physical cash collected directly by merchant)
    const deliveredCodSales = round2(
      deliveredOrders
        .filter(
          (o) =>
            (o as any).paymentMethod === PaymentMethodEnum.COD ||
            (o as any).paymentMethod === 'COD',
        )
        .reduce(
          (sum, o) => sum + ((o.subtotal || 0) - (o.discountAmount || 0)),
          0,
        ),
    );

    // Delivered Online Sales
    const deliveredOnlineSales = round2(
      deliveredOrders
        .filter(
          (o) =>
            (o as any).paymentMethod !== PaymentMethodEnum.COD &&
            (o as any).paymentMethod !== 'COD',
        )
        .reduce(
          (sum, o) => sum + ((o.subtotal || 0) - (o.discountAmount || 0)),
          0,
        ),
    );

    // 3. Ledger entries within period
    const ledgerEntries = await this.ledgerRepo.model
      .find({
        sellingEntityId: entityId,
        ...dateFilter,
      })
      .lean()
      .exec();

    // Calculate signed settled platform fees (Settled debits minus reversal credits)
    let settledPlatformFees = 0;
    for (const entry of ledgerEntries) {
      if (
        entry.entryType === LedgerMovementTypeEnum.PLATFORM_FEE_DEBIT &&
        entry.status === LedgerEntryStatusEnum.SETTLED
      ) {
        const amt = Math.abs(entry.amount || 0);
        if (
          entry.type === LedgerEntryTypeEnum.CREDIT ||
          (entry.amount || 0) > 0
        ) {
          settledPlatformFees -= amt; // Commission refunded to seller
        } else {
          settledPlatformFees += amt; // Commission retained by platform
        }
      }
    }
    settledPlatformFees = round2(settledPlatformFees);

    // 4. Returns in period
    const returnRequests = await this.returnRequestRepo.model
      .find({
        sellingEntityId: entityId,
        ...dateFilter,
      })
      .lean()
      .exec();

    const refundsCount = returnRequests.filter(
      (r) => r.status === ReturnStatusEnum.REFUNDED,
    ).length;

    let totalRefundedAmount = round2(
      returnRequests
        .filter((r) => r.status === ReturnStatusEnum.REFUNDED)
        .reduce((sum, r) => sum + (r.refundAmount || 0), 0),
    );

    // Fallback: If no return requests found in collection, check REFUND_DEBIT ledger entries
    if (totalRefundedAmount === 0) {
      const ledgerRefundDebits = ledgerEntries.filter(
        (e) => e.entryType === LedgerMovementTypeEnum.REFUND_DEBIT,
      );
      if (ledgerRefundDebits.length > 0) {
        totalRefundedAmount = round2(
          ledgerRefundDebits.reduce((sum, e) => sum + Math.abs(e.amount || 0), 0),
        );
      }
    }

    // 5. Merchant Economic Net Entitlement (Model A: Delivered Sales - Refunds - Settled Platform Fees)
    // Unclamped signed figure to preserve fail-visible reconciliation
    const netVendorEarnings = round2(
      deliveredSales - totalRefundedAmount - settledPlatformFees,
    );

    // 6. Fail-Visible Order-Level Reconciliation
    const reconciliation = this.reconcilePeriodOrders(
      orders,
      ledgerEntries,
      returnRequests,
    );

    // 7. Authoritative Wallet Balance (reusing SellerPayoutService if available)
    let walletSummary: any = undefined;
    if (this.sellerPayoutService) {
      try {
        walletSummary = await this.sellerPayoutService.getWalletBalance(entityId);
      } catch (err: any) {
        this.logger.warn(`Could not load live wallet summary: ${err?.message}`);
      }
    }

    return {
      sellingEntityId: entityId.toString(),
      tradeName,
      currency: 'EGP',
      period,
      startDate: start.toISOString(),
      endDate: end.toISOString(),
      grossSales: grossCommittedSales,
      platformFees: settledPlatformFees,
      totalRefundedAmount,
      netVendorEarnings,
      completedOrdersCount,
      refundsCount: refundsCount || returnRequests.length,
      totalOrdersCount,
      orders: orders.map((o) => ({
        entityOrderId: o._id.toString(),
        subtotal: o.subtotal || 0,
        status: o.status,
        createdAt: (o as any).createdAt ? new Date((o as any).createdAt).toISOString() : '',
        paymentMethod: (o as any).paymentMethod,
      })),
      grossCommittedSales,
      deliveredSales,
      deliveredCodSales,
      deliveredOnlineSales,
      merchantEconomicEntitlement: netVendorEarnings,
      reconciliation,
      walletSummary,
    };
  }

  /**
   * Fail-visible order-level double-entry reconciliation engine
   */
  public reconcilePeriodOrders(
    orders: any[],
    ledgerEntries: any[],
    returnRequests: any[],
  ) {
    const discrepancies: Array<{
      orderId?: string;
      entityOrderId?: string;
      code: string;
      message: string;
      severity: 'CRITICAL' | 'WARNING';
    }> = [];
    const epsilon = 0.005;
    const round2 = (val: number) => Math.round(val * 100) / 100;

    for (const o of orders) {
      if (o.status === EntityOrderStatusEnum.CANCELLED) {
        continue;
      }

      const orderIdStr = o._id.toString();
      const isCOD =
        (o as any).paymentMethod === PaymentMethodEnum.COD ||
        (o as any).paymentMethod === 'COD';
      const effectiveSubtotal = round2(
        (o.subtotal || 0) - (o.discountAmount || 0),
      );

      const credits = ledgerEntries.filter(
        (e) =>
          e.entityOrderId?.toString() === orderIdStr &&
          e.entryType === LedgerMovementTypeEnum.ORDER_CREDIT,
      );
      const feeDebits = ledgerEntries.filter(
        (e) =>
          e.entityOrderId?.toString() === orderIdStr &&
          e.entryType === LedgerMovementTypeEnum.PLATFORM_FEE_DEBIT &&
          (e.type === LedgerEntryTypeEnum.DEBIT || (e.amount || 0) < 0),
      );

      // Multiplicity
      if (credits.length > 1) {
        discrepancies.push({
          orderId: o.mainOrderId?.toString(),
          entityOrderId: orderIdStr,
          code: 'DUPLICATE_ORDER_CREDIT',
          message: `Found ${credits.length} ORDER_CREDIT entries for order`,
          severity: 'CRITICAL',
        });
      }
      if (feeDebits.length > 1) {
        discrepancies.push({
          orderId: o.mainOrderId?.toString(),
          entityOrderId: orderIdStr,
          code: 'DUPLICATE_COMMISSION_DEBIT',
          message: `Found ${feeDebits.length} PLATFORM_FEE_DEBIT entries for order`,
          severity: 'CRITICAL',
        });
      }

      // Missing entries
      if (!isCOD && credits.length === 0) {
        discrepancies.push({
          orderId: o.mainOrderId?.toString(),
          entityOrderId: orderIdStr,
          code: 'MISSING_ORDER_CREDIT',
          message: `Online order missing ORDER_CREDIT entry`,
          severity: 'CRITICAL',
        });
      }
      if (feeDebits.length === 0) {
        discrepancies.push({
          orderId: o.mainOrderId?.toString(),
          entityOrderId: orderIdStr,
          code: 'MISSING_COMMISSION_DEBIT',
          message: `Order missing PLATFORM_FEE_DEBIT commission entry`,
          severity: 'CRITICAL',
        });
      }

      // Conservation invariants
      const creditSum = round2(
        credits.reduce((s, c) => s + Math.abs(c.amount || 0), 0),
      );
      const feeSum = round2(
        feeDebits.reduce((s, f) => s + Math.abs(f.amount || 0), 0),
      );

      if (!isCOD) {
        if (credits.length > 0 && feeDebits.length > 0) {
          if (Math.abs(creditSum + feeSum - effectiveSubtotal) > epsilon) {
            discrepancies.push({
              orderId: o.mainOrderId?.toString(),
              entityOrderId: orderIdStr,
              code: 'ONLINE_CONSERVATION_MISMATCH',
              message: `Conservation violation: credit (${creditSum}) + fee (${feeSum}) !== subtotal (${effectiveSubtotal})`,
              severity: 'CRITICAL',
            });
          }
        }
      } else {
        if (creditSum !== 0) {
          discrepancies.push({
            orderId: o.mainOrderId?.toString(),
            entityOrderId: orderIdStr,
            code: 'COD_CREDIT_NON_ZERO',
            message: `COD order credit must be 0, found ${creditSum}`,
            severity: 'CRITICAL',
          });
        }
      }

      // Refund and Reversals
      const orderReturns = returnRequests.filter(
        (r) =>
          r.entityOrderId?.toString() === orderIdStr &&
          r.status === ReturnStatusEnum.REFUNDED,
      );
      for (const ret of orderReturns) {
        const retIdStr = ret._id.toString();
        const refundDebit = ledgerEntries.find(
          (e) =>
            e.reference === `REFUND-${retIdStr}` &&
            e.entryType === LedgerMovementTypeEnum.REFUND_DEBIT,
        );
        const feeReversal = ledgerEntries.find(
          (e) =>
            e.reference === `REFUND-COMMISSION-${retIdStr}` &&
            e.type === LedgerEntryTypeEnum.CREDIT,
        );

        if (!refundDebit) {
          discrepancies.push({
            orderId: o.mainOrderId?.toString(),
            entityOrderId: orderIdStr,
            code: 'MISSING_REFUND_DEBIT',
            message: `Missing REFUND_DEBIT for refunded return ${retIdStr}`,
            severity: 'CRITICAL',
          });
        }

        const refAmt = round2(Math.abs(refundDebit?.amount || 0));
        const revAmt = round2(feeReversal?.amount || 0);
        const totalRefund = round2(ret.refundAmount || 0);

        if (refundDebit && Math.abs(refAmt + revAmt - totalRefund) > epsilon) {
          discrepancies.push({
            orderId: o.mainOrderId?.toString(),
            entityOrderId: orderIdStr,
            code: 'REFUND_DECOMPOSITION_MISMATCH',
            message: `Refund partition mismatch: seller deduction (${refAmt}) + comm reversal (${revAmt}) !== refundAmount (${totalRefund})`,
            severity: 'CRITICAL',
          });
        }
      }
    }

    return {
      isBalanced:
        discrepancies.filter((d) => d.severity === 'CRITICAL').length === 0,
      totalOrdersAudited: orders.length,
      discrepancies,
    };
  }

  /**
   * 3. Decision-Making Analytics Engine
   */
  async getVendorDecisionAnalytics(
    entityIdOrStr: string | Types.ObjectId,
  ): Promise<VendorDecisionAnalytics> {
    const entityId = this.resolveObjectId(entityIdOrStr);

    // 1. Return Rate: (عدد الطلبات المرتجعة ÷ إجمالي الطلبات) × 100
    const [totalOrders, returnOrders] = await Promise.all([
      this.entityOrderRepo.model.countDocuments({ sellingEntityId: entityId }),
      this.returnRequestRepo.model.countDocuments({ sellingEntityId: entityId }),
    ]);

    const ratePercentage =
      totalOrders > 0
        ? Math.round((returnOrders / totalOrders) * 1000) / 10
        : 0;

    const isReturnAlert = ratePercentage > 10;
    const returnRate: VendorDecisionAnalytics['returnRate'] = {
      totalOrders,
      returnOrders,
      ratePercentage,
      status: isReturnAlert ? 'WARNING' : 'NORMAL',
      badge: isReturnAlert ? `مرتفع (${ratePercentage}%)` : `طبيعي (${ratePercentage}%)`,
      decision: isReturnAlert
        ? 'معدل مرتجعات مرتفع يتجاوز 10% - يتطلب مراجعة جودة منتجات التاجر والتدقيق في أسباب الإرجاع'
        : 'معدل المرتجعات ضمن الحدود الطبيعية المقبولة للمنصة (أقل من 10%)',
      isAlert: isReturnAlert,
    };

    // 2. COD Debt Index: مجموع عمولات المنصة المستحقة على مبيعات الدفع عند الاستلام
    const liveSummary = await this.getLiveVendorFinancialSummary(entityId);
    const { totalCodPlatformFees, availablePayoutBalance, outstandingCodDebt } =
      liveSummary.summary;
    const COD_DEBT_THRESHOLD = 1000;

    const isCodAlert = outstandingCodDebt >= COD_DEBT_THRESHOLD;
    const codDebt: VendorDecisionAnalytics['codDebt'] = {
      totalCodSales: liveSummary.summary.totalGrossSales,
      totalCodPlatformFees,
      availableBalance: availablePayoutBalance,
      outstandingCodDebt,
      threshold: COD_DEBT_THRESHOLD,
      status: isCodAlert ? 'CRITICAL' : 'SAFE',
      badge: isCodAlert
        ? `مديونية حرجة (${outstandingCodDebt.toLocaleString()} ج.م)`
        : `حساب منتظم (${outstandingCodDebt.toLocaleString()} ج.م)`,
      decision: isCodAlert
        ? `تجاوزت مديونية عمولات الدفع عند الاستلام الحد الأقصى (${COD_DEBT_THRESHOLD.toLocaleString()} ج.م) - يوصى بإيقاف ميزة الـ COD مؤقتاً لحين سداد العمولات`
        : 'مديونية عمولات الدفع عند الاستلام منتظمة ومغطاة ضمن حدود الائتمان المقبولة',
      recommendSuspendCod: isCodAlert,
      isAlert: isCodAlert,
    };

    // 3. Fulfillment Velocity: متوسط الوقت بين حالة CONFIRMED وحالة DELIVERED
    const deliveredOrders = await this.entityOrderRepo.model
      .find({
        sellingEntityId: entityId,
        status: EntityOrderStatusEnum.DELIVERED,
      })
      .lean()
      .exec();

    let totalDurationMs = 0;
    let countedDeliveredOrders = 0;

    for (const order of deliveredOrders) {
      let confirmedDate: Date | null = null;
      let deliveredDate: Date | null = null;

      if (order.statusHistory && Array.isArray(order.statusHistory)) {
        for (const history of order.statusHistory) {
          if (history.status === EntityOrderStatusEnum.CONFIRMED && !confirmedDate) {
            confirmedDate = new Date(history.updatedAt);
          }
          if (history.status === EntityOrderStatusEnum.DELIVERED) {
            deliveredDate = new Date(history.updatedAt);
          }
        }
      }

      // Fallback timestamps
      if (!confirmedDate && (order as any).createdAt) {
        confirmedDate = new Date((order as any).createdAt);
      }
      if (!deliveredDate && (order as any).updatedAt) {
        deliveredDate = new Date((order as any).updatedAt);
      }

      if (confirmedDate && deliveredDate && deliveredDate > confirmedDate) {
        totalDurationMs += deliveredDate.getTime() - confirmedDate.getTime();
        countedDeliveredOrders += 1;
      }
    }

    let averageDeliveryHours = 0;
    let averageDeliveryDays = 0;
    let velocityStatus: VendorDecisionAnalytics['fulfillmentVelocity']['status'] =
      'INSUFFICIENT_DATA';
    let velocityBadge = 'لا توجد بيانات كافية';
    let velocityDecision = 'لم يتم تسليم عدد كافٍ من الطلبات لتقييم سرعة الشحن والتسليم';
    let isTopSellerPriority = false;

    if (countedDeliveredOrders > 0) {
      const avgMs = totalDurationMs / countedDeliveredOrders;
      averageDeliveryHours = Math.round(avgMs / (1000 * 60 * 60));
      averageDeliveryDays = Math.round((averageDeliveryHours / 24) * 10) / 10;

      if (averageDeliveryHours <= 48) {
        velocityStatus = 'EXCELLENT';
        velocityBadge = `سرعة استثنائية (${averageDeliveryHours} س / ${averageDeliveryDays} يوم)`;
        velocityDecision =
          'تاجر مميز - سرعة تسليم فائقة (خلال 48 ساعة). يُمنح أولوية الظهور في المتجر والترويج';
        isTopSellerPriority = true;
      } else if (averageDeliveryHours <= 96) {
        velocityStatus = 'GOOD';
        velocityBadge = `سرعة جيدة (${averageDeliveryDays} يوم)`;
        velocityDecision =
          'معدل سرعة التسليم منتظم وضمن المعايير القياسية المعتمدة للمنصة';
        isTopSellerPriority = false;
      } else {
        velocityStatus = 'SLOW';
        velocityBadge = `بطء في التسليم (${averageDeliveryDays} يوم)`;
        velocityDecision =
          'تأخير في تسليم الطلبات يتجاوز 4 أيام - يوصى بتنبيه التاجر لتحسين سرعة التجهيز والشحن';
        isTopSellerPriority = false;
      }
    }

    const fulfillmentVelocity: VendorDecisionAnalytics['fulfillmentVelocity'] = {
      deliveredOrdersAnalyzed: countedDeliveredOrders,
      averageDeliveryHours,
      averageDeliveryDays,
      status: velocityStatus,
      badge: velocityBadge,
      decision: velocityDecision,
      isTopSellerPriority,
    };

    return {
      returnRate,
      codDebt,
      fulfillmentVelocity,
    };
  }

  /**
   * Combined report and analytics endpoint
   */
  async getFullVendorReportAndAnalytics(
    entityIdOrStr: string | Types.ObjectId,
    query: {
      period?: string;
      startDate?: string;
      endDate?: string;
    },
  ) {
    const entityId = this.resolveObjectId(entityIdOrStr);
    const [financialSummary, periodReport, decisionAnalytics] = await Promise.all([
      this.getLiveVendorFinancialSummary(entityId),
      this.getVendorPeriodReport(entityId, query),
      this.getVendorDecisionAnalytics(entityId),
    ]);

    return {
      financialSummary,
      periodReport,
      decisionAnalytics,
    };
  }

  /**
   * Generate CSV format for vendor report
   */
  async generateVendorReportCsv(
    entityIdOrStr: string | Types.ObjectId,
    query: {
      period?: string;
      startDate?: string;
      endDate?: string;
    },
  ): Promise<string> {
    const fullData = await this.getFullVendorReportAndAnalytics(entityIdOrStr, query);
    const { financialSummary, periodReport, decisionAnalytics } = fullData;

    const escapeCsvCell = (val: unknown): string => {
      const str = String(val ?? '');
      const neutralized = /^\s*[=+\-@\t\r]/.test(str) ? `'${str}` : str;
      return `"${neutralized.replace(/"/g, '""')}"`;
    };

    const rows: string[] = [];
    // UTF-8 BOM for Arabic Excel support
    const BOM = '\uFEFF';

    rows.push('تقرير التسويات المالية وتحليلات الأداء للتاجر');
    rows.push(`اسم المتجر / الكيان,${escapeCsvCell(financialSummary.tradeName)}`);
    rows.push(`معرف الكيان,${escapeCsvCell(financialSummary.sellingEntityId)}`);
    rows.push(`العملة,ج.م (EGP)`);
    rows.push(`الفترة المحددة,${periodReport.period}`);
    rows.push(`من تاريخ,${periodReport.startDate}`);
    rows.push(`إلى تاريخ,${periodReport.endDate}`);
    rows.push('');

    rows.push('--- المؤشرات المالية للفترة الزمنية ---');
    rows.push(`إجمالي المبيعات (Gross Sales),${periodReport.grossSales} ج.م`);
    rows.push(`عمولات المنصة المستقطعة (Platform Fees),${periodReport.platformFees} ج.م`);
    rows.push(`إجمالي المبالغ المستردة (Refunds),${periodReport.totalRefundedAmount} ج.م`);
    rows.push(`صافي مستحقات التاجر (Net Vendor Earnings),${periodReport.netVendorEarnings} ج.م`);
    rows.push(`عدد الطلبات المكتملة,${periodReport.completedOrdersCount}`);
    rows.push(`عدد المرتجعات,${periodReport.refundsCount}`);
    rows.push(`إجمالي الطلبات,${periodReport.totalOrdersCount}`);
    rows.push('');

    rows.push('--- دفتر الأستاذ الحي ومستحقات الصرف الإجمالية ---');
    rows.push(`إجمالي المبيعات التاريخية (Gross Sales),${financialSummary.summary.totalGrossSales} ج.م`);
    rows.push(`إجمالي عمولات المنصة,${financialSummary.summary.totalPlatformFees} ج.م`);
    rows.push(`رصيد الضمان المعلق (Held Escrow),${financialSummary.summary.heldEscrowBalance} ج.م`);
    rows.push(`الرصيد المتاح للصرف الفوري (Available Payout),${financialSummary.summary.availablePayoutBalance} ج.م`);
    rows.push(`إجمالي المبالغ المسحوبة سابقاً,${financialSummary.summary.totalPayoutDebits} ج.م`);
    rows.push(`مديونية عمولات الدفع عند الاستلام غير المغطاة,${financialSummary.summary.outstandingCodDebt} ج.م`);
    rows.push('');

    rows.push('--- محرك التحليلات الذكية ودعم القرار ---');
    rows.push(`معدل الارتجاع (Return Rate),${decisionAnalytics.returnRate.ratePercentage}%,${decisionAnalytics.returnRate.decision}`);
    rows.push(`مؤشر مديونية الـ COD,${decisionAnalytics.codDebt.outstandingCodDebt} ج.م,${decisionAnalytics.codDebt.decision}`);
    rows.push(`سرعة تنفيذ وتسليم الطلبات,${decisionAnalytics.fulfillmentVelocity.averageDeliveryHours} ساعة (${decisionAnalytics.fulfillmentVelocity.averageDeliveryDays} يوم),${decisionAnalytics.fulfillmentVelocity.decision}`);
    rows.push('');

    rows.push('--- قائمة طلبات الفترة ---');
    rows.push('معرف الطلب,المبلغ (ج.م),الحالة,تاريخ الطلب');
    for (const order of periodReport.orders) {
      rows.push(
        `${escapeCsvCell(order.entityOrderId)},${order.subtotal},${escapeCsvCell(order.status)},${escapeCsvCell(order.createdAt)}`,
      );
    }

    return BOM + rows.join('\r\n');
  }

  private shapeArabicForPdf(text: string): string {
    if (!text || !/[\u0600-\u06FF]/.test(text)) return text;
    try {
      const reshaped = ArabicReshaper.convertArabic(text);
      const bidi = bidiFactory();
      const firstStrong = /[\u0600-\u06FF]|[A-Za-z]/.exec(reshaped);
      const baseDir = firstStrong && /[\u0600-\u06FF]/.test(firstStrong[0]) ? 'rtl' : 'ltr';
      const levels = bidi.getEmbeddingLevels(reshaped, baseDir);
      const flips = bidi.getReorderSegments(reshaped, levels);
      const chars = [...reshaped];
      for (const [start, end] of flips) {
        let i = start;
        let j = end;
        while (i < j) {
          const tmp = chars[i];
          chars[i] = chars[j];
          chars[j] = tmp;
          i++;
          j--;
        }
      }
      return chars.join('');
    } catch {
      return text;
    }
  }

  /**
   * Generate a PDF binary buffer for the vendor financial report.
   * Reuses getFullVendorReportAndAnalytics so totals and filters match CSV/JSON.
   */
  async generateVendorReportPdf(
    entityIdOrStr: string | Types.ObjectId,
    query: {
      period?: string;
      startDate?: string;
      endDate?: string;
    },
  ): Promise<Buffer> {
    const fullData = await this.getFullVendorReportAndAnalytics(entityIdOrStr, query);
    const { financialSummary, periodReport, decisionAnalytics } = fullData;

    return await new Promise<Buffer>((resolve, reject) => {
      const doc = new PDFDocument({ size: 'A4', margin: 40, bufferPages: true });
      const candidateFonts = [
        process.env.PDF_ARABIC_FONT_PATH,
        'C:\\Windows\\Fonts\\arial.ttf',
        '/usr/share/fonts/truetype/noto/NotoSansArabic-Regular.ttf',
        '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
      ].filter((p): p is string => Boolean(p));
      const arabicFontPath = candidateFonts.find((p) => fs.existsSync(p));
      const hasArabicText = /[\u0600-\u06FF]/.test(financialSummary.tradeName || '');
      if (!arabicFontPath && hasArabicText) {
        reject(new Error('Arabic font not found. Set PDF_ARABIC_FONT_PATH to a valid Arabic-capable TTF/OTF font.'));
        return;
      }
      if (arabicFontPath) {
        doc.registerFont('ArabicFont', arabicFontPath);
      }
      const regularFont = arabicFontPath ? 'ArabicFont' : 'Helvetica';
      const boldFont = arabicFontPath ? 'ArabicFont' : 'Helvetica-Bold';
      const chunks: Buffer[] = [];
      doc.on('data', (chunk: Buffer) => chunks.push(chunk));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', (err: Error) => reject(err));

      const pageWidth = doc.page.width - 80;
      const drawTableRow = (
        cols: { text: string; width: number; align?: 'left' | 'right' }[],
        y: number,
        isHeader = false,
        shaded = false,
      ) => {
        const rowHeight = 20;
        if (isHeader) {
          doc.rect(40, y, pageWidth, rowHeight).fill('#1e293b');
          doc.fillColor('#ffffff').font(boldFont).fontSize(9);
        } else {
          if (shaded) {
            doc.rect(40, y, pageWidth, rowHeight).fill('#f8fafc');
          }
          doc.fillColor('#0f172a').font(regularFont).fontSize(9);
        }
        let x = 45;
        for (const col of cols) {
          doc.text(this.shapeArabicForPdf(col.text), x, y + 6, {
            width: col.width - 10,
            align: col.align || 'left',
            ellipsis: true,
            lineBreak: false,
          });
          x += col.width;
        }
        return y + rowHeight;
      };

      // Header
      doc.font(boldFont).fontSize(16).fillColor('#0f172a')
        .text('Vendor Financial & Analytics Report', 40, 40);
      doc.font(regularFont).fontSize(9).fillColor('#475569')
        .text(`Trade Name: ${this.shapeArabicForPdf(financialSummary.tradeName)}`, 40, 64, {
          width: pageWidth,
          lineBreak: false,
          ellipsis: true,
        })
        .text(`Selling Entity ID: ${financialSummary.sellingEntityId}`)
        .text(`Period: ${periodReport.period} (${periodReport.startDate} -> ${periodReport.endDate})`)
        .text(`Currency: EGP | Generated At: ${new Date().toISOString()}`);

      let y = doc.y + 14;

      // Period Financial Summary
      doc.font('Helvetica-Bold').fontSize(11).fillColor('#0f172a').text('Period Financial Summary', 40, y);
      y = doc.y + 6;
      y = drawTableRow([{ text: 'Metric', width: 320 }, { text: 'Value', width: pageWidth - 320, align: 'right' }], y, true);
      const periodRows: [string, string][] = [
        ['Gross Sales', `${periodReport.grossSales} EGP`],
        ['Platform Fees', `${periodReport.platformFees} EGP`],
        ['Refunds', `${periodReport.totalRefundedAmount} EGP`],
        ['Net Vendor Earnings', `${periodReport.netVendorEarnings} EGP`],
        ['Completed Orders', `${periodReport.completedOrdersCount}`],
        ['Refunds Count', `${periodReport.refundsCount}`],
        ['Total Orders', `${periodReport.totalOrdersCount}`],
      ];
      periodRows.forEach(([k, v], idx) => {
        y = drawTableRow([{ text: k, width: 320 }, { text: v, width: pageWidth - 320, align: 'right' }], y, false, idx % 2 === 1);
      });

      y += 14;
      doc.font('Helvetica-Bold').fontSize(11).fillColor('#0f172a').text('Overall Ledger Summary', 40, y);
      y = doc.y + 6;
      y = drawTableRow([{ text: 'Ledger Account', width: 320 }, { text: 'Balance', width: pageWidth - 320, align: 'right' }], y, true);
      const ledgerRows: [string, string][] = [
        ['Total Gross Sales', `${financialSummary.summary.totalGrossSales} EGP`],
        ['Total Platform Fees', `${financialSummary.summary.totalPlatformFees} EGP`],
        ['Held Escrow Balance', `${financialSummary.summary.heldEscrowBalance} EGP`],
        ['Available Payout Balance', `${financialSummary.summary.availablePayoutBalance} EGP`],
        ['Total Payout Debits', `${financialSummary.summary.totalPayoutDebits} EGP`],
        ['Outstanding COD Debt', `${financialSummary.summary.outstandingCodDebt} EGP`],
      ];
      ledgerRows.forEach(([k, v], idx) => {
        y = drawTableRow([{ text: k, width: 320 }, { text: v, width: pageWidth - 320, align: 'right' }], y, false, idx % 2 === 1);
      });

      y += 14;
      doc.font('Helvetica-Bold').fontSize(11).fillColor('#0f172a').text('Decision Analytics', 40, y);
      y = doc.y + 4;
      doc.font('Helvetica').fontSize(9).fillColor('#334155')
        .text(`Return Rate: ${decisionAnalytics.returnRate.ratePercentage}% (${decisionAnalytics.returnRate.decision})`)
        .text(`COD Debt: ${decisionAnalytics.codDebt.outstandingCodDebt} EGP (${decisionAnalytics.codDebt.decision})`)
        .text(`Fulfillment Velocity: ${decisionAnalytics.fulfillmentVelocity.averageDeliveryHours} hrs (${decisionAnalytics.fulfillmentVelocity.decision})`);

      // Period Orders Table
      y = doc.y + 14;
      if (y > doc.page.height - 100) {
        doc.addPage();
        y = 40;
      }
      doc.font('Helvetica-Bold').fontSize(11).fillColor('#0f172a').text('Period Orders', 40, y);
      y = doc.y + 6;
      const orderCols = (o: any) => [
        { text: String(o.entityOrderId), width: 170 },
        { text: `${o.subtotal} EGP`, width: 95, align: 'right' as const },
        { text: String(o.status), width: 105 },
        { text: String(o.createdAt), width: pageWidth - 370 },
      ];
      const orderHeader = [
        { text: 'Order ID', width: 170 },
        { text: 'Amount', width: 95, align: 'right' as const },
        { text: 'Status', width: 105 },
        { text: 'Created At', width: pageWidth - 370 },
      ];
      y = drawTableRow(orderHeader, y, true);
      if (periodReport.orders.length === 0) {
        y = drawTableRow([{ text: 'No orders in selected period', width: pageWidth }], y, false, false);
      } else {
        periodReport.orders.forEach((order, idx) => {
          if (y > doc.page.height - 60) {
            doc.addPage();
            y = drawTableRow(orderHeader, 40, true);
          }
          y = drawTableRow(orderCols(order), y, false, idx % 2 === 1);
        });
      }

      // Page numbers
      const range = doc.bufferedPageRange();
      for (let i = 0; i < range.count; i++) {
        doc.switchToPage(i);
        doc.font('Helvetica').fontSize(8).fillColor('#64748b')
          .text(`Page ${i + 1} of ${range.count}`, 40, doc.page.height - 30, {
            width: pageWidth,
            align: 'center',
            lineBreak: false,
          });
      }

      doc.end();
    });
  }
}

