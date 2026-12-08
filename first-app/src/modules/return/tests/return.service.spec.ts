import { Test, TestingModule } from '@nestjs/testing';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Types } from 'mongoose';

import { ReturnService } from '../return.service';
import { ReturnRequestRepo } from '../../../models/return/return-request.repository';
import { MainOrderRepo } from '../../../models/order/main-order.repository';
import { EntityOrderRepo } from '../../../models/order/entity-order.repository';
import { SellingEntityRepo } from '../../../models/selling-entity/selling-entity.repository';
import { InventoryRepo } from '../../../models/inventory/inventory.repository';
import { LedgerRepo } from '../../../models/ledger/ledger.repository';
import { PaymentRepo } from '../../../models/payment/payment.repository';
import { ProductRepo } from '../../../models/product/product.repository';
import { AuditLogRepo } from '../../../models/audit-log/audit-log.repository';
import { PaymentService } from '../../payment/payment.service';

import {
  ReturnRequest,
  RefundExecutionStateEnum,
  ReturnItemRestockStatusEnum,
} from '../../../models/return/return-request.schema';
import { ProviderRefundStatusEnum } from '../../../models/payment/payment.schema';
import { PaymentMethodEnum } from '../../../common/enums/payment-method.enum';
import { AuditActionEnum } from '../../../common/enums/audit-action.enum';
import { Permission } from '../../../common/enums/permission.enum';
import { MainOrder } from '../../../models/order/main-order.schema';
import { EntityOrder } from '../../../models/order/entity-order.schema';
import { SellingEntity } from '../../../models/selling-entity/selling-entity.schema';
import { Inventory } from '../../../models/inventory/inventory.schema';
import { LedgerEntry } from '../../../models/ledger/ledger-entry.schema';
import { Product } from '../../../models/product/product.schema';

import {
  ReturnStatusEnum,
  InspectionResultEnum,
  RefundMethodEnum,
} from '../../../common/enums/return-status.enum';
import { EntityOrderStatusEnum } from '../../../common/enums/entity-order-status.enum';
import { RolesEnum } from '../../../common/enums/roles';
import {
  LedgerMovementTypeEnum,
  LedgerEntryStatusEnum,
} from '../../../models/ledger/ledger-entry.schema';
import { LedgerAccountEnum } from '../../../common/enums/ledger-account.enum';
import { LedgerEntryTypeEnum } from '../../../common/enums/ledger-entry-type.enum';
import { CreateReturnRequestDto } from '../dto/create-return-request.dto';
import { InspectReturnRequestDto } from '../dto/inspect-return-request.dto';
import { ReconcileRestockDto } from '../dto/reconcile-restock.dto';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';

