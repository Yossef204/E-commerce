import apiClient from './client';
import type {
  PlatformKPIs,
  AdminDashboardOverviewData,
  SellingEntityAdmin,
  ProductModerationItem,
  EscrowLedgerItem,
  VendorPayoutSummary,
  AuditLogItem,
  NotificationItem,
  CategoryAdmin,
  VendorReportFullData,
} from '../types/admin';

export const adminApi = {
  async getAdminDashboardOverview(): Promise<AdminDashboardOverviewData> {
    const res = await apiClient.get<{ success: boolean; data: AdminDashboardOverviewData }>(
      '/admin/dashboard/overview'
    );
    return res.data.data;
  },

  async getPlatformKPIs(): Promise<PlatformKPIs> {
    try {
      const overviewRes = await apiClient.get<{ success: boolean; data: AdminDashboardOverviewData }>(
        '/admin/dashboard/overview'
      );
      const ov = overviewRes.data.data;
      return {
        gmv: ov.platformOverview.gmv,
        platformRevenue: ov.financialHealth.totalCollectedCommissions,
        activeEscrowBalance: ov.financialHealth.totalHeldEscrow,
        activeStoresCount: ov.platformOverview.activeStoresCount,
        completedOrdersCount: ov.platformOverview.totalOrders,
        recentOrders: [],
      };
    } catch {
      const res = await apiClient.get<{ success: boolean; data: PlatformKPIs }>('/payments/kpis');
      return res.data.data;
    }
  },

  async getSellingEntities(): Promise<SellingEntityAdmin[]> {
    const res = await apiClient.get<{ success: boolean; data: SellingEntityAdmin[] }>(
      '/selling-entities'
    );
    return res.data.data || [];
  },

  async updateEntityStatus(
    id: string,
    status: string,
    payload?:
      | string
      | {
          reason?: string;
          rejectionReason?: string;
          suspensionReason?: string;
          reactivationReason?: string;
        },
  ): Promise<SellingEntityAdmin> {
    const body: Record<string, any> = { status };
    if (typeof payload === 'string') {
      body.reason = payload;
      body.rejectionReason = payload;
      body.suspensionReason = payload;
    } else if (payload && typeof payload === 'object') {
      Object.assign(body, payload);
    }
    const res = await apiClient.patch<{ message: string; data: SellingEntityAdmin }>(
      `/selling-entities/${id}/status`,
      body,
    );
    return res.data.data;
  },

  async getProductsForModeration(approvalStatus?: string): Promise<ProductModerationItem[]> {
    const res = await apiClient.get<any>(
      '/products',
      {
        params: approvalStatus ? { approvalStatus } : undefined,
      }
    );
    const products = res.data?.data || res.data?.products || res.data || [];
    return Array.isArray(products) ? products : [];
  },

  async updateProductApproval(
    id: string,
    approvalStatus: string,
    rejectionReason?: string
  ): Promise<any> {
    const res = await apiClient.patch<any>(
      `/products/${id}/approval`,
      { approvalStatus, rejectionReason }
    );
    return res.data?.data || res.data;
  },

  async approveProduct(id: string): Promise<any> {
    const res = await apiClient.patch<any>(`/products/${id}/approve`);
    return res.data?.data || res.data;
  },

  async rejectProduct(id: string, rejectionReason?: string): Promise<any> {
    const res = await apiClient.patch<any>(`/products/${id}/reject`, {
      rejectionReason,
    });
    return res.data?.data || res.data;
  },

  async getEscrowLedgers(): Promise<EscrowLedgerItem[]> {
    const res = await apiClient.get<{ success: boolean; data: EscrowLedgerItem[] }>(
      '/payments/escrow'
    );
    return res.data.data || [];
  },

  async releaseEscrow(entityOrderId: string): Promise<any> {
    const res = await apiClient.post('/payments/escrow/release', { entityOrderId });
    return res.data;
  },

  async getSellerFinancialSummary(sellingEntityId: string): Promise<VendorPayoutSummary> {
    const res = await apiClient.get<VendorPayoutSummary>(
      `/payments/summary/${sellingEntityId}`
    );
    return res.data;
  },

  async processVendorPayout(sellingEntityId: string): Promise<any> {
    const res = await apiClient.post('/payments/payout/execute', { sellingEntityId });
    return res.data;
  },

  async getAllPayoutRequests(): Promise<any[]> {
    const res = await apiClient.get<{ success: boolean; data: any[] }>('/seller/payouts/all');
    return res.data.data || [];
  },

  async processPayoutRequest(id: string, action: 'APPROVE' | 'REJECT', notes?: string): Promise<any> {
    const res = await apiClient.patch(`/seller/payouts/${id}/process`, { action, notes });
    return res.data;
  },

  async getAuditLogs(targetEntity?: string, actorId?: string): Promise<AuditLogItem[]> {
    let url = '/audit-logs';
    if (targetEntity) {
      url = `/audit-logs/entity/${targetEntity}`;
    } else if (actorId) {
      url = `/audit-logs/actor/${actorId}`;
    }
    const res = await apiClient.get<AuditLogItem[] | { success: boolean; data: AuditLogItem[] }>(url);
    if (Array.isArray(res.data)) {
      return res.data;
    }
    return res.data.data || [];
  },

  async getMyNotifications(): Promise<NotificationItem[]> {
    const res = await apiClient.get<NotificationItem[] | { success: boolean; data: NotificationItem[] }>(
      '/notifications/my-notifications'
    );
    if (Array.isArray(res.data)) {
      return res.data;
    }
    return res.data.data || [];
  },

  async markNotificationAsRead(id: string): Promise<any> {
    const res = await apiClient.patch(`/notifications/${id}/read`);
    return res.data;
  },

  async getCategories(): Promise<CategoryAdmin[]> {
    const res = await apiClient.get<CategoryAdmin[] | { success: boolean; data: CategoryAdmin[] }>('/category');
    if (Array.isArray(res.data)) {
      return res.data;
    }
    return (res.data as any).data || [];
  },

  async createCategory(data: { name: string; description?: string; image?: string; folderId?: string }): Promise<CategoryAdmin> {
    const res = await apiClient.post<any>('/category', data);
    return res.data?.data || res.data;
  },

  async updateCategory(
    id: string,
    data: { name?: string; description?: string; image?: string; folderId?: string }
  ): Promise<CategoryAdmin> {
    const res = await apiClient.patch<any>(`/category/${id}`, data);
    return res.data?.data || res.data;
  },

  async deleteCategory(id: string): Promise<any> {
    const res = await apiClient.delete<any>(`/category/${id}`);
    return res.data;
  },

  async getVendorReport(
    entityId: string,
    params?: { period?: string; startDate?: string; endDate?: string }
  ): Promise<VendorReportFullData> {
    const res = await apiClient.get<{ success: boolean; data: VendorReportFullData }>(
      `/admin/reports/vendors/${entityId}`,
      { params }
    );
    return res.data?.data || (res.data as any);
  },

  async downloadVendorReportCsv(
    entityId: string,
    params?: { period?: string; startDate?: string; endDate?: string }
  ): Promise<void> {
    const res = await apiClient.get(`/admin/reports/vendors/${entityId}`, {
      params: { ...params, format: 'csv' },
      responseType: 'blob',
    });
    const blob = new Blob([res.data], { type: 'text/csv;charset=utf-8;' });
    const url = window.URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `vendor-report-${entityId}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.URL.revokeObjectURL(url);
  },

  async downloadVendorReportPdf(
    entityId: string,
    params?: { period?: string; startDate?: string; endDate?: string }
  ): Promise<void> {
    const res = await apiClient.get(`/admin/reports/vendors/${entityId}`, {
      params: { ...params, format: 'pdf' },
      responseType: 'blob',
    });
    const blob = new Blob([res.data], { type: 'application/pdf' });
    const url = window.URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `vendor-report-${entityId}.pdf`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.URL.revokeObjectURL(url);
  },

  async getUsers(role?: string): Promise<any[]> {
    const res = await apiClient.get<any>('/users', {
      params: role ? { role } : undefined,
    });
    const users = res.data?.data || res.data || [];
    return Array.isArray(users) ? users : [];
  },

  async getUserPermissions(userId: string): Promise<string[]> {
    try {
      const res = await apiClient.get<any>(`/permissions/user/${userId}`);
      return res.data?.permissions || [];
    } catch {
      return [];
    }
  },

  async updateUserPermissions(userId: string, permissions: string[]): Promise<any> {
    const res = await apiClient.post<any>('/permissions', { userId, permissions });
    return res.data;
  },
};

export default adminApi;
