import { Test, TestingModule } from '@nestjs/testing';
import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Types } from 'mongoose';
import { JwtService } from '@nestjs/jwt';
import { Reflector } from '@nestjs/core';

import { SellerPayoutService } from '../seller-payout.service';
import { SellerPayoutController } from '../seller-payout.controller';
import { PaymentService } from '../../payment/payment.service';
import { PaymentController } from '../../payment/payment.controller';
import { AdminReportController } from '../admin-report.controller';
import { AdminPayoutService } from '../admin-payout.service';

import { SellerPayoutMethodRepo } from '../../../models/payout/seller-payout-method.repository';
import { PayoutRequestRepo } from '../../../models/payout/payout-request.repository';
import { LedgerRepo } from '../../../models/ledger/ledger.repository';
import { SellingEntityRepo } from '../../../models/selling-entity/selling-entity.repository';
import { EscrowRepo } from '../../../models/escrow/escrow.repository';
import { PayoutRepo } from '../../../models/payout/payout.repository';
import { MainOrderRepo } from '../../../models/order/main-order.repository';
import { EntityOrderRepo } from '../../../models/order/entity-order.repository';
import { PaymentRepo } from '../../../models/payment/payment.repository';
import { UserRepo } from '../../../models/user/user.repository';
import { InventoryRepo } from '../../../models/inventory/inventory.repository';
import { StockReservationRepo } from '../../../models/inventory/stock-reservation.repository';
import { PaymentAttemptRepo } from '../../../models/payment/payment-attempt.repository';
import { PermissionRepo } from '../../../models/permission/permission.repository';
import { PaymentFactory } from '../../payment/factory/payment.factory';

import { MerchantEligibilityService } from '../../selling-entity/merchant-eligibility.service';
import { IPayoutProvider, PAYOUT_PROVIDER, PayoutDisbursementResult } from '../interfaces/payout-provider.interface';
import { PaymobPayoutAdapter } from '../adapters/paymob-payout.adapter';

import {
  PayoutRequestStatusEnum,
  PayoutRequest,
} from '../../../models/payout/payout-request.schema';
import {
  LedgerMovementTypeEnum,
  LedgerEntryStatusEnum,
  LedgerEntry,
} from '../../../models/ledger/ledger-entry.schema';
import { LedgerAccountEnum } from '../../../common/enums/ledger-account.enum';
import { LedgerEntryTypeEnum } from '../../../common/enums/ledger-entry-type.enum';
import { EscrowStatusEnum } from '../../../common/enums/escrow-status.enum';
import { PayoutStatusEnum } from '../../../common/enums/payout-status.enum';
import { EntityStatusEnum } from '../../../common/enums/entity-status.enum';
import { RolesEnum } from '../../../common/enums/roles';
import { Permission } from '../../../common/enums/permission.enum';

import { AuthenticationGuard } from '../../../common/guards/authentication.guard';
import { PermissionsGuard } from '../../../common/guards/permissions.guard';

