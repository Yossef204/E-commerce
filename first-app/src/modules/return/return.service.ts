import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Connection, Types } from 'mongoose';
import { InjectConnection } from '@nestjs/mongoose';
import { ReturnRequestRepo } from '../../models/return/return-request.repository';
import { MainOrderRepo } from '../../models/order/main-order.repository';
import { EntityOrderRepo } from '../../models/order/entity-order.repository';
import { SellingEntityRepo } from '../../models/selling-entity/selling-entity.repository';
import { InventoryRepo } from '../../models/inventory/inventory.repository';
import { LedgerRepo } from '../../models/ledger/ledger.repository';
import { PaymentRepo } from '../../models/payment/payment.repository';
import { ProductRepo } from '../../models/product/product.repository';
import { AuditLogRepo } from '../../models/audit-log/audit-log.repository';
import { PaymentService } from '../payment/payment.service';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  ReturnStatusEnum,
  InspectionResultEnum,
  RefundMethodEnum,
} from '../../common/enums/return-status.enum';
import {
  RefundExecutionStateEnum,
  ReturnItemRestockStatusEnum,
} from '../../models/return/return-request.schema';
import { ProviderRefundStatusEnum } from '../../models/payment/payment.schema';
import { PaymentMethodEnum } from '../../common/enums/payment-method.enum';
import { AuditActionEnum } from '../../common/enums/audit-action.enum';
import { Permission } from '../../common/enums/permission.enum';
import { EntityOrderStatusEnum } from '../../common/enums/entity-order-status.enum';
import { RolesEnum } from '../../common/enums/roles';
import {
  LedgerMovementTypeEnum,
  LedgerEntryStatusEnum,
} from '../../models/ledger/ledger-entry.schema';
import { LedgerAccountEnum } from '../../common/enums/ledger-account.enum';
import { LedgerEntryTypeEnum } from '../../common/enums/ledger-entry-type.enum';
import { CreateReturnRequestDto } from './dto/create-return-request.dto';
import { InspectReturnRequestDto } from './dto/inspect-return-request.dto';
import { ConfirmCashRefundDto } from './dto/confirm-cash-refund.dto';
import { ReconcileRestockDto } from './dto/reconcile-restock.dto';
import { runSafeTransaction } from '../../common/utils/transaction.util';

@Injectable()
export class ReturnService {
  private readonly logger = new Logger(ReturnService.name);

  constructor(
    @InjectConnection() private readonly connection: Connection,
    private readonly returnRepo: ReturnRequestRepo,
    private readonly mainOrderRepo: MainOrderRepo,
    private readonly entityOrderRepo: EntityOrderRepo,
    private readonly sellingEntityRepo: SellingEntityRepo,
    private readonly inventoryRepo: InventoryRepo,
    private readonly ledgerRepo: LedgerRepo,
    private readonly paymentRepo: PaymentRepo,
    @Optional() private readonly paymentService?: PaymentService,
    @Optional() private readonly eventEmitter?: EventEmitter2,
    @Optional() private readonly productRepo?: ProductRepo,
    @Optional() private readonly auditLogRepo?: AuditLogRepo,
  ) {}

  /**
   * Customer submits a return request for items in a delivered order
   */
  async requestReturn(customerIdStr: string, dto: CreateReturnRequestDto) {
    if (!Types.ObjectId.isValid(customerIdStr)) {
      throw new BadRequestException('معرف المستخدم غير صالح');
    }
    const customerId = new Types.ObjectId(customerIdStr);

    if (!Types.ObjectId.isValid(dto.orderId) || !Types.ObjectId.isValid(dto.entityOrderId)) {
      throw new BadRequestException('معرفات الطلب غير صالحة');
    }
    const orderId = new Types.ObjectId(dto.orderId);
    const entityOrderId = new Types.ObjectId(dto.entityOrderId);

    const mainOrder = await this.mainOrderRepo.getOne({ _id: orderId });
    if (!mainOrder) {
      throw new NotFoundException('الطلب الرئيسي غير موجود');
    }

    if (mainOrder.customerId.toString() !== customerId.toString()) {
      throw new ForbiddenException('لا يمكنك تقديم طلب إرجاع لطلب لا يخصك');
    }

    const entityOrder = await this.entityOrderRepo.getOne({ _id: entityOrderId });
    if (!entityOrder) {
      throw new NotFoundException('الطلب الفرعي للمتجر غير موجود');
    }

    if (entityOrder.mainOrderId.toString() !== orderId.toString()) {
      throw new BadRequestException('الطلب الفرعي لا ينتمي للطلب الرئيسي المحدد');
    }

    if (entityOrder.status !== EntityOrderStatusEnum.DELIVERED) {
      throw new BadRequestException(
        'لا يمكن تقديم طلب إرجاع إلا بعد استلام وتوصيل الطلب بنجاح (DELIVERED)',
      );
    }

    // Check return window (14 days from delivery)
    const deliveredHistory = entityOrder.statusHistory?.find(
      (h) => h.status === EntityOrderStatusEnum.DELIVERED,
    );
    const deliveredAt = deliveredHistory?.updatedAt || (entityOrder as any).updatedAt || new Date();
    const diffDays = (Date.now() - new Date(deliveredAt).getTime()) / (1000 * 60 * 60 * 24);
    if (diffDays > 14) {
      throw new BadRequestException(
        'انتهت فترة السماح بطلب الإرجاع (14 يوماً من تاريخ استلام الطلب)',
      );
    }

    // Check if there is an active return request for this entityOrder
    const existingActiveReturn = await this.returnRepo.getOne({
      entityOrderId,
      status: { $in: [ReturnStatusEnum.REQUESTED, ReturnStatusEnum.APPROVED, ReturnStatusEnum.ITEM_RECEIVED] },
    });
    if (existingActiveReturn) {
      throw new BadRequestException('يوجد طلب إرجاع قيد المعالجة بالفعل لهذا الطلب');
    }

    // Calculate total refund amount
    let totalRefundAmount = 0;
    const validatedItems = dto.items.map((it) => {
      totalRefundAmount += it.price * it.quantity;
      return {
        productId: new Types.ObjectId(it.productId),
        sku: it.sku,
        quantity: it.quantity,
        price: it.price,
        reason: it.reason,
      };
    });

    const returnRequest = await this.returnRepo.create({
      orderId,
      entityOrderId,
      customerId,
      sellingEntityId: entityOrder.sellingEntityId,
      items: validatedItems,
      status: ReturnStatusEnum.REQUESTED,
      refundAmount: Math.round(totalRefundAmount * 100) / 100,
      refundMethod: dto.refundMethod || RefundMethodEnum.ORIGINAL_PAYMENT,
      proofImages: dto.proofImages || [],
      customerReason: dto.customerReason || 'طلب إرجاع من العميل',
    });

    return {
      success: true,
      message: 'تم إرسال طلب الإرجاع بنجاح، وسيتم مراجعته من قبل إدارة المتجر',
      returnRequest,
    };
  }

