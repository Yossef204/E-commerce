import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { Connection, Types } from 'mongoose';
import { InjectConnection } from '@nestjs/mongoose';
import { runSafeTransaction } from '../../common/utils/transaction.util';
import { PaymentRepo } from '../../models/payment/payment.repository';
import { EscrowRepo } from '../../models/escrow/escrow.repository';
import { PayoutRepo } from '../../models/payout/payout.repository';
import { MainOrderRepo } from '../../models/order/main-order.repository';
import { EntityOrderRepo } from '../../models/order/entity-order.repository';
import { PaymentAttemptRepo } from '../../models/payment/payment-attempt.repository';
import { PaymentAttemptStatusEnum } from '../../models/payment/payment-attempt.schema';
import { RolesEnum } from '../../common/enums/roles';
import { PaymentFactory } from './factory/payment.factory';
import { ProcessPaymentDto } from './dto/process-payment.dto';
import { ReleaseEscrowDto } from './dto/release-escrow.dto';
import { ProcessPayoutDto } from './dto/process-payout.dto';
import { PaymentStatusEnum } from '../../common/enums/payment-status.enum';
import { MainOrderStatusEnum } from '../../common/enums/main-order-status.enum';
import { EntityOrderStatusEnum } from '../../common/enums/entity-order-status.enum';
import { EscrowStatusEnum } from '../../common/enums/escrow-status.enum';
import { PayoutStatusEnum } from '../../common/enums/payout-status.enum';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { PaymentReceivedEvent } from '../../common/events/payment-received.event';
import { AuditLogEvent } from '../../common/events/audit-log.event';
import { AuditActionEnum } from '../../common/enums/audit-action.enum';
import { EscrowReleasedEvent } from '../notification/events/notification.events';
import { LedgerRepo } from '../../models/ledger/ledger.repository';
import { UserRepo } from '../../models/user/user.repository';
import { LedgerAccountEnum } from '../../common/enums/ledger-account.enum';
import { LedgerEntryTypeEnum } from '../../common/enums/ledger-entry-type.enum';
import {
  LedgerMovementTypeEnum,
  LedgerEntryStatusEnum,
} from '../../models/ledger/ledger-entry.schema';
import { RequestPayoutDto } from './dto/request-payout.dto';

import { InventoryRepo } from '../../models/inventory/inventory.repository';
import { StockReservationRepo } from '../../models/inventory/stock-reservation.repository';
import { SellingEntityRepo } from '../../models/selling-entity/selling-entity.repository';
import { validateMonetaryAmount } from '../../common/utils/financial-precision.util';

@Injectable()
export class PaymentService {
  private readonly logger = new Logger(PaymentService.name);

  constructor(
    private readonly paymentRepo: PaymentRepo,
    private readonly escrowRepo: EscrowRepo,
    private readonly payoutRepo: PayoutRepo,
    private readonly mainOrderRepo: MainOrderRepo,
    private readonly entityOrderRepo: EntityOrderRepo,
    private readonly inventoryRepo: InventoryRepo,
    private readonly sellingEntityRepo: SellingEntityRepo,
    private readonly ledgerRepo: LedgerRepo,
    private readonly userRepo: UserRepo,
    private readonly paymentFactory: PaymentFactory,
    private readonly eventEmitter: EventEmitter2,
    @Optional() @InjectConnection() private readonly connection?: Connection,
    @Optional() private readonly paymentAttemptRepo?: PaymentAttemptRepo,
    @Optional() private readonly stockReservationRepo?: StockReservationRepo,
  ) {}

