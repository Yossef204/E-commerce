import {
  Injectable,
  NotFoundException,
  BadRequestException,
  Optional,
} from '@nestjs/common';
import { Types } from 'mongoose';
import { EntityOrderRepo } from '../../models/order/entity-order.repository';
import { ProductRepo } from '../../models/product/product.repository';
import { InventoryRepo } from '../../models/inventory/inventory.repository';
import { LedgerRepo } from '../../models/ledger/ledger.repository';
import { SellingEntityRepo } from '../../models/selling-entity/selling-entity.repository';
import { PayoutRequestRepo } from '../../models/payout/payout-request.repository';
import { SellerPayoutService } from '../seller-payout/seller-payout.service';
import { ProductApprovalStatusEnum } from '../../common/enums/product-approval-status.enum';
import { EntityOrderStatusEnum } from '../../common/enums/entity-order-status.enum';
import {
  LedgerMovementTypeEnum,
  LedgerEntryStatusEnum,
} from '../../models/ledger/ledger-entry.schema';
import { LedgerEntryTypeEnum } from '../../common/enums/ledger-entry-type.enum';
import { PaymentMethodEnum } from '../../common/enums/payment-method.enum';
import { PayoutRequestStatusEnum } from '../../models/payout/payout-request.schema';

export interface CompanyDashboardOverviewQuery {
  period?: 'day' | 'month' | 'year' | string;
}

@Injectable()
export class CompanyDashboardService {
  constructor(
    private readonly entityOrderRepo: EntityOrderRepo,
    private readonly productRepo: ProductRepo,
    private readonly inventoryRepo: InventoryRepo,
    private readonly ledgerRepo: LedgerRepo,
    private readonly sellingEntityRepo: SellingEntityRepo,
    private readonly payoutRequestRepo: PayoutRequestRepo,
    @Optional() private readonly sellerPayoutService?: SellerPayoutService,
  ) {}

  /**
   * Helper to resolve entity ObjectId
   */
  async resolveSellingEntityId(
    entityIdOrStr?: string,
    currentUser?: any,
  ): Promise<Types.ObjectId> {
    const rawId =
      entityIdOrStr ||
      currentUser?.sellingEntityId ||
      currentUser?.entityId;

    if (rawId && Types.ObjectId.isValid(rawId.toString())) {
      return new Types.ObjectId(rawId.toString());
    }

    const userId =
      currentUser?.id ||
      currentUser?.sub ||
      currentUser?._id;

    if (userId && Types.ObjectId.isValid(userId.toString())) {
      const entity = await this.sellingEntityRepo.getOne({
        primaryOwnerId: new Types.ObjectId(userId.toString()),
      });
      if (entity?._id) {
        return entity._id;
      }
    }

    throw new BadRequestException('معرف الكيان التجاري غير صالح أو غير مرتبط بالمستخدم');
  }