  /**
   * Alias for createReturnRequest
   */
  async createReturnRequest(customerIdStr: string, dto: CreateReturnRequestDto) {
    return this.requestReturn(customerIdStr, dto);
  }

  /**
   * Get return requests for a specific vendor/selling entity
   */
  async getVendorReturns(
    sellingEntityId: Types.ObjectId,
    page: number = 1,
    limit: number = 20,
    status?: string,
  ) {
    const filter: Record<string, any> = { sellingEntityId };
    if (status && status !== 'ALL') {
      filter.status = status;
    }

    const safePage = Math.max(1, page);
    const safeLimit = Math.min(100, Math.max(1, limit));
    const skip = (safePage - 1) * safeLimit;

    const [returns, total] = await Promise.all([
      this.returnRepo.model
        .find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(safeLimit)
        .populate('orderId', 'orderNumber totalAmount status createdAt')
        .populate('customerId', 'name email phone')
        .lean()
        .exec(),
      this.returnRepo.model.countDocuments(filter),
    ]);

    return {
      returns,
      total,
      page: safePage,
      limit: safeLimit,
      totalPages: Math.ceil(total / safeLimit) || 1,
    };
  }

  /**
   * Customer retrieves their own return requests
   */
  async getCustomerReturns(customerId: Types.ObjectId) {
    return this.returnRepo.model
      .find({ customerId })
      .sort({ createdAt: -1 })
      .populate('orderId', 'orderNumber totalAmount status createdAt')
      .populate('sellingEntityId', 'tradeName legalName')
      .lean()
      .exec();
  }

  /**
   * Get return request by ID with strict ownership verification
   * Customer must own the return (customerId === authenticatedUserId)
   * Vendor must own the sellingEntity (returnRecord.sellingEntityId === req.user.sellingEntityId)
   * SuperAdmin has platform oversight
   * Returns 404 (or 403) on cross-tenant access attempts
   */
  async getReturnById(returnIdStr: string, authenticatedUserId: string, currentUser?: any) {
    if (!Types.ObjectId.isValid(returnIdStr)) {
      throw new BadRequestException('معرف طلب الإرجاع غير صالح');
    }

    const returnRecord = await this.returnRepo.getOne({
      _id: new Types.ObjectId(returnIdStr),
    });
    if (!returnRecord) {
      throw new NotFoundException('طلب الإرجاع غير موجود');
    }

    const role = (currentUser?.role || '').toLowerCase().trim();
    const isSuperAdmin =
      role === 'admin' ||
      role === 'super_admin' ||
      role === 'superadmin' ||
      role === RolesEnum.SUPER_ADMIN.toLowerCase();

    if (isSuperAdmin) {
      return returnRecord;
    }

    const authUserIdStr = (
      currentUser?.id ||
      currentUser?.sub ||
      currentUser?._id ||
      authenticatedUserId
    )?.toString();

    // Verify Customer ownership
    const isOwnerCustomer =
      authUserIdStr &&
      returnRecord.customerId &&
      returnRecord.customerId.toString() === authUserIdStr;

    // Verify Seller / Entity ownership
    const sellerEntityId = (
      currentUser?.sellingEntityId ||
      currentUser?.entityId
    )?.toString();

    const isOwnerSeller =
      sellerEntityId &&
      returnRecord.sellingEntityId &&
      returnRecord.sellingEntityId.toString() === sellerEntityId;

    if (!isOwnerCustomer && !isOwnerSeller) {
      throw new NotFoundException('طلب الإرجاع غير موجود');
    }

    return returnRecord;
  }