  public async processPayment(dto: ProcessPaymentDto, customerId: string) {
    // 1. Idempotency Check
    const existingPayment = await this.paymentRepo.getOne({
      idempotencyKey: dto.idempotencyKey,
    });
    if (existingPayment) {
      return {
        message: 'Payment already processed (Idempotent response)',
        payment: existingPayment,
      };
    }

    // 2. Fetch Main Order
    const mainOrder = await this.mainOrderRepo.getOne({
      _id: new Types.ObjectId(dto.mainOrderId),
      customerId: new Types.ObjectId(customerId),
    });

    if (!mainOrder) {
      throw new NotFoundException(`Main Order #${dto.mainOrderId} not found.`);
    }

    if (mainOrder.status !== MainOrderStatusEnum.PENDING_PAYMENT) {
      throw new BadRequestException(
        `Main Order #${dto.mainOrderId} is in status '${mainOrder.status}' and cannot be paid.`,
      );
    }

    // 3. Fetch Entity Orders
    const entityOrders = await this.entityOrderRepo.getAll({
      mainOrderId: mainOrder._id,
    });

    if (!entityOrders || entityOrders.length === 0) {
      throw new BadRequestException(
        `No entity sub-orders found for Main Order #${dto.mainOrderId}.`,
      );
    }

    // 4. Record Payment (Gateway Simulation)
    const transactionId = `TXN-${Date.now()}-${Math.floor(1000 + Math.random() * 9000)}`;

    const paymentResult = await runSafeTransaction(
      this.connection,
      async (session) => {
        const options = session ? { session } : undefined;
        const passOptions = session ? [{ session }] : [];

        // Assert order is still PENDING_PAYMENT within transaction
        const freshOrder = await this.mainOrderRepo.getOne(
          { _id: mainOrder._id, status: MainOrderStatusEnum.PENDING_PAYMENT },
          undefined,
          ...passOptions,
        );
        if (!freshOrder) {
          throw new ConflictException(
            `Main Order #${dto.mainOrderId} status has changed or is no longer PENDING_PAYMENT`,
          );
        }

        const payment = await this.paymentRepo.create(
          {
            mainOrderId: mainOrder._id,
            customerId: new Types.ObjectId(customerId),
            amount: mainOrder.totalAmount,
            currency: 'USD',
            paymentMethod: dto.paymentMethod,
            status: PaymentStatusEnum.CAPTURED,
            transactionId,
            idempotencyKey: dto.idempotencyKey,
          },
          options,
        );

        // 5. Update MainOrder Status to PAID (conditional on allowable pending state)
        const updatedMainOrder = await this.mainOrderRepo.updateOne(
          {
            _id: mainOrder._id,
            status: MainOrderStatusEnum.PENDING_PAYMENT,
          },
          { status: MainOrderStatusEnum.PAID },
          ...passOptions,
        );
        if (!updatedMainOrder) {
          throw new ConflictException(
            `Failed to transition Main Order #${dto.mainOrderId} to PAID`,
          );
        }

        // 6. Update EntityOrders Status to CONFIRMED, commit stock, and create Escrow Entries
        const createdEscrows: any[] = [];
        for (const entityOrder of entityOrders) {
          const updatedEntityOrder = await this.entityOrderRepo.updateOne(
            {
              _id: entityOrder._id,
              status: { $in: [EntityOrderStatusEnum.PENDING, EntityOrderStatusEnum.CONFIRMED] },
            },
            {
              status: EntityOrderStatusEnum.CONFIRMED,
              $push: {
                statusHistory: {
                  status: EntityOrderStatusEnum.CONFIRMED,
                  updatedAt: new Date(),
                  note: 'Payment captured successfully',
                },
              },
            },
            ...passOptions,
          );
          if (!updatedEntityOrder) {
            throw new ConflictException(
              `Failed to transition Entity Order #${entityOrder._id} to CONFIRMED`,
            );
          }

          // Commit reserved stock atomically
          for (const item of entityOrder.items) {
            if (this.stockReservationRepo) {
              const comm = await this.stockReservationRepo.commitReservationAtomic(
                mainOrder._id,
                item.sku,
                ...passOptions,
              );
              if (!comm) {
                throw new ConflictException(
                  `Failed to commit reservation for SKU ${item.sku}: not in RESERVED state`,
                );
              }
              const commStock = await this.inventoryRepo.commitStockAtomic(
                item.sku,
                item.quantity,
                ...passOptions,
              );
              if (!commStock) {
                throw new ConflictException(
                  `Failed to commit stock for SKU ${item.sku}: insufficient reservedStock`,
                );
              }
            } else {
              const commStock = await this.inventoryRepo.commitStockAtomic(
                item.sku,
                item.quantity,
                ...passOptions,
              );
              if (!commStock) {
                throw new ConflictException(
                  `Failed to commit stock for SKU ${item.sku}: insufficient reservedStock`,
                );
              }
            }
          }

          const escrowData = this.paymentFactory.buildEscrowEntry(
            mainOrder._id,
            entityOrder._id,
            entityOrder.sellingEntityId,
            entityOrder.subtotal,
          );

          const escrowDoc = await this.escrowRepo.create(escrowData, options);
          createdEscrows.push(escrowDoc);
        }

        return { payment, createdEscrows };
      },
      this.logger,
    );

    // 7. Emit Non-Blocking Events
    this.eventEmitter.emit(
      'payment.received',
      new PaymentReceivedEvent(
        paymentResult.payment._id.toString(),
        mainOrder._id.toString(),
        customerId,
        paymentResult.payment.amount,
      ),
    );

    this.eventEmitter.emit(
      'audit.log',
      new AuditLogEvent(
        customerId,
        AuditActionEnum.STATUS_CHANGE,
        'Payment',
        paymentResult.payment._id.toString(),
        undefined,
        { status: paymentResult.payment.status, amount: paymentResult.payment.amount },
      ),
    );

    return {
      message: 'Payment processed successfully',
      payment: paymentResult.payment,
      escrowEntriesCreated: paymentResult.createdEscrows.length,
    };
  }

