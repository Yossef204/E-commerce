import { BadRequestException, ForbiddenException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { Types } from 'mongoose';
import { OrderController } from '../order.controller';
import { OrderService } from '../order.service';

describe('3D-8 Seller Orders Pagination, Filtering, Sorting & Ownership', () => {
  let service: any;
  let controller: OrderController;
  let findChain: any;
  let countDocumentsMock: jest.Mock;
  let sellingEntityGetOneMock: jest.Mock;

  const ownerId = new Types.ObjectId().toHexString();
  const entityId = new Types.ObjectId().toHexString();
  const otherEntityId = new Types.ObjectId().toHexString();

  beforeEach(() => {
    findChain = {
      sort: jest.fn().mockReturnThis(),
      skip: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      lean: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue([]),
    };
    countDocumentsMock = jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue(0) });
    sellingEntityGetOneMock = jest.fn().mockResolvedValue({
      _id: new Types.ObjectId(entityId),
      primaryOwnerId: new Types.ObjectId(ownerId),
    });

    service = new (OrderService as any)();
    service.entityOrderRepo = {
      model: {
        find: jest.fn().mockReturnValue(findChain),
        countDocuments: countDocumentsMock,
      },
    };
    service.sellingEntityRepo = {
      getOne: sellingEntityGetOneMock,
    };

    controller = new OrderController(service, {} as any);
  });

  it('uses default pagination (page=1, limit=20) and createdAt desc when query is omitted', async () => {
    const res = await service.getEntityOrders(ownerId, entityId, { id: ownerId, role: 'seller' });
    expect(findChain.sort).toHaveBeenCalledWith({ createdAt: -1 });
    expect(findChain.skip).toHaveBeenCalledWith(0);
    expect(findChain.limit).toHaveBeenCalledWith(20);
    expect(res.pagination).toEqual({ total: 0, page: 1, limit: 20, totalPages: 1 });
  });

  it('applies explicit page and limit and computes totalPages accurately', async () => {
    findChain.exec.mockResolvedValueOnce([{ _id: 'o1' }, { _id: 'o2' }]);
    countDocumentsMock.mockReturnValueOnce({ exec: jest.fn().mockResolvedValue(25) });

    const res = await service.getEntityOrders(ownerId, entityId, { id: ownerId, role: 'seller' }, { page: 2, limit: 10 });
    expect(findChain.skip).toHaveBeenCalledWith(10);
    expect(findChain.limit).toHaveBeenCalledWith(10);
    expect(res.data).toHaveLength(2);
    expect(res.pagination).toEqual({ total: 25, page: 2, limit: 10, totalPages: 3 });
  });

  it('clamps limit above 100 to 100 and clamps zero/negative/non-numeric page & limit safely', async () => {
    await service.getEntityOrders(ownerId, entityId, { id: ownerId, role: 'seller' }, { page: -5, limit: 500 });
    expect(findChain.skip).toHaveBeenCalledWith(0);
    expect(findChain.limit).toHaveBeenCalledWith(100);

    await service.getEntityOrders(ownerId, entityId, { id: ownerId, role: 'seller' }, { page: 'abc', limit: 0 });
    expect(findChain.skip).toHaveBeenCalledWith(0);
    expect(findChain.limit).toHaveBeenCalledWith(20);
  });

  it('validates status filter against EntityOrderStatusEnum and rejects invalid status', async () => {
    await service.getEntityOrders(ownerId, entityId, { id: ownerId, role: 'seller' }, { status: 'delivered' });
    const expectedFilter = { sellingEntityId: new Types.ObjectId(entityId), status: 'DELIVERED' };
    expect(service.entityOrderRepo.model.find).toHaveBeenCalledWith(expectedFilter);
    expect(countDocumentsMock).toHaveBeenCalledWith(expectedFilter);

    await expect(
      service.getEntityOrders(ownerId, entityId, { id: ownerId, role: 'seller' }, { status: 'INVALID_STATUS' }),
    ).rejects.toThrow(BadRequestException);
  });

  it('whitelists sortBy fields and falls back to createdAt for unsupported fields', async () => {
    await service.getEntityOrders(
      ownerId,
      entityId,
      { id: ownerId, role: 'seller' },
      { sortBy: 'subtotal', sortOrder: 'asc' },
    );
    expect(findChain.sort).toHaveBeenCalledWith({ subtotal: 1 });

    await service.getEntityOrders(
      ownerId,
      entityId,
      { id: ownerId, role: 'seller' },
      { sortBy: '$where', sortOrder: 'desc' },
    );
    expect(findChain.sort).toHaveBeenCalledWith({ createdAt: -1 });
  });

  it('resolves sellingEntityId via primaryOwnerId in getMerchantOrders when missing on user and fails closed if none', async () => {
    await service.getMerchantOrders(ownerId, { id: ownerId, role: 'seller' }, { page: 1, limit: 5 });
    expect(sellingEntityGetOneMock).toHaveBeenCalledWith({ primaryOwnerId: new Types.ObjectId(ownerId) });
    expect(findChain.limit).toHaveBeenCalledWith(5);

    sellingEntityGetOneMock.mockResolvedValueOnce(null);
    await expect(service.getMerchantOrders(ownerId, { id: ownerId, role: 'seller' })).rejects.toThrow(NotFoundException);
  });

  it('enforces cross-entity isolation and rejects missing req.user identity in controller', async () => {
    const otherOwnerId = new Types.ObjectId().toHexString();
    sellingEntityGetOneMock.mockResolvedValueOnce({
      _id: new Types.ObjectId(otherEntityId),
      primaryOwnerId: new Types.ObjectId(otherOwnerId),
    });

    await expect(
      service.getEntityOrders(ownerId, otherEntityId, { id: ownerId, role: 'seller', sellingEntityId: entityId }),
    ).rejects.toThrow(ForbiddenException);

    await expect(controller.getEntityOrders(entityId, { user: {} }, {})).rejects.toThrow(UnauthorizedException);
    await expect(controller.getMerchantOrders({ user: {} }, {})).rejects.toThrow(UnauthorizedException);
    await expect(controller.updateEntityOrderStatus(entityId, { status: 'PROCESSING' } as any, { user: {} })).rejects.toThrow(
      UnauthorizedException,
    );
  });
});