  /**
   * Vendor inspects and approves or rejects a return request
   */
  async inspectAndApprove(
    userIdStr: string,
    returnIdStr: string,
    dto: InspectReturnRequestDto,
    currentUser?: any,
  ) {
    if (!Types.ObjectId.isValid(returnIdStr)) {
      throw new BadRequestException('معرف طلب الإرجاع غير صالح');
    }
    const returnId = new Types.ObjectId(returnIdStr);

    const returnDoc = await this.returnRepo.getOne({ _id: returnId });
    if (!returnDoc) {
      throw new NotFoundException('طلب الإرجاع غير موجود');
    }

    // Role and ownership verification
    const userRole = (currentUser?.role || '').toLowerCase();
    const isAdmin =
      userRole === 'admin' ||
      userRole === 'super_admin' ||
      userRole === RolesEnum.SUPER_ADMIN.toLowerCase();

    if (!isAdmin && userIdStr && Types.ObjectId.isValid(userIdStr)) {
      const sellingEntity = await this.sellingEntityRepo.getOne({
        _id: returnDoc.sellingEntityId,
      });
      const isOwner =
        sellingEntity &&
        (sellingEntity.primaryOwnerId?.toString() === userIdStr.toString() ||
          (currentUser?.sellingEntityId &&
            sellingEntity._id.toString() === currentUser.sellingEntityId.toString()));

      if (!isOwner) {
        throw new ForbiddenException('غير مصرح لك بإدارة مرتجعات هذا المتجر');
      }
    }

    const updatePayload: Record<string, any> = {
      status: dto.status,
    };

    if (dto.inspectionResult) {
      updatePayload.inspectionResult = dto.inspectionResult;
    }
    if (dto.vendorNote) {
      updatePayload.vendorNote = dto.vendorNote;
    }
    if (dto.rejectionReason) {
      updatePayload.rejectionReason = dto.rejectionReason;
    }

    const updated = await this.returnRepo.updateOne(
      { _id: returnId },
      { $set: updatePayload },
    );

    return {
      success: true,
      message: `تم تحديث حالة طلب الإرجاع إلى: ${dto.status}`,
      returnRequest: updated,
    };
  }

  /**
   * Alias for inspectReturnItem
   */
  async inspectReturnItem(
    userIdStr: string,
    returnIdStr: string,
    dto: InspectReturnRequestDto,
    currentUser?: any,
  ) {
    return this.inspectAndApprove(userIdStr, returnIdStr, dto, currentUser);
  }