  public async releaseEscrow(dto: ReleaseEscrowDto) {
    const escrow = await this.escrowRepo.getOne({
      entityOrderId: new Types.ObjectId(dto.entityOrderId),
    });

    if (!escrow) {
      throw new NotFoundException(
        `Escrow entry for Entity Order #${dto.entityOrderId} not found.`,
      );
    }

    if (escrow.status === EscrowStatusEnum.RELEASED) {
      return {
        message: 'Escrow already released',
        escrow,
      };
    }

    if (escrow.status !== EscrowStatusEnum.HELD) {
      throw new BadRequestException(
        `Escrow status is '${escrow.status}' and cannot be released.`,
      );
    }

    const updatedEscrow = await this.escrowRepo.updateOne(
      { _id: escrow._id },
      {
        status: EscrowStatusEnum.RELEASED,
        releasedAt: new Date(),
      },
    );

    const sellingEntity = await this.sellingEntityRepo.getOne({
      _id: escrow.sellingEntityId,
    });
    const vendorOwnerId = sellingEntity
      ? sellingEntity.primaryOwnerId.toString()
      : '';

    this.eventEmitter.emit(
      'escrow.released',
      new EscrowReleasedEvent(
        dto.entityOrderId,
        escrow.sellingEntityId.toString(),
        vendorOwnerId,
        escrow.netAmount,
      ),
    );

    return {
      message: 'Escrow funds released to vendor net balance successfully',
      escrow: updatedEscrow,
    };
  }

  public async releaseEscrowOnDelivery(entityOrderId: string) {
    const escrow = await this.escrowRepo.getOne({
      entityOrderId: new Types.ObjectId(entityOrderId),
    });

    if (escrow && escrow.status === EscrowStatusEnum.HELD) {
      await this.escrowRepo.updateOne(
        { _id: escrow._id },
        {
          status: EscrowStatusEnum.RELEASED,
          releasedAt: new Date(),
        },
      );
    }
  }

  public async getAllEscrows() {
    const escrows = await this.escrowRepo.getAll({}, undefined, {
      sort: { createdAt: -1 },
    });
    return {
      success: true,
      data: escrows,
    };
  }

  public async processVendorPayout(dto: ProcessPayoutDto) {
    const sellingEntityId = new Types.ObjectId(dto.sellingEntityId);

    const releasedEscrows = await this.escrowRepo.getAll({
      sellingEntityId,
      status: EscrowStatusEnum.RELEASED,
    });

    if (!releasedEscrows || releasedEscrows.length === 0) {
      throw new BadRequestException(
        `No released escrow funds available for payout to selling entity #${dto.sellingEntityId}.`,
      );
    }

    const totalPayoutAmount = releasedEscrows.reduce(
      (sum, e) => sum + e.netAmount,
      0,
    );
    const escrowIds = releasedEscrows.map((e) => e._id!);

    const payoutData = this.paymentFactory.buildPayoutBatch(
      sellingEntityId,
      escrowIds,
      totalPayoutAmount,
    );

    const payout = await this.payoutRepo.create(payoutData);

    // Update payout status to PAID (simulated transfer)
    await this.payoutRepo.updateOne(
      { _id: payout._id },
      {
        status: PayoutStatusEnum.PAID,
        processedAt: new Date(),
      },
    );

    return {
      message: 'Vendor payout batch processed successfully',
      payout,
      escrowItemsCompiled: escrowIds.length,
    };
  }

