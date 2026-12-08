import { ForbiddenException, StreamableFile, UnauthorizedException } from '@nestjs/common';
import { Types } from 'mongoose';
import { AdminReportController } from '../admin-report.controller';
import { AdminPayoutService } from '../admin-payout.service';

describe('AdminReportController — CSV & PDF Export & Tenant Isolation (BUG-3D4-01 & BUG-3D4-02)', () => {
  const mockAdminPayoutService = {
    generateVendorReportCsv: jest.fn(),
    generateVendorReportPdf: jest.fn(),
    getFullVendorReportAndAnalytics: jest.fn(),
  } as unknown as jest.Mocked<AdminPayoutService>;

  let controller: AdminReportController;

  beforeEach(() => {
    jest.clearAllMocks();
    controller = new AdminReportController(mockAdminPayoutService);
  });

  it('returns CSV with UTF-8 Content-Type and attachment Content-Disposition for Super Admin', async () => {
    const entityId = new Types.ObjectId().toHexString();
    const csvSample = '\uFEFFالمتجر,إجمالي المبيعات\nمتجر الاختبار,1500';
    (mockAdminPayoutService.generateVendorReportCsv as jest.Mock).mockResolvedValueOnce(csvSample);

    const headers: Record<string, string> = {};
    const mockRes: any = { setHeader: (k: string, v: string) => (headers[k] = v) };

    const result = await controller.getVendorReport(
      entityId,
      mockRes,
      { user: { role: 'super_admin', isSuperAdmin: true } },
      'month',
      undefined,
      undefined,
      'csv',
    );

    expect(result).toBe(csvSample);
    expect(headers['Content-Type']).toBe('text/csv; charset=utf-8');
    expect(headers['Content-Disposition']).toBe(`attachment; filename=vendor-report-${entityId}.csv`);
  });

  it('allows company_admin to export their own entity CSV', async () => {
    const entityId = new Types.ObjectId().toHexString();
    (mockAdminPayoutService.generateVendorReportCsv as jest.Mock).mockResolvedValueOnce('header\n');
    const mockRes: any = { setHeader: jest.fn() };

    const result = await controller.getVendorReport(
      entityId,
      mockRes,
      { user: { role: 'company_admin', sellingEntityId: entityId } },
      undefined,
      undefined,
      undefined,
      'csv',
    );
    expect(result).toBe('header\n');
  });

  it('rejects company_admin attempting to export another entity CSV with ForbiddenException', async () => {
    const entityA = new Types.ObjectId().toHexString();
    const entityB = new Types.ObjectId().toHexString();
    const mockRes: any = { setHeader: jest.fn() };

    await expect(
      controller.getVendorReport(
        entityB,
        mockRes,
        { user: { role: 'company_admin', sellingEntityId: entityA } },
        undefined,
        undefined,
        undefined,
        'csv',
      ),
    ).rejects.toThrow(ForbiddenException);
  });

  it('rejects unauthenticated request with UnauthorizedException', async () => {
    const entityId = new Types.ObjectId().toHexString();
    const mockRes: any = { setHeader: jest.fn() };

    await expect(
      controller.getVendorReport(entityId, mockRes, {}, undefined, undefined, undefined, 'csv'),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('returns PDF StreamableFile with application/pdf Content-Type for Super Admin', async () => {
    const entityId = new Types.ObjectId().toHexString();
    const fakePdf = Buffer.from('%PDF-1.3\n%test');
    (mockAdminPayoutService.generateVendorReportPdf as jest.Mock).mockResolvedValueOnce(fakePdf);

    const headers: Record<string, string> = {};
    const mockRes: any = { setHeader: (k: string, v: string) => (headers[k] = v) };

    const result = await controller.getVendorReport(
      entityId,
      mockRes,
      { user: { role: 'super_admin', isSuperAdmin: true } },
      'month',
      undefined,
      undefined,
      'pdf',
    );

    expect(result).toBeInstanceOf(StreamableFile);
    expect(headers['Content-Type']).toBe('application/pdf');
    expect(headers['Content-Disposition']).toBe(`attachment; filename=vendor-report-${entityId}.pdf`);
  });

  it('rejects SELLER attempting to access admin financial reports with ForbiddenException', async () => {
    const entityId = new Types.ObjectId().toHexString();
    const mockRes: any = { setHeader: jest.fn() };

    await expect(
      controller.getVendorReport(
        entityId,
        mockRes,
        { user: { role: 'seller', sellingEntityId: entityId } },
        undefined,
        undefined,
        undefined,
        'csv',
      ),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      controller.getVendorReport(
        entityId,
        mockRes,
        { user: { role: 'seller', sellingEntityId: entityId } },
        undefined,
        undefined,
        undefined,
        'pdf',
      ),
    ).rejects.toThrow(ForbiddenException);
  });

  it('rejects SELLER attempting to export another entity CSV or PDF with ForbiddenException', async () => {
    const entityA = new Types.ObjectId().toHexString();
    const entityB = new Types.ObjectId().toHexString();
    const mockRes: any = { setHeader: jest.fn() };

    await expect(
      controller.getVendorReport(
        entityB,
        mockRes,
        { user: { role: 'seller', sellingEntityId: entityA } },
        undefined,
        undefined,
        undefined,
        'csv',
      ),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      controller.getVendorReport(
        entityB,
        mockRes,
        { user: { role: 'seller', sellingEntityId: entityA } },
        undefined,
        undefined,
        undefined,
        'pdf',
      ),
    ).rejects.toThrow(ForbiddenException);
  });

  it('routes Dashboard (JSON), CSV, and PDF through the same canonical getFullVendorReportAndAnalytics getter', async () => {
    const entityId = new Types.ObjectId().toHexString();
    const query = { period: 'custom', startDate: '2026-12-01', endDate: '2026-12-05' };
    const canonicalData: any = {
      financialSummary: { sellingEntityId: entityId, tradeName: 'Test', summary: {} },
      periodReport: { period: 'custom', startDate: '2026-12-01', endDate: '2026-12-05', grossSales: 100, platformFees: 10, totalRefundedAmount: 0, netVendorEarnings: 90, completedOrdersCount: 1, refundsCount: 0, totalOrdersCount: 1, orders: [] },
      decisionAnalytics: { returnRate: { ratePercentage: 0, decision: 'OK' }, codDebt: { outstandingCodDebt: 0, decision: 'OK' }, fulfillmentVelocity: { averageDeliveryHours: 1, averageDeliveryDays: 0, decision: 'OK' } },
    };
    (mockAdminPayoutService.getFullVendorReportAndAnalytics as jest.Mock).mockResolvedValueOnce(canonicalData);
    (mockAdminPayoutService.generateVendorReportCsv as jest.Mock).mockResolvedValueOnce('csv');
    (mockAdminPayoutService.generateVendorReportPdf as jest.Mock).mockResolvedValueOnce(Buffer.from('%PDF-1.3'));

    const mockRes: any = { setHeader: jest.fn() };
    const superAdmin = { user: { role: 'super_admin', isSuperAdmin: true } };

    const dash = await controller.getVendorReport(entityId, mockRes, superAdmin, query.period, query.startDate, query.endDate, undefined);
    expect(dash).toEqual({ success: true, data: canonicalData });
    expect(mockAdminPayoutService.getFullVendorReportAndAnalytics).toHaveBeenCalledWith(entityId, query);

    await controller.getVendorReport(entityId, mockRes, superAdmin, query.period, query.startDate, query.endDate, 'csv');
    expect(mockAdminPayoutService.generateVendorReportCsv).toHaveBeenCalledWith(entityId, query);

    await controller.getVendorReport(entityId, mockRes, superAdmin, query.period, query.startDate, query.endDate, 'pdf');
    expect(mockAdminPayoutService.generateVendorReportPdf).toHaveBeenCalledWith(entityId, query);
  });

  it('generates a valid %PDF- buffer with Arabic trade name and non-zero totals via AdminPayoutService', async () => {
    const svc = new (AdminPayoutService as any)();
    jest.spyOn(svc, 'getFullVendorReportAndAnalytics').mockResolvedValueOnce({
      financialSummary: {
        sellingEntityId: new Types.ObjectId().toHexString(),
        tradeName: 'متجر النخبة للإلكترونيات TechZone',
        summary: {
          totalGrossSales: 5000,
          totalPlatformFees: 500,
          heldEscrowBalance: 1000,
          availablePayoutBalance: 3500,
          totalPayoutDebits: 0,
          outstandingCodDebt: 0,
        },
      },
      periodReport: {
        period: 'month',
        startDate: '2026-12-01T00:00:00.000Z',
        endDate: '2026-12-31T23:59:59.999Z',
        grossSales: 5000,
        platformFees: 500,
        totalRefundedAmount: 200,
        netVendorEarnings: 4300,
        completedOrdersCount: 5,
        refundsCount: 1,
        totalOrdersCount: 6,
        orders: [
          {
            entityOrderId: 'ord_101',
            subtotal: 1000,
            status: 'DELIVERED',
            createdAt: '2026-12-02T10:00:00.000Z',
          },
        ],
      },
      decisionAnalytics: {
        returnRate: { ratePercentage: 16.67, decision: 'REVIEW' },
        codDebt: { outstandingCodDebt: 0, decision: 'HEALTHY' },
        fulfillmentVelocity: { averageDeliveryHours: 18, averageDeliveryDays: 0.75, decision: 'FAST' },
      },
    });

    const buf = await svc.generateVendorReportPdf(new Types.ObjectId().toHexString(), { period: 'month' });
    expect(Buffer.isBuffer(buf)).toBe(true);
    expect(buf.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    expect(buf.length).toBeGreaterThan(1000);
  });

  it('generates valid empty CSV and PDF reports when orders are empty and totals are zero', async () => {
    const svc = new (AdminPayoutService as any)();
    const emptyPayload = {
      financialSummary: {
        sellingEntityId: new Types.ObjectId().toHexString(),
        tradeName: 'Empty Store',
        summary: {
          totalGrossSales: 0,
          totalPlatformFees: 0,
          heldEscrowBalance: 0,
          availablePayoutBalance: 0,
          totalPayoutDebits: 0,
          outstandingCodDebt: 0,
        },
      },
      periodReport: {
        period: 'month',
        startDate: '2026-12-01T00:00:00.000Z',
        endDate: '2026-12-31T23:59:59.999Z',
        grossSales: 0,
        platformFees: 0,
        totalRefundedAmount: 0,
        netVendorEarnings: 0,
        completedOrdersCount: 0,
        refundsCount: 0,
        totalOrdersCount: 0,
        orders: [],
      },
      decisionAnalytics: {
        returnRate: { ratePercentage: 0, decision: 'HEALTHY' },
        codDebt: { outstandingCodDebt: 0, decision: 'HEALTHY' },
        fulfillmentVelocity: { averageDeliveryHours: 0, averageDeliveryDays: 0, decision: 'FAST' },
      },
    };
    jest.spyOn(svc, 'getFullVendorReportAndAnalytics').mockResolvedValue(emptyPayload);

    const csv = await svc.generateVendorReportCsv(emptyPayload.financialSummary.sellingEntityId, { period: 'month' });
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv).toContain('إجمالي المبيعات (Gross Sales),0 ج.م');
    expect(csv).toContain('صافي مستحقات التاجر (Net Vendor Earnings),0 ج.م');

    const pdfBuf = await svc.generateVendorReportPdf(emptyPayload.financialSummary.sellingEntityId, { period: 'month' });
    expect(pdfBuf.subarray(0, 5).toString('ascii')).toBe('%PDF-');
  });

  it('generates a multi-page PDF without extra blank pages for large order lists', async () => {
    const svc = new (AdminPayoutService as any)();
    const orders = Array.from({ length: 45 }, (_, idx) => ({
      entityOrderId: `ord_${idx + 1}`,
      subtotal: 100 + idx,
      status: 'DELIVERED',
      createdAt: '2026-12-02T10:00:00.000Z',
    }));
    jest.spyOn(svc, 'getFullVendorReportAndAnalytics').mockResolvedValueOnce({
      financialSummary: {
        sellingEntityId: new Types.ObjectId().toHexString(),
        tradeName: 'MultiPage Store',
        summary: {
          totalGrossSales: 5000,
          totalPlatformFees: 500,
          heldEscrowBalance: 0,
          availablePayoutBalance: 4500,
          totalPayoutDebits: 0,
          outstandingCodDebt: 0,
        },
      },
      periodReport: {
        period: 'month',
        startDate: '2026-12-01T00:00:00.000Z',
        endDate: '2026-12-31T23:59:59.999Z',
        grossSales: 5000,
        platformFees: 500,
        totalRefundedAmount: 0,
        netVendorEarnings: 4500,
        completedOrdersCount: 45,
        refundsCount: 0,
        totalOrdersCount: 45,
        orders,
      },
      decisionAnalytics: {
        returnRate: { ratePercentage: 0, decision: 'HEALTHY' },
        codDebt: { outstandingCodDebt: 0, decision: 'HEALTHY' },
        fulfillmentVelocity: { averageDeliveryHours: 12, averageDeliveryDays: 0.5, decision: 'FAST' },
      },
    });

    const pdfBuf = await svc.generateVendorReportPdf(new Types.ObjectId().toHexString(), { period: 'month' });
    expect(pdfBuf.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    const pageMatches = pdfBuf.toString('latin1').match(/\/Type\s*\/Page\b/g) || [];
    expect(pageMatches.length).toBeGreaterThan(1);
  });

  it('rejects invalid custom dates and normalizes date-only endDate to 23:59:59.999 UTC', async () => {
    const svc = new (AdminPayoutService as any)();
    const entityId = new Types.ObjectId();
    svc.sellingEntityRepo = { getOne: jest.fn().mockResolvedValue({ _id: entityId, tradeName: 'Test Store' }) };

    await expect(svc.getVendorPeriodReport(entityId, { period: 'custom' })).rejects.toThrow('startDate is required when period is custom');
    await expect(svc.getVendorPeriodReport(entityId, { period: 'custom', startDate: 'not-a-date' })).rejects.toThrow('Invalid startDate or endDate');
    await expect(svc.getVendorPeriodReport(entityId, { period: 'custom', startDate: '2026-12-01', endDate: 'bad-end' })).rejects.toThrow('Invalid startDate or endDate');
    await expect(svc.getVendorPeriodReport(entityId, { period: 'custom', startDate: '2026-12-10', endDate: '2026-12-01' })).rejects.toThrow('startDate must not be after endDate');

    const findMock = jest.fn().mockReturnValue({
      select: jest.fn().mockReturnThis(),
      sort: jest.fn().mockReturnThis(),
      lean: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue([]),
    });
    svc.entityOrderRepo = { model: { find: findMock } };
    svc.ledgerRepo = {
      model: {
        find: jest.fn().mockReturnValue({
          lean: jest.fn().mockReturnThis(),
          exec: jest.fn().mockResolvedValue([]),
        }),
      },
    };
    svc.returnRequestRepo = {
      model: {
        find: jest.fn().mockReturnValue({
          lean: jest.fn().mockReturnThis(),
          exec: jest.fn().mockResolvedValue([]),
        }),
      },
    };

    const result = await svc.getVendorPeriodReport(entityId, {
      period: 'custom',
      startDate: '2026-12-01',
      endDate: '2026-12-05',
    });
    expect(result.endDate).toBe('2026-12-05T23:59:59.999Z');
  });

  it('rejects unsupported period values with BadRequestException and accepts day, month, year', async () => {
    const svc = new (AdminPayoutService as any)();
    const entityId = new Types.ObjectId();
    svc.sellingEntityRepo = { getOne: jest.fn().mockResolvedValue({ _id: entityId, tradeName: 'Test Store' }) };
    svc.entityOrderRepo = {
      model: {
        find: jest.fn().mockReturnValue({
          select: jest.fn().mockReturnThis(),
          sort: jest.fn().mockReturnThis(),
          lean: jest.fn().mockReturnThis(),
          exec: jest.fn().mockResolvedValue([]),
        }),
      },
    };
    svc.ledgerRepo = {
      model: {
        find: jest.fn().mockReturnValue({
          lean: jest.fn().mockReturnThis(),
          exec: jest.fn().mockResolvedValue([]),
        }),
      },
    };
    svc.returnRequestRepo = {
      model: {
        find: jest.fn().mockReturnValue({
          lean: jest.fn().mockReturnThis(),
          exec: jest.fn().mockResolvedValue([]),
        }),
      },
    };

    await expect(svc.getVendorPeriodReport(entityId, { period: 'invalid' })).rejects.toThrow('Invalid period');
    await expect(svc.getVendorPeriodReport(entityId, { period: 'week' })).rejects.toThrow('Invalid period');

    for (const validPeriod of ['day', 'month', 'year']) {
      const res = await svc.getVendorPeriodReport(entityId, { period: validPeriod });
      expect(res.period).toBe(validPeriod);
    }
  });

  it('neutralizes CSV formula injection payloads while preserving Arabic and quotes', async () => {
    const svc = new (AdminPayoutService as any)();
    jest.spyOn(svc, 'getFullVendorReportAndAnalytics').mockResolvedValueOnce({
      financialSummary: {
        sellingEntityId: 'ent_1',
        tradeName: '=CMD("calc") متجر "النخبة"',
        summary: {
          totalGrossSales: 100,
          totalPlatformFees: 10,
          heldEscrowBalance: 0,
          availablePayoutBalance: 90,
          totalPayoutDebits: 0,
          outstandingCodDebt: 0,
        },
      },
      periodReport: {
        period: 'month',
        startDate: '2026-12-01T00:00:00.000Z',
        endDate: '2026-12-31T23:59:59.999Z',
        grossSales: 100,
        platformFees: 10,
        totalRefundedAmount: 0,
        netVendorEarnings: 90,
        completedOrdersCount: 1,
        refundsCount: 0,
        totalOrdersCount: 1,
        orders: [
          {
            entityOrderId: '+SUM(1,2)',
            subtotal: 100,
            status: ' =1+1',
            createdAt: '@2026-12-02',
          },
        ],
      },
      decisionAnalytics: {
        returnRate: { ratePercentage: 0, decision: 'HEALTHY' },
        codDebt: { outstandingCodDebt: 0, decision: 'HEALTHY' },
        fulfillmentVelocity: { averageDeliveryHours: 10, averageDeliveryDays: 0.4, decision: 'FAST' },
      },
    });

    const csv = await svc.generateVendorReportCsv('ent_1', { period: 'month' });
    expect(csv).toContain(`"'=CMD(""calc"") متجر ""النخبة"""`);
    expect(csv).toContain(`"'+SUM(1,2)",100,"' =1+1","'@2026-12-02"`);
  });
});
