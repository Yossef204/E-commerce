import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  ServiceUnavailableException,
  Injectable,
  Inject,
  Logger,   
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Permission } from '../../common/enums/permission.enum';
import { RolesEnum } from '../../common/enums/roles';
import { Connection, Types } from 'mongoose';
import { InjectConnection } from '@nestjs/mongoose';
import * as crypto from 'crypto';
import { SellerPayoutMethodRepo } from '../../models/payout/seller-payout-method.repository';
import { PayoutRequestRepo } from '../../models/payout/payout-request.repository';
import { LedgerRepo } from '../../models/ledger/ledger.repository';
import { SellingEntityRepo } from '../../models/selling-entity/selling-entity.repository';
import { EscrowRepo } from '../../models/escrow/escrow.repository';
import { MainOrderRepo } from '../../models/order/main-order.repository';
import {
  PayoutMethodTypeEnum,
  SellerPayoutMethod,
} from '../../models/payout/seller-payout-method.schema';
import {
  PayoutRequestStatusEnum,
  PayoutRequest,
} from '../../models/payout/payout-request.schema';
import {
  LedgerMovementTypeEnum,
  LedgerEntryStatusEnum,
  LedgerEntry,
} from '../../models/ledger/ledger-entry.schema';
import { LedgerAccountEnum } from '../../common/enums/ledger-account.enum';
import { LedgerEntryTypeEnum } from '../../common/enums/ledger-entry-type.enum';
import { EscrowStatusEnum } from '../../common/enums/escrow-status.enum';
import { PaymentMethodEnum } from '../../common/enums/payment-method.enum';
import { CreatePayoutMethodDto } from './dto/create-payout-method.dto';
import { RequestSellerPayoutDto } from './dto/request-seller-payout.dto';
import {
  PAYMOB_PAYOUT_AMOUNT_SUBUNIT_MULTIPLIER,
  PayoutDisbursementResult,
  PayoutUnknownReasonEnum,
} from './interfaces/payout-provider.interface';
import { sanitizeProviderErrorString } from './adapters/paymob-payout.adapter';
import { runSafeTransaction } from '../../common/utils/transaction.util';
import {
  assertConditionalTransition,
  conditionalTransition,
} from '../../common/utils/conditional-transition.util';
import { MerchantEligibilityService } from '../selling-entity/merchant-eligibility.service';
import {
  IPayoutProvider,
  PAYOUT_PROVIDER,
} from './interfaces/payout-provider.interface';

@Injectable()
export class SellerPayoutService {
  private readonly logger = new Logger(SellerPayoutService.name);

  constructor(
    @InjectConnection() private readonly connection: Connection,
    private readonly payoutMethodRepo: SellerPayoutMethodRepo,
    private readonly payoutRequestRepo: PayoutRequestRepo,
    private readonly ledgerRepo: LedgerRepo,
    private readonly sellingEntityRepo: SellingEntityRepo,
    private readonly escrowRepo: EscrowRepo,
    private readonly mainOrderRepo: MainOrderRepo,
    @Optional() private readonly merchantEligibilityService?: MerchantEligibilityService,
    @Optional() @Inject(PAYOUT_PROVIDER) private readonly payoutProvider?: IPayoutProvider,
  ) {}

  private getPayoutReservationReferences(
    payout: { _id: any; clientReferenceId?: string; gatewayReference?: string },
    extraRef?: string,
  ): string[] {
    return Array.from(
      new Set(
        [
          extraRef,
          payout.clientReferenceId,
          payout.gatewayReference,
          `PAYOUT-REQ-${payout._id.toString()}`,
        ]
          .filter((r): r is string => typeof r === 'string')
          .map((r) => r.trim())
          .filter(Boolean),
      ),
    );
  }

  /**
   * Resolve sellingEntityId from explicit string or from user ownerId, enforcing tenant ownership
   */
  async resolveSellingEntityId(
    sellingEntityIdOrOwnerId?: string,
    ownerId?: string,
    currentUser?: any,
  ): Promise<Types.ObjectId> {
    if (
      sellingEntityIdOrOwnerId &&
      Types.ObjectId.isValid(sellingEntityIdOrOwnerId)
    ) {
      const entity = await this.sellingEntityRepo.getOne({
        _id: new Types.ObjectId(sellingEntityIdOrOwnerId),
      });
      if (entity) {
        if (currentUser) {
          const role = (currentUser.role || '').toLowerCase();
          const isSuperAdmin =
            currentUser.isSuperAdmin === true ||
            role === RolesEnum.SUPER_ADMIN.toLowerCase() ||
            (role === 'super_admin' && currentUser.permissions?.includes(Permission.PLATFORM_SUPER_ADMIN));
          const callerId = (currentUser.id || currentUser.sub || currentUser._id || ownerId)?.toString();
          const isOwner =
            (entity.primaryOwnerId && entity.primaryOwnerId.toString() === callerId) ||
            (currentUser.sellingEntityId && currentUser.sellingEntityId.toString() === entity._id.toString());
          if (!isSuperAdmin && !isOwner) {
            throw new ForbiddenException('غير مصرح لك بالوصول إلى بيانات متجر آخر');
          }
        }
        return entity._id;
      }
    }

    const searchOwner = ownerId || sellingEntityIdOrOwnerId;
    if (searchOwner && Types.ObjectId.isValid(searchOwner)) {
      const entity = await this.sellingEntityRepo.getOne({
        primaryOwnerId: new Types.ObjectId(searchOwner),
      });
      if (entity) {
        return entity._id;
      }
    }

    throw new NotFoundException(
      'لم يتم العثور على المتجر أو الكيان التجاري التابع لهذا المستخدم',
    );
  }

  /**
   * Add a new payout method for seller
   */
  async addPayoutMethod(
    entityId: Types.ObjectId,
    dto: CreatePayoutMethodDto,
  ): Promise<SellerPayoutMethod> {
    if (this.merchantEligibilityService) {
      await this.merchantEligibilityService.assertEntityEligible(entityId);
    }

    const { type, details } = dto;

    if (!details || typeof details !== 'object') {
      throw new BadRequestException('بيانات وسيلة السحب غير صالحة');
    }

    if (type === PayoutMethodTypeEnum.BANK_ACCOUNT) {
      if (!details.accountHolderName || !details.bankName || !details.iban) {
        throw new BadRequestException(
          'يجب ملء اسم صاحب الحساب، اسم البنك، ورقم الآيبان (IBAN) للحساب البنكي',
        );
      }
    } else if (type === PayoutMethodTypeEnum.VODAFONE_CASH) {
      const walletNumber = (details.walletNumber || '').trim();
      const egyptianWalletRegex = /^01[0125][0-9]{8}$/;
      if (!egyptianWalletRegex.test(walletNumber)) {
        throw new BadRequestException(
          'رقم المحفظة الإلكترونية غير صالح. يجب أن يتكون من 11 رقماً ويبدأ بـ 010 أو 011 أو 012 أو 015',
        );
      }
      details.walletNumber = walletNumber;
    } else if (type === PayoutMethodTypeEnum.INSTAPAY) {
      const ipa = (details.instaPayAddress || '').trim();
      if (!ipa || ipa.length < 3) {
        throw new BadRequestException(
          'عنوان إنستاباي (InstaPay IPA / Phone) غير صالح',
        );
      }
      details.instaPayAddress = ipa;
    }

    const existingCount = await this.payoutMethodRepo.model.countDocuments({
      sellingEntityId: entityId,
    });

    const isFirstMethod = existingCount === 0;
    const shouldBeDefault = dto.isDefault ?? isFirstMethod;

    if (shouldBeDefault && !isFirstMethod) {
      await this.payoutMethodRepo.model.updateMany(
        { sellingEntityId: entityId },
        { $set: { isDefault: false } },
      );
    }

    const created = await this.payoutMethodRepo.create({
      sellingEntityId: entityId,
      type,
      details,
      isDefault: shouldBeDefault,
      isVerified: true,
    });

    return created;
  }

  /**
   * List all payout methods for a selling entity
   */
  async getPayoutMethods(
    entityId: Types.ObjectId,
  ): Promise<SellerPayoutMethod[]> {
    return this.payoutMethodRepo.model
      .find({ sellingEntityId: entityId })
      .sort({ isDefault: -1, createdAt: -1 })
      .lean()
      .exec();
  }