  public async getSellerFinancialSummary(sellingEntityId: string) {
    const entityId = new Types.ObjectId(sellingEntityId);

    // 1. Gross Sales: مجموع حركات ORDER_CREDIT الحقيقية لهذا الكيان
    const orderCredits = await this.ledgerRepo.getAll({
      sellingEntityId: entityId,
      entryType: LedgerMovementTypeEnum.ORDER_CREDIT,
    });

    let totalGrossSales = 0;
    let heldEscrowBalance = 0;
    let availableOrderCredits = 0;

    for (const entry of orderCredits) {
      const amt = Math.abs(entry.amount || 0);
      totalGrossSales += amt;

      if (entry.status === LedgerEntryStatusEnum.HELD_ESCROW) {
        heldEscrowBalance += amt;
      } else if (
        entry.status === LedgerEntryStatusEnum.AVAILABLE ||
        entry.status === LedgerEntryStatusEnum.SETTLED
      ) {
        availableOrderCredits += amt;
      }
    }

    // Fallback: If no order credit ledger entries exist yet, inspect Escrow collection
    const escrows = await this.escrowRepo.getAll({ sellingEntityId: entityId });
    if (orderCredits.length === 0) {
      for (const e of escrows) {
        totalGrossSales += e.grossAmount || 0;
        if (e.status === EscrowStatusEnum.HELD) {
          heldEscrowBalance += e.netAmount || 0;
        } else if (e.status === EscrowStatusEnum.RELEASED) {
          availableOrderCredits += e.netAmount || 0;
        }
      }
    }

    // 2. Platform Fees: مجموع حركات PLATFORM_FEE_DEBIT لنفس الكيان
    const platformFeeEntries = await this.ledgerRepo.getAll({
      sellingEntityId: entityId,
      entryType: LedgerMovementTypeEnum.PLATFORM_FEE_DEBIT,
    });

    let totalPlatformFees = 0;
    let totalCodPlatformFees = 0;
    for (const fee of platformFeeEntries) {
      const amt = Math.abs(fee.amount || 0);
      totalPlatformFees += amt;

      const isCod =
        fee.paymentMethod === 'COD' ||
        /cod/i.test(fee.reference || '') ||
        /cod|دفع عند الاستلام|كاش/i.test(fee.description || '');
      if (isCod) {
        totalCodPlatformFees += amt;
      }
    }

    // 3. Refund Debits: مجموع حركات REFUND_DEBIT
    const refundDebitsEntries = await this.ledgerRepo.getAll({
      sellingEntityId: entityId,
      entryType: LedgerMovementTypeEnum.REFUND_DEBIT,
    });
    const totalRefundDebits = refundDebitsEntries.reduce(
      (sum, r) => sum + Math.abs(r.amount || 0),
      0,
    );

    // 4. Payout Debits: مجموع حركات PAYOUT_DEBIT (المسحوبات المنفذة)
    const payoutDebitsEntries = await this.ledgerRepo.getAll({
      sellingEntityId: entityId,
      entryType: LedgerMovementTypeEnum.PAYOUT_DEBIT,
      status: {
        $in: [LedgerEntryStatusEnum.SETTLED, LedgerEntryStatusEnum.AVAILABLE],
      },
    });
    const totalPayoutDebits = payoutDebitsEntries.reduce(
      (sum, p) => sum + Math.abs(p.amount || 0),
      0,
    );

    const payouts = await this.payoutRepo.getAll({
      sellingEntityId: entityId,
    });

    // 5. Available Payout: ناتج المعادلة المحاسبية بعد خصم المرتجعات والمسحوبات وعمولات COD
    const netCreditEarnings = Math.max(
      0,
      availableOrderCredits - totalRefundDebits - totalPayoutDebits,
    );

    let availablePayoutBalance = 0;
    let outstandingCodDebt = 0;

    if (netCreditEarnings >= totalCodPlatformFees) {
      availablePayoutBalance = netCreditEarnings - totalCodPlatformFees;
      outstandingCodDebt = 0;
    } else {
      availablePayoutBalance = 0;
      outstandingCodDebt = totalCodPlatformFees - netCreditEarnings;
    }

    totalGrossSales = Math.round(totalGrossSales * 100) / 100;
    totalPlatformFees = Math.round(totalPlatformFees * 100) / 100;
    heldEscrowBalance = Math.round(heldEscrowBalance * 100) / 100;
    availablePayoutBalance = Math.round(availablePayoutBalance * 100) / 100;

    return {
      sellingEntityId,
      currency: 'EGP',
      summary: {
        totalGrossSales,
        totalPlatformFees,
        heldEscrowBalance,
        availablePayoutBalance,
        totalRefundDebits: Math.round(totalRefundDebits * 100) / 100,
        totalPayoutDebits: Math.round(totalPayoutDebits * 100) / 100,
        totalCodPlatformFees: Math.round(totalCodPlatformFees * 100) / 100,
        outstandingCodDebt: Math.round(outstandingCodDebt * 100) / 100,
        totalEscrowRecords: orderCredits.length || escrows.length,
        totalPayoutBatches: payouts.length,
      },
      payoutHistory: payouts,
    };
  }