  /**
   * Process refund atomically: Restock if resalable, reverse ledger entries, and finalize
   */
  async processRefund(userIdStr: string, returnIdStr: string, currentUser?: any) {
    if (!Types.ObjectId.isValid(returnIdStr)) {
      throw new BadRequestException('معرف طلب الإرجاع غير صالح');
    }
    const returnId = new Types.ObjectId(returnIdStr);

    const returnDoc = await this.returnRepo.getOne({ _id: returnId });
    if (!returnDoc) {
      throw new NotFoundException('طلب الإرجاع غير موجود');
    }

    if (
      returnDoc.status === ReturnStatusEnum.REFUNDED ||
      returnDoc.refundExecutionState === RefundExecutionStateEnum.REFUNDED
    ) {
      throw new BadRequestException('تم رد قيمة هذا المرتجع مسبقاً');
    }

    if (
      returnDoc.status !== ReturnStatusEnum.ITEM_RECEIVED &&
      returnDoc.status !== ReturnStatusEnum.APPROVED &&
      returnDoc.status !== ReturnStatusEnum.INSPECTED
    ) {
      throw new BadRequestException(
        'يجب فحص واستلام المنتجات (INSPECTED أو ITEM_RECEIVED أو APPROVED) قبل تنفيذ الاسترجاع المالي',
      );
    }

    // Role and ownership verification
    const userRole = (currentUser?.role || '').toLowerCase();
    const isAdmin =
      userRole === 'admin' ||
      userRole === 'super_admin' ||
      userRole === RolesEnum.SUPER_ADMIN.toLowerCase();

    if (!isAdmin && userIdStr && Types.ObjectId.isValid(userIdStr)) {
      const sellingEntity = await this.sellingEntityRepo.getOne({
        _id: returnDoc.sellingEntityId,
      });
      const isOwner =
        sellingEntity &&
        (sellingEntity.primaryOwnerId?.toString() === userIdStr.toString() ||
          (currentUser?.sellingEntityId &&
            sellingEntity._id.toString() === currentUser.sellingEntityId.toString()));

      if (!isOwner) {
        throw new ForbiddenException('غير مصرح لك بتنفيذ استرجاع هذا المتجر');
      }
    }

    const sellingEntity = await this.sellingEntityRepo.getOne({
      _id: returnDoc.sellingEntityId,
    });
    const commPct = sellingEntity?.commissionPercentage ?? 10;
    const commissionReversal =
      Math.round(returnDoc.refundAmount * (commPct / 100) * 100) / 100;
    const netSellerDeduction =
      Math.max(0, returnDoc.refundAmount - commissionReversal);

    // COD Separation: Cash-on-delivery orders require explicit platform admin confirmation
    const payment = await this.paymentRepo.getOne({ mainOrderId: returnDoc.orderId });
    const isCOD =
      payment?.paymentMethod === PaymentMethodEnum.COD ||
      (payment?.paymentMethod as any) === 'COD' ||
      (payment?.paymentMethod as any) === 'CASH_ON_DELIVERY';

    if (isCOD) {
      if (returnDoc.refundExecutionState !== RefundExecutionStateEnum.AWAITING_MANUAL_DISBURSEMENT) {
        await this.returnRepo.model.updateOne(
          { _id: returnDoc._id, status: { $ne: ReturnStatusEnum.REFUNDED } },
          {
            $set: {
              refundExecutionState: RefundExecutionStateEnum.AWAITING_MANUAL_DISBURSEMENT,
            },
          },
        );
      }
      return {
        success: true,
        message: 'طلب الإرجاع في انتظار تأكيد الصرف النقدي اليدوي بواسطة مسؤول النظام',
        status: returnDoc.status,
        refundExecutionState: RefundExecutionStateEnum.AWAITING_MANUAL_DISBURSEMENT,
        refundAmount: returnDoc.refundAmount,
      };
    }

    // Fencing and Lease Claim with Token Separation
    const now = new Date();
    const lockDurationMs = 60000; // 60-second lease
    const lockExpiresAt = new Date(Date.now() + lockDurationMs);
    const lockToken = new Types.ObjectId().toString();
    const currentGen = returnDoc.refundFencingToken || 0;
    const nextGen = currentGen + 1;

    const claimResult = await this.returnRepo.model.updateOne(
      {
        _id: returnDoc._id,
        status: {
          $in: [
            ReturnStatusEnum.ITEM_RECEIVED,
            ReturnStatusEnum.APPROVED,
            ReturnStatusEnum.INSPECTED,
          ],
        },
        $or: [
          { refundLockToken: null },
          { refundLockToken: { $exists: false } },
          { refundLockExpiresAt: { $lt: now } },
        ],
      },
      {
        $set: {
          refundExecutionState: RefundExecutionStateEnum.DISPATCHING,
          refundLockToken: lockToken,
          refundLockExpiresAt: lockExpiresAt,
          refundFencingToken: nextGen,
        },
        $inc: { refundAttempts: 1 },
      },
    );

    if (claimResult.modifiedCount === 0) {
      throw new ConflictException(
        'عملية الاسترجاع المالي قيد التنفيذ حالياً بواسطة عملية أخرى أو تم استردادها بالفعل',
      );
    }

    try {
      await runSafeTransaction(this.connection, async (session) => {
        const options = session ? { session } : undefined;

        // 1. Restock items atomically if condition is RESALABLE or DAMAGED_RESTOCKABLE
        if (
          returnDoc.inspectionResult === InspectionResultEnum.RESALABLE ||
          returnDoc.inspectionResult === InspectionResultEnum.DAMAGED_RESTOCKABLE
        ) {
          for (const item of returnDoc.items) {
            const inv = await this.inventoryRepo.getOne(
              { sku: item.sku },
              undefined,
              options,
            );

            if (!inv) {
              this.logger.warn(
                `[MISSING_INVENTORY_RECORD] SKU: ${item.sku}, ReturnId: ${returnDoc._id}. No inventory record found for return restock.`,
              );
              await this.returnRepo.model.updateOne(
                { _id: returnDoc._id, 'items.sku': item.sku },
                {
                  $set: {
                    'items.$.restockStatus': ReturnItemRestockStatusEnum.RECONCILIATION_REQUIRED,
                  },
                },
                options,
              );
              if (this.eventEmitter) {
                this.eventEmitter.emit('return.restock.missing_inventory', {
                  returnId: returnDoc._id,
                  sku: item.sku,
                  quantity: item.quantity,
                });
              }
              continue;
            }

            if (inv.variantId === null) {
              this.logger.warn(
                `[RETIRED_VARIANT_SKU] SKU: ${item.sku}, ReturnId: ${returnDoc._id}. Returned physical item cannot be restocked into sellable inventory because variant has been removed.`,
              );
              await this.returnRepo.model.updateOne(
                { _id: returnDoc._id, 'items.sku': item.sku },
                {
                  $set: {
                    'items.$.restockStatus': ReturnItemRestockStatusEnum.RETIRED_VARIANT_CUSTODY,
                  },
                },
                options,
              );
              if (this.eventEmitter) {
                this.eventEmitter.emit('return.restock.retired_variant', {
                  returnId: returnDoc._id,
                  sku: item.sku,
                  quantity: item.quantity,
                });
              }
              continue;
            }

            const restocked = await this.inventoryRepo.restockAtomic(
              item.sku,
              item.quantity,
              options,
            );

            if (restocked) {
              await this.returnRepo.model.updateOne(
                { _id: returnDoc._id, 'items.sku': item.sku },
                {
                  $set: {
                    'items.$.restockStatus': ReturnItemRestockStatusEnum.RESTOCKED,
                    'items.$.restockedAt': new Date(),
                  },
                },
                options,
              );
            } else {
              await this.returnRepo.model.updateOne(
                { _id: returnDoc._id, 'items.sku': item.sku },
                {
                  $set: {
                    'items.$.restockStatus': ReturnItemRestockStatusEnum.RECONCILIATION_REQUIRED,
                  },
                },
                options,
              );
              const recheck = await this.inventoryRepo.getOne(
                { sku: item.sku },
                undefined,
                options,
              );
              this.logger.warn(
                `[RESTOCK_MUTATION_FAILURE] SKU: ${item.sku}, Quantity: ${item.quantity}, ReturnId: ${returnDoc._id}. Restock atomic failed (recheck variantId: ${recheck?.variantId}).`,
              );
              if (this.eventEmitter) {
                this.eventEmitter.emit('return.restock.mutation_failure', {
                  returnId: returnDoc._id,
                  sku: item.sku,
                  quantity: item.quantity,
                  recheckVariantId: recheck?.variantId,
                });
              }
            }
          }
        }

        // 2. Ledger Reverse Entries:
        // A. REFUND_DEBIT on Seller's withdrawable balance
        await this.ledgerRepo.create(
          {
            sellingEntityId: returnDoc.sellingEntityId,
            orderId: returnDoc.orderId,
            entityOrderId: returnDoc.entityOrderId,
            entryType: LedgerMovementTypeEnum.REFUND_DEBIT,
            account: LedgerAccountEnum.VENDOR_PAYABLE,
            type: LedgerEntryTypeEnum.DEBIT,
            amount: -Math.abs(netSellerDeduction),
            currency: 'EGP',
            status: LedgerEntryStatusEnum.SETTLED,
            reference: `REFUND-${returnDoc._id}`,
            description: `خصم استرجاع مرتجع معتمد #${returnDoc._id} للطلب #${returnDoc.orderId}`,
          },
          options,
        );

        // B. Platform commission reversal (platform refunds its commission back to seller)
        if (commissionReversal > 0) {
          await this.ledgerRepo.create(
            {
              sellingEntityId: returnDoc.sellingEntityId,
              orderId: returnDoc.orderId,
              entityOrderId: returnDoc.entityOrderId,
              entryType: LedgerMovementTypeEnum.PLATFORM_FEE_DEBIT,
              account: LedgerAccountEnum.PLATFORM_COMMISSION,
              type: LedgerEntryTypeEnum.CREDIT,
              amount: commissionReversal,
              currency: 'EGP',
              status: LedgerEntryStatusEnum.SETTLED,
              paymentMethod:
                payment?.paymentMethod ||
                (isCOD ? PaymentMethodEnum.COD : PaymentMethodEnum.CARD),
              reference: `REFUND-COMMISSION-${returnDoc._id}`,
              description: `رد عمولة المنصة المستقطعة عن المرتجع #${returnDoc._id}`,
            },
            options,
          );
        }

        // C. Refund execution based on refund method
        if (returnDoc.refundMethod === RefundMethodEnum.WALLET_CREDIT) {
          if (this.paymentService && typeof (this.paymentService as any).creditCustomerWallet === 'function') {
            await (this.paymentService as any).creditCustomerWallet(
              returnDoc.customerId,
              returnDoc.refundAmount,
              options,
            );
          }

          await this.returnRepo.model.updateOne(
            {
              _id: returnDoc._id,
              refundLockToken: lockToken,
              refundFencingToken: nextGen,
            },
            {
              $set: {
                status: ReturnStatusEnum.REFUNDED,
                refundExecutionState: RefundExecutionStateEnum.REFUNDED,
                refundedAt: new Date(),
              },
              $unset: {
                refundLockToken: 1,
                refundLockExpiresAt: 1,
              },
            },
            options,
          );
        } else if (
          returnDoc.refundMethod === RefundMethodEnum.ORIGINAL_PAYMENT ||
          returnDoc.refundMethod === RefundMethodEnum.ORIGINAL_PAYMENT_GATEWAY
        ) {
          if (payment) {
            // Atomic Provider Lock Acquisition on Payment
            const providerLockAcquired = await this.paymentRepo.acquireRefundLock(
              payment._id,
              returnDoc._id,
              lockToken,
              60000,
            );
            if (!providerLockAcquired) {
              throw new ConflictException(
                'بوابة الدفع قيد المعالجة لعملية استرداد أخرى أو في حالة تعليق. يرجى المحاولة لاحقاً.',
              );
            }

            // Inquire provider baseline before dispatch
            let baselineCents = 0;
            if (payment.providerTransactionId && typeof (this.paymentService as any)?.inquirePayment === 'function') {
              try {
                const inq = await (this.paymentService as any).inquirePayment(payment.providerTransactionId);
                baselineCents = inq?.refunded_amount_cents ?? inq?.refundedAmountCents ?? 0;
              } catch {
                baselineCents = 0;
              }
            }
            await this.returnRepo.model.updateOne(
              { _id: returnDoc._id, refundLockToken: lockToken },
              { $set: { providerBaselineRefundedCents: baselineCents } },
              options,
            );

            // Pre-dispatch Heartbeat and Ownership Check
            const renewed = await this.paymentRepo.renewRefundLock(payment._id, lockToken, 60000);
            const recheckReturn = await this.returnRepo.getOne({
              _id: returnDoc._id,
              refundLockToken: lockToken,
              refundFencingToken: nextGen,
            });
            if (!renewed || !recheckReturn) {
              throw new ConflictException('فقدت العملية صلاحية قفل الاسترداد قبل الإرسال للبوابة');
            }

            let refundResult: any;
            if (this.paymentService && typeof (this.paymentService as any).refundOriginalPayment === 'function') {
              try {
                refundResult = await (this.paymentService as any).refundOriginalPayment(
                  returnDoc.orderId,
                  returnDoc.refundAmount,
                  options,
                );
                if (!refundResult || refundResult.success === false) {
                  throw new Error(refundResult?.message || 'Gateway reported refund failure');
                }
              } catch (err: any) {
                await this.paymentRepo.quarantineRefundLock(
                  payment._id,
                  lockToken,
                  err?.message || 'Gateway communication timeout/error',
                );
                await this.returnRepo.model.updateOne(
                  { _id: returnDoc._id, refundLockToken: lockToken, refundFencingToken: nextGen },
                  {
                    $set: {
                      refundExecutionState: RefundExecutionStateEnum.RECONCILIATION_REQUIRED,
                      lastRefundError: err?.message || 'Gateway dispatch timeout/error',
                    },
                    $unset: {
                      refundLockToken: 1,
                      refundLockExpiresAt: 1,
                    },
                  },
                  options,
                );
                throw new ConflictException(
                  'فشل الاتصال ببوابة الدفع أو استجابة غير مؤكدة. تم تعليق العملية للمراجعة والتسوية.',
                );
              }
            }

            // Finalize ReturnRequest as REFUNDED before releasing payment lock
            await this.returnRepo.model.updateOne(
              {
                _id: returnDoc._id,
                refundLockToken: lockToken,
                refundFencingToken: nextGen,
              },
              {
                $set: {
                  status: ReturnStatusEnum.REFUNDED,
                  refundExecutionState: RefundExecutionStateEnum.REFUNDED,
                  refundedAt: new Date(),
                  providerRefundId: refundResult?.refundId || refundResult?.transactionId,
                },
                $unset: {
                  refundLockToken: 1,
                  refundLockExpiresAt: 1,
                },
              },
              options,
            );

            // Release payment lock back to IDLE for subsequent partial refunds
            await this.paymentRepo.releaseRefundLock(payment._id, lockToken);
          } else {
            // Payment record not found in repository: dispatch via paymentService if available and finalize
            let refundResult: any;
            if (this.paymentService && typeof (this.paymentService as any).refundOriginalPayment === 'function') {
              refundResult = await (this.paymentService as any).refundOriginalPayment(
                returnDoc.orderId,
                returnDoc.refundAmount,
                options,
              );
            }

            await this.returnRepo.model.updateOne(
              {
                _id: returnDoc._id,
                refundLockToken: lockToken,
                refundFencingToken: nextGen,
              },
              {
                $set: {
                  status: ReturnStatusEnum.REFUNDED,
                  refundExecutionState: RefundExecutionStateEnum.REFUNDED,
                  refundedAt: new Date(),
                  providerRefundId: refundResult?.refundId || refundResult?.transactionId,
                },
                $unset: {
                  refundLockToken: 1,
                  refundLockExpiresAt: 1,
                },
              },
              options,
            );
          }
        }

        if (this.eventEmitter) {
          this.eventEmitter.emit('return.refunded', {
            returnId: returnDoc._id,
            orderId: returnDoc.orderId,
            refundAmount: returnDoc.refundAmount,
            refundMethod: returnDoc.refundMethod,
            status: ReturnStatusEnum.REFUNDED,
          });
        }
      }, this.logger);
    } catch (err) {
      // Release ReturnRequest lock on failure if not in RECONCILIATION_REQUIRED
      try {
        const recheck = await this.returnRepo.getOne({ _id: returnDoc._id });
        if (recheck?.refundExecutionState !== RefundExecutionStateEnum.RECONCILIATION_REQUIRED) {
          await this.returnRepo.model.updateOne(
            { _id: returnDoc._id, refundLockToken: lockToken },
            {
              $set: {
                refundExecutionState: RefundExecutionStateEnum.IDLE,
              },
              $unset: {
                refundLockToken: 1,
                refundLockExpiresAt: 1,
              },
            },
          );
        }
      } catch (releaseErr) {
        this.logger.error(
          `Failed to release refund lock for ReturnId: ${returnDoc._id}`,
          releaseErr,
        );
      }
      throw err;
    }

    return {
      success: true,
      message: `تم تنفيذ الاسترجاع المالي بقيمة ${returnDoc.refundAmount} ج.م بنجاح، وتحديث المخزون ودفتر الأستاذ`,
      refundedAmount: returnDoc.refundAmount,
      status: ReturnStatusEnum.REFUNDED,
      refundExecutionState: RefundExecutionStateEnum.REFUNDED,
      refundMethod: returnDoc.refundMethod,
    };
  }