  /**
   * GET /company/dashboard/overview
   * Returns all 5 fundamental elements in a single optimized response
   */
  async getOverview(
    sellingEntityId: Types.ObjectId,
    query: CompanyDashboardOverviewQuery,
  ) {
    const period = (query.period || 'month').toLowerCase();

    // 1. Calculate date boundaries for period filtering
    const now = new Date();
    let startDate: Date;

    if (period === 'day') {
      startDate = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0);
    } else if (period === 'year') {
      startDate = new Date(now.getFullYear(), 0, 1, 0, 0, 0);
    } else {
      // Default 'month'
      startDate = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0);
    }

    // Pipeline 1: Sales Summary with period filtering and detailed metric definitions
    const [salesAgg] = await this.entityOrderRepo.model.aggregate([
      {
        $match: {
          sellingEntityId,
          createdAt: { $gte: startDate },
        },
      },
      {
        $group: {
          _id: null,
          pendingSales: {
            $sum: {
              $cond: [
                {
                  $in: [
                    '$status',
                    [
                      EntityOrderStatusEnum.PENDING,
                      EntityOrderStatusEnum.PENDING_COD_VERIFICATION,
                    ],
                  ],
                },
                { $subtract: ['$subtotal', { $ifNull: ['$discountAmount', 0] }] },
                0,
              ],
            },
          },
          grossCommittedSales: {
            $sum: {
              $cond: [
                {
                  $in: [
                    '$status',
                    [
                      EntityOrderStatusEnum.CONFIRMED,
                      EntityOrderStatusEnum.PROCESSING,
                      EntityOrderStatusEnum.SHIPPED,
                      EntityOrderStatusEnum.DELIVERED,
                    ],
                  ],
                },
                { $subtract: ['$subtotal', { $ifNull: ['$discountAmount', 0] }] },
                0,
              ],
            },
          },
          deliveredSales: {
            $sum: {
              $cond: [
                { $eq: ['$status', EntityOrderStatusEnum.DELIVERED] },
                { $subtract: ['$subtotal', { $ifNull: ['$discountAmount', 0] }] },
                0,
              ],
            },
          },
          cancelledSales: {
            $sum: {
              $cond: [
                { $eq: ['$status', EntityOrderStatusEnum.CANCELLED] },
                { $ifNull: ['$subtotal', 0] },
                0,
              ],
            },
          },
          totalSales: {
            $sum: {
              $cond: [
                { $ne: ['$status', EntityOrderStatusEnum.CANCELLED] },
                { $subtract: ['$subtotal', { $ifNull: ['$discountAmount', 0] }] },
                0,
              ],
            },
          },
          ordersCount: {
            $sum: {
              $cond: [
                { $ne: ['$status', EntityOrderStatusEnum.CANCELLED] },
                1,
                0,
              ],
            },
          },
        },
      },
    ]);

    const totalSales = Math.round((salesAgg?.totalSales || 0) * 100) / 100;
    const ordersCount = salesAgg?.ordersCount || 0;
    const avgOrderValue = ordersCount > 0 ? Math.round((totalSales / ordersCount) * 100) / 100 : 0;

    const salesSummary = {
      period,
      startDate,
      totalSales,
      ordersCount,
      avgOrderValue,
      pendingSales: Math.round((salesAgg?.pendingSales || 0) * 100) / 100,
      grossCommittedSales: Math.round((salesAgg?.grossCommittedSales || 0) * 100) / 100,
      deliveredSales: Math.round((salesAgg?.deliveredSales || 0) * 100) / 100,
      cancelledSales: Math.round((salesAgg?.cancelledSales || 0) * 100) / 100,
      currency: 'EGP',
    };

    // Pipeline 2: Orders Requiring Action (including PENDING_COD_VERIFICATION)
    const [actionOrdersAgg] = await this.entityOrderRepo.model.aggregate([
      {
        $match: {
          sellingEntityId,
          status: {
            $in: [
              EntityOrderStatusEnum.PENDING,
              EntityOrderStatusEnum.PENDING_COD_VERIFICATION,
              EntityOrderStatusEnum.CONFIRMED,
              EntityOrderStatusEnum.PROCESSING,
            ],
          },
        },
      },
      {
        $group: {
          _id: null,
          pendingCount: {
            $sum: {
              $cond: [
                {
                  $in: [
                    '$status',
                    [
                      EntityOrderStatusEnum.PENDING,
                      EntityOrderStatusEnum.PENDING_COD_VERIFICATION,
                    ],
                  ],
                },
                1,
                0,
              ],
            },
          },
          confirmedCount: {
            $sum: {
              $cond: [{ $eq: ['$status', EntityOrderStatusEnum.CONFIRMED] }, 1, 0],
            },
          },
          processingCount: {
            $sum: {
              $cond: [{ $eq: ['$status', EntityOrderStatusEnum.PROCESSING] }, 1, 0],
            },
          },
          totalRequiringAction: { $sum: 1 },
        },
      },
    ]);

    const ordersRequiringAction = {
      pending: actionOrdersAgg?.pendingCount || 0,
      confirmed: actionOrdersAgg?.confirmedCount || 0,
      processing: actionOrdersAgg?.processingCount || 0,
      total: actionOrdersAgg?.totalRequiringAction || 0,
    };

    // Pipeline 3: Pending Approvals (Products pending admin review)
    const pendingProductsCount = await this.productRepo.model.countDocuments({
      sellingEntityId,
      approvalStatus: ProductApprovalStatusEnum.PENDING_APPROVAL,
    });

    const pendingApprovals = {
      pendingProductsCount,
      requiresAction: pendingProductsCount > 0,
    };

    // Pipeline 4: Low Stock Alerts (Two-step query with deterministic secondary sort on _id)
    const lowStockThreshold = 5;
    const approvedProducts = await this.productRepo.model
      .find({
        sellingEntityId,
        approvalStatus: ProductApprovalStatusEnum.APPROVED,
      })
      .select('_id title')
      .lean()
      .exec();

    let lowStockItems: any[] = [];
    if (approvedProducts && approvedProducts.length > 0) {
      const productMap = new Map<string, string>();
      const productIds: Types.ObjectId[] = [];
      for (const p of approvedProducts as any[]) {
        productMap.set(p._id.toString(), p.title || '');
        productIds.push(p._id);
      }

      const invItems = await this.inventoryRepo.model
        .find({
          productId: { $in: productIds },
          availableStock: { $lte: lowStockThreshold },
        })
        .sort({ availableStock: 1, _id: 1 })
        .limit(10)
        .lean()
        .exec();

      lowStockItems = (invItems as any[]).map((inv: any) => ({
        _id: inv._id,
        sku: inv.sku,
        availableStock: inv.availableStock,
        productId: inv.productId,
        productTitle: productMap.get(inv.productId?.toString()) || '',
      }));
    }

    const lowStockAlerts = {
      threshold: lowStockThreshold,
      count: lowStockItems.length,
      items: lowStockItems,
      hasAlert: lowStockItems.length > 0,
    };

    // Pipeline 5: Financial Balances (Canonical Wallet Integration with Fallback)
    let availablePayoutBalance = 0;
    let heldEscrowBalance = 0;
    let codDebt = 0;

    if (this.sellerPayoutService && typeof this.sellerPayoutService.getWalletBalance === 'function') {
      const wallet = await this.sellerPayoutService.getWalletBalance(sellingEntityId);
      availablePayoutBalance = wallet.availableBalance;
      heldEscrowBalance = wallet.pendingBalance;
      codDebt = (wallet as any).codDues ?? wallet.platformDues ?? 0;
    } else {
      // Fallback: Corrected canonical signed aggregation with SETTLED status filtering
      const [ledgerAgg] = await this.ledgerRepo.model.aggregate([
        { $match: { sellingEntityId } },
        {
          $group: {
            _id: null,
            availableOrderCredit: {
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
            refundDebit: {
              $sum: {
                $cond: [
                  {
                    $and: [
                      { $eq: ['$entryType', LedgerMovementTypeEnum.REFUND_DEBIT] },
                      { $eq: ['$status', LedgerEntryStatusEnum.SETTLED] },
                    ],
                  },
                  { $abs: '$amount' },
                  0,
                ],
              },
            },
            payoutDebit: {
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
            codDues: {
              $sum: {
                $cond: [
                  {
                    $and: [
                      { $eq: ['$entryType', LedgerMovementTypeEnum.PLATFORM_FEE_DEBIT] },
                      { $eq: ['$status', LedgerEntryStatusEnum.SETTLED] },
                      {
                        $or: [
                          { $eq: ['$paymentMethod', PaymentMethodEnum.COD] },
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
                      { $multiply: [{ $abs: '$amount' }, -1] }, // Reversal credit REDUCES platform debt
                      { $abs: '$amount' },                      // Fee debit INCREASES platform debt
                    ],
                  },
                  0,
                ],
              },
            },
          },
        },
      ]);

      const availableOrderCredit = ledgerAgg?.availableOrderCredit || 0;
      heldEscrowBalance = ledgerAgg?.heldEscrowBalance || 0;
      const refundDebit = ledgerAgg?.refundDebit || 0;
      const payoutDebit = ledgerAgg?.payoutDebit || 0;
      const rawCodDues = ledgerAgg?.codDues || 0;

      const pendingRequests = await this.payoutRequestRepo.getAll({
        sellingEntityId,
        status: {
          $in: [PayoutRequestStatusEnum.PENDING, PayoutRequestStatusEnum.PROCESSING],
        },
      });
      const pendingRequestsSum = pendingRequests.reduce(
        (sum, r) => sum + (r.amount || 0),
        0,
      );

      const netCredit = availableOrderCredit - refundDebit - payoutDebit - pendingRequestsSum;
      if (netCredit >= rawCodDues) {
        availablePayoutBalance = netCredit - rawCodDues;
        codDebt = 0;
      } else {
        availablePayoutBalance = 0;
        codDebt = rawCodDues - Math.max(0, netCredit);
      }
    }

    const financialBalances = {
      heldEscrowBalance: Math.max(0, Math.round(heldEscrowBalance * 100) / 100),
      availablePayoutBalance: Math.max(0, Math.round(availablePayoutBalance * 100) / 100),
      availableBalance: Math.max(0, Math.round(availablePayoutBalance * 100) / 100), // Exact alias
      codDebt: Math.round(codDebt * 100) / 100,
      settledCodDues: Math.round(codDebt * 100) / 100,
      currency: 'EGP',
    };

    return {
      success: true,
      data: {
        salesSummary,
        ordersRequiringAction,
        pendingApprovals,
        lowStockAlerts,
        financialBalances,
      },
    };
  }
}