  public async requestPayout(userIdStr: string, dto: RequestPayoutDto) {
    const requestedAmount = Number(dto.amount);
    if (isNaN(requestedAmount) || requestedAmount <= 0) {
      throw new BadRequestException('Requested payout amount must be positive');
    }

    let sellingEntityId: Types.ObjectId | null = null;
    if (dto.sellingEntityId && Types.ObjectId.isValid(dto.sellingEntityId)) {
      sellingEntityId = new Types.ObjectId(dto.sellingEntityId);
    } else if (userIdStr && Types.ObjectId.isValid(userIdStr)) {
      const user = await this.userRepo.getOne({ _id: new Types.ObjectId(userIdStr) });
      if (user && (user as any).sellingEntityId) {
        sellingEntityId = new Types.ObjectId((user as any).sellingEntityId);
      } else {
        const entity = await this.sellingEntityRepo.getOne({
          primaryOwnerId: new Types.ObjectId(userIdStr),
        });
        if (entity) sellingEntityId = entity._id;
      }
    }

    if (!sellingEntityId) {
      throw new NotFoundException('Selling entity not found for the merchant');
    }

    // Compute available balance from VENDOR_PAYABLE ledger (CREDIT - DEBIT)
    const ledgerEntries = await this.ledgerRepo.getAll({
      sellingEntityId,
      account: LedgerAccountEnum.VENDOR_PAYABLE,
    });

    let availableBalance = 0;
    for (const entry of ledgerEntries) {
      if (entry.type === LedgerEntryTypeEnum.CREDIT) {
        availableBalance += entry.amount;
      } else if (entry.type === LedgerEntryTypeEnum.DEBIT) {
        availableBalance -= entry.amount;
      }
    }

    if (requestedAmount > availableBalance) {
      throw new BadRequestException(
        `Requested payout amount (${requestedAmount}) exceeds available balance (${availableBalance.toFixed(2)})`,
      );
    }

    const payout = await this.payoutRepo.create({
      sellingEntityId,
      requestedById: Types.ObjectId.isValid(userIdStr)
        ? new Types.ObjectId(userIdStr)
        : sellingEntityId,
      amount: requestedAmount,
      status: PayoutStatusEnum.PENDING,
      note: dto.note || 'Merchant payout request',
    } as any);

    // Record DEBIT entry to hold the requested payout amount
    await this.ledgerRepo.create({
      sellingEntityId,
      account: LedgerAccountEnum.VENDOR_PAYABLE,
      type: LedgerEntryTypeEnum.DEBIT,
      amount: requestedAmount,
      reference: `PAYOUT-REQ-${payout._id}`,
      description: `Pending payout request holding #${payout._id}`,
    });

    const newAvailableBalance = availableBalance - requestedAmount;

    return {
      message: 'Payout request submitted successfully',
      payout,
      availableBalance: Math.round(newAvailableBalance * 100) / 100,
    };
  }