  /**
   * Confirm manual Cash-on-Delivery disbursement (Platform Admin only)
   */
  async confirmManualCashRefund(
    userIdStr: string,
    returnIdStr: string,
    dto: ConfirmCashRefundDto,
    currentUser?: any,
  ) {
    if (!Types.ObjectId.isValid(returnIdStr)) {
      throw new BadRequestException('معرف طلب الإرجاع غير صالح');
    }
    if (!Types.ObjectId.isValid(userIdStr)) {
      throw new BadRequestException('معرف المستخدم غير صالح');
    }
    const returnId = new Types.ObjectId(returnIdStr);
    const userId = new Types.ObjectId(userIdStr);

    const userRole = (currentUser?.role || '').toLowerCase();
    const isPlatformAdmin =
      userRole === 'admin' ||
      userRole === 'super_admin' ||
      userRole === RolesEnum.ADMIN.toLowerCase() ||
      userRole === RolesEnum.SUPER_ADMIN.toLowerCase();

    if (!isPlatformAdmin) {
      throw new ForbiddenException('غير مصرح لك بتأكيد الصرف النقدي لطلبات الاسترجاع');
    }
    if (!currentUser?.permissions?.includes(Permission.REFUND_EXECUTE)) {
      throw new ForbiddenException('Missing required REFUND_EXECUTE permission');
    }

    const receiptNumber = (dto.receiptNumber || '').trim();
    if (!receiptNumber) {
      throw new BadRequestException('رقم إيصال الصرف مطلوب');
    }

    const returnDoc = await this.returnRepo.getOne({ _id: returnId });
    if (!returnDoc) {
      throw new NotFoundException('طلب الإرجاع غير موجود');
    }
    if (
      returnDoc.status === ReturnStatusEnum.REFUNDED ||
      returnDoc.refundExecutionState === RefundExecutionStateEnum.REFUNDED
    ) {
      throw new BadRequestException('تم رد قيمة هذا المرتجع مسبقاً');
    }

    const confirmedAt = new Date();
    const updateResult = await this.returnRepo.model.updateOne(
      {
        _id: returnId,
        status: { $ne: ReturnStatusEnum.REFUNDED },
        'manualRefundConfirmation.receiptNumber': { $exists: false },
      },
      {
        $set: {
          status: ReturnStatusEnum.REFUNDED,
          refundExecutionState: RefundExecutionStateEnum.REFUNDED,
          refundedAt: confirmedAt,
          manualRefundConfirmation: {
            receiptNumber,
            confirmedByUserId: userId,
            confirmedAt,
            notes: dto.notes,
          },
        },
        $unset: {
          refundLockToken: 1,
          refundLockExpiresAt: 1,
        },
      },
    );

    if (updateResult.modifiedCount === 0) {
      throw new ConflictException('الطلب تم استرداده بالفعل أو يوجد تعارض في رقم الإيصال');
    }

    return {
      success: true,
      message: 'تم تأكيد الصرف النقدي وتسوية المرتجع بنجاح',
      status: ReturnStatusEnum.REFUNDED,
      refundExecutionState: RefundExecutionStateEnum.REFUNDED,
      receiptNumber,
      confirmedAt,
    };
  }

