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
} from './interfaces/payout-provider.interface';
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
  async processPayout(
    payoutRequestId: string | Types.ObjectId,
    action: 'APPROVE' | 'REJECT',
    notes?: string,
    actorId?: string,
  ): Promise<{
    success: boolean;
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
        // Atomic PENDING -> PROCESSING transition with clientReferenceId persisted BEFORE calling provider
        await assertConditionalTransition(
          typeof this.payoutRequestRepo.model?.updateOne === 'function'
        ? this.payoutRequestRepo.model
        : (this.payoutRequestRepo as any),
          { _id: pId, status: PayoutRequestStatusEnum.PENDING },
          {
            $set: {
              status: PayoutRequestStatusEnum.PROCESSING,
              clientReferenceId: clientRef,
              approvedById: actorObjectId,
              approvedAt: new Date(),
              adminNotes: notes,
            },
          },
          'طلب السحب قيد المعالجة أو تمت معالجته بالفعل',
        );

        let disburseResult: any;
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
          this.logger.warn(
            `[PayoutDisburse] Provider disburse threw/timed out for ${pId}; keeping PROCESSING for Inquiry: ${err?.message}`,
          );
          return {
            success: true,
            message: 'تم بدء معالجة السحب وبانتظار التحقق من حالة التحويل عبر الاستعلام (Inquiry)',
            payoutRequest: (await this.payoutRequestRepo.getOne({ _id: pId }))!,
          };
        }

        if (disburseResult.status === 'COMPLETED') {
          // Synchronous final success: Settle ledger entry and complete payout
          await runSafeTransaction(this.connection, async (session) => {
            await assertConditionalTransition(
              typeof this.payoutRequestRepo.model?.updateOne === 'function'
        ? this.payoutRequestRepo.model
        : (this.payoutRequestRepo as any),
              { _id: pId, status: PayoutRequestStatusEnum.PROCESSING },
              {
                $set: {
                  status: PayoutRequestStatusEnum.COMPLETED,
                  providerTransactionId: disburseResult.providerTransactionId,
                  processedAt: new Date(),
                  processedById: actorObjectId,
                },
              },
              'طلب السحب لم يعد في حالة المعالجة',
              session,
            );

            const ledgerTransition = await this.ledgerRepo.transitionEscrowEntryStatus(
              this.getPayoutReservationReferences(payout, clientRef),
              LedgerMovementTypeEnum.PAYOUT_DEBIT,
              LedgerEntryStatusEnum.HELD_ESCROW,
              LedgerEntryStatusEnum.SETTLED,
              {},
              session,
              payout.sellingEntityId,
            );
            if (!ledgerTransition.transitioned) {
              throw new ConflictException('لم يتم العثور على قيد الحجز المعلق لتسويته');
            }
          }, this.logger);

          return {
            success: true,
            message: 'تمت الموافقة على طلب السحب وتنفيذ التحويل بنجاح',
            payoutRequest: (await this.payoutRequestRepo.getOne({ _id: pId }))!,
          };
        } else if (disburseResult.status === 'FAILED') {
          // Provider rejected/failed: Mark FAILED and release reservation
          await runSafeTransaction(this.connection, async (session) => {
            const options = session ? { session } : undefined;

            await assertConditionalTransition(
              typeof this.payoutRequestRepo.model?.updateOne === 'function'
        ? this.payoutRequestRepo.model
        : (this.payoutRequestRepo as any),
              { _id: pId, status: PayoutRequestStatusEnum.PROCESSING },
              {
                $set: {
                  status: PayoutRequestStatusEnum.FAILED,
                  failureReason: disburseResult.errorMessage || 'Provider disbursement failed',
                  processedAt: new Date(),
                  processedById: actorObjectId,
                },
              },
              'طلب السحب لم يعد في حالة المعالجة',
              session,
            );

            const ledgerTransition = await this.ledgerRepo.transitionEscrowEntryStatus(
              this.getPayoutReservationReferences(payout, clientRef),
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
          }, this.logger);

          return {
            success: false,
            message: `فشل التحويل عبر المزود: ${disburseResult.errorMessage}`,
            payoutRequest: (await this.payoutRequestRepo.getOne({ _id: pId }))!,
          };
        } else {
          // Asynchronous PROCESSING or unresolved provider result: keep PROCESSING for Inquiry/Callback
          await conditionalTransition(
            typeof this.payoutRequestRepo.model?.updateOne === 'function'
        ? this.payoutRequestRepo.model
        : (this.payoutRequestRepo as any),
            { _id: pId, status: PayoutRequestStatusEnum.PROCESSING },
            {
              $set: {
                providerTransactionId: disburseResult.providerTransactionId,
                adminNotes: notes || 'جاري تنفيذ التحويل عبر المزود (بانتظار التأكيد النهائي)',
              },
            },
          );

          return {
            success: true,
            message: 'تمت الموافقة وإرسال أمر التحويل بنجاح (بانتظار إشعار البنك النهائي)',
            payoutRequest: (await this.payoutRequestRepo.getOne({ _id: pId }))!,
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
  ): Promise<{ success: boolean; message: string; duplicate?: boolean }> {
    if (!this.payoutProvider?.verifyCallbackSignature || !signature) {
      throw new ForbiddenException('Missing payout callback signature or verifier');
    }
    const isValid = this.payoutProvider.verifyCallbackSignature(payload, signature, rawBody);
    if (!isValid) {
      throw new ForbiddenException('Invalid payout callback signature');
    }

    const clientRef =
      payload.client_reference_id ||
      payload.clientReferenceId ||
      payload.client_reference;
    const providerTxId =
      payload.id?.toString() ||
      payload.transaction_id?.toString() ||
      payload.providerTransactionId;

    const payout = await this.payoutRequestRepo.model.findOne({
      $or: [
        ...(clientRef ? [{ clientReferenceId: clientRef }] : []),
        ...(providerTxId ? [{ providerTransactionId: providerTxId }] : []),
      ],
    });

    if (!payout) {
      this.logger.warn(`[PayoutCallback] No matching payout request found for ref: ${clientRef}`);
      return { success: false, message: 'Matching payout request not found' };
    }

    // Full field matching (PAY-OUT-10)
    if (payout.providerTransactionId && providerTxId && payout.providerTransactionId !== providerTxId) {
      throw new ForbiddenException('Provider transaction ID mismatch');
    }
    if (clientRef && payout.clientReferenceId && payout.clientReferenceId !== clientRef) {
      throw new ForbiddenException('Client reference ID mismatch');
    }
    const rawAmount = payload.amount_cents !== undefined
      ? Number(payload.amount_cents) / PAYMOB_PAYOUT_AMOUNT_SUBUNIT_MULTIPLIER
      : payload.amount !== undefined
        ? Number(payload.amount)
        : undefined;
    if (
      rawAmount !== undefined &&
      Math.round(rawAmount * PAYMOB_PAYOUT_AMOUNT_SUBUNIT_MULTIPLIER) !==
        Math.round(payout.amount * PAYMOB_PAYOUT_AMOUNT_SUBUNIT_MULTIPLIER)
    ) {
      throw new BadRequestException('Payout callback amount mismatch');
    }
    if (payload.currency && String(payload.currency).toUpperCase() !== 'EGP') {
      throw new BadRequestException('Payout callback currency mismatch');
    }

    // Idempotency: Ignore duplicate callbacks for already finalized payouts
    if (
      payout.status === PayoutRequestStatusEnum.COMPLETED ||
      payout.status === PayoutRequestStatusEnum.REJECTED ||
      payout.status === PayoutRequestStatusEnum.FAILED
    ) {
      return {
        success: true,
        message: 'Callback already processed for this payout request',
        duplicate: true,
      };
    }

    const rawStatus = (payload.status || payload.txn_response_code || '').toString().toUpperCase();
    const isSuccess =
      rawStatus === 'SUCCESS' ||
      rawStatus === 'SUCCESSFUL' ||
      rawStatus === 'PAID' ||
      rawStatus === 'APPROVED' ||
      payload.success === true;

    const isFinalFailed =
      !isSuccess &&
      (rawStatus === 'FAILED' ||
        rawStatus === 'REJECTED' ||
        rawStatus === 'CANCELLED' ||
        rawStatus === 'ERROR' ||
        rawStatus === 'DECLINED');

    if (!isSuccess && !isFinalFailed) {
      // Pending or unknown status: keep as PROCESSING, never auto-refund
      this.logger.warn(
        `[PayoutCallback] Unresolved/unknown status '${rawStatus}' for payout ${payout._id}; keeping PROCESSING`,
      );
      return {
        success: true,
        message: `Callback status '${rawStatus || 'UNKNOWN'}' is unresolved; payout remains PROCESSING`,
      };
    }

    const ref = payout.clientReferenceId || payout.gatewayReference;

    await runSafeTransaction(this.connection, async (session) => {
      const options = session ? { session } : undefined;

      if (isSuccess) {
        await assertConditionalTransition(
          typeof this.payoutRequestRepo.model?.updateOne === 'function'
        ? this.payoutRequestRepo.model
        : (this.payoutRequestRepo as any),
          { _id: payout._id, status: PayoutRequestStatusEnum.PROCESSING },
          {
            $set: {
              status: PayoutRequestStatusEnum.COMPLETED,
              providerTransactionId: providerTxId,
              processedAt: new Date(),
            },
          },
          'Payout is no longer in PROCESSING state',
          session,
        );

        const ledgerTransition = await this.ledgerRepo.transitionEscrowEntryStatus(
          this.getPayoutReservationReferences(payout),
          LedgerMovementTypeEnum.PAYOUT_DEBIT,
          LedgerEntryStatusEnum.HELD_ESCROW,
          LedgerEntryStatusEnum.SETTLED,
          {},
          session,
          payout.sellingEntityId,
        );
        if (!ledgerTransition.transitioned) {
          throw new ConflictException('HELD_ESCROW ledger entry not found for settlement');
        }
      } else {
        await assertConditionalTransition(
          typeof this.payoutRequestRepo.model?.updateOne === 'function'
        ? this.payoutRequestRepo.model
        : (this.payoutRequestRepo as any),
          { _id: payout._id, status: PayoutRequestStatusEnum.PROCESSING },
          {
            $set: {
              status: PayoutRequestStatusEnum.FAILED,
              failureReason: payload.rejection_reason || payload.error_message || 'Provider callback reported failure',
              processedAt: new Date(),
            },
          },
          'Payout is no longer in PROCESSING state',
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
          throw new ConflictException('HELD_ESCROW ledger entry not found for cancellation');
        }
      }
    }, this.logger);

    return {
      success: true,
      message: `Callback processed successfully: Status updated to ${isSuccess ? 'COMPLETED' : 'FAILED'}`,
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
  }> {
    if (!this.payoutProvider?.inquire) {
      return { checked: 0, completed: 0, failed: 0, stillProcessing: 0 };
    }
    const cutoff = new Date(Date.now() - olderThanMinutes * 60 * 1000);
    const stale = await this.payoutRequestRepo.model
      .find({
        status: PayoutRequestStatusEnum.PROCESSING,
        $or: [{ approvedAt: { $lte: cutoff } }, { updatedAt: { $lte: cutoff } }],
      })
      .limit(batchSize)
      .exec();

    let completed = 0;
    let failed = 0;
    let stillProcessing = 0;

    for (const payout of stale) {
      if (shouldAbort?.()) {
        this.logger.warn('[PayoutInquiry] Lease lost or aborted; stopping reconciliation batch.');
        break;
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

      let inquiry: any;
      try {
        inquiry = await this.payoutProvider.inquire(
          payout.providerTransactionId || '',
          ref,
        );
      } catch (err: any) {
        this.logger.warn(`[PayoutInquiry] Inquiry failed for ${payout._id}: ${err?.message}`);
        stillProcessing++;
        continue;
      }

      if (shouldAbort?.()) {
        this.logger.warn('[PayoutInquiry] Lease lost after inquiry; skipping DB mutation.');
        break;
      }

      if (inquiry?.status === 'COMPLETED') {
        let txTransitioned = false;
        await runSafeTransaction(this.connection, async (session) => {
          if (shouldAbort?.()) return;
          if (fencingContext) {
            await this.assertDurableLeaseOwnership(fencingContext, session);
          }
          const res = await conditionalTransition(
            this.payoutRequestRepo.model,
            {
              _id: payout._id,
              status: PayoutRequestStatusEnum.PROCESSING,
              reconciliationGeneration: generation,
            },
            {
              $set: {
                status: PayoutRequestStatusEnum.COMPLETED,
                providerTransactionId: inquiry.providerTransactionId || payout.providerTransactionId,
                processedAt: new Date(),
              },
            },
            session,
          );
          if (!res.transitioned) return;
          const ledgerTransition = await this.ledgerRepo.transitionEscrowEntryStatus(
            this.getPayoutReservationReferences(payout, ref),
            LedgerMovementTypeEnum.PAYOUT_DEBIT,
            LedgerEntryStatusEnum.HELD_ESCROW,
            LedgerEntryStatusEnum.SETTLED,
            {},
            session,
            payout.sellingEntityId,
          );
          if (!ledgerTransition.transitioned) {
            throw new ConflictException('HELD_ESCROW ledger entry not found for settlement');
          }
          txTransitioned = true;
        }, this.logger);
        if (txTransitioned) {
          completed++;
        }
      } else if (inquiry?.status === 'FAILED') {
        let txTransitioned = false;
        await runSafeTransaction(this.connection, async (session) => {
          if (shouldAbort?.()) return;
          if (fencingContext) {
            await this.assertDurableLeaseOwnership(fencingContext, session);
          }
          const res = await conditionalTransition(
            this.payoutRequestRepo.model,
            {
              _id: payout._id,
              status: PayoutRequestStatusEnum.PROCESSING,
              reconciliationGeneration: generation,
            },
            {
              $set: {
                status: PayoutRequestStatusEnum.FAILED,
                failureReason: inquiry.errorMessage || 'Provider inquiry reported failure',
                processedAt: new Date(),
              },
            },
            session,
          );
          if (!res.transitioned) return;
          const ledgerTransition = await this.ledgerRepo.transitionEscrowEntryStatus(
            this.getPayoutReservationReferences(payout, ref),
            LedgerMovementTypeEnum.PAYOUT_DEBIT,
            LedgerEntryStatusEnum.HELD_ESCROW,
            LedgerEntryStatusEnum.CANCELLED,
            {},
            session,
            payout.sellingEntityId,
          );
          if (!ledgerTransition.transitioned) {
            throw new ConflictException('HELD_ESCROW ledger entry not found for cancellation');
          }
          txTransitioned = true;
        }, this.logger);
        if (txTransitioned) {
          failed++;
        }
      } else {
        stillProcessing++;
      }
    }

    return { checked: stale.length, completed, failed, stillProcessing };
  }

  private async assertDurableLeaseOwnership(
    fencingContext: { generation: number; ownerToken: string },
    session?: any,
  ): Promise<void> {
    if (!this.connection) return;
    const res = await this.connection
      .collection('reconciliation_leases')
      .updateOne(
        {
          _id: 'payout-reconciliation' as any,
          generation: fencingContext.generation,
          ownerToken: fencingContext.ownerToken,
        },
        { $set: { lastValidatedAt: new Date() } },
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