  /**
   * Pre-flight Validation for Payment Initiation
   * Prevents retrying payments when an order is already paid or has an unresolved
   * captured transaction under manual review / conflict.
   * Also verifies monetary amount precision.
   */
  public async validatePaymentInitiation(orderId?: string, amount?: number) {
    if (amount !== undefined) {
      validateMonetaryAmount(amount, 'EGP');
    }

    if (!orderId) {
      return;
    }

    let mainOrder = await this.mainOrderRepo.getOne({ orderNumber: orderId });
    if (!mainOrder && Types.ObjectId.isValid(orderId)) {
      mainOrder = await this.mainOrderRepo.getOne({ _id: new Types.ObjectId(orderId) });
    }

    if (!mainOrder) {
      return;
    }

    if (mainOrder.status === MainOrderStatusEnum.PAID) {
      throw new BadRequestException('Order has already been paid and captured.');
    }

    const payment = await this.paymentRepo.getOne({ mainOrderId: mainOrder._id });
    if (payment) {
      if (payment.status === PaymentStatusEnum.CAPTURED) {
        throw new BadRequestException('Payment for this order has already been captured.');
      }
      if (
        payment.status === PaymentStatusEnum.REQUIRES_MANUAL_REVIEW ||
        payment.status === PaymentStatusEnum.CONFLICT ||
        payment.providerMetadata?.requiresManualReview === true
      ) {
        throw new BadRequestException(
          'A captured transaction discrepancy is currently pending manual financial review for this order. Automatic payment retries are locked.',
        );
      }
    }

    if (this.paymentAttemptRepo) {
      const conflictingAttempts = await this.paymentAttemptRepo.getAll({
        orderId: mainOrder._id,
        $or: [
          { status: PaymentAttemptStatusEnum.CONFLICT },
          { 'providerMetadata.requiresManualReview': true },
        ],
      });
      if (conflictingAttempts && conflictingAttempts.length > 0) {
        throw new BadRequestException(
          'A captured transaction discrepancy is currently pending manual financial review for this order. Automatic payment retries are locked.',
        );
      }
    }
  }