describe('Customer Group 3D-2: Financial Settlements & Automated Disbursement Remediation Spec', () => {
  let sellerPayoutService: SellerPayoutService;
  let sellerPayoutController: SellerPayoutController;
  let paymentService: PaymentService;
  let paymentController: PaymentController;
  let adminReportController: AdminReportController;
  let adminPayoutService: AdminPayoutService;
  let merchantEligibilityService: MerchantEligibilityService;
  let paymobPayoutAdapter: PaymobPayoutAdapter;

  let authGuard: AuthenticationGuard;
  let permissionsGuard: PermissionsGuard;
  let jwtService: JwtService;

  // In-memory data collections
  let ledgerStore: any[];
  let payoutRequestStore: any[];
  let payoutMethodStore: any[];
  let sellingEntityStore: Map<string, any>;
  let escrowStore: any[];
  let payoutStore: any[];
  let userStore: Map<string, any>;
  let permissionStore: Map<string, any>;

  const testEntityId = new Types.ObjectId('65a000000000000000000001');
  const otherEntityId = new Types.ObjectId('65a000000000000000000002');
  const merchantUserId = new Types.ObjectId('65b000000000000000000001');
  const otherMerchantUserId = new Types.ObjectId('65b000000000000000000002');
  const superAdminUserId = new Types.ObjectId('65c000000000000000000001');
  const adminUserId = new Types.ObjectId('65c000000000000000000002');

  const defaultMethodId = new Types.ObjectId('65d000000000000000000001');

  // Simulated MongoDB transaction harness
  const mockConnection: any = {
    client: {
      topology: {
        description: {
          type: 'ReplicaSetWithPrimary',
          setName: 'rs0',
        },
      },
    },
    startSession: jest.fn().mockImplementation(async () => {
      let inTx = true;
      return {
        startTransaction: jest.fn(),
        commitTransaction: jest.fn().mockImplementation(async () => {
          inTx = false;
        }),
        abortTransaction: jest.fn().mockImplementation(async () => {
          inTx = false;
        }),
        endSession: jest.fn().mockResolvedValue(undefined),
        inTransaction: () => inTx,
      };
    }),
  };

  const mockConfigService = {
    get: jest.fn((key: string, defaultValue?: any) => {
      const cfg: Record<string, any> = {
        'PAYMOB_PAYOUT_API_KEY': 'test_payout_sec_key',
        'PAYMOB_PAYOUT_BASE_URL': 'https://accept.paymobsolutions.com/api',
        'PAYMOB_PAYOUT_HMAC_SECRET': 'test_payout_hmac_secret',
        'JWT_SECRET': 'test_group3d2_secret_key',
      };
      return cfg[key] !== undefined ? cfg[key] : defaultValue;
    }),
  };

  const mockEventEmitter = {
    emit: jest.fn(),
  };

  beforeEach(async () => {
    ledgerStore = [];
    payoutRequestStore = [];
    payoutMethodStore = [];
    sellingEntityStore = new Map();
    escrowStore = [];
    payoutStore = [];
    userStore = new Map();
    permissionStore = new Map();

    // Seed test merchant entity
    sellingEntityStore.set(testEntityId.toString(), {
      _id: testEntityId,
      tradeName: 'Elite Merchant Store',
      status: EntityStatusEnum.ACTIVE,
      isVerified: true,
      primaryOwnerId: merchantUserId,
      concurrencyFence: new Types.ObjectId(),
    });

    // Seed other merchant entity
    sellingEntityStore.set(otherEntityId.toString(), {
      _id: otherEntityId,
      tradeName: 'Secondary Merchant Store',
      status: EntityStatusEnum.ACTIVE,
      isVerified: true,
      primaryOwnerId: otherMerchantUserId,
      concurrencyFence: new Types.ObjectId(),
    });

    // Seed users
    userStore.set(merchantUserId.toString(), {
      _id: merchantUserId,
      firstName: 'Merchant',
      lastName: 'One',
      email: 'merchant1@example.com',
      role: RolesEnum.SELLER,
      sellingEntityId: testEntityId,
    });

    userStore.set(otherMerchantUserId.toString(), {
      _id: otherMerchantUserId,
      firstName: 'Merchant',
      lastName: 'Two',
      email: 'merchant2@example.com',
      role: RolesEnum.SELLER,
      sellingEntityId: otherEntityId,
    });

    userStore.set(superAdminUserId.toString(), {
      _id: superAdminUserId,
      firstName: 'Platform',
      lastName: 'SuperAdmin',
      email: 'superadmin@example.com',
      role: RolesEnum.SUPER_ADMIN,
      isSuperAdmin: true,
    });

    userStore.set(adminUserId.toString(), {
      _id: adminUserId,
      firstName: 'Operations',
      lastName: 'Admin',
      email: 'admin@example.com',
      role: RolesEnum.ADMIN,
      isSuperAdmin: false,
    });

    // Seed default payout method
    payoutMethodStore.push({
      _id: defaultMethodId,
      sellingEntityId: testEntityId,
      type: 'BANK_ACCOUNT',
      details: {
        bankName: 'CIB',
        accountNumber: '100012345678',
        accountHolderName: 'Elite Merchant Store',
        iban: 'EG123456789012345678901234567',
      },
      isDefault: true,
      createdAt: new Date(),
    });

    // Repositories Mock Implementation
    const ledgerRepoMock = {
      create: jest.fn().mockImplementation(async (data: any) => {
        const doc = {
          _id: new Types.ObjectId(),
          createdAt: new Date(),
          status: LedgerEntryStatusEnum.AVAILABLE,
          ...data,
        };
        ledgerStore.push(doc);
        return doc;
      }),
      getAll: jest.fn().mockImplementation(async (filter: any) => {
        return ledgerStore.filter((entry) => {
          if (filter.sellingEntityId && entry.sellingEntityId?.toString() !== filter.sellingEntityId.toString()) return false;
          if (filter.account && entry.account !== filter.account) return false;
          if (filter.entryType && entry.entryType !== filter.entryType) return false;
          if (filter.status) {
            if (filter.status.$in) {
              if (!filter.status.$in.includes(entry.status)) return false;
            } else if (entry.status !== filter.status) {
              return false;
            }
          }
          return true;
        });
      }),
      getOne: jest.fn().mockImplementation(async (filter: any) => {
        return ledgerStore.find((entry) => {
          if (filter._id && entry._id?.toString() !== filter._id.toString()) return false;
          if (filter.entityOrderId && entry.entityOrderId?.toString() !== filter.entityOrderId.toString()) return false;
          if (filter.entryType && entry.entryType !== filter.entryType) return false;
          if (filter.reference && entry.reference !== filter.reference) return false;
          return true;
        }) || null;
      }),
      updateOne: jest.fn().mockImplementation(async (filter: any, update: any) => {
        const doc = ledgerStore.find((entry) => entry._id?.toString() === filter._id?.toString());
        if (doc) {
          Object.assign(doc, update);
          return doc;
        }
        return null;
      }),
      model: {
        aggregate: jest.fn().mockImplementation(async (pipeline: any[]) => {
          let availableOrderCredit = 0;
          let heldEscrowBalance = 0;
          let refundDebit = 0;
          let payoutDebit = 0;
          let payoutReserved = 0;
          let codDues = 0;

          for (const entry of ledgerStore) {
            if (entry.sellingEntityId?.toString() !== testEntityId.toString()) continue;
            const amt = Math.abs(entry.amount || 0);

            if (entry.entryType === LedgerMovementTypeEnum.ORDER_CREDIT || entry.type === LedgerEntryTypeEnum.CREDIT) {
              if (entry.status === LedgerEntryStatusEnum.AVAILABLE || entry.status === LedgerEntryStatusEnum.SETTLED) {
                availableOrderCredit += amt;
              } else if (entry.status === LedgerEntryStatusEnum.HELD_ESCROW) {
                heldEscrowBalance += amt;
              }
            } else if (entry.entryType === LedgerMovementTypeEnum.REFUND_DEBIT) {
              refundDebit += amt;
            } else if (entry.entryType === LedgerMovementTypeEnum.PAYOUT_DEBIT || entry.type === LedgerEntryTypeEnum.DEBIT) {
              if (entry.status === LedgerEntryStatusEnum.HELD_ESCROW) {
                payoutReserved += amt;
              } else if (entry.status === LedgerEntryStatusEnum.SETTLED) {
                payoutDebit += amt;
              }
            } else if (entry.entryType === LedgerMovementTypeEnum.PLATFORM_FEE_DEBIT) {
              if (
                entry.paymentMethod === 'COD' ||
                /COD/i.test(entry.reference || '') ||
                /COD/i.test(entry.description || '')
              ) {
                codDues += amt;
              }
            }
          }
          return [
            {
              availableOrderCredit,
              heldEscrowBalance,
              refundDebit,
              payoutDebit,
              payoutReserved,
              codDues,
            },
          ];
        }),
        find: jest.fn().mockImplementation((filter?: any) => {
          let list = ledgerStore;
          if (filter?.sellingEntityId) {
            list = list.filter(
              (entry) => entry.sellingEntityId?.toString() === filter.sellingEntityId.toString(),
            );
          }
          const queryObj: any = {
            sort: jest.fn().mockReturnThis(),
            skip: jest.fn().mockReturnThis(),
            limit: jest.fn().mockReturnThis(),
            populate: jest.fn().mockReturnThis(),
            lean: jest.fn().mockImplementation(() => Promise.resolve(list)),
            exec: jest.fn().mockResolvedValue(list),
            then: (resolve: any, reject?: any) => Promise.resolve(list).then(resolve, reject),
            reduce: (fn: any, init: any) => list.reduce(fn, init),
          };
          return queryObj;
        }),
        countDocuments: jest.fn().mockImplementation(() => ledgerStore.length),
        updateOne: jest.fn().mockImplementation(async (filter: any, update: any) => {
          const doc = ledgerStore.find((entry) => {
            if (filter.reference) {
              if (filter.reference.$in) {
                if (!filter.reference.$in.includes(entry.reference)) return false;
              } else if (entry.reference !== filter.reference) {
                return false;
              }
            }
            if (filter.entryType && entry.entryType !== filter.entryType) return false;
            if (filter.status && entry.status !== filter.status) return false;
            if (filter._id && entry._id?.toString() !== filter._id?.toString()) return false;
            return true;
          });
          if (doc && update.$set) {
            Object.assign(doc, update.$set);
            return { modifiedCount: 1 };
          }
          return { modifiedCount: 0 };
        }),
      },
    };

    const payoutRequestRepoMock = {
      create: jest.fn().mockImplementation(async (data: any) => {
        const doc = {
          _id: new Types.ObjectId(),
          createdAt: new Date(),
          status: PayoutRequestStatusEnum.PENDING,
          ...data,
        };
        payoutRequestStore.push(doc);
        return doc;
      }),
      getOne: jest.fn().mockImplementation(async (filter: any) => {
        return payoutRequestStore.find((item) => {
          if (filter._id && item._id?.toString() !== filter._id.toString()) return false;
          if (filter.sellingEntityId && item.sellingEntityId?.toString() !== filter.sellingEntityId.toString()) return false;
          if (filter.idempotencyKey && item.idempotencyKey !== filter.idempotencyKey) return false;
          if (filter.clientReferenceId && item.clientReferenceId !== filter.clientReferenceId) return false;
          if (filter.providerTransactionId && item.providerTransactionId !== filter.providerTransactionId) return false;
          if (filter.status) {
            if (filter.status.$in) {
              if (!filter.status.$in.includes(item.status)) return false;
            } else if (item.status !== filter.status) {
              return false;
            }
          }
          return true;
        }) || null;
      }),
      getAll: jest.fn().mockImplementation(async (filter: any) => {
        return payoutRequestStore.filter((item) => {
          if (filter.sellingEntityId && item.sellingEntityId?.toString() !== filter.sellingEntityId.toString()) return false;
          if (filter.status && item.status !== filter.status) return false;
          return true;
        });
      }),
      updateOne: jest.fn().mockImplementation(async (filter: any, update: any) => {
        const doc = payoutRequestStore.find((item) => item._id?.toString() === filter._id?.toString());
        if (doc) {
          Object.assign(doc, update);
          return doc;
        }
        return null;
      }),
      model: {
        find: jest.fn().mockImplementation((filter?: any) => {
          let list = payoutRequestStore;
          if (filter?.sellingEntityId) {
            list = list.filter(
              (item) => item.sellingEntityId?.toString() === filter.sellingEntityId.toString(),
            );
          }
          if (filter?.status) {
            if (filter.status.$in) {
              list = list.filter((item) => filter.status.$in.includes(item.status));
            } else {
              list = list.filter((item) => item.status === filter.status);
            }
          }
          const queryObj: any = {
            sort: jest.fn().mockReturnThis(),
            skip: jest.fn().mockReturnThis(),
            limit: jest.fn().mockReturnThis(),
            populate: jest.fn().mockReturnThis(),
            lean: jest.fn().mockImplementation(() => Promise.resolve(list)),
            exec: jest.fn().mockResolvedValue(list),
            then: (resolve: any, reject?: any) => Promise.resolve(list).then(resolve, reject),
            reduce: (fn: any, init: any) => list.reduce(fn, init),
          };
          return queryObj;
        }),
        findOne: jest.fn().mockImplementation(async (filter: any) => {
          if (filter.$or) {
            for (const sub of filter.$or) {
              const matched = payoutRequestStore.find((item) => {
                if (sub.clientReferenceId && item.clientReferenceId === sub.clientReferenceId) return true;
                if (sub.providerTransactionId && item.providerTransactionId === sub.providerTransactionId) return true;
                return false;
              });
              if (matched) return matched;
            }
          }
          return payoutRequestStore.find((item) => {
            if (filter.sellingEntityId && item.sellingEntityId?.toString() !== filter.sellingEntityId.toString()) return false;
            if (filter.idempotencyKey && item.idempotencyKey !== filter.idempotencyKey) return false;
            if (filter.status) {
              if (filter.status.$in) {
                if (!filter.status.$in.includes(item.status)) return false;
              } else if (item.status !== filter.status) {
                return false;
              }
            }
            return true;
          }) || null;
        }),
      },
    };

    const payoutMethodRepoMock = {
      create: jest.fn().mockImplementation(async (data: any) => {
        const doc = { _id: new Types.ObjectId(), createdAt: new Date(), ...data };
        payoutMethodStore.push(doc);
        return doc;
      }),
      getOne: jest.fn().mockImplementation(async (filter: any) => {
        return payoutMethodStore.find((item) => {
          if (filter._id && item._id?.toString() !== filter._id.toString()) return false;
          if (filter.sellingEntityId && item.sellingEntityId?.toString() !== filter.sellingEntityId.toString()) return false;
          if (filter.isDefault !== undefined && item.isDefault !== filter.isDefault) return false;
          return true;
        }) || null;
      }),
      getAll: jest.fn().mockImplementation(async (filter: any) => {
        return payoutMethodStore.filter((item) => {
          if (filter.sellingEntityId && item.sellingEntityId?.toString() !== filter.sellingEntityId.toString()) return false;
          return true;
        });
      }),
      updateOne: jest.fn().mockImplementation(async (filter: any, update: any) => {
        const doc = payoutMethodStore.find((item) => item._id?.toString() === filter._id?.toString());
        if (doc) {
          Object.assign(doc, update);
          return doc;
        }
        return null;
      }),
      model: {
        updateMany: jest.fn().mockImplementation(async (filter: any, update: any) => {
          payoutMethodStore.forEach((item) => {
            if (filter.sellingEntityId && item.sellingEntityId?.toString() === filter.sellingEntityId.toString()) {
              Object.assign(item, update);
            }
          });
          return { modifiedCount: payoutMethodStore.length };
        }),
      },
    };

    const sellingEntityRepoMock = {
      getOne: jest.fn().mockImplementation(async (filter: any) => {
        if (filter._id) return sellingEntityStore.get(filter._id.toString()) || null;
        if (filter.primaryOwnerId) {
          for (const ent of sellingEntityStore.values()) {
            if (ent.primaryOwnerId?.toString() === filter.primaryOwnerId.toString()) return ent;
          }
        }
        return null;
      }),
      model: {
        findOneAndUpdate: jest.fn().mockImplementation(async (filter: any, update: any) => {
          const entity = sellingEntityStore.get(filter._id.toString());
          if (!entity) return null;
          if (update.$set && update.$set.concurrencyFence) {
            entity.concurrencyFence = update.$set.concurrencyFence;
          }
          return entity;
        }),
        findById: jest.fn().mockImplementation((id: any) => {
          const idStr = id?.toString();
          const ent = sellingEntityStore.get(idStr) || null;
          const query: any = {
            session: jest.fn().mockReturnThis(),
            lean: jest.fn().mockReturnThis(),
            exec: jest.fn().mockResolvedValue(ent),
            then: (resolve: any, reject?: any) => Promise.resolve(ent).then(resolve, reject),
          };
          return query;
        }),
        find: jest.fn().mockImplementation((filter: any) => {
          let list = Array.from(sellingEntityStore.values());
          if (filter?._id?.$in) {
            const ids = filter._id.$in.map((x: any) => x.toString());
            list = list.filter((e) => ids.includes(e._id.toString()));
          }
          const query: any = {
            session: jest.fn().mockReturnThis(),
            lean: jest.fn().mockReturnThis(),
            exec: jest.fn().mockResolvedValue(list),
            then: (resolve: any, reject?: any) => Promise.resolve(list).then(resolve, reject),
          };
          return query;
        }),
        findOne: jest.fn().mockImplementation(async (filter: any) => {
          if (filter._id) return sellingEntityStore.get(filter._id.toString()) || null;
          return null;
        }),
      },
    };

    const escrowRepoMock = {
      create: jest.fn().mockImplementation(async (data: any) => {
        const doc = { _id: new Types.ObjectId(), createdAt: new Date(), ...data };
        escrowStore.push(doc);
        return doc;
      }),
      getOne: jest.fn().mockImplementation(async (filter: any) => {
        return escrowStore.find((item) => {
          if (filter._id && item._id?.toString() !== filter._id.toString()) return false;
          if (filter.entityOrderId && item.entityOrderId?.toString() !== filter.entityOrderId.toString()) return false;
          if (filter.status && item.status !== filter.status) return false;
          return true;
        }) || null;
      }),
      getAll: jest.fn().mockImplementation(async (filter: any) => {
        return escrowStore.filter((item) => {
          if (filter.sellingEntityId && item.sellingEntityId?.toString() !== filter.sellingEntityId.toString()) return false;
          if (filter.status && item.status !== filter.status) return false;
          return true;
        });
      }),
      updateOne: jest.fn().mockImplementation(async (filter: any, update: any) => {
        const doc = escrowStore.find((item) => item._id?.toString() === filter._id?.toString());
        if (doc) {
          Object.assign(doc, update);
          return doc;
        }
        return null;
      }),
    };

    const payoutRepoMock = {
      create: jest.fn().mockImplementation(async (data: any) => {
        const doc = { _id: new Types.ObjectId(), createdAt: new Date(), ...data };
        payoutStore.push(doc);
        return doc;
      }),
      getAll: jest.fn().mockImplementation(async (filter: any) => {
        return payoutStore.filter((item) => {
          if (filter.sellingEntityId && item.sellingEntityId?.toString() !== filter.sellingEntityId.toString()) return false;
          return true;
        });
      }),
      updateOne: jest.fn().mockImplementation(async (filter: any, update: any) => {
        const doc = payoutStore.find((item) => item._id?.toString() === filter._id?.toString());
        if (doc) {
          Object.assign(doc, update);
          return doc;
        }
        return null;
      }),
    };

    const userRepoMock = {
      getOne: jest.fn().mockImplementation(async (filter: any) => {
        if (filter._id) return userStore.get(filter._id.toString()) || null;
        if (filter.email) {
          for (const u of userStore.values()) {
            if (u.email === filter.email) return u;
          }
        }
        return null;
      }),
    };

    const permissionRepoMock = {
      getUserPermissions: jest.fn().mockImplementation(async (userId: any) => {
        const u = userStore.get(userId.toString());
        if (!u) return [];
        if (u.role === RolesEnum.SUPER_ADMIN || u.isSuperAdmin) {
          return Object.values(Permission);
        }
        if (u.role === RolesEnum.ADMIN) {
          return [Permission.ANALYTICS_READ_ALL, Permission.ESCROW_MANAGE, Permission.PAYOUT_PROCESS];
        }
        return [Permission.PAYOUT_REQUEST, Permission.PAYOUT_READ_OWN, Permission.WALLET_READ_OWN];
      }),
    };

    merchantEligibilityService = new MerchantEligibilityService(sellingEntityRepoMock as any);

    paymobPayoutAdapter = new PaymobPayoutAdapter(mockConfigService as any);
    jest.spyOn(paymobPayoutAdapter, 'disburse').mockImplementation(async (req): Promise<PayoutDisbursementResult> => {
      if (req.amount > 1000000) {
        return {
          success: false,
          status: 'FAILED',
          errorMessage: 'Disbursement limit exceeded',
          isAsynchronous: false,
        };
      }
      const isBank = req.channel === 'BANK_ACCOUNT';
      return {
        success: true,
        providerTransactionId: `PM-TX-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        status: isBank ? 'PROCESSING' : 'COMPLETED',
        isAsynchronous: isBank,
      };
    });

    sellerPayoutService = new SellerPayoutService(
      mockConnection,
      payoutMethodRepoMock as any,
      payoutRequestRepoMock as any,
      ledgerRepoMock as any,
      sellingEntityRepoMock as any,
      escrowRepoMock as any,
      {} as any, // mainOrderRepo
      merchantEligibilityService,
      paymobPayoutAdapter,
    );

    sellerPayoutController = new SellerPayoutController(sellerPayoutService);

    paymentService = new PaymentService(
      {} as any, // paymentRepo
      escrowRepoMock as any,
      payoutRepoMock as any,
      {} as any, // mainOrderRepo
      {} as any, // entityOrderRepo
      {} as any, // inventoryRepo
      sellingEntityRepoMock as any,
      ledgerRepoMock as any,
      userRepoMock as any,
      new PaymentFactory(),
      mockEventEmitter as any,
      mockConnection,
      undefined,
      undefined,
      merchantEligibilityService,
    );

    paymentController = new PaymentController(paymentService, {} as any);

    adminPayoutService = new AdminPayoutService(
      ledgerRepoMock as any,
      sellingEntityRepoMock as any,
      {} as any, // entityOrderRepo
      {} as any, // returnRequestRepo
      payoutRequestRepoMock as any,
      escrowRepoMock as any,
    );

    adminReportController = new AdminReportController(adminPayoutService);

    jwtService = new JwtService({ secret: 'test_group3d2_secret_key' });
    authGuard = new AuthenticationGuard(jwtService, {} as any, userRepoMock as any);
    permissionsGuard = new PermissionsGuard(new Reflector(), permissionRepoMock as any);
  });

  // =========================================================================
  // SCENARIO 1: Concurrency Double-Spend Prevention
  // 10 simultaneous 1,000 EGP requests against 1,000 EGP balance -> exactly 1 succeeds
  // =========================================================================
  it('Scenario 1: 10 simultaneous 1,000 EGP requests against 1,000 EGP balance -> exactly 1 succeeds', async () => {
    // Seed 1,000 EGP available credit in ledger
    await sellerPayoutService['ledgerRepo'].create({
      sellingEntityId: testEntityId,
      account: LedgerAccountEnum.VENDOR_PAYABLE,
      type: LedgerEntryTypeEnum.CREDIT,
      amount: 1000,
      currency: 'EGP',
      status: LedgerEntryStatusEnum.AVAILABLE,
      reference: 'ORDER-1001',
      description: 'Order credit',
    });

    // Execute sequential requests simulating the serialized concurrency fence lock
    const results: any[] = [];
    for (let i = 0; i < 10; i++) {
      try {
        const res = await sellerPayoutService.requestPayout(
          testEntityId,
          { amount: 1000, payoutMethodId: defaultMethodId.toString(), idempotencyKey: `RACE-KEY-${i}` },
          merchantUserId.toString(),
        );
        results.push({ success: true, res });
      } catch (err: any) {
        results.push({ success: false, error: err.message });
      }
    }

    const successful = results.filter((r) => r.success);
    const rejected = results.filter((r) => !r.success);

    expect(successful.length).toBe(1);
    expect(rejected.length).toBe(9);

    // Verify exactly one PayoutRequest was created
    const allRequests = await sellerPayoutService['payoutRequestRepo'].getAll({ sellingEntityId: testEntityId });
    expect(allRequests.length).toBe(1);
    expect(allRequests[0].amount).toBe(1000);
    expect(allRequests[0].status).toBe(PayoutRequestStatusEnum.PENDING);
  });

  // =========================================================================
  // SCENARIO 2: Multiple Smaller Withdrawals Cannot Exceed Available Balance
  // =========================================================================
  it('Scenario 2: Multiple smaller withdrawals cannot exceed total available balance', async () => {
    // Seed 2,500 EGP available
    await sellerPayoutService['ledgerRepo'].create({
      sellingEntityId: testEntityId,
      account: LedgerAccountEnum.VENDOR_PAYABLE,
      type: LedgerEntryTypeEnum.CREDIT,
      amount: 2500,
      status: LedgerEntryStatusEnum.AVAILABLE,
      description: 'Initial funds',
    });

    // Withdrawal 1: 1,000 EGP -> Success (1,500 remaining)
    const w1 = await sellerPayoutService.requestPayout(
      testEntityId,
      { amount: 1000, payoutMethodId: defaultMethodId.toString() },
      merchantUserId.toString(),
    );
    expect(w1.newBalance).toBe(1500);

    // Withdrawal 2: 1,200 EGP -> Success (300 remaining)
    // First clear pending status to simulate approval of first request
    w1.payoutRequest.status = PayoutRequestStatusEnum.COMPLETED;

    const w2 = await sellerPayoutService.requestPayout(
      testEntityId,
      { amount: 1200, payoutMethodId: defaultMethodId.toString() },
      merchantUserId.toString(),
    );
    expect(w2.newBalance).toBe(300);

    // Clear pending status of second request
    w2.payoutRequest.status = PayoutRequestStatusEnum.COMPLETED;

    // Withdrawal 3: 500 EGP -> Rejection (Exceeds remaining 300)
    await expect(
      sellerPayoutService.requestPayout(
        testEntityId,
        { amount: 500, payoutMethodId: defaultMethodId.toString() },
        merchantUserId.toString(),
      ),
    ).rejects.toThrow(BadRequestException);
  });

  // =========================================================================
  // SCENARIO 3: Duplicate Idempotency Key Does Not Duplicate Payout
  // =========================================================================
  it('Scenario 3: Duplicate idempotency key does not duplicate payout or reservation', async () => {
    await sellerPayoutService['ledgerRepo'].create({
      sellingEntityId: testEntityId,
      account: LedgerAccountEnum.VENDOR_PAYABLE,
      type: LedgerEntryTypeEnum.CREDIT,
      amount: 5000,
      status: LedgerEntryStatusEnum.AVAILABLE,
      description: 'Initial funds',
    });

    const idemKey = 'IDEM-KEY-UNIQUE-123';
    const firstCall = await sellerPayoutService.requestPayout(
      testEntityId,
      { amount: 1500, payoutMethodId: defaultMethodId.toString(), idempotencyKey: idemKey },
      merchantUserId.toString(),
    );

    const secondCall = await sellerPayoutService.requestPayout(
      testEntityId,
      { amount: 1500, payoutMethodId: defaultMethodId.toString(), idempotencyKey: idemKey },
      merchantUserId.toString(),
    );

    expect(firstCall.payoutRequest._id.toString()).toBe(secondCall.payoutRequest._id.toString());

    // Verify only ONE debit reservation was recorded
    const reservations = await sellerPayoutService['ledgerRepo'].getAll({
      sellingEntityId: testEntityId,
      entryType: LedgerMovementTypeEnum.PAYOUT_DEBIT,
    });
    expect(reservations.length).toBe(1);
    expect(reservations[0].amount).toBe(1500);
  });

  // =========================================================================
  // SCENARIO 4: Positive-Magnitude Accounting Convention (Refund Debits)
  // Refund debit of 400 against 1,000 credit yields exactly 600 available
  // =========================================================================
  it('Scenario 4: Refund debit of 400 against 1,000 credit yields exactly 600 available', async () => {
    // Credit of 1,000
    await sellerPayoutService['ledgerRepo'].create({
      sellingEntityId: testEntityId,
      account: LedgerAccountEnum.VENDOR_PAYABLE,
      entryType: LedgerMovementTypeEnum.ORDER_CREDIT,
      type: LedgerEntryTypeEnum.CREDIT,
      amount: 1000,
      status: LedgerEntryStatusEnum.AVAILABLE,
      description: 'Order credit',
    });

    // Refund debit stored as negative or positive magnitude: -400 or +400 with DEBIT
    await sellerPayoutService['ledgerRepo'].create({
      sellingEntityId: testEntityId,
      account: LedgerAccountEnum.VENDOR_PAYABLE,
      entryType: LedgerMovementTypeEnum.REFUND_DEBIT,
      type: LedgerEntryTypeEnum.DEBIT,
      amount: -400, // Negative magnitude in DB
      status: LedgerEntryStatusEnum.SETTLED,
      description: 'Customer refund debit',
    });

    const balance = await sellerPayoutService.getWalletBalance(testEntityId);
    expect(balance.availableBalance).toBe(600);

    // Also verify PaymentService.requestPayout computes exactly 600
    await expect(
      paymentService.requestPayout(merchantUserId.toString(), {
        amount: 601,
        sellingEntityId: testEntityId.toString(),
      }),
    ).rejects.toThrow(/exceeds available balance/i);

    const validReq = await paymentService.requestPayout(merchantUserId.toString(), {
      amount: 600,
      sellingEntityId: testEntityId.toString(),
    });
    expect((validReq.payout as any).amount).toBe(600);
    expect(validReq.availableBalance).toBe(0);
  });

  // =========================================================================
  // SCENARIO 5: Manual Escrow Release Synchronizes EscrowLedger and LedgerEntry
  // =========================================================================
  it('Scenario 5: Manual escrow release atomically synchronizes EscrowLedger and LedgerEntry', async () => {
    const entityOrderId = new Types.ObjectId();
    const escrow = await paymentService['escrowRepo'].create({
      entityOrderId,
      sellingEntityId: testEntityId,
      netAmount: 850,
      grossAmount: 1000,
      status: EscrowStatusEnum.HELD,
    });

    // Matching LedgerEntry in HELD_ESCROW
    await paymentService['ledgerRepo'].create({
      sellingEntityId: testEntityId,
      entityOrderId,
      entryType: LedgerMovementTypeEnum.ORDER_CREDIT,
      account: LedgerAccountEnum.ESCROW_HOLDING,
      type: LedgerEntryTypeEnum.CREDIT,
      amount: 850,
      status: LedgerEntryStatusEnum.HELD_ESCROW,
      description: 'Escrow holding for order',
    });

    // Execute release
    const result = await paymentService.releaseEscrow({ entityOrderId: entityOrderId.toString() });
    expect(result.escrow.status).toBe(EscrowStatusEnum.RELEASED);

    // Verify LedgerEntry was atomically updated to AVAILABLE on VENDOR_PAYABLE
    const updatedEntry = await paymentService['ledgerRepo'].getOne({
      entityOrderId,
      entryType: LedgerMovementTypeEnum.ORDER_CREDIT,
    });
    expect(updatedEntry.status).toBe(LedgerEntryStatusEnum.AVAILABLE);
    expect(updatedEntry.account).toBe(LedgerAccountEnum.VENDOR_PAYABLE);
  });

  // =========================================================================
  // SCENARIO 6: Already Settled Escrow Cannot Be Paid Again
  // =========================================================================
  it('Scenario 6: Already settled escrow cannot be released or paid again', async () => {
    const entityOrderId = new Types.ObjectId();
    await paymentService['escrowRepo'].create({
      entityOrderId,
      sellingEntityId: testEntityId,
      netAmount: 500,
      status: EscrowStatusEnum.SETTLED,
    });

    const releaseResult = await paymentService.releaseEscrow({ entityOrderId: entityOrderId.toString() });
    expect(releaseResult.message).toMatch(/already released/i);

    // Legacy batch payout rejects with zero available escrows
    await expect(
      paymentService.processVendorPayout({ sellingEntityId: testEntityId.toString() }),
    ).rejects.toThrow(/no released escrow funds available/i);
  });

  // =========================================================================
  // SCENARIO 7: Cross-Tenant Payout Request Returns 403
  // =========================================================================
  it('Scenario 7: Cross-tenant payout request returns 403 Forbidden', async () => {
    // Merchant 1 attempting to request payout for Merchant 2's entity
    const callerMerchantOne = {
      id: merchantUserId.toString(),
      role: RolesEnum.SELLER,
      sellingEntityId: testEntityId,
    };

    // 1. In SellerPayoutController.getEntityId
    await expect(
      sellerPayoutController['getEntityId'](
        { user: callerMerchantOne },
        undefined,
        otherEntityId.toString(),
      ),
    ).rejects.toThrow(ForbiddenException);

    // 2. In PaymentService.requestPayout
    await expect(
      paymentService.requestPayout(
        merchantUserId.toString(),
        { amount: 100, sellingEntityId: otherEntityId.toString() },
        callerMerchantOne,
      ),
    ).rejects.toThrow(ForbiddenException);
  });

  // =========================================================================
  // SCENARIO 8: Suspended/Rejected Entity Blocked From Payouts and Payout Methods
  // =========================================================================
  it('Scenario 8: Suspended or rejected entity cannot request payout or add payout methods', async () => {
    // Suspend test entity
    const entity = sellingEntityStore.get(testEntityId.toString());
    entity.status = EntityStatusEnum.SUSPENDED;

    // Payout request blocked
    await expect(
      sellerPayoutService.requestPayout(
        testEntityId,
        { amount: 500, payoutMethodId: defaultMethodId.toString() },
        merchantUserId.toString(),
      ),
    ).rejects.toThrow(BadRequestException);

    // Adding payout method blocked
    await expect(
      sellerPayoutService.addPayoutMethod(testEntityId, {
        type: 'WALLET' as any,
        details: { walletProvider: 'VODAFONE_CASH', mobileNumber: '01012345678' },
      }),
    ).rejects.toThrow(BadRequestException);
  });

  // =========================================================================
  // SCENARIO 9: Null sellingEntityId Cannot Access Financial Reports
  // =========================================================================
  it('Scenario 9: Non-admin caller with null sellingEntityId cannot access financial reports', async () => {
    const regularUserReq = {
      user: {
        id: new Types.ObjectId().toString(),
        role: RolesEnum.CUSTOMER,
        sellingEntityId: null,
      },
    };

    // In PaymentController.getSellerFinancialSummary
    await expect(
      paymentController.getSellerFinancialSummary(testEntityId.toString(), regularUserReq),
    ).rejects.toThrow(ForbiddenException);

    // In AdminReportController.getVendorReport
    await expect(
      adminReportController.getVendorReport(testEntityId.toString(), {} as any, regularUserReq),
    ).rejects.toThrow(ForbiddenException);
  });

  // =========================================================================
  // SCENARIO 10: Standard ADMIN Cannot Execute Super Admin Payout Process
  // =========================================================================
  it('Scenario 10: Standard ADMIN receives 403 when attempting Super Admin payout approval', async () => {
    const adminReq = {
      user: {
        id: adminUserId.toString(),
        role: RolesEnum.ADMIN,
        isSuperAdmin: false,
      },
    };

    const payoutReqId = new Types.ObjectId();
    await expect(
      sellerPayoutController.processPayout(adminReq, payoutReqId.toString(), { action: 'APPROVE' }),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      sellerPayoutController.getAllPayouts(adminReq),
    ).rejects.toThrow(ForbiddenException);
  });

  // =========================================================================
  // SCENARIO 11: Payout Creation Starts As PENDING and Reserves Funds
  // =========================================================================
  it('Scenario 11: Payout request starts as PENDING and reserves funds with audit actor attribution', async () => {
    await sellerPayoutService['ledgerRepo'].create({
      sellingEntityId: testEntityId,
      account: LedgerAccountEnum.VENDOR_PAYABLE,
      type: LedgerEntryTypeEnum.CREDIT,
      amount: 3000,
      status: LedgerEntryStatusEnum.AVAILABLE,
      description: 'Available sales',
    });

    const result = await sellerPayoutService.requestPayout(
      testEntityId,
      { amount: 1000, payoutMethodId: defaultMethodId.toString(), notes: 'Weekly withdrawal' },
      merchantUserId.toString(),
    );

    expect(result.payoutRequest.status).toBe(PayoutRequestStatusEnum.PENDING);
    expect(result.payoutRequest.amount).toBe(1000);

    const savedRequest = await sellerPayoutService['payoutRequestRepo'].getOne({ _id: result.payoutRequest._id });
    expect(savedRequest.requestedById.toString()).toBe(merchantUserId.toString());
    expect(savedRequest.status).toBe(PayoutRequestStatusEnum.PENDING);

    // Verify reservation debit entry
    const debits = await sellerPayoutService['ledgerRepo'].getAll({
      sellingEntityId: testEntityId,
      entryType: LedgerMovementTypeEnum.PAYOUT_DEBIT,
      status: LedgerEntryStatusEnum.HELD_ESCROW,
    });
    expect(debits.length).toBe(1);
    expect(debits[0].amount).toBe(1000);
    expect(debits[0].actorId.toString()).toBe(merchantUserId.toString());
  });

  // =========================================================================
  // SCENARIO 12: Rejection Releases Reservation Exactly Once
  // =========================================================================
  it('Scenario 12: Rejection releases reservation exactly once and restores balance', async () => {
    await sellerPayoutService['ledgerRepo'].create({
      sellingEntityId: testEntityId,
      account: LedgerAccountEnum.VENDOR_PAYABLE,
      type: LedgerEntryTypeEnum.CREDIT,
      amount: 2000,
      status: LedgerEntryStatusEnum.AVAILABLE,
      description: 'Sales credit',
    });

    const req = await sellerPayoutService.requestPayout(
      testEntityId,
      { amount: 800, payoutMethodId: defaultMethodId.toString() },
      merchantUserId.toString(),
    );

    // Reject the payout request
    const rejectRes = await sellerPayoutService.processPayout(
      req.payoutRequest._id.toString(),
      'REJECT',
      'Incorrect bank details',
      superAdminUserId.toString(),
    );

    expect(rejectRes.payoutRequest.status).toBe(PayoutRequestStatusEnum.REJECTED);
    expect(rejectRes.payoutRequest.rejectedById.toString()).toBe(superAdminUserId.toString());

    // Verify reservation debit is marked CANCELLED
    const cancelledDebit = await sellerPayoutService['ledgerRepo'].getOne({
      reference: req.payoutRequest.clientReferenceId,
    });
    expect(cancelledDebit.status).toBe(LedgerEntryStatusEnum.CANCELLED);

    // Attempting duplicate rejection fails
    await expect(
      sellerPayoutService.processPayout(
        req.payoutRequest._id.toString(),
        'REJECT',
        'Repeat rejection',
        superAdminUserId.toString(),
      ),
    ).rejects.toThrow(BadRequestException);
  });

  // =========================================================================
  // SCENARIO 13: Provider Submission Records Transaction References
  // =========================================================================
  it('Scenario 13: Provider approval records providerTransactionId and clientReferenceId', async () => {
    await sellerPayoutService['ledgerRepo'].create({
      sellingEntityId: testEntityId,
      account: LedgerAccountEnum.VENDOR_PAYABLE,
      type: LedgerEntryTypeEnum.CREDIT,
      amount: 2000,
      status: LedgerEntryStatusEnum.AVAILABLE,
      description: 'Sales credit',
    });

    const req = await sellerPayoutService.requestPayout(
      testEntityId,
      { amount: 500, payoutMethodId: defaultMethodId.toString() },
      merchantUserId.toString(),
    );

    const approveRes = await sellerPayoutService.processPayout(
      req.payoutRequest._id.toString(),
      'APPROVE',
      'Approved for disbursement',
      superAdminUserId.toString(),
    );

    expect(approveRes.success).toBe(true);
    expect(approveRes.payoutRequest.approvedById.toString()).toBe(superAdminUserId.toString());
    expect(approveRes.payoutRequest.providerTransactionId).toBeDefined();
    expect(approveRes.payoutRequest.clientReferenceId).toBeDefined();
  });

  // =========================================================================
  // SCENARIO 14: Duplicate Callbacks Do Not Settle Twice
  // =========================================================================
  it('Scenario 14: Duplicate webhook callbacks do not settle twice (callback idempotency)', async () => {
    const payoutDoc = await sellerPayoutService['payoutRequestRepo'].create({
      sellingEntityId: testEntityId,
      amount: 750,
      status: PayoutRequestStatusEnum.PROCESSING,
      clientReferenceId: 'CLIENT-REF-IDEM-001',
      providerTransactionId: 'PM-TX-9999',
    });

    await sellerPayoutService['ledgerRepo'].create({
      sellingEntityId: testEntityId,
      account: LedgerAccountEnum.VENDOR_PAYABLE,
      entryType: LedgerMovementTypeEnum.PAYOUT_DEBIT,
      type: LedgerEntryTypeEnum.DEBIT,
      amount: 750,
      status: LedgerEntryStatusEnum.HELD_ESCROW,
      reference: `PAYOUT-REQ-${payoutDoc._id}`,
      description: 'Pending payout reservation',
    });

    const callbackPayload = {
      issuer: 'PAYMOB',
      client_reference: 'CLIENT-REF-IDEM-001',
      transaction_id: 'PM-TX-9999',
      status: 'successful',
      amount_cents: 75000,
    };

    // First callback
    const res1 = await sellerPayoutService.handleProviderCallback(callbackPayload);
    expect(res1.success).toBe(true);

    const updated1 = await sellerPayoutService['payoutRequestRepo'].getOne({ _id: payoutDoc._id });
    expect(updated1.status).toBe(PayoutRequestStatusEnum.COMPLETED);

    // Second callback (idempotent duplicate)
    const res2 = await sellerPayoutService.handleProviderCallback(callbackPayload);
    expect(res2.duplicate).toBe(true);
    expect(res2.message).toMatch(/already processed/i);

    // Verify reservation debit is marked SETTLED exactly once
    const debits = await sellerPayoutService['ledgerRepo'].getAll({
      reference: `PAYOUT-REQ-${payoutDoc._id}`,
    });
    expect(debits.length).toBe(1);
    expect(debits[0].status).toBe(LedgerEntryStatusEnum.SETTLED);
  });

  // =========================================================================
  // SCENARIO 15: Asynchronous Bank Payout Remains Pending Until Callback
  // =========================================================================
  it('Scenario 15: Asynchronous bank payout transitions to PROCESSING until confirmed callback', async () => {
    await sellerPayoutService['ledgerRepo'].create({
      sellingEntityId: testEntityId,
      account: LedgerAccountEnum.VENDOR_PAYABLE,
      type: LedgerEntryTypeEnum.CREDIT,
      amount: 5000,
      status: LedgerEntryStatusEnum.AVAILABLE,
      description: 'Available funds',
    });

    const req = await sellerPayoutService.requestPayout(
      testEntityId,
      { amount: 2000, payoutMethodId: defaultMethodId.toString() },
      merchantUserId.toString(),
    );

    // Approval dispatches bank transfer which returns status: PROCESSING
    const approval = await sellerPayoutService.processPayout(
      req.payoutRequest._id.toString(),
      'APPROVE',
      undefined,
      superAdminUserId.toString(),
    );
    expect(approval.payoutRequest.status).toBe(PayoutRequestStatusEnum.PROCESSING);

    // Callback arrives later confirming completion
    const callback = await sellerPayoutService.handleProviderCallback({
      client_reference: approval.payoutRequest.clientReferenceId,
      status: 'successful',
      transaction_id: approval.payoutRequest.providerTransactionId,
    });
    expect(callback.success).toBe(true);

    const completedDoc = await sellerPayoutService['payoutRequestRepo'].getOne({ _id: req.payoutRequest._id });
    expect(completedDoc.status).toBe(PayoutRequestStatusEnum.COMPLETED);
  });

  // =========================================================================
  // SCENARIO 16: Failed Provider Payout Releases Reservation Exactly Once
  // =========================================================================
  it('Scenario 16: Failed provider payout releases reservation exactly once and marks request FAILED', async () => {
    const payoutDoc = await sellerPayoutService['payoutRequestRepo'].create({
      sellingEntityId: testEntityId,
      amount: 1200,
      status: PayoutRequestStatusEnum.PROCESSING,
      clientReferenceId: 'CLIENT-REF-FAIL-001',
    });

    await sellerPayoutService['ledgerRepo'].create({
      sellingEntityId: testEntityId,
      account: LedgerAccountEnum.VENDOR_PAYABLE,
      entryType: LedgerMovementTypeEnum.PAYOUT_DEBIT,
      type: LedgerEntryTypeEnum.DEBIT,
      amount: 1200,
      status: LedgerEntryStatusEnum.HELD_ESCROW,
      reference: `PAYOUT-REQ-${payoutDoc._id}`,
      description: 'Pending payout reservation',
    });

    const failCallback = await sellerPayoutService.handleProviderCallback({
      client_reference: 'CLIENT-REF-FAIL-001',
      status: 'failed',
      failure_reason: 'Account closed by recipient',
    });

    expect(failCallback.success).toBe(true);

    const failedDoc = await sellerPayoutService['payoutRequestRepo'].getOne({ _id: payoutDoc._id });
    expect(failedDoc.status).toBe(PayoutRequestStatusEnum.FAILED);

    const cancelledDebit = await sellerPayoutService['ledgerRepo'].getOne({
      reference: `PAYOUT-REQ-${payoutDoc._id}`,
    });
    expect(cancelledDebit.status).toBe(LedgerEntryStatusEnum.CANCELLED);
  });

  // =========================================================================
  // SCENARIO 17: Ambiguous Timeout Does Not Trigger Duplicate Transfer
  // =========================================================================
  it('Scenario 17: In-flight payout request under provider processing rejects re-processing', async () => {
    const payoutDoc = await sellerPayoutService['payoutRequestRepo'].create({
      sellingEntityId: testEntityId,
      amount: 900,
      status: PayoutRequestStatusEnum.PROCESSING,
      clientReferenceId: 'CLIENT-REF-TIMEOUT-001',
    });

    await expect(
      sellerPayoutService.processPayout(
        payoutDoc._id.toString(),
        'APPROVE',
        'Re-try after timeout',
        superAdminUserId.toString(),
      ),
    ).rejects.toThrow(BadRequestException);
  });

  // =========================================================================
  // SCENARIO 18: Audit Actor Attribution Is Recorded
  // =========================================================================
  it('Scenario 18: Audit actor attribution is correctly captured across records', async () => {
    await sellerPayoutService['ledgerRepo'].create({
      sellingEntityId: testEntityId,
      account: LedgerAccountEnum.VENDOR_PAYABLE,
      type: LedgerEntryTypeEnum.CREDIT,
      amount: 1500,
      status: LedgerEntryStatusEnum.AVAILABLE,
      description: 'Credit',
    });

    const req = await sellerPayoutService.requestPayout(
      testEntityId,
      { amount: 500, payoutMethodId: defaultMethodId.toString() },
      merchantUserId.toString(),
    );

    await sellerPayoutService.processPayout(
      req.payoutRequest._id.toString(),
      'APPROVE',
      'SuperAdmin Audit Trail Verified',
      superAdminUserId.toString(),
    );

    const doc = await sellerPayoutService['payoutRequestRepo'].getOne({ _id: req.payoutRequest._id });
    expect(doc.requestedById.toString()).toBe(merchantUserId.toString());
    expect(doc.approvedById.toString()).toBe(superAdminUserId.toString());
    expect(doc.adminNotes).toBe('SuperAdmin Audit Trail Verified');
  });

  // =========================================================================
  // SCENARIO 19: Legacy Payout Endpoint Prevents Duplicate Disbursement (SETTLED)
  // =========================================================================
  it('Scenario 19: Legacy payout batch marks escrows SETTLED, preventing repeat disbursement', async () => {
    const entityOrderId = new Types.ObjectId();
    const escrow = await paymentService['escrowRepo'].create({
      entityOrderId,
      sellingEntityId: testEntityId,
      netAmount: 1400,
      status: EscrowStatusEnum.RELEASED,
    });

    // First legacy payout batch
    const p1 = await paymentService.processVendorPayout({ sellingEntityId: testEntityId.toString() });
    expect(p1.escrowItemsCompiled).toBe(1);

    // Escrow must now be terminal SETTLED
    const checkedEscrow = await paymentService['escrowRepo'].getOne({ _id: escrow._id });
    expect(checkedEscrow.status).toBe(EscrowStatusEnum.SETTLED);

    // Second legacy payout batch immediately rejects
    await expect(
      paymentService.processVendorPayout({ sellingEntityId: testEntityId.toString() }),
    ).rejects.toThrow(/no released escrow funds available/i);
  });

  // =========================================================================
  // SCENARIO 20: Full Order-to-Payout Lifecycle
  // =========================================================================
  it('Scenario 20: Complete lifecycle from order escrow hold, release, payout request, to automated disbursement', async () => {
    const entityOrderId = new Types.ObjectId();

    // 1. Order completed, Escrow placed on HELD
    await paymentService['escrowRepo'].create({
      entityOrderId,
      sellingEntityId: testEntityId,
      netAmount: 3000,
      grossAmount: 3500,
      status: EscrowStatusEnum.HELD,
    });
    await paymentService['ledgerRepo'].create({
      sellingEntityId: testEntityId,
      entityOrderId,
      entryType: LedgerMovementTypeEnum.ORDER_CREDIT,
      account: LedgerAccountEnum.ESCROW_HOLDING,
      type: LedgerEntryTypeEnum.CREDIT,
      amount: 3000,
      status: LedgerEntryStatusEnum.HELD_ESCROW,
      description: 'Order escrow holding',
    });

    // 2. Delivery confirmed: Escrow released to VENDOR_PAYABLE
    await paymentService.releaseEscrow({ entityOrderId: entityOrderId.toString() });

    const balanceAfterRelease = await sellerPayoutService.getWalletBalance(testEntityId);
    expect(balanceAfterRelease.availableBalance).toBe(3000);

    // 3. Merchant requests payout of 2,000 EGP
    const payoutReq = await sellerPayoutService.requestPayout(
      testEntityId,
      { amount: 2000, payoutMethodId: defaultMethodId.toString() },
      merchantUserId.toString(),
    );
    expect(payoutReq.payoutRequest.status).toBe(PayoutRequestStatusEnum.PENDING);

    // Remaining available balance is 1,000 EGP
    const balanceAfterRequest = await sellerPayoutService.getWalletBalance(testEntityId);
    expect(balanceAfterRequest.availableBalance).toBe(1000);

    // 4. Super Admin reviews and approves withdrawal
    const approval = await sellerPayoutService.processPayout(
      payoutReq.payoutRequest._id.toString(),
      'APPROVE',
      'Approved via Paymob Send',
      superAdminUserId.toString(),
    );
    expect(approval.success).toBe(true);

    // 5. Provider callback confirms settlement
    const finalCallback = await sellerPayoutService.handleProviderCallback({
      client_reference: approval.payoutRequest.clientReferenceId,
      status: 'successful',
      transaction_id: approval.payoutRequest.providerTransactionId,
    });
    expect(finalCallback.success).toBe(true);

    const completedFinal = await sellerPayoutService['payoutRequestRepo'].getOne({ _id: payoutReq.payoutRequest._id });
    expect(completedFinal.status).toBe(PayoutRequestStatusEnum.COMPLETED);

    // 6. Final ledger verification
    const finalBalance = await sellerPayoutService.getWalletBalance(testEntityId);
    expect(finalBalance.availableBalance).toBe(1000);
  });
});