  /**
   * Set a payout method as default
   */
  async setDefaultPayoutMethod(
    entityId: Types.ObjectId,
    methodIdStr: string,
  ): Promise<SellerPayoutMethod> {
    if (this.merchantEligibilityService) {
      await this.merchantEligibilityService.assertEntityEligible(entityId);
    }

    if (!Types.ObjectId.isValid(methodIdStr)) {
      throw new BadRequestException('معرف وسيلة السحب غير صالح');
    }
    const methodId = new Types.ObjectId(methodIdStr);

    const target = await this.payoutMethodRepo.getOne({
      _id: methodId,
      sellingEntityId: entityId,
    });
    if (!target) {
      throw new NotFoundException('وسيلة السحب غير موجودة');
    }

    await this.payoutMethodRepo.model.updateMany(
      { sellingEntityId: entityId },
      { $set: { isDefault: false } },
    );

    await this.payoutMethodRepo.model.updateOne(
      { _id: methodId },
      { $set: { isDefault: true } },
    );

    return (await this.payoutMethodRepo.getOne({ _id: methodId }))!;
  }

  /**
   * Calculate wallet balances with double-entry positive magnitude convention
   */
  async getWalletBalance(
    entityId: Types.ObjectId,
    session?: any,
  ): Promise<{
    pendingBalance: number;
    availableBalance: number;
    withdrawnBalance: number;
    platformDues: number;
    reservedBalance: number;
    currency: string;
  }> {
    const aggOptions = session ? { session } : undefined;

    // 1. Live Aggregation Pipeline directly from LedgerEntry
    const ledgerAggResults = (await this.ledgerRepo.model?.aggregate?.(
      [
        { $match: { sellingEntityId: entityId } },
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
                  { $eq: ['$entryType', LedgerMovementTypeEnum.REFUND_DEBIT] },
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
                          [
                            LedgerEntryStatusEnum.SETTLED,
                            LedgerEntryStatusEnum.AVAILABLE,
                          ],
                        ],
                      },
                    ],
                  },
                  { $abs: '$amount' },
                  0,
                ],
              },
            },
            payoutReserved: {
              $sum: {
                $cond: [
                  {
                    $and: [
                      { $eq: ['$entryType', LedgerMovementTypeEnum.PAYOUT_DEBIT] },
                      { $eq: ['$status', LedgerEntryStatusEnum.HELD_ESCROW] },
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
                      {
                        $eq: [
                          '$entryType',
                          LedgerMovementTypeEnum.PLATFORM_FEE_DEBIT,
                        ],
                      },
                      { $eq: ['$status', LedgerEntryStatusEnum.SETTLED] },
                      {
                        $or: [
                          { $eq: ['$paymentMethod', PaymentMethodEnum.COD] },
                          {
                            $regexMatch: {
                              input: { $ifNull: ['$reference', ''] },
                              regex: /^COD/i,
                            },
                          },
                          {
                            $regexMatch: {
                              input: { $ifNull: ['$description', ''] },
                              regex: /COD|دفع عند الاستلام|كاش/i,
                            },
                          },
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
          },
        },
      ],
      aggOptions,
    )) || [];
    const ledgerAgg = Array.isArray(ledgerAggResults) ? (ledgerAggResults[0] || {}) : {};

    let availableOrderCredit = ledgerAgg?.availableOrderCredit || 0;
    let heldEscrowBalance = ledgerAgg?.heldEscrowBalance || 0;
    const refundDebit = ledgerAgg?.refundDebit || 0;
    const payoutDebit = ledgerAgg?.payoutDebit || 0;
    const payoutReserved = ledgerAgg?.payoutReserved || 0;
    const codDues = Math.max(0, ledgerAgg?.codDues || 0);

    // Fallback: Check Escrow collection ONLY if no order credit ledger entries exist yet
    if (availableOrderCredit === 0 && heldEscrowBalance === 0) {
      const escrows = await this.escrowRepo.getAll(
        {
          sellingEntityId: entityId,
        },
        undefined,
        aggOptions,
      );
      for (const e of escrows) {
        if (e.status === EscrowStatusEnum.HELD) {
          heldEscrowBalance += e.netAmount || 0;
        } else if (e.status === EscrowStatusEnum.RELEASED) {
          availableOrderCredit += e.netAmount || 0;
        }
      }
    }

    // Check inflight pending payout requests from PayoutRequest model
    const pendingQuery: Record<string, any> = {
      sellingEntityId: entityId,
      status: {
        $in: [
          PayoutRequestStatusEnum.PENDING,
          PayoutRequestStatusEnum.PROCESSING,
        ],
      },
    };
    let pendingPayoutRequests: any[] = [];
    const pendingFromRepo = await this.payoutRequestRepo.getAll?.(
      pendingQuery,
      undefined,
      aggOptions,
    );
    if (Array.isArray(pendingFromRepo) && pendingFromRepo.length > 0) {
      pendingPayoutRequests = pendingFromRepo;
    } else {
      const res: any = await this.payoutRequestRepo.model?.find?.(
        pendingQuery,
        null,
        aggOptions,
      );
      if (Array.isArray(res)) {
        pendingPayoutRequests = res;
      } else if (res?.exec) {
        pendingPayoutRequests = (await res.exec()) || [];
      } else if (res?.then) {
        pendingPayoutRequests = (await res) || [];
      }
    }
    const pendingRequestsSum = (pendingPayoutRequests || []).reduce(
      (sum, r: any) => sum + (r.amount || 0),
      0,
    );

    // Reserved balance is the maximum of ledger reserved entries and pending request sums
    const effectiveReserved = Math.max(payoutReserved, pendingRequestsSum);

    // Precise live settlement formula:
    // Available Balance = max(0, AvailableCredit - RefundDebit - PayoutDebit - ReservedBalance - CodDues)
    const netCreditAvailable = Math.max(
      0,
      availableOrderCredit - refundDebit - payoutDebit - effectiveReserved,
    );

    let availableBalance = 0;
    let platformDues = 0;

    if (netCreditAvailable >= codDues) {
      availableBalance = netCreditAvailable - codDues;
      platformDues = 0;
    } else {
      availableBalance = 0;
      platformDues = codDues - netCreditAvailable;
    }

    // Completed payouts for total withdrawn balance
    let completedPayouts: any[] = [];
    const completedFromRepo = await this.payoutRequestRepo.getAll?.(
      {
        sellingEntityId: entityId,
        status: PayoutRequestStatusEnum.COMPLETED,
      },
      undefined,
      aggOptions,
    );
    if (Array.isArray(completedFromRepo) && completedFromRepo.length > 0) {
      completedPayouts = completedFromRepo;
    } else {
      const compRes: any = await this.payoutRequestRepo.model?.find?.(
        {
          sellingEntityId: entityId,
          status: PayoutRequestStatusEnum.COMPLETED,
        },
        null,
        aggOptions,
      );
      if (Array.isArray(compRes)) {
        completedPayouts = compRes;
      } else if (compRes?.exec) {
        completedPayouts = (await compRes.exec()) || [];
      } else if (compRes?.then) {
        completedPayouts = (await compRes) || [];
      }
    }
    const withdrawnFromRequests = (completedPayouts || []).reduce(
      (sum, p: any) => sum + (p.amount || 0),
      0,
    );
    const withdrawnBalance = Math.max(payoutDebit, withdrawnFromRequests);

    return {
      pendingBalance: Math.max(0, Math.round(heldEscrowBalance * 100) / 100),
      availableBalance: Math.max(0, Math.round(availableBalance * 100) / 100),
      withdrawnBalance: Math.round(withdrawnBalance * 100) / 100,
      platformDues: Math.round(platformDues * 100) / 100,
      reservedBalance: Math.round(effectiveReserved * 100) / 100,
      currency: 'EGP',
    };
  }

  /**
   * Get paginated ledger movements
   */
  async getLedger(
    entityId: Types.ObjectId,
    page: number = 1,
    limit: number = 20,
    status?: string,
  ): Promise<{
    entries: LedgerEntry[];
    total: number;
    page: number;
    limit: number;
    totalPages: number;
  }> {
    const filter: Record<string, any> = { sellingEntityId: entityId };
    if (status && status !== 'ALL') {
      filter.status = status;
    }

    const safePage = Math.max(1, page);
    const safeLimit = Math.min(100, Math.max(1, limit));
    const skip = (safePage - 1) * safeLimit;

    const [entries, total] = await Promise.all([
      this.ledgerRepo.model
        .find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(safeLimit)
        .populate('orderId', 'orderNumber totalAmount status createdAt')
        .populate('entityOrderId', 'status subtotal commissionAmount')
        .lean()
        .exec(),
      this.ledgerRepo.model.countDocuments(filter),
    ]);

    return {
      entries: entries as LedgerEntry[],
      total,
      page: safePage,
      limit: safeLimit,
      totalPages: Math.ceil(total / safeLimit) || 1,
    };
  }

  /**
   * Get paginated ledger movements (alias for getLedger)
   */
  async getLedgerHistory(
    entityId: Types.ObjectId,
    page: number = 1,
    limit: number = 20,
    status?: string,
  ) {
    return this.getLedger(entityId, page, limit, status);
  }

  /**
   * Request payout with atomic transactional reservation and concurrency fencing (DEFECT-3D2-02, DEFECT-3D2-05)
   */
  async requestPayout(
    entityId: Types.ObjectId,
    dto: RequestSellerPayoutDto,
    actorId?: string,
  ): Promise<{
    success: boolean;
    message: string;
    payoutRequest: PayoutRequest;
    gatewayReference: string;
    newBalance: number;
  }> {
    const MINIMUM_PAYOUT = 500;
    if (dto.amount < MINIMUM_PAYOUT) {
      throw new BadRequestException(
        `الحد الأدنى لطلب سحب الأرباح هو ${MINIMUM_PAYOUT} ج.م`,
      );
    }

    if (this.merchantEligibilityService) {
      await this.merchantEligibilityService.assertEntityEligible(entityId);
    }

    if (!Types.ObjectId.isValid(dto.payoutMethodId)) {
      throw new BadRequestException('معرف وسيلة السحب غير صالح');
    }
    const methodId = new Types.ObjectId(dto.payoutMethodId);

    const payoutMethod = await this.payoutMethodRepo.getOne({
      _id: methodId,
      sellingEntityId: entityId,
    });
    if (!payoutMethod) {
      throw new NotFoundException(
        'وسيلة السحب المحددة غير مسجلة أو غير تابعة لهذا المتجر',
      );
    }

    const requestFingerprint = this.computePayoutFingerprint(
      entityId.toString(),
      dto.amount,
      'EGP',
      methodId.toString(),
      payoutMethod,
    );

    // Idempotency check: Return existing request if identical idempotency key & fingerprint exist
    if (dto.idempotencyKey) {
      const existing = await this.payoutRequestRepo.model.findOne({
        sellingEntityId: entityId,
        idempotencyKey: dto.idempotencyKey,
      });
      if (existing) {
        this.assertPayoutFingerprintMatch(existing, requestFingerprint, dto.amount, methodId.toString());
        return {
          success: true,
          message: 'تم استرجاع طلب السحب الموجود مسبقاً بنفس مفتاح المعاملة',
          payoutRequest: existing,
          gatewayReference: existing.clientReferenceId || existing.gatewayReference || '',
          newBalance: 0,
        };
      }
    }

    const clientReferenceId = `PAYOUT-${crypto.randomUUID()}`;

    const actorObjectId = actorId && Types.ObjectId.isValid(actorId) ? new Types.ObjectId(actorId) : undefined;

    // Execute atomic reservation within MongoDB replica set transaction session
    let result: any;
    try {
      result = await runSafeTransaction(this.connection, async (session) => {
      const options = session ? { session } : undefined;

      // 1. Fencing: Touch entity record with new concurrencyFence to enforce document write lock
      let entity: any = null;
      if (this.sellingEntityRepo.model?.findOneAndUpdate) {
        entity = await this.sellingEntityRepo.model.findOneAndUpdate(
          { _id: entityId },
          { $set: { concurrencyFence: new Types.ObjectId() } },
          { session, new: true },
        );
      } else {
        entity = await this.sellingEntityRepo.getOne({ _id: entityId }, undefined, options);
      }
      if (!entity) {
        throw new NotFoundException('الكيان التجاري غير موجود');
      }

      // Re-check idempotency inside transaction (after acquiring entity lock) so concurrent retries replay cleanly
      if (dto.idempotencyKey) {
        const existingInTx = await this.payoutRequestRepo.model
          .findOne({ sellingEntityId: entityId, idempotencyKey: dto.idempotencyKey })
          .session(session || null);
        if (existingInTx) {
          this.assertPayoutFingerprintMatch(
            existingInTx,
            requestFingerprint,
            dto.amount,
            methodId.toString(),
          );
          return {
            payoutDoc: existingInTx,
            remainingBalance: 0,
            replayed: true,
          };
        }
      }

      // 2. Active Pending check inside the transaction session
      const activePending =
        (await this.payoutRequestRepo.model?.findOne?.(
          {
            sellingEntityId: entityId,
            status: {
              $in: [
                PayoutRequestStatusEnum.PENDING,
                PayoutRequestStatusEnum.PROCESSING,
              ],
            },
          },
          null,
          options,
        )) ||
        (await this.payoutRequestRepo.getOne?.(
          {
            sellingEntityId: entityId,
            status: {
              $in: [
                PayoutRequestStatusEnum.PENDING,
                PayoutRequestStatusEnum.PROCESSING,
              ],
            },
          },
          undefined,
          options,
        ));
      if (activePending) {
        throw new BadRequestException(
          'يوجد طلب سحب أرباح قيد المعالجة حالياً. يرجى الانتظار حتى اكتمال الطلب السابق',
        );
      }

      // 3. Authoritative balance evaluation within the transaction session
      const balanceData = await this.getWalletBalance(entityId, session);
      if (dto.amount > balanceData.availableBalance) {
        throw new BadRequestException(
          `رصيدك المتاح الحالي (${balanceData.availableBalance.toLocaleString()} ج.م) غير كافٍ لسحب مبلغ (${dto.amount.toLocaleString()} ج.م)`,
        );
      }

      // 4. Create PayoutRequest in PENDING state (Funds reserved, NOT immediately completed!)
      const payoutDoc = await this.payoutRequestRepo.create(
        {
          sellingEntityId: entityId,
          amount: dto.amount,
          payoutMethodId: payoutMethod._id,
          payoutMethodSnapshot: {
            type: payoutMethod.type,
            details: payoutMethod.details,
          },
          status: PayoutRequestStatusEnum.PENDING, // Canonical PENDING state
          clientReferenceId,
          gatewayReference: clientReferenceId,
          idempotencyKey: dto.idempotencyKey || undefined,
          idempotencyFingerprint: requestFingerprint,
          requestedById: actorObjectId,
          requestedAt: new Date(),
        },
        options,
      );

      const methodLabel =
        payoutMethod.type === PayoutMethodTypeEnum.BANK_ACCOUNT
          ? `الحساب البنكي (${payoutMethod.details.bankName || ''})`
          : payoutMethod.type === PayoutMethodTypeEnum.VODAFONE_CASH
          ? `المحفظة الإلكترونية (${payoutMethod.details.walletNumber || ''})`
          : `إنستاباي (${payoutMethod.details.instaPayAddress || ''})`;

      // 5. Append immutable Ledger Reservation (status: HELD_ESCROW / DEBIT)
      await this.ledgerRepo.create(
        {
          sellingEntityId: entityId,
          entryType: LedgerMovementTypeEnum.PAYOUT_DEBIT,
          account: LedgerAccountEnum.VENDOR_PAYABLE,
          type: LedgerEntryTypeEnum.DEBIT,
          amount: dto.amount,
          currency: 'EGP',
          status: LedgerEntryStatusEnum.HELD_ESCROW, // Reserved funds
          reference: clientReferenceId,
          actorId: actorObjectId,
          description: `حجز رصيد لطلب سحب أرباح معلق إلى ${methodLabel} [مرجع: ${clientReferenceId}]`,
        },
        options,
      );

      const remainingBalance = Math.max(
        0,
        Math.round((balanceData.availableBalance - dto.amount) * 100) / 100,
      );

      return {
        payoutDoc,
        remainingBalance,
      };
    }, this.logger);
    } catch (err: any) {
      if (err?.code === 11000 && dto.idempotencyKey) {
        const existing = await this.payoutRequestRepo.model.findOne({
          sellingEntityId: entityId,
          idempotencyKey: dto.idempotencyKey,
        });
        if (existing) {
          this.assertPayoutFingerprintMatch(existing, requestFingerprint, dto.amount, methodId.toString());
          return {
            success: true,
            message: 'تم استرجاع طلب السحب الموجود مسبقاً بنفس مفتاح المعاملة',
            payoutRequest: existing,
            gatewayReference: existing.clientReferenceId || existing.gatewayReference || '',
            newBalance: 0,
          };
        }
      }
      throw err;
    }

    return {
      success: true,
      message: `تم تقديم طلب سحب الأرباح بقيمة ${dto.amount.toLocaleString()} ج.م وحجز الرصيد بنجاح (قيد مراجعة الإدارة)`,
      payoutRequest: result.payoutDoc,
      gatewayReference: clientReferenceId,
      newBalance: result.remainingBalance,
    };
  }

  /**
   * Get all payout requests history for a selling entity
   */
  async getPayoutHistory(
    entityId: Types.ObjectId,
  ): Promise<PayoutRequest[]> {
    return this.payoutRequestRepo.model
      .find({ sellingEntityId: entityId })
      .sort({ createdAt: -1 })
      .lean()
      .exec();
  }

  /**
   * Get all payout requests across all merchants (Super Admin View)
   */
  async getAllPayoutRequests(filter: any = {}): Promise<PayoutRequest[]> {
    return this.payoutRequestRepo.model
      .find(filter)
      .sort({ createdAt: -1 })
      .populate('sellingEntityId', 'tradeName legalName status')
      .populate('requestedById', 'firstName lastName email')
      .lean()
      .exec();
  }

  /**
   * Process payout request (Super Admin Action: Approve / Reject / Disburse)
   * Enforces provider abstraction and exact-once reservation release
   */
  private static readonly MAX_INQUIRY_ATTEMPTS = 12;
  private static readonly INQUIRY_BACKOFF_MINUTES = [2, 5, 15, 30, 60];

  private getConsistencyWindowMs(): number {
    return Number(process.env.PAYOUT_NON_EXECUTION_CONSISTENCY_WINDOW_MS || 15 * 60 * 1000);
  }

  private getNextInquiryAt(attemptCount: number): Date {
    const idx = Math.min(Math.max(0, attemptCount), SellerPayoutService.INQUIRY_BACKOFF_MINUTES.length - 1);
    const mins = SellerPayoutService.INQUIRY_BACKOFF_MINUTES[idx];
    return new Date(Date.now() + mins * 60 * 1000);
  }

  private sanitizeLastProviderStatus(raw?: string): string {
    const normalized = (raw || '').toString().trim().toUpperCase();
    return /^[A-Z0-9_]{1,40}$/.test(normalized) ? normalized : 'UNMAPPED_STATUS';
  }

  private buildConflictDetails(summary: string): string {
    return sanitizeProviderErrorString(summary, 160);
  }

  private getPayoutUpdateTarget(): any {
    return typeof this.payoutRequestRepo.model?.updateOne === 'function'
      ? this.payoutRequestRepo.model
      : (this.payoutRequestRepo as any);
  }

  private isLeaseOwnershipLostError(err: any): boolean {
    return err instanceof ConflictException && err.message === 'Reconciliation lease ownership lost';
  }

  private isConsistencyWindowElapsed(payout: PayoutRequest): boolean {
    const anchor = payout.disbursementAttemptedAt || payout.approvedAt;
    if (!anchor) return false;
    return Date.now() - new Date(anchor).getTime() >= this.getConsistencyWindowMs();
  }

  private async finalizeProcessingPayout(params: {
    payout: PayoutRequest;
    targetStatus: PayoutRequestStatusEnum.COMPLETED | PayoutRequestStatusEnum.FAILED;
    providerTransactionId?: string;
    failureReason?: string;
    processedById?: Types.ObjectId;
    lastProviderStatus?: string;
    extraRef?: string;
    reconciliationGeneration?: number;
    fencingContext?: { generation: number; ownerToken: string };
    shouldAbort?: () => boolean;
  }): Promise<boolean> {
    const {
      payout,
      targetStatus,
      providerTransactionId,
      failureReason,
      processedById,
      lastProviderStatus,
      extraRef,
      reconciliationGeneration,
      fencingContext,
      shouldAbort,
    } = params;

    let txTransitioned = false;
    await runSafeTransaction(this.connection, async (session) => {
      if (shouldAbort?.()) return;
      if (fencingContext) {
        await this.assertDurableLeaseOwnership(fencingContext, session);
      }

      const filter: Record<string, any> = {
        _id: payout._id,
        status: PayoutRequestStatusEnum.PROCESSING,
      };
      if (reconciliationGeneration !== undefined) {
        filter.reconciliationGeneration = reconciliationGeneration;
      }

      const $set: Record<string, any> = {
        status: targetStatus,
        outcomeUnknown: false,
        unknownReason: null,
        processedAt: new Date(),
      };
      if (processedById) {
        $set.processedById = processedById;
      }
      if (typeof providerTransactionId === 'string' && providerTransactionId.trim().length > 0) {
        $set.providerTransactionId = providerTransactionId.trim();
      }
      if (lastProviderStatus) {
        $set.lastProviderStatus = this.sanitizeLastProviderStatus(lastProviderStatus);
      }
      if (targetStatus === PayoutRequestStatusEnum.FAILED) {
        $set.failureReason = sanitizeProviderErrorString(
          failureReason || 'Provider reported terminal payout failure',
          200,
        );
      }

      const res = await conditionalTransition(
        this.getPayoutUpdateTarget(),
        filter,
        { $set },
        session,
      );
      if (!res.transitioned) {
        return;
      }

      const ledgerTargetStatus =
        targetStatus === PayoutRequestStatusEnum.COMPLETED
          ? LedgerEntryStatusEnum.SETTLED
          : LedgerEntryStatusEnum.CANCELLED;

      const ledgerTransition = await this.ledgerRepo.transitionEscrowEntryStatus(
        this.getPayoutReservationReferences(payout, extraRef),
        LedgerMovementTypeEnum.PAYOUT_DEBIT,
        LedgerEntryStatusEnum.HELD_ESCROW,
        ledgerTargetStatus,
        {},
        session,
        payout.sellingEntityId,
      );
      if (!ledgerTransition.transitioned) {
        throw new ConflictException(
          targetStatus === PayoutRequestStatusEnum.COMPLETED
            ? 'HELD_ESCROW ledger entry not found for settlement'
            : 'HELD_ESCROW ledger entry not found for cancellation',
        );
      }

      txTransitioned = true;
    }, this.logger);

    return txTransitioned;
  }

  private async recordConflictMetadata(
    payoutId: Types.ObjectId | string,
    details: string,
  ): Promise<void> {
    await this.getPayoutUpdateTarget().updateOne(
      { _id: payoutId },
      {
        $set: {
          requiresManualReview: true,
          conflictDetectedAt: new Date(),
          conflictDetails: this.buildConflictDetails(details),
        },
      },
    );
  }

  async processPayout(
    payoutRequestId: string | Types.ObjectId,
    action: 'APPROVE' | 'REJECT',
    notes?: string,
    actorId?: string,
  ): Promise<{
    success: boolean;
    outcome?: 'COMPLETED' | 'FAILED' | 'PROCESSING' | 'PROCESSING_UNKNOWN' | 'REJECTED';
    alreadyProcessed?: boolean;
    message: string;
    payoutRequest: PayoutRequest;
  }> {
    const pId =
      typeof payoutRequestId === 'string'
        ? new Types.ObjectId(payoutRequestId)
        : payoutRequestId;

    const actorObjectId = actorId && Types.ObjectId.isValid(actorId) ? new Types.ObjectId(actorId) : undefined;

    const payout = await this.payoutRequestRepo.getOne({ _id: pId });
    if (!payout) {
      throw new NotFoundException('طلب السحب غير موجود');
    }

    if (payout.status !== PayoutRequestStatusEnum.PENDING) {
      throw new BadRequestException(
        action === 'APPROVE'
          ? 'لا يمكن اعتماد هذا الطلب لأنه قيد التنفيذ أو مكتمل أو مرفوض بالفعل'
          : 'لا يمكن رفض هذا الطلب لأنه قيد التنفيذ أو مكتمل أو مرفوض بالفعل',
      );
    }

    const ref = payout.clientReferenceId || payout.gatewayReference;
    const targetRefs = [
      ref,
      `PAYOUT-REQ-${pId.toString()}`,
      payout.clientReferenceId,
      payout.gatewayReference,
    ].filter(Boolean) as string[];

    if (action === 'REJECT') {
      // REJECT: Cancel reservation and credit available balance back exactly once
      const updated = await runSafeTransaction(this.connection, async (session) => {
        const options = session ? { session } : undefined;

        await assertConditionalTransition(
          typeof this.payoutRequestRepo.model?.updateOne === 'function'
        ? this.payoutRequestRepo.model
        : (this.payoutRequestRepo as any),
          { _id: pId, status: PayoutRequestStatusEnum.PENDING },
          {
            $set: {
              status: PayoutRequestStatusEnum.REJECTED,
              rejectedById: actorObjectId,
              rejectedAt: new Date(),
              rejectionReason: notes,
              adminNotes: notes,
            },
          },
          'طلب السحب لم يعد في حالة الانتظار ولا يمكن رفضه',
          session,
        );

        const ledgerTransition = await this.ledgerRepo.transitionEscrowEntryStatus(
          this.getPayoutReservationReferences(payout),
          LedgerMovementTypeEnum.PAYOUT_DEBIT,
          LedgerEntryStatusEnum.HELD_ESCROW,
          LedgerEntryStatusEnum.CANCELLED,
          {},
          session,
          payout.sellingEntityId,
        );
        if (!ledgerTransition.transitioned) {
          throw new ConflictException('لم يتم العثور على قيد الحجز المعلق لإلغائه');
        }

        return (await this.payoutRequestRepo.getOne({ _id: pId }, undefined, options))!;
      }, this.logger);

      return {
        success: true,
        outcome: 'REJECTED',
        message: 'تم رفض طلب السحب وإلغاء حجز الرصيد وإعادته إلى محفظة البائع بنجاح',
        payoutRequest: updated,
      };
    } else {
      // APPROVE:
      if (this.payoutProvider) {
        if (
          this.payoutProvider.isDisbursementEnabled &&
          !this.payoutProvider.isDisbursementEnabled()
        ) {
          throw new ServiceUnavailableException(
            'Payout disbursement is disabled in production until callback signing scheme is confirmed',
          );
        }
        const clientRef = ref || `PAYOUT-${pId.toString()}`;
        // Atomic PENDING -> PROCESSING transition with clientReferenceId & disbursementAttemptedAt persisted BEFORE calling provider
        await assertConditionalTransition(
          this.getPayoutUpdateTarget(),
          { _id: pId, status: PayoutRequestStatusEnum.PENDING },
          {
            $set: {
              status: PayoutRequestStatusEnum.PROCESSING,
              clientReferenceId: clientRef,
              disbursementAttemptedAt: new Date(),
              approvedById: actorObjectId,
              approvedAt: new Date(),
              adminNotes: notes,
            },
          },
          'طلب السحب قيد المعالجة أو تمت معالجته بالفعل',
        );

        let disburseResult: PayoutDisbursementResult;
        try {
          disburseResult = await this.payoutProvider.disburse({
            payoutRequestId: payout._id.toString(),
            sellingEntityId: payout.sellingEntityId.toString(),
            amount: payout.amount,
            currency: 'EGP',
            channel: payout.payoutMethodSnapshot?.type || 'BANK_ACCOUNT',
            recipient: payout.payoutMethodSnapshot?.details || {},
            clientReferenceId: clientRef,
          });
        } catch (err: any) {
          const safeErrMsg = sanitizeProviderErrorString(err?.message || 'Disbursement timeout/error');
          const isTimeout = err?.name === 'AbortError' || /timeout|ETIMEDOUT|aborted/i.test(safeErrMsg);
          const unknownReason = isTimeout
            ? PayoutUnknownReasonEnum.PROVIDER_TIMEOUT
            : PayoutUnknownReasonEnum.PROVIDER_NETWORK_ERROR;

          this.logger.warn(
            `[PayoutDisburse] Provider disburse threw/timed out for ${pId}; keeping PROCESSING + outcomeUnknown=true: ${safeErrMsg}`,
          );

          const metaRes = await conditionalTransition(
            this.getPayoutUpdateTarget(),
            { _id: pId, status: PayoutRequestStatusEnum.PROCESSING },
            {
              $set: {
                outcomeUnknown: true,
                unknownReason,
                nextInquiryAt: this.getNextInquiryAt(0),
              },
            },
          );
          const latest = (await this.payoutRequestRepo.getOne({ _id: pId }))!;
          if (!metaRes.transitioned && (latest.status === PayoutRequestStatusEnum.COMPLETED || latest.status === PayoutRequestStatusEnum.FAILED)) {
            return {
              success: latest.status === PayoutRequestStatusEnum.COMPLETED,
              outcome: latest.status,
              alreadyProcessed: true,
              message: 'تمت معالجة طلب السحب مسبقاً عبر الإشعار أو التسوية',
              payoutRequest: latest,
            };
          }
          return {
            success: false,
            outcome: 'PROCESSING_UNKNOWN',
            message: 'تعذر تأكيد نتيجة التحويل من المزود؛ تم إبقاء الطلب قيد التحقق مع الحفاظ على حجز الرصيد',
            payoutRequest: latest,
          };
        }

        const hasTerminalAuth =
          this.payoutProvider.supportsAuthoritativeTerminalStatus?.() === true &&
          this.payoutProvider.isAmountUnitConfirmed?.() === true;
        const hasPreExecRejectAuth =
          disburseResult.deterministicPreExecutionRejection === true &&
          this.payoutProvider.supportsDeterministicPreExecutionRejection?.() === true;
        const hasKnownPendingAuth = this.payoutProvider.supportsKnownPendingStatus?.() === true;

        const isAuthorizedCompleted =
          disburseResult.status === 'COMPLETED' &&
          disburseResult.outcomeUnknown !== true &&
          hasTerminalAuth;
        const isAuthorizedFailed =
          disburseResult.status === 'FAILED' &&
          disburseResult.outcomeUnknown !== true &&
          (hasTerminalAuth || hasPreExecRejectAuth);

        const rawProviderStatus = this.sanitizeLastProviderStatus(
          disburseResult.rawResponse?.status || disburseResult.rawResponse?.txn_status || disburseResult.status,
        );

        if (isAuthorizedCompleted) {
          const transitioned = await this.finalizeProcessingPayout({
            payout,
            targetStatus: PayoutRequestStatusEnum.COMPLETED,
            providerTransactionId: disburseResult.providerTransactionId,
            processedById: actorObjectId,
            lastProviderStatus: rawProviderStatus,
            extraRef: clientRef,
          });
          const latest = (await this.payoutRequestRepo.getOne({ _id: pId }))!;
          if (!transitioned) {
            if (latest.status === PayoutRequestStatusEnum.COMPLETED) {
              return {
                success: true,
                outcome: 'COMPLETED',
                alreadyProcessed: true,
                message: 'تمت الموافقة على طلب السحب وتنفيذ التحويل بنجاح',
                payoutRequest: latest,
              };
            }
            await this.recordConflictMetadata(
              pId,
              `PROCESS_CONFLICT: stored=${latest.status} disburse=COMPLETED`,
            );
            throw new ConflictException('تعارض في الحالة النهائية لطلب السحب أثناء التنفيذ المتزامن');
          }

          return {
            success: true,
            outcome: 'COMPLETED',
            message: 'تمت الموافقة على طلب السحب وتنفيذ التحويل بنجاح',
            payoutRequest: latest,
          };
        } else if (isAuthorizedFailed) {
          const transitioned = await this.finalizeProcessingPayout({
            payout,
            targetStatus: PayoutRequestStatusEnum.FAILED,
            providerTransactionId: disburseResult.providerTransactionId,
            failureReason: disburseResult.errorMessage || 'Provider disbursement failed',
            processedById: actorObjectId,
            lastProviderStatus: rawProviderStatus,
            extraRef: clientRef,
          });
          const latest = (await this.payoutRequestRepo.getOne({ _id: pId }))!;
          if (!transitioned) {
            if (latest.status === PayoutRequestStatusEnum.FAILED) {
              return {
                success: false,
                outcome: 'FAILED',
                alreadyProcessed: true,
                message: `فشل التحويل عبر المزود: ${sanitizeProviderErrorString(disburseResult.errorMessage || '')}`,
                payoutRequest: latest,
              };
            }
            await this.recordConflictMetadata(
              pId,
              `PROCESS_CONFLICT: stored=${latest.status} disburse=FAILED`,
            );
            throw new ConflictException('تعارض في الحالة النهائية لطلب السحب أثناء التنفيذ المتزامن');
          }

          return {
            success: false,
            outcome: 'FAILED',
            message: `فشل التحويل عبر المزود: ${sanitizeProviderErrorString(disburseResult.errorMessage || '')}`,
            payoutRequest: latest,
          };
        } else {
          const isUnknown =
            disburseResult.outcomeUnknown === true ||
            disburseResult.status === 'COMPLETED' ||
            disburseResult.status === 'FAILED' ||
            !hasKnownPendingAuth;
          const resolvedReason = isUnknown
            ? disburseResult.unknownReason || PayoutUnknownReasonEnum.UNDOCUMENTED_PROVIDER_CONTRACT
            : null;

          const $set: Record<string, any> = {
            outcomeUnknown: isUnknown,
            unknownReason: resolvedReason,
            lastProviderStatus: rawProviderStatus,
            adminNotes:
              notes ||
              (isUnknown
                ? 'نتيجة التحويل غير مؤكدة؛ بانتظار التحقق عبر الاستعلام'
                : 'جاري تنفيذ التحويل عبر المزود (بانتظار التأكيد النهائي)'),
          };
          if (
            typeof disburseResult.providerTransactionId === 'string' &&
            disburseResult.providerTransactionId.trim().length > 0
          ) {
            $set.providerTransactionId = disburseResult.providerTransactionId.trim();
          }
          if (isUnknown) {
            $set.nextInquiryAt = this.getNextInquiryAt(0);
          }

          const metaRes = await conditionalTransition(
            this.getPayoutUpdateTarget(),
            { _id: pId, status: PayoutRequestStatusEnum.PROCESSING },
            { $set },
          );
          const latest = (await this.payoutRequestRepo.getOne({ _id: pId }))!;
          if (!metaRes.transitioned && (latest.status === PayoutRequestStatusEnum.COMPLETED || latest.status === PayoutRequestStatusEnum.FAILED)) {
            return {
              success: latest.status === PayoutRequestStatusEnum.COMPLETED,
              outcome: latest.status,
              alreadyProcessed: true,
              message: 'تمت معالجة طلب السحب مسبقاً عبر الإشعار أو التسوية',
              payoutRequest: latest,
            };
          }

          return {
            success: !isUnknown,
            outcome: isUnknown ? 'PROCESSING_UNKNOWN' : 'PROCESSING',
            message: isUnknown
              ? 'نتيجة التحويل غير مؤكدة؛ تم إبقاء الطلب قيد التحقق مع الحفاظ على حجز الرصيد'
              : 'تمت الموافقة وإرسال أمر التحويل بنجاح (بانتظار إشعار البنك النهائي)',
            payoutRequest: latest,
          };
        }
      } else {
        throw new ServiceUnavailableException(
          'Payout provider is not configured; cannot complete payout without provider proof',
        );
      }
    }
  }

  /**
   * Handle asynchronous provider callback webhook with replay protection and idempotent settlement
   */
  async handleProviderCallback(
    payload: any,
    signature?: string,
    rawBody?: string | Buffer,
  ): Promise<{
    success: boolean;
    received?: boolean;
    message: string;
    duplicate?: boolean;
    outcome?: 'PROCESSING_UNKNOWN';
  }> {
    if (!this.payoutProvider?.verifyCallbackSignature || !signature) {
      throw new ForbiddenException('Missing payout callback signature or verifier');
    }
    const isValid = this.payoutProvider.verifyCallbackSignature(payload, signature, rawBody);
    if (!isValid) {
      throw new ForbiddenException('Invalid payout callback signature');
    }

    const clientRef =
      payload?.client_reference_id ||
      payload?.clientReferenceId ||
      payload?.client_reference;
    const providerTxId =
      payload?.id?.toString() ||
      payload?.transaction_id?.toString() ||
      payload?.providerTransactionId;

    const refOr: Record<string, any>[] = [];
    if (typeof clientRef === 'string' && clientRef.trim().length > 0) {
      refOr.push({ clientReferenceId: clientRef.trim() });
    }
    if (typeof providerTxId === 'string' && providerTxId.trim().length > 0) {
      refOr.push({ providerTransactionId: providerTxId.trim() });
    }
    if (refOr.length === 0) {
      throw new BadRequestException('Missing payout callback reference identifiers');
    }

    const payout = await this.payoutRequestRepo.model.findOne({ $or: refOr });

    if (!payout) {
      this.logger.warn('[PayoutCallback] No matching payout request found for callback references');
      return { success: false, message: 'Matching payout request not found' };
    }

    if (
      payout.providerTransactionId &&
      providerTxId &&
      payout.providerTransactionId !== providerTxId
    ) {
      await this.recordConflictMetadata(payout._id, 'PROVIDER_TX_MISMATCH');
      throw new ConflictException('Provider transaction ID mismatch');
    }
    if (clientRef && payout.clientReferenceId && payout.clientReferenceId !== clientRef) {
      await this.recordConflictMetadata(payout._id, 'CLIENT_REF_MISMATCH');
      throw new ConflictException('Client reference ID mismatch');
    }

    const rawStatus = (payload?.status || payload?.txn_response_code || '').toString().trim().toUpperCase();
    const lastProviderStatus = this.sanitizeLastProviderStatus(rawStatus);

    const isSuccessStatus = ['SUCCESS', 'SUCCESSFUL', 'PAID', 'SETTLED'].includes(rawStatus);
    const isFailedStatus = ['FAILED', 'REJECTED', 'CANCELLED', 'DECLINED'].includes(rawStatus);

    // (5) Already terminal COMPLETED / FAILED / REJECTED: duplicate vs conflict
    if (
      payout.status === PayoutRequestStatusEnum.COMPLETED ||
      payout.status === PayoutRequestStatusEnum.FAILED ||
      payout.status === PayoutRequestStatusEnum.REJECTED
    ) {
      const incomingMatchesStored =
        (payout.status === PayoutRequestStatusEnum.COMPLETED && isSuccessStatus && payload?.success !== false) ||
        ((payout.status === PayoutRequestStatusEnum.FAILED || payout.status === PayoutRequestStatusEnum.REJECTED) &&
          isFailedStatus &&
          payload?.success !== true);

      const incomingConflictsStored =
        (payout.status === PayoutRequestStatusEnum.COMPLETED && isFailedStatus) ||
        ((payout.status === PayoutRequestStatusEnum.FAILED || payout.status === PayoutRequestStatusEnum.REJECTED) &&
          isSuccessStatus);

      if (incomingConflictsStored) {
        await this.recordConflictMetadata(
          payout._id,
          `TERMINAL_CONFLICT: stored=${payout.status} incoming=${lastProviderStatus}`,
        );
        throw new ConflictException('Conflicting terminal callback for finalized payout');
      }

      if (incomingMatchesStored || (!isSuccessStatus && !isFailedStatus)) {
        return {
          success: true,
          received: true,
          message: 'Callback already processed for this payout request',
          duplicate: true,
        };
      }

      await this.recordConflictMetadata(
        payout._id,
        `TERMINAL_CONFLICT: stored=${payout.status} incoming=${lastProviderStatus}`,
      );
      throw new ConflictException('Conflicting terminal callback for finalized payout');
    }

    // (6) Early callback while still PENDING
    if (payout.status === PayoutRequestStatusEnum.PENDING) {
      throw new ConflictException('Payout is still PENDING disbursement');
    }

    // (7) Joint Authority Gate BEFORE comparing amount units
    const hasJointCallbackAuthority =
      this.payoutProvider?.isAmountUnitConfirmed?.() === true &&
      this.payoutProvider?.supportsAuthoritativeTerminalStatus?.() === true;

    if (!hasJointCallbackAuthority) {
      const $set: Record<string, any> = {
        outcomeUnknown: true,
        unknownReason: PayoutUnknownReasonEnum.UNDOCUMENTED_PROVIDER_CONTRACT,
        lastProviderStatus,
        nextInquiryAt: this.getNextInquiryAt(payout.inquiryAttemptCount ?? 0),
      };
      if (typeof providerTxId === 'string' && providerTxId.trim().length > 0) {
        $set.providerTransactionId = providerTxId.trim();
      }
      await conditionalTransition(
        this.getPayoutUpdateTarget(),
        { _id: payout._id, status: PayoutRequestStatusEnum.PROCESSING },
        { $set },
      );
      return {
        success: true,
        received: true,
        outcome: 'PROCESSING_UNKNOWN',
        message: 'Provider amount-unit or terminal-status authority is unverified; payout remains PROCESSING',
      };
    }

    // (8) Explicit amount / currency mismatch
    const rawAmount =
      payload?.amount_cents !== undefined
        ? Number(payload.amount_cents) / PAYMOB_PAYOUT_AMOUNT_SUBUNIT_MULTIPLIER
        : payload?.amount !== undefined
          ? Number(payload.amount)
          : undefined;
    if (
      rawAmount !== undefined &&
      (!Number.isFinite(rawAmount) ||
        Math.round(rawAmount * PAYMOB_PAYOUT_AMOUNT_SUBUNIT_MULTIPLIER) !==
          Math.round(payout.amount * PAYMOB_PAYOUT_AMOUNT_SUBUNIT_MULTIPLIER))
    ) {
      await this.getPayoutUpdateTarget().updateOne(
        { _id: payout._id, status: PayoutRequestStatusEnum.PROCESSING },
        { $set: { requiresManualReview: true } },
      );
      throw new BadRequestException('Payout callback amount mismatch');
    }
    if (payload?.currency && String(payload.currency).toUpperCase() !== 'EGP') {
      await this.getPayoutUpdateTarget().updateOne(
        { _id: payout._id, status: PayoutRequestStatusEnum.PROCESSING },
        { $set: { requiresManualReview: true } },
      );
      throw new BadRequestException('Payout callback currency mismatch');
    }

    // (9) Missing amount or currency on PROCESSING payout
    if (rawAmount === undefined || !payload?.currency) {
      await conditionalTransition(
        this.getPayoutUpdateTarget(),
        { _id: payout._id, status: PayoutRequestStatusEnum.PROCESSING },
        {
          $set: {
            outcomeUnknown: true,
            unknownReason: PayoutUnknownReasonEnum.MISSING_CALLBACK_AMOUNT_OR_CURRENCY,
            requiresManualReview: true,
            lastProviderStatus,
            nextInquiryAt: this.getNextInquiryAt(payout.inquiryAttemptCount ?? 0),
          },
        },
      );
      return {
        success: true,
        received: true,
        outcome: 'PROCESSING_UNKNOWN',
        message: 'Callback missing amount or currency; payout remains PROCESSING',
      };
    }

    // (10) Contradictory payload.success vs status
    const isContradictory =
      (isSuccessStatus && payload?.success === false) ||
      ((isFailedStatus || ['PENDING', 'PROCESSING'].includes(rawStatus)) && payload?.success === true);
    if (isContradictory) {
      await conditionalTransition(
        this.getPayoutUpdateTarget(),
        { _id: payout._id, status: PayoutRequestStatusEnum.PROCESSING },
        {
          $set: {
            outcomeUnknown: true,
            unknownReason: PayoutUnknownReasonEnum.CONTRADICTORY_CALLBACK_PAYLOAD,
            requiresManualReview: true,
            lastProviderStatus,
            nextInquiryAt: this.getNextInquiryAt(payout.inquiryAttemptCount ?? 0),
          },
        },
      );
      return {
        success: true,
        received: true,
        outcome: 'PROCESSING_UNKNOWN',
        message: 'Callback payload contains contradictory status and success flag; payout remains PROCESSING',
      };
    }

    // (11) Unverified / unrecognized status (APPROVED, ERROR, MYSTERY_STATE, etc.)
    if (!isSuccessStatus && !isFailedStatus) {
      this.logger.warn(
        `[PayoutCallback] Unresolved/unknown status '${lastProviderStatus}' for payout ${payout._id}; keeping PROCESSING`,
      );
      await conditionalTransition(
        this.getPayoutUpdateTarget(),
        { _id: payout._id, status: PayoutRequestStatusEnum.PROCESSING },
        {
          $set: {
            outcomeUnknown: true,
            unknownReason: PayoutUnknownReasonEnum.UNVERIFIED_PROVIDER_STATUS,
            lastProviderStatus,
            nextInquiryAt: this.getNextInquiryAt(payout.inquiryAttemptCount ?? 0),
          },
        },
      );
      return {
        success: true,
        received: true,
        outcome: 'PROCESSING_UNKNOWN',
        message: `Callback status '${lastProviderStatus}' is unresolved; payout remains PROCESSING`,
      };
    }

    // (12) Verified terminal COMPLETED / FAILED
    const targetStatus = isSuccessStatus
      ? PayoutRequestStatusEnum.COMPLETED
      : PayoutRequestStatusEnum.FAILED;

    const transitioned = await this.finalizeProcessingPayout({
      payout,
      targetStatus,
      providerTransactionId: providerTxId,
      failureReason: payload?.rejection_reason || payload?.error_message || 'Provider callback reported failure',
      lastProviderStatus,
    });

    if (!transitioned) {
      const latest = await this.payoutRequestRepo.getOne({ _id: payout._id });
      if (latest?.status === targetStatus) {
        return {
          success: true,
          received: true,
          message: 'Callback already processed for this payout request',
          duplicate: true,
        };
      }
      await this.recordConflictMetadata(
        payout._id,
        `TERMINAL_CONFLICT: stored=${latest?.status || 'UNKNOWN'} incoming=${targetStatus}`,
      );
      throw new ConflictException('Conflicting terminal callback for finalized payout');
    }

    return {
      success: true,
      received: true,
      message: `Callback processed successfully: Status updated to ${isSuccessStatus ? 'COMPLETED' : 'FAILED'}`,
    };
  }

  /**
   * Reconcile stale PROCESSING payouts older than `olderThanMinutes` via provider Inquiry.
   * Never auto-refunds on unknown/pending/timeout results.
   */
  async reconcileStaleProcessingPayouts(
    olderThanMinutes = 10,
    batchSize = 50,
    shouldAbort?: () => boolean,
    fencingContext?: { generation: number; ownerToken: string },
  ): Promise<{
    checked: number;
    completed: number;
    failed: number;
    stillProcessing: number;
    errors: number;
  }> {
    if (!this.payoutProvider?.inquire) {
      return { checked: 0, completed: 0, failed: 0, stillProcessing: 0, errors: 0 };
    }
    const now = new Date();
    const cutoff = new Date(now.getTime() - olderThanMinutes * 60 * 1000);
    const stale = await this.payoutRequestRepo.model
      .find({
        $and: [
          { status: PayoutRequestStatusEnum.PROCESSING },
          {
            $or: [
              { inquiryAttemptCount: { $lt: SellerPayoutService.MAX_INQUIRY_ATTEMPTS } },
              { inquiryAttemptCount: null },
            ],
          },
          {
            $or: [
              { nextInquiryAt: { $lte: now } },
              {
                $and: [
                  { nextInquiryAt: null },
                  {
                    $or: [
                      { approvedAt: { $lte: cutoff } },
                      { disbursementAttemptedAt: { $lte: cutoff } },
                      { updatedAt: { $lte: cutoff } },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      })
      .sort({ nextInquiryAt: 1, updatedAt: 1 })
      .limit(batchSize)
      .exec();

    let completed = 0;
    let failed = 0;
    let stillProcessing = 0;
    let errors = 0;

    for (const payout of stale) {
      if (shouldAbort?.()) {
        this.logger.warn('[PayoutInquiry] Lease lost or aborted; stopping reconciliation batch.');
        break;
      }

      if (fencingContext) {
        await this.assertDurableLeaseOwnership(fencingContext);
      }

      const ref = payout.clientReferenceId || payout.gatewayReference;
      if (!ref) {
        this.logger.warn(`[PayoutInquiry] Skipping payout ${payout._id}: missing persisted clientReferenceId`);
        stillProcessing++;
        continue;
      }

      // Atomically claim a monotonically increasing durable fencing generation on this payout
      const claimed = await this.payoutRequestRepo.model.findOneAndUpdate(
        { _id: payout._id, status: PayoutRequestStatusEnum.PROCESSING },
        { $inc: { reconciliationGeneration: 1 } },
        { new: true },
      );
      if (!claimed) {
        continue;
      }
      const generation = claimed.reconciliationGeneration ?? 1;
      const nextAttemptCount = (claimed.inquiryAttemptCount ?? 0) + 1;
      const reachedMaxAttempts = nextAttemptCount >= SellerPayoutService.MAX_INQUIRY_ATTEMPTS;

      let inquiry: PayoutDisbursementResult | undefined;
      let inquiryError: any;
      try {
        inquiry = await this.payoutProvider.inquire(
          payout.providerTransactionId || '',
          ref,
        );
      } catch (err: any) {
        inquiryError = err;
        this.logger.warn(
          `[PayoutInquiry] Inquiry failed for ${payout._id}: ${sanitizeProviderErrorString(err?.message || '')}`,
        );
      }

      if (shouldAbort?.()) {
        this.logger.warn('[PayoutInquiry] Lease lost after inquiry; skipping DB mutation.');
        break;
      }
      if (fencingContext) {
        await this.assertDurableLeaseOwnership(fencingContext);
      }

      if (inquiryError) {
        try {
          const isTimeout = /timeout|ETIMEDOUT|aborted/i.test(inquiryError?.message || '');
          await runSafeTransaction(this.connection, async (session) => {
            if (fencingContext) {
              await this.assertDurableLeaseOwnership(fencingContext, session);
            }
            await conditionalTransition(
              this.getPayoutUpdateTarget(),
              {
                _id: payout._id,
                status: PayoutRequestStatusEnum.PROCESSING,
                reconciliationGeneration: generation,
              },
              {
                $set: {
                  lastInquiryAt: new Date(),
                  nextInquiryAt: this.getNextInquiryAt(nextAttemptCount),
                  inquiryAttemptCount: nextAttemptCount,
                  outcomeUnknown: true,
                  unknownReason: isTimeout
                    ? PayoutUnknownReasonEnum.PROVIDER_TIMEOUT
                    : PayoutUnknownReasonEnum.PROVIDER_NETWORK_ERROR,
                  requiresManualReview: reachedMaxAttempts || Boolean(claimed.requiresManualReview),
                },
              },
              session,
            );
          }, this.logger);
          stillProcessing++;
        } catch (err: any) {
          if (this.isLeaseOwnershipLostError(err)) throw err;
          errors++;
        }
        continue;
      }

      const hasTerminalAuth =
        this.payoutProvider.supportsAuthoritativeTerminalStatus?.() === true &&
        this.payoutProvider.isAmountUnitConfirmed?.() === true;
      const hasNonExecAuth =
        inquiry?.nonExecutionConfirmedByProvider === true &&
        this.payoutProvider.supportsAuthoritativeNonExecutionCheck?.() === true &&
        this.isConsistencyWindowElapsed(claimed);
      const hasKnownPendingAuth = this.payoutProvider.supportsKnownPendingStatus?.() === true;

      const isAuthorizedCompleted =
        inquiry?.status === 'COMPLETED' &&
        inquiry?.outcomeUnknown !== true &&
        hasTerminalAuth;
      const isAuthorizedFailed =
        inquiry?.status === 'FAILED' &&
        inquiry?.outcomeUnknown !== true &&
        (hasNonExecAuth || (inquiry?.nonExecutionConfirmedByProvider !== true && hasTerminalAuth));

      const lastProviderStatus = this.sanitizeLastProviderStatus(
        inquiry?.rawResponse?.status || inquiry?.rawResponse?.txn_status || inquiry?.status,
      );

      if (isAuthorizedCompleted) {
        try {
          const txTransitioned = await this.finalizeProcessingPayout({
            payout,
            targetStatus: PayoutRequestStatusEnum.COMPLETED,
            providerTransactionId: inquiry?.providerTransactionId || payout.providerTransactionId,
            lastProviderStatus,
            extraRef: ref,
            reconciliationGeneration: generation,
            fencingContext,
            shouldAbort,
          });
          if (txTransitioned) {
            completed++;
          }
        } catch (err: any) {
          if (this.isLeaseOwnershipLostError(err)) throw err;
          errors++;
        }
      } else if (isAuthorizedFailed) {
        try {
          const txTransitioned = await this.finalizeProcessingPayout({
            payout,
            targetStatus: PayoutRequestStatusEnum.FAILED,
            providerTransactionId: inquiry?.providerTransactionId || payout.providerTransactionId,
            failureReason: inquiry?.errorMessage || 'Provider inquiry reported failure',
            lastProviderStatus,
            extraRef: ref,
            reconciliationGeneration: generation,
            fencingContext,
            shouldAbort,
          });
          if (txTransitioned) {
            failed++;
          }
        } catch (err: any) {
          if (this.isLeaseOwnershipLostError(err)) throw err;
          errors++;
        }
      } else {
        const isUnknown =
          inquiry?.outcomeUnknown === true ||
          inquiry?.status === 'COMPLETED' ||
          inquiry?.status === 'FAILED' ||
          !hasKnownPendingAuth;
        const unknownReason = isUnknown
          ? inquiry?.nonExecutionConfirmedByProvider === true
            ? PayoutUnknownReasonEnum.TEMP_NOT_FOUND
            : inquiry?.unknownReason || PayoutUnknownReasonEnum.UNDOCUMENTED_PROVIDER_CONTRACT
          : null;

        try {
          const $set: Record<string, any> = {
            lastInquiryAt: new Date(),
            nextInquiryAt: this.getNextInquiryAt(nextAttemptCount),
            inquiryAttemptCount: nextAttemptCount,
            outcomeUnknown: isUnknown,
            unknownReason,
            lastProviderStatus,
            requiresManualReview: reachedMaxAttempts || Boolean(claimed.requiresManualReview),
          };
          if (
            typeof inquiry?.providerTransactionId === 'string' &&
            inquiry.providerTransactionId.trim().length > 0
          ) {
            $set.providerTransactionId = inquiry.providerTransactionId.trim();
          }

          await runSafeTransaction(this.connection, async (session) => {
            if (fencingContext) {
              await this.assertDurableLeaseOwnership(fencingContext, session);
            }
            await conditionalTransition(
              this.getPayoutUpdateTarget(),
              {
                _id: payout._id,
                status: PayoutRequestStatusEnum.PROCESSING,
                reconciliationGeneration: generation,
              },
              { $set },
              session,
            );
          }, this.logger);
          stillProcessing++;
        } catch (err: any) {
          if (this.isLeaseOwnershipLostError(err)) throw err;
          errors++;
        }
      }
    }

    return { checked: stale.length, completed, failed, stillProcessing, errors };
  }

  private async assertDurableLeaseOwnership(
    fencingContext: { generation: number; ownerToken: string },
    session?: any,
  ): Promise<void> {
    if (!this.connection) return;
    const now = new Date();
    const res = await this.connection
      .collection('reconciliation_leases')
      .updateOne(
        {
          _id: 'payout-reconciliation' as any,
          generation: fencingContext.generation,
          ownerToken: fencingContext.ownerToken,
          leaseExpiresAt: { $gt: now },
        },
        { $set: { lastValidatedAt: now } },
        session ? { session } : undefined,
      );
    if ((res?.matchedCount ?? 0) !== 1) {
      throw new ConflictException('Reconciliation lease ownership lost');
    }
  }

  private computePayoutFingerprint(
    sellingEntityId: string,
    amount: number,
    currency: string,
    payoutMethodId: string,
    payoutMethod: any,
  ): string {
    const rawDetails = payoutMethod?.details || {};
    const sortedDetails = Object.keys(rawDetails)
      .sort()
      .reduce((acc: Record<string, any>, k) => {
        acc[k] = rawDetails[k];
        return acc;
      }, {});
    const canonical = JSON.stringify({
      version: 1,
      sellingEntityId,
      amountCents: Math.round(Number(amount) * 100),
      currency: currency.toUpperCase(),
      payoutMethodId,
      methodType: payoutMethod?.type || '',
      details: sortedDetails,
    });
    return crypto.createHash('sha256').update(canonical).digest('hex');
  }

  private assertPayoutFingerprintMatch(
    existing: any,
    incomingFingerprint: string,
    incomingAmount: number,
    incomingMethodId: string,
  ): void {
    if (existing.idempotencyFingerprint) {
      if (existing.idempotencyFingerprint !== incomingFingerprint) {
        throw new ConflictException(
          'Idempotency key has already been used with different payout parameters',
        );
      }
      return;
    }
    const existingCents = Math.round(Number(existing.amount) * 100);
    const incomingCents = Math.round(Number(incomingAmount) * 100);
    if (
      existingCents !== incomingCents ||
      existing.payoutMethodId?.toString() !== incomingMethodId
    ) {
      throw new ConflictException(
        'Idempotency key has already been used with different payout parameters',
      );
    }
  }
}