  /**
   * Authoritative read-only payment & order status query (SEC-03 & Phase 6.1 Hardening)
   * Enforces:
   * 1. Authentication
   * 2. Order ownership authorization
   * 3. Tenant isolation (vendor sub-order authorization)
   * 4. PaymentAttempt association & active attempt correlation
   * 5. Minimal response fields (no sensitive metadata disclosure)
   * 6. Strictly read-only: zero financial mutations
   */
  public async getPaymentStatus(
    orderIdentifier: string,
    user?: any,
    options: { attemptId?: string } = {},
  ) {
    if (!user || (!user.id && !user.sub)) {
      throw new UnauthorizedException('Authentication required to access payment status');
    }

    if (!orderIdentifier) {
      throw new BadRequestException('Order identifier is required');
    }

    if (!options?.attemptId || !options.attemptId.trim()) {
      throw new BadRequestException('Payment attempt ID query parameter is required');
    }

    let mainOrder = await this.mainOrderRepo.getOne({
      orderNumber: orderIdentifier,
    });
    if (!mainOrder && Types.ObjectId.isValid(orderIdentifier)) {
      mainOrder = await this.mainOrderRepo.getOne({
        _id: new Types.ObjectId(orderIdentifier),
      });
    }

    let payment: any = null;
    if (mainOrder) {
      payment = await this.paymentRepo.getOne({ mainOrderId: mainOrder._id });
    } else {
      payment = await this.paymentRepo.getOne({ transactionId: orderIdentifier });
      if (payment && payment.mainOrderId) {
        mainOrder = await this.mainOrderRepo.getOne({ _id: payment.mainOrderId });
      }
    }

    if (!mainOrder) {
      throw new NotFoundException(`Order "${orderIdentifier}" not found`);
    }

    // Ownership & Tenant Authorization
    const userId = (user.id || user.sub)?.toString();
    const isCustomerOwner = mainOrder.customerId?.toString() === userId;
    const userRole = user.role || (Array.isArray(user.roles) ? user.roles[0] : null);
    const isAdmin =
      userRole === RolesEnum.ADMIN ||
      userRole === 'SUPER_ADMIN' ||
      (Array.isArray(user.roles) && user.roles.includes('ADMIN'));

    let isAuthorizedVendor = false;
    let vendorSubOrders: any[] = [];
    if (!isCustomerOwner && !isAdmin) {
      const vendorEntityId =
        user.sellingEntityId?.toString() ||
        user.entityId?.toString() ||
        user.tenantId?.toString();

      if (vendorEntityId) {
        const subOrders = await this.entityOrderRepo.getAll({
          mainOrderId: mainOrder._id,
        });
        vendorSubOrders = subOrders.filter(
          (so) => so.sellingEntityId?.toString() === vendorEntityId,
        );
        isAuthorizedVendor = vendorSubOrders.length > 0;
      }
    }

    if (!isCustomerOwner && !isAdmin && !isAuthorizedVendor) {
      throw new ForbiddenException(
        'Forbidden: You are not authorized to view payment status for this order',
      );
    }

    // Attempt Validation & Correlation
    const requestedAttemptId = options.attemptId.trim();
    let requestedAttempt: any = null;
    if (this.paymentAttemptRepo) {
      requestedAttempt = await this.paymentAttemptRepo.findByAttemptId(requestedAttemptId);
    }

    if (!requestedAttempt) {
      throw new NotFoundException(`Payment attempt "${requestedAttemptId}" not found`);
    }

    // Ensure attempt belongs to requested Order
    if (requestedAttempt.orderId.toString() !== mainOrder._id.toString()) {
      throw new BadRequestException('Payment attempt does not belong to the requested order');
    }

    // Ensure attempt belongs to requested Payment
    if (payment && requestedAttempt.paymentId.toString() !== payment._id.toString()) {
      throw new BadRequestException('Payment attempt does not belong to the requested payment record');
    }

    // Resolve Authoritative Active Attempt for Payment
    let activeAttemptId: string | null = null;

    if (payment) {
      if (payment.activeAttemptId) {
        // Modern Payment Record: payment.activeAttemptId is strictly authoritative
        activeAttemptId = payment.activeAttemptId;
      } else {
        // Legacy Record Fallback: Explicitly scoped to verified legacy records
        if (payment.status === PaymentStatusEnum.CAPTURED && payment.providerTransactionId && this.paymentAttemptRepo) {
          // If the payment is captured, the active attempt is the one that succeeded with this providerTransactionId
          const matchingAttempt = await this.paymentAttemptRepo.findByProviderTransactionId(
            'PAYMOB',
            payment.providerTransactionId,
          );
          if (
            matchingAttempt &&
            matchingAttempt.paymentId.toString() === payment._id.toString() &&
            matchingAttempt.orderId.toString() === mainOrder._id.toString()
          ) {
            activeAttemptId = matchingAttempt.attemptId;
          }
        }

        // If not captured or no providerTransactionId match, fallback to latest attempt ONLY for this specific payment and order
        if (!activeAttemptId && this.paymentAttemptRepo) {
          const latestAttempt = await this.paymentAttemptRepo.findLatestAttemptForPayment(payment._id);
          if (
            latestAttempt &&
            latestAttempt.orderId.toString() === mainOrder._id.toString() &&
            latestAttempt.paymentId.toString() === payment._id.toString()
          ) {
            activeAttemptId = latestAttempt.attemptId;
          }
        }
      }
    }

    const activeAttemptMatched = Boolean(activeAttemptId && activeAttemptId === requestedAttemptId);

    // Stale Attempt Guard:
    // Stale or uncaptured attempts cannot authorize payment success.
    // Never infer successful payment from latest attempt ordering alone.
    // If the queried attempt did not succeed, or is not the active attempt, isPaid is strictly FALSE.
    const attemptSucceeded = requestedAttempt.status === PaymentAttemptStatusEnum.SUCCESS;
    const paymentCaptured = payment?.status === PaymentStatusEnum.CAPTURED;
    const orderPaid = mainOrder?.status === MainOrderStatusEnum.PAID;
    const isPaid = Boolean(attemptSucceeded && paymentCaptured && orderPaid && activeAttemptMatched);

    // Vendor tenant-isolated projection
    if (isAuthorizedVendor && !isCustomerOwner && !isAdmin) {
      return {
        orderId: mainOrder._id.toString(),
        orderNumber: mainOrder.orderNumber,
        orderStatus: mainOrder.status,
        paymentStatus: payment?.status || PaymentStatusEnum.PENDING,
        attemptStatus: requestedAttempt.status,
        isPaid,
        attemptId: requestedAttemptId,
        activeAttemptMatched,
        vendorSubOrders: vendorSubOrders.map((so) => ({
          entityOrderId: (so._id || so.id || '').toString(),
          subtotal: so.subtotal,
          status: so.status,
        })),
      };
    }

    // Customer & Admin minimal sanitized response - zero provider metadata or secrets disclosure
    return {
      orderId: mainOrder._id.toString(),
      orderNumber: mainOrder.orderNumber,
      orderStatus: mainOrder.status,
      paymentStatus: payment?.status || PaymentStatusEnum.PENDING,
      attemptStatus: requestedAttempt.status,
      isPaid,
      attemptId: requestedAttemptId,
      activeAttemptMatched,
    };
  }
}