describe('ReturnService', () => {
  let service: ReturnService;
  let connection: any;
  let returnRepo: any;
  let mainOrderRepo: any;
  let entityOrderRepo: any;
  let sellingEntityRepo: any;
  let inventoryRepo: any;
  let ledgerRepo: any;
  let paymentRepo: any;
  let productRepo: any;
  let auditLogRepo: any;
  let paymentService: any;
  let eventEmitter: any;

  const mockCustomerId = new Types.ObjectId('650000000000000000000001');
  const mockSellerUserId = new Types.ObjectId('650000000000000000000002');
  const mockOtherSellerUserId = new Types.ObjectId('650000000000000000000003');
  const mockSellingEntityId = new Types.ObjectId('650000000000000000000010');
  const mockOtherEntityId = new Types.ObjectId('650000000000000000000020');
  const mockMainOrderId = new Types.ObjectId('650000000000000000000030');
  const mockEntityOrderId = new Types.ObjectId('650000000000000000000040');
  const mockReturnId = new Types.ObjectId('650000000000000000000050');
  const mockProductId = new Types.ObjectId('650000000000000000000060');

  const mockMainOrder = {
    _id: mockMainOrderId,
    customerId: mockCustomerId,
    orderNumber: 'ORD-1001',
    totalAmount: 500,
    status: 'CONFIRMED',
  };

  const mockEntityOrder = {
    _id: mockEntityOrderId,
    mainOrderId: mockMainOrderId,
    sellingEntityId: mockSellingEntityId,
    status: EntityOrderStatusEnum.DELIVERED,
    statusHistory: [
      {
        status: EntityOrderStatusEnum.DELIVERED,
        updatedAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000), // 2 days ago (within 14 days window)
      },
    ],
  };

  const mockSellingEntity = {
    _id: mockSellingEntityId,
    tradeName: 'Tech Haven',
    legalName: 'Tech Haven Inc.',
    primaryOwnerId: mockSellerUserId,
    commissionPercentage: 10,
  };

  const mockOtherSellingEntity = {
    _id: mockOtherEntityId,
    tradeName: 'Foreign Store',
    legalName: 'Foreign Store LLC',
    primaryOwnerId: mockOtherSellerUserId,
    commissionPercentage: 10,
  };

  const mockReturnDoc = {
    _id: mockReturnId,
    orderId: mockMainOrderId,
    entityOrderId: mockEntityOrderId,
    customerId: mockCustomerId,
    sellingEntityId: mockSellingEntityId,
    items: [
      {
        productId: mockProductId,
        sku: 'KB-RGB-01',
        quantity: 2,
        price: 150,
        reason: 'Defective RGB lighting',
      },
    ],
    refundAmount: 300,
    refundMethod: RefundMethodEnum.ORIGINAL_PAYMENT,
    status: ReturnStatusEnum.INSPECTED,
    inspectionResult: InspectionResultEnum.RESALABLE,
  };

  beforeEach(async () => {
    connection = {
      startSession: jest.fn().mockReturnValue({
        startTransaction: jest.fn(),
        commitTransaction: jest.fn(),
        abortTransaction: jest.fn(),
        inTransaction: jest.fn().mockReturnValue(false),
      }),
      client: {
        topology: {
          description: {
            type: 'ReplicaSetWithPrimary',
            setName: 'rs0',
          },
        },
      },
    };

    returnRepo = {
      getOne: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockImplementation((doc) =>
        Promise.resolve({
          _id: mockReturnId,
          ...doc,
        }),
      ),
      updateOne: jest.fn().mockImplementation((filter, update) =>
        Promise.resolve({
          _id: filter._id,
          ...update.$set,
        }),
      ),
      model: {
        find: jest.fn().mockReturnThis(),
        sort: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        populate: jest.fn().mockReturnThis(),
        lean: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue([]),
        countDocuments: jest.fn().mockResolvedValue(0),
        updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
      },
    };

    mainOrderRepo = {
      getOne: jest.fn().mockResolvedValue(mockMainOrder),
    };

    entityOrderRepo = {
      getOne: jest.fn().mockResolvedValue(mockEntityOrder),
    };

    sellingEntityRepo = {
      getOne: jest.fn().mockResolvedValue(mockSellingEntity),
    };

    inventoryRepo = {
      restockAtomic: jest.fn().mockResolvedValue(true),
      getOne: jest.fn().mockResolvedValue(null),
      updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
    };

    ledgerRepo = {
      create: jest.fn().mockImplementation((entry) =>
        Promise.resolve({
          _id: new Types.ObjectId(),
          ...entry,
        }),
      ),
    };

    paymentRepo = {
      getOne: jest.fn().mockResolvedValue(null),
      acquireRefundLock: jest.fn().mockResolvedValue(true),
      renewRefundLock: jest.fn().mockResolvedValue(true),
      quarantineRefundLock: jest.fn().mockResolvedValue(true),
      releaseRefundLock: jest.fn().mockResolvedValue(true),
    };

    productRepo = {
      getOne: jest.fn().mockResolvedValue(null),
    };

    auditLogRepo = {
      getOne: jest.fn().mockResolvedValue(null),
    };

    paymentService = {
      refundOriginalPayment: jest.fn().mockResolvedValue({ success: true, refundId: 'REF-001' }),
      creditCustomerWallet: jest.fn().mockResolvedValue({ success: true, transactionId: 'WAL-001' }),
    };

    eventEmitter = {
      emit: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ReturnService,
        { provide: getConnectionToken(), useValue: connection },
        { provide: ReturnRequestRepo, useValue: returnRepo },
        { provide: MainOrderRepo, useValue: mainOrderRepo },
        { provide: EntityOrderRepo, useValue: entityOrderRepo },
        { provide: SellingEntityRepo, useValue: sellingEntityRepo },
        { provide: InventoryRepo, useValue: inventoryRepo },
        { provide: LedgerRepo, useValue: ledgerRepo },
        { provide: PaymentRepo, useValue: paymentRepo },
        { provide: ProductRepo, useValue: productRepo },
        { provide: AuditLogRepo, useValue: auditLogRepo },
        { provide: PaymentService, useValue: paymentService },
        { provide: EventEmitter2, useValue: eventEmitter },
        { provide: getModelToken(ReturnRequest.name), useValue: returnRepo.model },
        { provide: getModelToken(MainOrder.name), useValue: {} },
        { provide: getModelToken(EntityOrder.name), useValue: {} },
        { provide: getModelToken(SellingEntity.name), useValue: {} },
        { provide: getModelToken(Inventory.name), useValue: {} },
        { provide: getModelToken(LedgerEntry.name), useValue: {} },
        { provide: getModelToken(Product.name), useValue: {} },
      ],
    }).compile();

    service = module.get<ReturnService>(ReturnService);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('createReturnRequest (requestReturn)', () => {
    const validDto: CreateReturnRequestDto = {
      orderId: mockMainOrderId.toString(),
      entityOrderId: mockEntityOrderId.toString(),
      items: [
        {
          productId: mockProductId.toString(),
          sku: 'KB-RGB-01',
          quantity: 2,
          price: 150,
          reason: 'Defective switch on key A',
        },
      ],
      refundMethod: RefundMethodEnum.ORIGINAL_PAYMENT,
      customerReason: 'Product defective upon arrival',
    };

    it('should create return request successfully for delivered orders within eligible return window', async () => {
      mainOrderRepo.getOne.mockResolvedValue(mockMainOrder);
      entityOrderRepo.getOne.mockResolvedValue(mockEntityOrder);
      returnRepo.getOne.mockResolvedValue(null); // No existing active return

      const result = await service.createReturnRequest(
        mockCustomerId.toString(),
        validDto,
      );

      expect(result.success).toBe(true);
      expect(result.returnRequest).toBeDefined();
      expect(returnRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          orderId: mockMainOrderId,
          entityOrderId: mockEntityOrderId,
          customerId: mockCustomerId,
          sellingEntityId: mockSellingEntityId,
          status: ReturnStatusEnum.REQUESTED,
          refundAmount: 300,
          refundMethod: RefundMethodEnum.ORIGINAL_PAYMENT,
        }),
      );
    });

    it('should throw BadRequestException if order status is not DELIVERED', async () => {
      mainOrderRepo.getOne.mockResolvedValue(mockMainOrder);
      entityOrderRepo.getOne.mockResolvedValue({
        ...mockEntityOrder,
        status: EntityOrderStatusEnum.SHIPPED, // Not yet delivered!
      });

      await expect(
        service.createReturnRequest(mockCustomerId.toString(), validDto),
      ).rejects.toThrow(BadRequestException);

      expect(returnRepo.create).not.toHaveBeenCalled();
    });

    it('should throw BadRequestException if return request already exists for the item', async () => {
      mainOrderRepo.getOne.mockResolvedValue(mockMainOrder);
      entityOrderRepo.getOne.mockResolvedValue(mockEntityOrder);
      // Active return already in process
      returnRepo.getOne.mockResolvedValue({
        _id: new Types.ObjectId(),
        status: ReturnStatusEnum.REQUESTED,
      });

      await expect(
        service.createReturnRequest(mockCustomerId.toString(), validDto),
      ).rejects.toThrow(BadRequestException);

      expect(returnRepo.create).not.toHaveBeenCalled();
    });

    it('should throw ForbiddenException if customer attempts to return an order belonging to another user', async () => {
      mainOrderRepo.getOne.mockResolvedValue({
        ...mockMainOrder,
        customerId: new Types.ObjectId('650000000000000000000999'), // different customer
      });

      await expect(
        service.createReturnRequest(mockCustomerId.toString(), validDto),
      ).rejects.toThrow(ForbiddenException);

      expect(returnRepo.create).not.toHaveBeenCalled();
    });

    it('should throw BadRequestException if return window of 14 days has expired', async () => {
      mainOrderRepo.getOne.mockResolvedValue(mockMainOrder);
      entityOrderRepo.getOne.mockResolvedValue({
        ...mockEntityOrder,
        statusHistory: [
          {
            status: EntityOrderStatusEnum.DELIVERED,
            updatedAt: new Date(Date.now() - 20 * 24 * 60 * 60 * 1000), // 20 days ago (>14 days)
          },
        ],
      });

      await expect(
        service.createReturnRequest(mockCustomerId.toString(), validDto),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('inspectReturnItem (inspectAndApprove)', () => {
    const inspectDto: InspectReturnRequestDto = {
      status: ReturnStatusEnum.INSPECTED,
      inspectionResult: InspectionResultEnum.RESALABLE,
      vendorNote: 'Item verified in factory sealed condition',
    };

    it('should allow vendor/admin to inspect item and set status to INSPECTED', async () => {
      returnRepo.getOne.mockResolvedValue(mockReturnDoc);
      sellingEntityRepo.getOne.mockResolvedValue(mockSellingEntity);

      const currentUser = {
        id: mockSellerUserId.toString(),
        role: RolesEnum.SELLER,
        sellingEntityId: mockSellingEntityId.toString(),
      };

      const result = await service.inspectReturnItem(
        mockSellerUserId.toString(),
        mockReturnId.toString(),
        inspectDto,
        currentUser,
      );

      expect(result.success).toBe(true);
      expect(returnRepo.updateOne).toHaveBeenCalledWith(
        { _id: mockReturnId },
        {
          $set: expect.objectContaining({
            status: ReturnStatusEnum.INSPECTED,
            inspectionResult: InspectionResultEnum.RESALABLE,
            vendorNote: 'Item verified in factory sealed condition',
          }),
        },
      );
    });

    it('should throw ForbiddenException if another vendor attempts to inspect return', async () => {
      returnRepo.getOne.mockResolvedValue(mockReturnDoc); // belongs to mockSellingEntityId
      sellingEntityRepo.getOne.mockResolvedValue(mockSellingEntity); // owner is mockSellerUserId

      const foreignUser = {
        id: mockOtherSellerUserId.toString(),
        role: RolesEnum.SELLER,
        sellingEntityId: mockOtherEntityId.toString(), // different entity!
      };

      await expect(
        service.inspectReturnItem(
          mockOtherSellerUserId.toString(),
          mockReturnId.toString(),
          inspectDto,
          foreignUser,
        ),
      ).rejects.toThrow(ForbiddenException);

      expect(returnRepo.updateOne).not.toHaveBeenCalled();
    });

    it('should allow platform ADMIN to inspect returns for any entity', async () => {
      returnRepo.getOne.mockResolvedValue(mockReturnDoc);

      const adminUser = {
        id: new Types.ObjectId('650000000000000000000001').toString(),
        role: RolesEnum.SUPER_ADMIN,
      };

      const result = await service.inspectReturnItem(
        adminUser.id,
        mockReturnId.toString(),
        inspectDto,
        adminUser,
      );

      expect(result.success).toBe(true);
      expect(returnRepo.updateOne).toHaveBeenCalled();
    });
  });

  describe('processRefund & Ledger Settlement', () => {
    it('should record REFUND_DEBIT ledger entry against vendor wallet upon refund execution', async () => {
      returnRepo.getOne.mockResolvedValue(mockReturnDoc);
      sellingEntityRepo.getOne.mockResolvedValue(mockSellingEntity);

      const sellerContext = {
        id: mockSellerUserId.toString(),
        role: RolesEnum.SELLER,
        sellingEntityId: mockSellingEntityId.toString(),
      };

      const result = await service.processRefund(
        mockSellerUserId.toString(),
        mockReturnId.toString(),
        sellerContext,
      );

      expect(result.success).toBe(true);
      expect(result.status).toBe(ReturnStatusEnum.REFUNDED);

      // Refund amount is 300, commission is 10% (30), netSellerDeduction = 270
      expect(ledgerRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          sellingEntityId: mockSellingEntityId,
          orderId: mockMainOrderId,
          entityOrderId: mockEntityOrderId,
          entryType: LedgerMovementTypeEnum.REFUND_DEBIT,
          account: LedgerAccountEnum.VENDOR_PAYABLE,
          type: LedgerEntryTypeEnum.DEBIT,
          amount: -270,
          currency: 'EGP',
          status: LedgerEntryStatusEnum.SETTLED,
        }),
        expect.anything(),
      );

      // Commission reversal entry: 30 back to seller credit
      expect(ledgerRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          entryType: LedgerMovementTypeEnum.PLATFORM_FEE_DEBIT,
          account: LedgerAccountEnum.PLATFORM_COMMISSION,
          type: LedgerEntryTypeEnum.CREDIT,
          amount: 30,
        }),
        expect.anything(),
      );
    });

    it('should restore inventory stock if returned item is in resellable condition', async () => {
      returnRepo.getOne.mockResolvedValue({
        ...mockReturnDoc,
        status: ReturnStatusEnum.INSPECTED,
        inspectionResult: InspectionResultEnum.RESALABLE,
        items: [
          {
            productId: mockProductId,
            sku: 'KB-RGB-01',
            quantity: 2,
            price: 150,
          },
        ],
      });
      inventoryRepo.getOne.mockResolvedValue({
        sku: 'KB-RGB-01',
        variantId: '650000000000000000000061',
        availableStock: 5,
        reservedStock: 0,
      });
      sellingEntityRepo.getOne.mockResolvedValue(mockSellingEntity);

      await service.processRefund(
        mockSellerUserId.toString(),
        mockReturnId.toString(),
        { id: mockSellerUserId.toString(), role: RolesEnum.SELLER },
      );

      expect(inventoryRepo.restockAtomic).toHaveBeenCalledWith(
        'KB-RGB-01',
        2,
        expect.anything(),
      );
    });

    it('should skip restock and emit event when inventory record is missing without blocking refund', async () => {
      returnRepo.getOne.mockResolvedValue({
        ...mockReturnDoc,
        status: ReturnStatusEnum.INSPECTED,
        inspectionResult: InspectionResultEnum.RESALABLE,
        items: [
          {
            productId: mockProductId,
            sku: 'MISSING-SKU',
            quantity: 1,
            price: 100,
          },
        ],
      });
      inventoryRepo.getOne.mockResolvedValue(null);
      sellingEntityRepo.getOne.mockResolvedValue(mockSellingEntity);

      const result = await service.processRefund(
        mockSellerUserId.toString(),
        mockReturnId.toString(),
        { id: mockSellerUserId.toString(), role: RolesEnum.SELLER },
      );

      expect(result.success).toBe(true);
      expect(inventoryRepo.restockAtomic).not.toHaveBeenCalled();
      expect(eventEmitter.emit).toHaveBeenCalledWith(
        'return.restock.missing_inventory',
        expect.objectContaining({
          returnId: mockReturnId,
          sku: 'MISSING-SKU',
          quantity: 1,
        }),
      );
    });

    it('should skip restock and emit custody event when variant is retired (variantId: null) without blocking refund', async () => {
      returnRepo.getOne.mockResolvedValue({
        ...mockReturnDoc,
        status: ReturnStatusEnum.INSPECTED,
        inspectionResult: InspectionResultEnum.RESALABLE,
        items: [
          {
            productId: mockProductId,
            sku: 'RETIRED-SKU',
            quantity: 1,
            price: 100,
          },
        ],
      });
      inventoryRepo.getOne.mockResolvedValue({
        sku: 'RETIRED-SKU',
        variantId: null,
        availableStock: 0,
        reservedStock: 0,
      });
      sellingEntityRepo.getOne.mockResolvedValue(mockSellingEntity);

      const result = await service.processRefund(
        mockSellerUserId.toString(),
        mockReturnId.toString(),
        { id: mockSellerUserId.toString(), role: RolesEnum.SELLER },
      );

      expect(result.success).toBe(true);
      expect(inventoryRepo.restockAtomic).not.toHaveBeenCalled();
      expect(eventEmitter.emit).toHaveBeenCalledWith(
        'return.restock.retired_variant',
        expect.objectContaining({
          returnId: mockReturnId,
          sku: 'RETIRED-SKU',
          quantity: 1,
        }),
      );
    });

    it('should handle restockAtomic mutation failure gracefully without blocking refund', async () => {
      returnRepo.getOne.mockResolvedValue({
        ...mockReturnDoc,
        status: ReturnStatusEnum.INSPECTED,
        inspectionResult: InspectionResultEnum.RESALABLE,
        items: [
          {
            productId: mockProductId,
            sku: 'KB-RGB-01',
            quantity: 1,
            price: 100,
          },
        ],
      });
      inventoryRepo.getOne.mockResolvedValue({
        sku: 'KB-RGB-01',
        variantId: '650000000000000000000061',
        availableStock: 5,
        reservedStock: 0,
      });
      inventoryRepo.restockAtomic.mockResolvedValue(false);
      sellingEntityRepo.getOne.mockResolvedValue(mockSellingEntity);

      const result = await service.processRefund(
        mockSellerUserId.toString(),
        mockReturnId.toString(),
        { id: mockSellerUserId.toString(), role: RolesEnum.SELLER },
      );

      expect(result.success).toBe(true);
      expect(inventoryRepo.restockAtomic).toHaveBeenCalledWith(
        'KB-RGB-01',
        1,
        expect.anything(),
      );
      expect(eventEmitter.emit).toHaveBeenCalledWith(
        'return.restock.mutation_failure',
        expect.objectContaining({
          returnId: mockReturnId,
          sku: 'KB-RGB-01',
          quantity: 1,
        }),
      );
    });

    it('should not restock inventory if returned item is damaged or scrapped', async () => {
      returnRepo.getOne.mockResolvedValue({
        ...mockReturnDoc,
        status: ReturnStatusEnum.INSPECTED,
        inspectionResult: InspectionResultEnum.DAMAGED_DISCARD,
      });
      sellingEntityRepo.getOne.mockResolvedValue(mockSellingEntity);

      await service.processRefund(
        mockSellerUserId.toString(),
        mockReturnId.toString(),
        { id: mockSellerUserId.toString(), role: RolesEnum.SELLER },
      );

      expect(inventoryRepo.restockAtomic).not.toHaveBeenCalled();
    });

    it('should process refund correctly for both WALLET_CREDIT and ORIGINAL_PAYMENT methods', async () => {
      sellingEntityRepo.getOne.mockResolvedValue(mockSellingEntity);

      // 1. ORIGINAL_PAYMENT method
      returnRepo.getOne.mockResolvedValue({
        ...mockReturnDoc,
        refundMethod: RefundMethodEnum.ORIGINAL_PAYMENT,
      });

      await service.processRefund(
        mockSellerUserId.toString(),
        mockReturnId.toString(),
        { id: mockSellerUserId.toString(), role: RolesEnum.SELLER },
      );

      expect(paymentService.refundOriginalPayment).toHaveBeenCalledWith(
        mockMainOrderId,
        300,
        expect.anything(),
      );

      // 2. WALLET_CREDIT method
      returnRepo.getOne.mockResolvedValue({
        ...mockReturnDoc,
        refundMethod: RefundMethodEnum.WALLET_CREDIT,
      });

      await service.processRefund(
        mockSellerUserId.toString(),
        mockReturnId.toString(),
        { id: mockSellerUserId.toString(), role: RolesEnum.SELLER },
      );

      expect(paymentService.creditCustomerWallet).toHaveBeenCalledWith(
        mockCustomerId,
        300,
        expect.anything(),
      );
    });

    it('should transition return request status to COMPLETED/REFUNDED', async () => {
      returnRepo.getOne.mockResolvedValue(mockReturnDoc);
      sellingEntityRepo.getOne.mockResolvedValue(mockSellingEntity);

      const result = await service.processRefund(
        mockSellerUserId.toString(),
        mockReturnId.toString(),
        { id: mockSellerUserId.toString(), role: RolesEnum.SELLER },
      );

      expect(result.success).toBe(true);
      expect(result.status).toBe(ReturnStatusEnum.REFUNDED);

      expect(returnRepo.model.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({ _id: mockReturnId }),
        expect.objectContaining({
          $set: expect.objectContaining({
            status: ReturnStatusEnum.REFUNDED,
            refundedAt: expect.any(Date),
          }),
        }),
        expect.anything(),
      );

      expect(eventEmitter.emit).toHaveBeenCalledWith(
        'return.refunded',
        expect.objectContaining({
          returnId: mockReturnId,
          refundAmount: 300,
          status: ReturnStatusEnum.REFUNDED,
        }),
      );
    });

    it('should throw ConflictException if refund is already in progress concurrently', async () => {
      returnRepo.getOne.mockResolvedValue(mockReturnDoc);
      sellingEntityRepo.getOne.mockResolvedValue(mockSellingEntity);
      returnRepo.model.updateOne.mockResolvedValueOnce({ modifiedCount: 0 });

      await expect(
        service.processRefund(
          mockSellerUserId.toString(),
          mockReturnId.toString(),
          { id: mockSellerUserId.toString(), role: RolesEnum.SELLER },
        ),
      ).rejects.toThrow(ConflictException);

      expect(ledgerRepo.create).not.toHaveBeenCalled();
    });

    it('should release refund lock if an error occurs during processing for safe recovery', async () => {
      returnRepo.getOne.mockResolvedValue(mockReturnDoc);
      sellingEntityRepo.getOne.mockResolvedValue(mockSellingEntity);
      returnRepo.model.updateOne.mockResolvedValue({ modifiedCount: 1 });
      ledgerRepo.create.mockRejectedValueOnce(new Error('Database write error'));

      await expect(
        service.processRefund(
          mockSellerUserId.toString(),
          mockReturnId.toString(),
          { id: mockSellerUserId.toString(), role: RolesEnum.SELLER },
        ),
      ).rejects.toThrow('Database write error');

      // Verify that the lock was released in catch block
      expect(returnRepo.model.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({ _id: mockReturnId }),
        expect.objectContaining({
          $unset: expect.objectContaining({
            refundLockToken: 1,
            refundLockExpiresAt: 1,
          }),
        }),
      );
    });

    it('should throw BadRequestException if refund is executed on an uninspected return', async () => {
      returnRepo.getOne.mockResolvedValue({
        ...mockReturnDoc,
        status: ReturnStatusEnum.REQUESTED, // Not yet inspected or approved!
      });

      await expect(
        service.processRefund(
          mockSellerUserId.toString(),
          mockReturnId.toString(),
          { id: mockSellerUserId.toString(), role: RolesEnum.SELLER },
        ),
      ).rejects.toThrow(BadRequestException);

      expect(ledgerRepo.create).not.toHaveBeenCalled();
    });

    it('should throw BadRequestException if refund has already been processed', async () => {
      returnRepo.getOne.mockResolvedValue({
        ...mockReturnDoc,
        status: ReturnStatusEnum.REFUNDED, // Already refunded
      });

      await expect(
        service.processRefund(
          mockSellerUserId.toString(),
          mockReturnId.toString(),
          { id: mockSellerUserId.toString(), role: RolesEnum.SELLER },
        ),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('Payment Provider Locking & Fencing', () => {
    const mockPaymentId = new Types.ObjectId('650000000000000000000070');
    const mockPaymentDoc = {
      _id: mockPaymentId,
      mainOrderId: mockMainOrderId,
      paymentMethod: PaymentMethodEnum.CARD,
      providerRefundStatus: ProviderRefundStatusEnum.IDLE,
      providerTransactionId: 'TXN-PAYMOB-1001',
    };

    it('should acquire provider lock and release it upon confirmed refund success', async () => {
      returnRepo.getOne.mockResolvedValue({
        ...mockReturnDoc,
        refundMethod: RefundMethodEnum.ORIGINAL_PAYMENT,
      });
      paymentRepo.getOne.mockResolvedValue(mockPaymentDoc);
      paymentRepo.acquireRefundLock.mockResolvedValue(true);
      paymentRepo.renewRefundLock.mockResolvedValue(true);
      paymentRepo.releaseRefundLock.mockResolvedValue(true);
      paymentService.refundOriginalPayment.mockResolvedValue({ success: true, refundId: 'REF-PAYMOB-99' });

      const result = await service.processRefund(
        mockSellerUserId.toString(),
        mockReturnId.toString(),
        { id: mockSellerUserId.toString(), role: RolesEnum.ADMIN, permissions: [Permission.REFUND_EXECUTE] },
      );

      expect(result.success).toBe(true);
      expect(paymentRepo.acquireRefundLock).toHaveBeenCalledWith(
        mockPaymentId,
        mockReturnId,
        expect.any(String),
        60000,
      );
      expect(paymentRepo.renewRefundLock).toHaveBeenCalled();
      expect(paymentRepo.releaseRefundLock).toHaveBeenCalled();
    });

    it('should throw ConflictException if competing worker already holds provider refund lock', async () => {
      returnRepo.getOne.mockResolvedValue({
        ...mockReturnDoc,
        refundMethod: RefundMethodEnum.ORIGINAL_PAYMENT,
      });
      paymentRepo.getOne.mockResolvedValue(mockPaymentDoc);
      paymentRepo.acquireRefundLock.mockResolvedValue(false); // Locked by another worker!

      await expect(
        service.processRefund(
          mockSellerUserId.toString(),
          mockReturnId.toString(),
          { id: mockSellerUserId.toString(), role: RolesEnum.ADMIN, permissions: [Permission.REFUND_EXECUTE] },
        ),
      ).rejects.toThrow(ConflictException);

      expect(paymentService.refundOriginalPayment).not.toHaveBeenCalled();
    });

    it('should abort dispatch and throw ConflictException if lock ownership was lost before external dispatch', async () => {
      returnRepo.getOne.mockResolvedValue({
        ...mockReturnDoc,
        refundMethod: RefundMethodEnum.ORIGINAL_PAYMENT,
      });
      paymentRepo.getOne.mockResolvedValue(mockPaymentDoc);
      paymentRepo.acquireRefundLock.mockResolvedValue(true);
      paymentRepo.renewRefundLock.mockResolvedValue(false); // Lost lock!

      await expect(
        service.processRefund(
          mockSellerUserId.toString(),
          mockReturnId.toString(),
          { id: mockSellerUserId.toString(), role: RolesEnum.ADMIN, permissions: [Permission.REFUND_EXECUTE] },
        ),
      ).rejects.toThrow(ConflictException);

      expect(paymentService.refundOriginalPayment).not.toHaveBeenCalled();
    });

    it('should quarantine payment and set ReturnRequest to RECONCILIATION_REQUIRED on gateway timeout', async () => {
      returnRepo.getOne.mockResolvedValue({
        ...mockReturnDoc,
        refundMethod: RefundMethodEnum.ORIGINAL_PAYMENT,
      });
      paymentRepo.getOne.mockResolvedValue(mockPaymentDoc);
      paymentRepo.acquireRefundLock.mockResolvedValue(true);
      paymentRepo.renewRefundLock.mockResolvedValue(true);
      paymentService.refundOriginalPayment.mockRejectedValue(new Error('Gateway HTTP Timeout'));

      await expect(
        service.processRefund(
          mockSellerUserId.toString(),
          mockReturnId.toString(),
          { id: mockSellerUserId.toString(), role: RolesEnum.ADMIN, permissions: [Permission.REFUND_EXECUTE] },
        ),
      ).rejects.toThrow(ConflictException);

      expect(paymentRepo.quarantineRefundLock).toHaveBeenCalledWith(
        mockPaymentId,
        expect.any(String),
        expect.stringContaining('Gateway HTTP Timeout'),
      );
      expect(returnRepo.model.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({ _id: mockReturnId }),
        expect.objectContaining({
          $set: expect.objectContaining({
            refundExecutionState: RefundExecutionStateEnum.RECONCILIATION_REQUIRED,
          }),
        }),
        expect.anything(),
      );
    });

    it('should transition COD order to AWAITING_MANUAL_DISBURSEMENT without dispatching gateway refund', async () => {
      returnRepo.getOne.mockResolvedValue(mockReturnDoc);
      paymentRepo.getOne.mockResolvedValue({
        ...mockPaymentDoc,
        paymentMethod: PaymentMethodEnum.COD,
      });

      const result = await service.processRefund(
        mockSellerUserId.toString(),
        mockReturnId.toString(),
        { id: mockSellerUserId.toString(), role: RolesEnum.ADMIN, permissions: [Permission.REFUND_EXECUTE] },
      );

      expect(result.success).toBe(true);
      expect(result.refundExecutionState).toBe(RefundExecutionStateEnum.AWAITING_MANUAL_DISBURSEMENT);
      expect(paymentRepo.acquireRefundLock).not.toHaveBeenCalled();
      expect(paymentService.refundOriginalPayment).not.toHaveBeenCalled();
    });
  });

  describe('Manual Cash Disbursement Confirmation (confirmManualCashRefund)', () => {
    const adminUser = { id: mockSellerUserId.toString(), role: RolesEnum.ADMIN, permissions: [Permission.REFUND_EXECUTE] };
    const superAdminUser = { id: mockSellerUserId.toString(), role: RolesEnum.SUPER_ADMIN, permissions: [Permission.REFUND_EXECUTE] };
    const customerUser = { id: mockCustomerId.toString(), role: RolesEnum.CUSTOMER, permissions: [] };
    const sellerUser = { id: mockSellerUserId.toString(), role: RolesEnum.SELLER, permissions: [] };

    it('should allow platform ADMIN to confirm manual cash disbursement with server-generated timestamp', async () => {
      returnRepo.getOne.mockResolvedValue(mockReturnDoc);
      returnRepo.model.updateOne.mockResolvedValue({ modifiedCount: 1 });

      const result = await service.confirmManualCashRefund(
        adminUser.id,
        mockReturnId.toString(),
        { receiptNumber: 'REC-2026-999', notes: 'Handed cash to customer' },
        adminUser,
      );

      expect(result.success).toBe(true);
      expect(result.status).toBe(ReturnStatusEnum.REFUNDED);
      expect(result.receiptNumber).toBe('REC-2026-999');
      expect(result.confirmedAt).toBeInstanceOf(Date);

      expect(returnRepo.model.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({
          _id: mockReturnId,
          status: { $ne: ReturnStatusEnum.REFUNDED },
        }),
        expect.objectContaining({
          $set: expect.objectContaining({
            status: ReturnStatusEnum.REFUNDED,
            refundExecutionState: RefundExecutionStateEnum.REFUNDED,
            manualRefundConfirmation: expect.objectContaining({
              receiptNumber: 'REC-2026-999',
            }),
          }),
        }),
      );
    });

    it('should allow platform SUPER_ADMIN to confirm manual cash disbursement', async () => {
      returnRepo.getOne.mockResolvedValue(mockReturnDoc);
      returnRepo.model.updateOne.mockResolvedValue({ modifiedCount: 1 });

      const result = await service.confirmManualCashRefund(
        superAdminUser.id,
        mockReturnId.toString(),
        { receiptNumber: 'REC-2026-1000' },
        superAdminUser,
      );

      expect(result.success).toBe(true);
    });

    it('should reject CUSTOMER with ForbiddenException', async () => {
      await expect(
        service.confirmManualCashRefund(
          customerUser.id,
          mockReturnId.toString(),
          { receiptNumber: 'REC-2026-999' },
          customerUser,
        ),
      ).rejects.toThrow(ForbiddenException);
    });

    it('should reject SELLER with ForbiddenException', async () => {
      await expect(
        service.confirmManualCashRefund(
          sellerUser.id,
          mockReturnId.toString(),
          { receiptNumber: 'REC-2026-999' },
          sellerUser,
        ),
      ).rejects.toThrow(ForbiddenException);
    });

    it('should throw BadRequestException if receiptNumber is empty or missing', async () => {
      await expect(
        service.confirmManualCashRefund(
          adminUser.id,
          mockReturnId.toString(),
          { receiptNumber: '   ' },
          adminUser,
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('should throw ConflictException if duplicate receipt number or concurrent confirmation occurs', async () => {
      returnRepo.getOne.mockResolvedValue(mockReturnDoc);
      returnRepo.model.updateOne.mockResolvedValue({ modifiedCount: 0 }); // Conflict!

      await expect(
        service.confirmManualCashRefund(
          adminUser.id,
          mockReturnId.toString(),
          { receiptNumber: 'DUPLICATE-REC-001' },
          adminUser,
        ),
      ).rejects.toThrow(ConflictException);
    });

    it('should throw BadRequestException if return is already REFUNDED', async () => {
      returnRepo.getOne.mockResolvedValue({
        ...mockReturnDoc,
        status: ReturnStatusEnum.REFUNDED,
      });

      await expect(
        service.confirmManualCashRefund(
          adminUser.id,
          mockReturnId.toString(),
          { receiptNumber: 'REC-002' },
          adminUser,
        ),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('ReconcileRestockDto Validation', () => {
    const validAuditIdStr = '650000000000000000000080';

    it('should reject negative verifiedStockCount with class-validator error', async () => {
      const dto = plainToInstance(ReconcileRestockDto, {
        action: 'MANUALLY_RESTOCKED',
        notes: 'Physical count verified',
        auditReference: validAuditIdStr,
        verifiedStockCount: -1,
      });
      const errors = await validate(dto);
      expect(errors.length).toBeGreaterThan(0);
      expect(errors.some((e) => e.property === 'verifiedStockCount')).toBe(true);
    });

    it('should reject fractional verifiedStockCount with class-validator error', async () => {
      const dto = plainToInstance(ReconcileRestockDto, {
        action: 'MANUALLY_RESTOCKED',
        notes: 'Physical count verified',
        auditReference: validAuditIdStr,
        verifiedStockCount: 5.5,
      });
      const errors = await validate(dto);
      expect(errors.length).toBeGreaterThan(0);
      expect(errors.some((e) => e.property === 'verifiedStockCount')).toBe(true);
    });

    it('should pass validation when verifiedStockCount is non-negative integer', async () => {
      const dto = plainToInstance(ReconcileRestockDto, {
        action: 'MANUALLY_RESTOCKED',
        notes: 'Physical count verified',
        auditReference: validAuditIdStr,
        verifiedStockCount: 10,
      });
      const errors = await validate(dto);
      expect(errors.length).toBe(0);
    });

    it('should pass validation when verifiedStockCount is omitted for RETIRED_CUSTODY or DISCARD', async () => {
      const dto1 = plainToInstance(ReconcileRestockDto, {
        action: 'RETIRED_CUSTODY',
        notes: 'Stored in quarantine',
      });
      const errors1 = await validate(dto1);
      expect(errors1.length).toBe(0);

      const dto2 = plainToInstance(ReconcileRestockDto, {
        action: 'DISCARD',
        notes: 'Item destroyed',
      });
      const errors2 = await validate(dto2);
      expect(errors2.length).toBe(0);
    });
  });

  describe('Inventory Manual Restock Reconciliation (reconcileRestockItem)', () => {
    const adminUser = { id: mockSellerUserId.toString(), role: RolesEnum.ADMIN, permissions: [Permission.REFUND_EXECUTE] };
    const validAuditId = new Types.ObjectId('650000000000000000000080');

    it('should successfully reconcile active SKU when verifiedStockCount exactly matches AuditLog availableStock', async () => {
      returnRepo.getOne.mockResolvedValue(mockReturnDoc);
      inventoryRepo.getOne.mockResolvedValue({
        sku: 'KB-RGB-01',
        variantId: '650000000000000000000061',
        productId: mockProductId,
        availableStock: 10,
      });
      productRepo.getOne.mockResolvedValue({
        _id: mockProductId,
        variants: [
          {
            _id: new Types.ObjectId('650000000000000000000061'),
            sku: 'KB-RGB-01',
            isActive: true,
          },
        ],
      });
      auditLogRepo.getOne.mockResolvedValue({
        _id: validAuditId,
        targetEntity: 'Inventory',
        action: AuditActionEnum.STOCK_UPDATE,
        targetId: 'KB-RGB-01',
        newState: { sku: 'KB-RGB-01', availableStock: 10 },
        actorId: mockSellerUserId,
      });
      returnRepo.model.updateOne.mockResolvedValue({ modifiedCount: 1 });

      const result = await service.reconcileRestockItem(
        adminUser.id,
        mockReturnId.toString(),
        'KB-RGB-01',
        {
          action: 'MANUALLY_RESTOCKED',
          notes: 'Counted physical shelf stock',
          auditReference: validAuditId.toString(),
          verifiedStockCount: 10,
        },
        adminUser,
      );

      expect(result.success).toBe(true);
      expect(result.restockStatus).toBe(ReturnItemRestockStatusEnum.RESTOCKED_MANUALLY_VERIFIED);
      expect(returnRepo.model.updateOne).toHaveBeenCalledWith(
        { _id: mockReturnId, 'items.sku': 'KB-RGB-01' },
        expect.objectContaining({
          $set: expect.objectContaining({
            'items.$.restockStatus': ReturnItemRestockStatusEnum.RESTOCKED_MANUALLY_VERIFIED,
            'items.$.auditReference': validAuditId.toString(),
          }),
        }),
      );
      expect(inventoryRepo.restockAtomic).not.toHaveBeenCalled();
    });

    it('should throw BadRequestException when verifiedStockCount is omitted for MANUALLY_RESTOCKED', async () => {
      returnRepo.getOne.mockResolvedValue(mockReturnDoc);

      await expect(
        service.reconcileRestockItem(
          adminUser.id,
          mockReturnId.toString(),
          'KB-RGB-01',
          {
            action: 'MANUALLY_RESTOCKED',
            notes: 'Physical count verified',
            auditReference: validAuditId.toString(),
          },
          adminUser,
        ),
      ).rejects.toThrow(BadRequestException);
      expect(returnRepo.model.updateOne).not.toHaveBeenCalled();
      expect(inventoryRepo.restockAtomic).not.toHaveBeenCalled();
    });

    it('should throw BadRequestException when auditReference is missing for MANUALLY_RESTOCKED', async () => {
      returnRepo.getOne.mockResolvedValue(mockReturnDoc);

      await expect(
        service.reconcileRestockItem(
          adminUser.id,
          mockReturnId.toString(),
          'KB-RGB-01',
          {
            action: 'MANUALLY_RESTOCKED',
            notes: 'Physical count verified',
            verifiedStockCount: 10,
          },
          adminUser,
        ),
      ).rejects.toThrow(BadRequestException);
      expect(returnRepo.model.updateOne).not.toHaveBeenCalled();
      expect(inventoryRepo.restockAtomic).not.toHaveBeenCalled();
    });

    it('should throw BadRequestException when auditReference record does not exist', async () => {
      returnRepo.getOne.mockResolvedValue(mockReturnDoc);
      inventoryRepo.getOne.mockResolvedValue({
        sku: 'KB-RGB-01',
        variantId: '650000000000000000000061',
        productId: mockProductId,
      });
      productRepo.getOne.mockResolvedValue({
        _id: mockProductId,
        variants: [
          {
            _id: new Types.ObjectId('650000000000000000000061'),
            sku: 'KB-RGB-01',
            isActive: true,
          },
        ],
      });
      auditLogRepo.getOne.mockResolvedValue(null);

      await expect(
        service.reconcileRestockItem(
          adminUser.id,
          mockReturnId.toString(),
          'KB-RGB-01',
          {
            action: 'MANUALLY_RESTOCKED',
            notes: 'Physical count verified',
            auditReference: validAuditId.toString(),
            verifiedStockCount: 10,
          },
          adminUser,
        ),
      ).rejects.toThrow(BadRequestException);
      expect(returnRepo.model.updateOne).not.toHaveBeenCalled();
      expect(inventoryRepo.restockAtomic).not.toHaveBeenCalled();
    });

    it('should throw BadRequestException when verifiedStockCount does not match AuditLog newState.availableStock', async () => {
      returnRepo.getOne.mockResolvedValue(mockReturnDoc);
      inventoryRepo.getOne.mockResolvedValue({
        sku: 'KB-RGB-01',
        variantId: '650000000000000000000061',
        productId: mockProductId,
        availableStock: 10,
      });
      productRepo.getOne.mockResolvedValue({
        _id: mockProductId,
        variants: [
          {
            _id: new Types.ObjectId('650000000000000000000061'),
            sku: 'KB-RGB-01',
            isActive: true,
          },
        ],
      });
      auditLogRepo.getOne.mockResolvedValue({
        _id: validAuditId,
        targetEntity: 'Inventory',
        action: AuditActionEnum.STOCK_UPDATE,
        targetId: 'KB-RGB-01',
        newState: { sku: 'KB-RGB-01', availableStock: 15 }, // Audit has 15, operator provided 10
        actorId: mockSellerUserId,
      });

      await expect(
        service.reconcileRestockItem(
          adminUser.id,
          mockReturnId.toString(),
          'KB-RGB-01',
          {
            action: 'MANUALLY_RESTOCKED',
            notes: 'Physical count verified',
            auditReference: validAuditId.toString(),
            verifiedStockCount: 10,
          },
          adminUser,
        ),
      ).rejects.toThrow(BadRequestException);
      expect(returnRepo.model.updateOne).not.toHaveBeenCalled();
      expect(inventoryRepo.restockAtomic).not.toHaveBeenCalled();
    });

    it('should throw BadRequestException when auditReference belongs to a different SKU', async () => {
      returnRepo.getOne.mockResolvedValue(mockReturnDoc);
      inventoryRepo.getOne.mockResolvedValue({
        sku: 'KB-RGB-01',
        variantId: '650000000000000000000061',
        productId: mockProductId,
      });
      productRepo.getOne.mockResolvedValue({
        _id: mockProductId,
        variants: [
          {
            _id: new Types.ObjectId('650000000000000000000061'),
            sku: 'KB-RGB-01',
            isActive: true,
          },
        ],
      });
      auditLogRepo.getOne.mockResolvedValue({
        _id: validAuditId,
        targetEntity: 'Inventory',
        action: AuditActionEnum.STOCK_UPDATE,
        targetId: 'DIFFERENT-SKU',
        newState: { sku: 'DIFFERENT-SKU', availableStock: 10 },
        actorId: mockSellerUserId,
      });

      await expect(
        service.reconcileRestockItem(
          adminUser.id,
          mockReturnId.toString(),
          'KB-RGB-01',
          {
            action: 'MANUALLY_RESTOCKED',
            notes: 'Physical count verified',
            auditReference: validAuditId.toString(),
            verifiedStockCount: 10,
          },
          adminUser,
        ),
      ).rejects.toThrow(BadRequestException);
      expect(returnRepo.model.updateOne).not.toHaveBeenCalled();
      expect(inventoryRepo.restockAtomic).not.toHaveBeenCalled();
    });

    it('should throw BadRequestException when audit adjustment was performed by a different operator', async () => {
      returnRepo.getOne.mockResolvedValue(mockReturnDoc);
      inventoryRepo.getOne.mockResolvedValue({
        sku: 'KB-RGB-01',
        variantId: '650000000000000000000061',
        productId: mockProductId,
      });
      productRepo.getOne.mockResolvedValue({
        _id: mockProductId,
        variants: [
          {
            _id: new Types.ObjectId('650000000000000000000061'),
            sku: 'KB-RGB-01',
            isActive: true,
          },
        ],
      });
      auditLogRepo.getOne.mockResolvedValue({
        _id: validAuditId,
        targetEntity: 'Inventory',
        action: AuditActionEnum.STOCK_UPDATE,
        targetId: 'KB-RGB-01',
        newState: { sku: 'KB-RGB-01', availableStock: 10 },
        actorId: mockOtherSellerUserId, // Different operator!
      });

      await expect(
        service.reconcileRestockItem(
          adminUser.id,
          mockReturnId.toString(),
          'KB-RGB-01',
          {
            action: 'MANUALLY_RESTOCKED',
            notes: 'Physical count verified',
            auditReference: validAuditId.toString(),
            verifiedStockCount: 10,
          },
          adminUser,
        ),
      ).rejects.toThrow(BadRequestException);
      expect(returnRepo.model.updateOne).not.toHaveBeenCalled();
      expect(inventoryRepo.restockAtomic).not.toHaveBeenCalled();
    });

    it('should reject MANUALLY_RESTOCKED for retired SKU (variantId: null) with BadRequestException', async () => {
      returnRepo.getOne.mockResolvedValue(mockReturnDoc);
      inventoryRepo.getOne.mockResolvedValue({
        sku: 'KB-RGB-01',
        variantId: null, // Retired variant!
        productId: mockProductId,
      });

      await expect(
        service.reconcileRestockItem(
          adminUser.id,
          mockReturnId.toString(),
          'KB-RGB-01',
          {
            action: 'MANUALLY_RESTOCKED',
            notes: 'Physical count verified',
            auditReference: validAuditId.toString(),
            verifiedStockCount: 10,
          },
          adminUser,
        ),
      ).rejects.toThrow(BadRequestException);
      expect(returnRepo.model.updateOne).not.toHaveBeenCalled();
      expect(inventoryRepo.restockAtomic).not.toHaveBeenCalled();
    });

    it('should reject MANUALLY_RESTOCKED when associated product does not exist', async () => {
      returnRepo.getOne.mockResolvedValue(mockReturnDoc);
      inventoryRepo.getOne.mockResolvedValue({
        sku: 'KB-RGB-01',
        variantId: '650000000000000000000061',
        productId: mockProductId,
      });
      productRepo.getOne.mockResolvedValue(null); // Product not found!

      await expect(
        service.reconcileRestockItem(
          adminUser.id,
          mockReturnId.toString(),
          'KB-RGB-01',
          {
            action: 'MANUALLY_RESTOCKED',
            notes: 'Physical count verified',
            auditReference: validAuditId.toString(),
            verifiedStockCount: 10,
          },
          adminUser,
        ),
      ).rejects.toThrow(BadRequestException);
      expect(returnRepo.model.updateOne).not.toHaveBeenCalled();
      expect(inventoryRepo.restockAtomic).not.toHaveBeenCalled();
    });

    it('should reject MANUALLY_RESTOCKED when SKU is absent from product variants', async () => {
      returnRepo.getOne.mockResolvedValue(mockReturnDoc);
      inventoryRepo.getOne.mockResolvedValue({
        sku: 'KB-RGB-01',
        variantId: '650000000000000000000061',
        productId: mockProductId,
      });
      productRepo.getOne.mockResolvedValue({
        _id: mockProductId,
        variants: [
          {
            _id: new Types.ObjectId('650000000000000000000062'),
            sku: 'ANOTHER-SKU-ONLY',
            isActive: true,
          },
        ],
      });

      await expect(
        service.reconcileRestockItem(
          adminUser.id,
          mockReturnId.toString(),
          'KB-RGB-01',
          {
            action: 'MANUALLY_RESTOCKED',
            notes: 'Physical count verified',
            auditReference: validAuditId.toString(),
            verifiedStockCount: 10,
          },
          adminUser,
        ),
      ).rejects.toThrow(BadRequestException);
      expect(returnRepo.model.updateOne).not.toHaveBeenCalled();
      expect(inventoryRepo.restockAtomic).not.toHaveBeenCalled();
    });

    it('should reject MANUALLY_RESTOCKED when product variant isActive is false', async () => {
      returnRepo.getOne.mockResolvedValue(mockReturnDoc);
      inventoryRepo.getOne.mockResolvedValue({
        sku: 'KB-RGB-01',
        variantId: '650000000000000000000061',
        productId: mockProductId,
      });
      productRepo.getOne.mockResolvedValue({
        _id: mockProductId,
        variants: [
          {
            _id: new Types.ObjectId('650000000000000000000061'),
            sku: 'KB-RGB-01',
            isActive: false, // Inactive variant!
          },
        ],
      });

      await expect(
        service.reconcileRestockItem(
          adminUser.id,
          mockReturnId.toString(),
          'KB-RGB-01',
          {
            action: 'MANUALLY_RESTOCKED',
            notes: 'Physical count verified',
            auditReference: validAuditId.toString(),
            verifiedStockCount: 10,
          },
          adminUser,
        ),
      ).rejects.toThrow(BadRequestException);
      expect(returnRepo.model.updateOne).not.toHaveBeenCalled();
      expect(inventoryRepo.restockAtomic).not.toHaveBeenCalled();
    });

    it('should reject MANUALLY_RESTOCKED when product variant ID differs from Inventory.variantId', async () => {
      returnRepo.getOne.mockResolvedValue(mockReturnDoc);
      inventoryRepo.getOne.mockResolvedValue({
        sku: 'KB-RGB-01',
        variantId: '650000000000000000000061',
        productId: mockProductId,
      });
      productRepo.getOne.mockResolvedValue({
        _id: mockProductId,
        variants: [
          {
            _id: new Types.ObjectId('650000000000000000000099'), // Mismatched ID!
            sku: 'KB-RGB-01',
            isActive: true,
          },
        ],
      });

      await expect(
        service.reconcileRestockItem(
          adminUser.id,
          mockReturnId.toString(),
          'KB-RGB-01',
          {
            action: 'MANUALLY_RESTOCKED',
            notes: 'Physical count verified',
            auditReference: validAuditId.toString(),
            verifiedStockCount: 10,
          },
          adminUser,
        ),
      ).rejects.toThrow(BadRequestException);
      expect(returnRepo.model.updateOne).not.toHaveBeenCalled();
      expect(inventoryRepo.restockAtomic).not.toHaveBeenCalled();
    });

    it('should reject MANUALLY_RESTOCKED when inventory productId does not match return item productId', async () => {
      returnRepo.getOne.mockResolvedValue(mockReturnDoc);
      inventoryRepo.getOne.mockResolvedValue({
        sku: 'KB-RGB-01',
        variantId: '650000000000000000000061',
        productId: new Types.ObjectId('650000000000000000000999'), // Inconsistent with return item!
      });

      await expect(
        service.reconcileRestockItem(
          adminUser.id,
          mockReturnId.toString(),
          'KB-RGB-01',
          {
            action: 'MANUALLY_RESTOCKED',
            notes: 'Physical count verified',
            auditReference: validAuditId.toString(),
            verifiedStockCount: 10,
          },
          adminUser,
        ),
      ).rejects.toThrow(BadRequestException);
      expect(returnRepo.model.updateOne).not.toHaveBeenCalled();
      expect(inventoryRepo.restockAtomic).not.toHaveBeenCalled();
    });

    it('should successfully reconcile retired SKU to RETIRED_VARIANT_CUSTODY without modifying available stock', async () => {
      returnRepo.getOne.mockResolvedValue(mockReturnDoc);
      returnRepo.model.updateOne.mockResolvedValue({ modifiedCount: 1 });

      const result = await service.reconcileRestockItem(
        adminUser.id,
        mockReturnId.toString(),
        'KB-RGB-01',
        {
          action: 'RETIRED_CUSTODY',
          notes: 'Item placed in quarantine shelf',
        },
        adminUser,
      );

      expect(result.success).toBe(true);
      expect(result.restockStatus).toBe(ReturnItemRestockStatusEnum.RETIRED_VARIANT_CUSTODY);
      expect(inventoryRepo.restockAtomic).not.toHaveBeenCalled();
      expect(inventoryRepo.updateOne).not.toHaveBeenCalled();
    });

    it('should successfully reconcile item to DISCARDED without modifying available stock', async () => {
      returnRepo.getOne.mockResolvedValue(mockReturnDoc);
      returnRepo.model.updateOne.mockResolvedValue({ modifiedCount: 1 });

      const result = await service.reconcileRestockItem(
        adminUser.id,
        mockReturnId.toString(),
        'KB-RGB-01',
        {
          action: 'DISCARD',
          notes: 'Destroyed damaged physical unit',
        },
        adminUser,
      );

      expect(result.success).toBe(true);
      expect(result.restockStatus).toBe(ReturnItemRestockStatusEnum.DISCARDED);
      expect(inventoryRepo.restockAtomic).not.toHaveBeenCalled();
      expect(inventoryRepo.updateOne).not.toHaveBeenCalled();
    });
  });
});