  /**
   * Reconcile restock item manually with audited physical count verification
   */
  async reconcileRestockItem(
    userIdStr: string,
    returnIdStr: string,
    sku: string,
    dto: ReconcileRestockDto,
    currentUser?: any,
  ) {
    if (!Types.ObjectId.isValid(returnIdStr)) {
      throw new BadRequestException('معرف طلب الإرجاع غير صالح');
    }
    if (!Types.ObjectId.isValid(userIdStr)) {
      throw new BadRequestException('معرف المستخدم غير صالح');
    }
    const returnId = new Types.ObjectId(returnIdStr);
    const userId = new Types.ObjectId(userIdStr);

    const userRole = (currentUser?.role || '').toLowerCase();
    const isPlatformAdmin =
      userRole === 'admin' ||
      userRole === 'super_admin' ||
      userRole === RolesEnum.ADMIN.toLowerCase() ||
      userRole === RolesEnum.SUPER_ADMIN.toLowerCase();

    if (!isPlatformAdmin && !currentUser?.permissions?.includes(Permission.REFUND_EXECUTE)) {
      throw new ForbiddenException('غير مصرح لك بتسوية إعادة تخزين المرتجع');
    }

    const returnDoc = await this.returnRepo.getOne({ _id: returnId });
    if (!returnDoc) {
      throw new NotFoundException('طلب الإرجاع غير موجود');
    }

    const trimmedSku = (sku || '').trim();
    const item = (returnDoc.items || []).find(
      (i: any) => (i.sku || '').trim() === trimmedSku,
    );
    if (!item) {
      throw new NotFoundException(`المنتج ذو الرمز "${trimmedSku}" غير موجود في طلب الإرجاع`);
    }

    if (dto.action === 'MANUALLY_RESTOCKED') {
      if (!dto.auditReference) {
        throw new BadRequestException('auditReference مطلوب عند تسوية إعادة التخزين يدوياً');
      }
      if (!Types.ObjectId.isValid(dto.auditReference)) {
        throw new BadRequestException('auditReference must be a valid ObjectId');
      }
      if (
        dto.verifiedStockCount === undefined ||
        dto.verifiedStockCount === null ||
        typeof dto.verifiedStockCount !== 'number'
      ) {
        throw new BadRequestException('verifiedStockCount مطلوب عند تسوية إعادة التخزين يدوياً');
      }
      if (!Number.isInteger(dto.verifiedStockCount) || dto.verifiedStockCount < 0) {
        throw new BadRequestException('verifiedStockCount must be a non-negative integer');
      }

      const inv = await this.inventoryRepo.getOne({ sku: trimmedSku });
      if (!inv) {
        throw new NotFoundException(`Inventory record for SKU "${trimmedSku}" not found`);
      }
      if (!inv.variantId) {
        throw new BadRequestException(
          'Cannot restock retired SKU into sellable inventory. Physical item must be reconciled as retired custody or discard.',
        );
      }
      if (!inv.productId) {
        throw new BadRequestException(
          'Inventory record is missing associated productId. Cannot restock into sellable inventory.',
        );
      }

      if (item.productId && inv.productId.toString() !== item.productId.toString()) {
        throw new BadRequestException(
          'Return item productId does not match inventory productId. Association is inconsistent.',
        );
      }

      if (!this.productRepo) {
        throw new BadRequestException('Product repository is not available');
      }
      const product = await this.productRepo.getOne({ _id: inv.productId });
      if (!product) {
        throw new BadRequestException(
          'Associated product for inventory SKU not found. Cannot restock into sellable inventory.',
        );
      }
      const matchingVariant = (product.variants || []).find(
        (v: any) => (v.sku || '').trim() === trimmedSku,
      );
      if (!matchingVariant) {
        throw new BadRequestException(
          `SKU "${trimmedSku}" is absent from product variants. Cannot restock into sellable inventory. Physical item must be reconciled as retired custody or discard.`,
        );
      }
      const matchingVariantIdStr = matchingVariant._id?.toString();
      const invVariantIdStr =
        inv.variantId && typeof inv.variantId === 'object' && (inv.variantId as any).toString
          ? (inv.variantId as any).toString()
          : String(inv.variantId || '');
      if (matchingVariantIdStr !== invVariantIdStr) {
        throw new BadRequestException(
          `Inventory variantId "${invVariantIdStr}" does not match product variant ID "${matchingVariantIdStr}". Association is inconsistent.`,
        );
      }
      if (matchingVariant.isActive === false) {
        throw new BadRequestException(
          `Product variant for SKU "${trimmedSku}" is inactive. Cannot restock into sellable inventory. Physical item must be reconciled as retired custody or discard.`,
        );
      }

      if (!this.auditLogRepo) {
        throw new BadRequestException('AuditLog repository is not available');
      }
      const audit = await this.auditLogRepo.getOne({
        _id: new Types.ObjectId(dto.auditReference),
        targetEntity: 'Inventory',
      });
      if (!audit) {
        throw new BadRequestException('Audited inventory adjustment record not found');
      }
      if (
        audit.action !== AuditActionEnum.STOCK_UPDATE &&
        (audit.action as string) !== 'STOCK_UPDATE'
      ) {
        throw new BadRequestException('Audit record action must be STOCK_UPDATE');
      }
      const auditSku = (audit.targetId || audit.newState?.sku || '').trim();
      if (auditSku !== trimmedSku) {
        throw new BadRequestException(
          `Audit reference SKU "${auditSku}" does not match return item SKU "${trimmedSku}"`,
        );
      }
      if (
        audit.newState?.availableStock === undefined ||
        audit.newState?.availableStock === null ||
        typeof audit.newState?.availableStock !== 'number' ||
        !Number.isInteger(audit.newState.availableStock) ||
        audit.newState.availableStock < 0
      ) {
        throw new BadRequestException('Audit record missing valid final availableStock');
      }
      if (audit.newState.availableStock !== dto.verifiedStockCount) {
        throw new BadRequestException(
          `Audit record availableStock (${audit.newState.availableStock}) does not match verifiedStockCount (${dto.verifiedStockCount})`,
        );
      }
      if (!audit.actorId || audit.actorId.toString() !== userId.toString()) {
        throw new BadRequestException(
          'Audit adjustment must have been performed by the authenticated operator',
        );
      }

      await this.returnRepo.model.updateOne(
        { _id: returnId, 'items.sku': trimmedSku },
        {
          $set: {
            'items.$.restockStatus': ReturnItemRestockStatusEnum.RESTOCKED_MANUALLY_VERIFIED,
            'items.$.auditReference': dto.auditReference,
            'items.$.reconciledByUserId': userId,
            'items.$.restockedAt': new Date(),
            'items.$.reconciliationNotes': dto.notes,
          },
          $unset: {
            'items.$.reconciliationLockToken': 1,
            'items.$.reconciliationLockExpiresAt': 1,
          },
        },
      );

      return {
        success: true,
        message: `تم تسوية إعادة تخزين المنتج ${trimmedSku} يدوياً بنجاح وتوثيق مرجع التدقيق`,
        sku: trimmedSku,
        restockStatus: ReturnItemRestockStatusEnum.RESTOCKED_MANUALLY_VERIFIED,
      };
    } else if (dto.action === 'RETIRED_CUSTODY') {
      await this.returnRepo.model.updateOne(
        { _id: returnId, 'items.sku': trimmedSku },
        {
          $set: {
            'items.$.restockStatus': ReturnItemRestockStatusEnum.RETIRED_VARIANT_CUSTODY,
            'items.$.reconciledByUserId': userId,
            'items.$.restockedAt': new Date(),
            'items.$.reconciliationNotes': dto.notes,
          },
          $unset: {
            'items.$.reconciliationLockToken': 1,
            'items.$.reconciliationLockExpiresAt': 1,
          },
        },
      );

      return {
        success: true,
        message: `تم توثيق عهدة المنتج المتقاعد ${trimmedSku} في المستودع دون تعديل المخزون القابل للبيع`,
        sku: trimmedSku,
        restockStatus: ReturnItemRestockStatusEnum.RETIRED_VARIANT_CUSTODY,
      };
    } else if (dto.action === 'DISCARD') {
      await this.returnRepo.model.updateOne(
        { _id: returnId, 'items.sku': trimmedSku },
        {
          $set: {
            'items.$.restockStatus': ReturnItemRestockStatusEnum.DISCARDED,
            'items.$.reconciledByUserId': userId,
            'items.$.restockedAt': new Date(),
            'items.$.reconciliationNotes': dto.notes,
          },
          $unset: {
            'items.$.reconciliationLockToken': 1,
            'items.$.reconciliationLockExpiresAt': 1,
          },
        },
      );

      return {
        success: true,
        message: `تم توثيق إتلاف/استبعاد المنتج ${trimmedSku} بنجاح`,
        sku: trimmedSku,
        restockStatus: ReturnItemRestockStatusEnum.DISCARDED,
      };
    }

    throw new BadRequestException('إجراء تسوية غير صالح');
  }
}

