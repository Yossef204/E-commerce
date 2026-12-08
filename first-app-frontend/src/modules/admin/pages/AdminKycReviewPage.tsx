import React, { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  FileCheck,
  CheckCircle2,
  XCircle,
  Clock,
  Eye,
  AlertCircle,
  Loader2,
  RefreshCw,
  Search,
  Filter,
  ExternalLink,
  X,
  FileText,
  Building2,
  User,
  ChevronLeft,
  ChevronRight,
  ShieldAlert,
} from 'lucide-react';
import verificationApi from '../../../api/verificationApi';
import type {
  PendingQueueItem,
  PendingQueueResponse,
  VerificationDocumentType,
  ReviewAction,
} from '../../../types/verification';

export const AdminKycReviewPage: React.FC = () => {
  const queryClient = useQueryClient();

  const [page, setPage] = useState(1);
  const [limit] = useState(15);
  const [filterDocType, setFilterDocType] = useState<string>('ALL');
  const [filterOwnerType, setFilterOwnerType] = useState<string>('ALL');
  const [filterStatus, setFilterStatus] = useState<string>('PENDING_REVIEW');
  const [searchQuery, setSearchQuery] = useState('');

  // Preview modal
  const [previewDoc, setPreviewDoc] = useState<PendingQueueItem | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);

  // Rejection modal
  const [rejectingDoc, setRejectingDoc] = useState<PendingQueueItem | null>(null);
  const [rejectionReason, setRejectionReason] = useState('');
  const [rejectionError, setRejectionError] = useState<string | null>(null);

  // Success / Error alerts
  const [actionAlert, setActionAlert] = useState<{ type: 'success' | 'error'; message: string } | null>(
    null,
  );

  const { data, isLoading, refetch, isFetching } = useQuery<PendingQueueResponse>({
    queryKey: ['pendingVerificationQueue', page, limit, filterDocType, filterOwnerType, filterStatus],
    queryFn: () =>
      verificationApi.getPendingQueue({
        page,
        limit,
        documentType: filterDocType === 'ALL' ? undefined : filterDocType,
        ownerType: filterOwnerType === 'ALL' ? undefined : filterOwnerType,
        status: filterStatus === 'ALL' ? undefined : filterStatus,
      }),
    refetchInterval: 15000,
  });

  const reviewMutation = useMutation({
    mutationFn: ({
      id,
      action,
      status,
      reason,
    }: {
      id: string;
      action: ReviewAction;
      status?: string;
      reason?: string;
    }) =>
      verificationApi.reviewDocument(id, {
        action,
        status: status || (action === 'APPROVE' ? 'APPROVED' : 'REJECTED'),
        rejectionReason: reason,
      }),
    onSuccess: (_, variables) => {
      queryClient.invalidateQueries({ queryKey: ['pendingVerificationQueue'] });
      setActionAlert({
        type: 'success',
        message:
          variables.action === 'APPROVE'
            ? 'تم اعتماد المستند بنجاح وتحديث حالة التوثيق.'
            : 'تم رفض المستند وتسجيل سبب الرفض وإشعار المستخدم.',
      });
      setRejectingDoc(null);
      setRejectionReason('');
      setRejectionError(null);
      if (previewDoc && previewDoc._id === variables.id) {
        setPreviewDoc(null);
        setPreviewUrl(null);
      }
    },
    onError: (err: any) => {
      setActionAlert({
        type: 'error',
        message: err.response?.data?.message || 'فشلت معالجة قرار المراجعة.',
      });
    },
  });

  const handleOpenPreview = async (doc: PendingQueueItem) => {
    try {
      setPreviewDoc(doc);
      setLoadingPreview(true);
      const res: any = await verificationApi.getDocumentViewUrl(doc._id);
      const url = res?.viewUrl || res?.data?.viewUrl;
      setPreviewUrl(url);
    } catch (err: any) {
      setActionAlert({
        type: 'error',
        message: err.response?.data?.message || 'تعذر جلب رابط المعاينة المؤقت للمستند.',
      });
    } finally {
      setLoadingPreview(false);
    }
  };

  const handleApprove = (doc: PendingQueueItem) => {
    reviewMutation.mutate({
      id: doc._id,
      action: 'APPROVE',
      status: 'APPROVED',
    });
  };

  const handleOpenReject = (doc: PendingQueueItem) => {
    setRejectingDoc(doc);
    setRejectionReason('');
    setRejectionError(null);
  };

  const handleConfirmReject = () => {
    if (!rejectionReason.trim() || rejectionReason.trim().length < 5) {
      setRejectionError('يرجى إدخال سبب واضح ومفصل للرفض (5 أحرف على الأقل).');
      return;
    }
    if (rejectingDoc) {
      reviewMutation.mutate({
        id: rejectingDoc._id,
        action: 'REJECT',
        status: 'REJECTED',
        reason: rejectionReason.trim(),
      });
    }
  };

  const getDocTypeLabel = (type: VerificationDocumentType) => {
    switch (type) {
      case 'NATIONAL_ID_FRONT':
        return 'بطاقة الرقم القومي (الوجه الأمامي)';
      case 'NATIONAL_ID_BACK':
        return 'بطاقة الرقم القومي (الوجه الخلفي)';
      case 'COMMERCIAL_REGISTER':
        return 'السجل التجاري للشركة';
      default:
        return type;
    }
  };

  const formatFileSize = (bytes?: number) => {
    if (!bytes || bytes <= 0) return '0 B';
    if (bytes < 1024 * 1024) {
      return `${(bytes / 1024).toFixed(1)} KB`;
    }
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  };

  const rawItems = (data as any)?.items || (data as any)?.data?.items || (Array.isArray(data) ? data : []);
  const total = (data as any)?.total || (data as any)?.data?.total || rawItems.length;
  const totalPages = (data as any)?.totalPages || (data as any)?.data?.totalPages || 1;
  const items: PendingQueueItem[] = rawItems;

  // Filter local search
  const filteredItems = items.filter((item) => {
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase();
    const ownerName =
      item.ownerDetails?.tradeName ||
      item.ownerDetails?.companyLegalName ||
      item.ownerDetails?.sellerFullName ||
      item.ownerDetails?.userName ||
      '';
    const email = item.ownerDetails?.email || '';
    const fileName = item.originalFileName || '';
    return (
      ownerName.toLowerCase().includes(q) ||
      email.toLowerCase().includes(q) ||
      fileName.toLowerCase().includes(q) ||
      item._id.includes(q)
    );
  });

  return (
    <div className="space-y-6 text-right" dir="rtl">
      {/* Top Header Card */}
      <div className="bg-white rounded-3xl p-6 sm:p-8 shadow-sm border border-slate-200/80">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <div className="w-12 h-12 bg-amber-500 text-slate-950 rounded-2xl flex items-center justify-center font-bold shadow-md shadow-amber-500/20">
              <FileCheck className="w-6 h-6" />
            </div>
            <div>
              <h1 className="text-xl font-black text-slate-900 tracking-tight flex items-center gap-2">
                طابور مراجعة وتدقيق المستندات الرسمية (KYC Queue)
              </h1>
              <p className="text-slate-500 text-xs mt-1">
                صلاحية حصرية للإدارة العليا (Super Admin) لاعتماد بطاقات الرقم القومي والسجلات التجارية
              </p>
            </div>
          </div>

          <button
            onClick={() => refetch()}
            disabled={isFetching}
            className="flex items-center justify-center gap-2 px-4 py-2 bg-slate-50 hover:bg-slate-100 text-slate-700 font-bold rounded-xl text-xs border border-slate-200 transition-colors self-start sm:self-center"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isFetching ? 'animate-spin' : ''}`} />
            <span>تحديث الطابور</span>
          </button>
        </div>
      </div>

      {/* Global Alerts */}
      {actionAlert && (
        <div
          className={`p-4 rounded-2xl border flex items-center justify-between text-xs font-semibold animate-fade-in ${
            actionAlert.type === 'success'
              ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
              : 'bg-rose-50 text-rose-800 border-rose-200'
          }`}
        >
          <div className="flex items-center gap-2">
            {actionAlert.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600" />
            ) : (
              <AlertCircle className="w-4 h-4 text-rose-600" />
            )}
            <span>{actionAlert.message}</span>
          </div>
          <button
            onClick={() => setActionAlert(null)}
            className="text-slate-400 hover:text-slate-600 p-1"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Filters Toolbar */}
      <div className="bg-white rounded-2xl p-4 shadow-sm border border-slate-200/80 flex flex-col md:flex-row items-center gap-4">
        {/* Search Input */}
        <div className="relative flex-1 w-full">
          <Search className="w-4 h-4 text-slate-400 absolute right-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="بحث باسم التاجر، الشركة، البريد أو المعرف..."
            className="w-full pl-4 pr-10 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs focus:outline-none focus:ring-2 focus:ring-amber-500/20 focus:border-amber-500 font-medium text-slate-800"
          />
        </div>

        {/* Filter Document Type */}
        <div className="flex items-center gap-2 w-full md:w-auto">
          <Filter className="w-4 h-4 text-slate-400 shrink-0" />
          <select
            value={filterDocType}
            onChange={(e) => {
              setFilterDocType(e.target.value);
              setPage(1);
            }}
            className="px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold text-slate-700 focus:outline-none focus:border-amber-500"
          >
            <option value="ALL">جميع أنواع المستندات</option>
            <option value="NATIONAL_ID_FRONT">بطاقة الرقم القومي (وجه)</option>
            <option value="NATIONAL_ID_BACK">بطاقة الرقم القومي (ظهر)</option>
            <option value="COMMERCIAL_REGISTER">السجل التجاري</option>
          </select>

          {/* Filter Owner Type */}
          <select
            value={filterOwnerType}
            onChange={(e) => {
              setFilterOwnerType(e.target.value);
              setPage(1);
            }}
            className="px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold text-slate-700 focus:outline-none focus:border-amber-500"
          >
            <option value="ALL">جميع الكيانات</option>
            <option value="USER">أفراد (تاجر مستقل)</option>
            <option value="COMPANY">شركات تجارية</option>
          </select>

          {/* Filter Status */}
          <select
            value={filterStatus}
            onChange={(e) => {
              setFilterStatus(e.target.value);
              setPage(1);
            }}
            className="px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold text-slate-700 focus:outline-none focus:border-amber-500"
          >
            <option value="PENDING_REVIEW">بانتظار المراجعة (قيد التدقيق)</option>
            <option value="APPROVED">المستندات المعتمدة</option>
            <option value="REJECTED">المستندات المرفوضة</option>
            <option value="ALL">كافة الحالات</option>
          </select>
        </div>
      </div>

      {/* Main Table */}
      <div className="bg-white rounded-3xl shadow-sm border border-slate-200/80 overflow-hidden">
        {isLoading ? (
          <div className="p-12 text-center space-y-3">
            <Loader2 className="w-8 h-8 animate-spin text-amber-500 mx-auto" />
            <p className="text-xs font-semibold text-slate-500">جاري تحميل طابور المراجعة...</p>
          </div>
        ) : filteredItems.length === 0 ? (
          <div className="p-12 text-center space-y-3">
            <CheckCircle2 className="w-12 h-12 text-emerald-500 mx-auto" />
            <h3 className="font-bold text-slate-800 text-sm">الطابور فارغ تماماً</h3>
            <p className="text-xs text-slate-500">
              لا توجد مستندات بانتظار المراجعة أو مطابقة لمعايير البحث الحالية.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-right border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200/80 text-[11px] font-bold text-slate-500 uppercase tracking-wider">
                  <th className="py-3.5 px-4">نوع المستند</th>
                  <th className="py-3.5 px-4">المالك / النشاط</th>
                  <th className="py-3.5 px-4">نوع الكيان</th>
                  <th className="py-3.5 px-4">تفاصيل الملف</th>
                  <th className="py-3.5 px-4">تاريخ التقديم</th>
                  <th className="py-3.5 px-4 text-center">الإصدار</th>
                  <th className="py-3.5 px-4 text-center">الحالة</th>
                  <th className="py-3.5 px-4 text-center">الإجراءات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs text-slate-700">
                {filteredItems.map((doc) => {
                  return (
                    <tr key={doc._id} className="hover:bg-slate-50/80 transition-colors">
                      {/* Document Type */}
                      <td className="py-3.5 px-4">
                        <div className="flex items-center gap-2.5">
                          <div className="w-8 h-8 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center shrink-0">
                            <FileText className="w-4 h-4" />
                          </div>
                          <div>
                            <span className="font-extrabold text-slate-900 block">
                              {getDocTypeLabel(doc.documentType)}
                            </span>
                            <span className="text-[10px] text-slate-400 font-mono">
                              {doc._id.substring(0, 10)}...
                            </span>
                          </div>
                        </div>
                      </td>

                      {/* Owner Details */}
                      <td className="py-3.5 px-4">
                        <div>
                          <span className="font-bold text-slate-900 block">
                            {doc.ownerDetails?.tradeName ||
                              doc.ownerDetails?.companyLegalName ||
                              doc.ownerDetails?.sellerFullName ||
                              doc.ownerDetails?.userName ||
                              'غير متوفر'}
                          </span>
                          <span className="text-[11px] text-slate-500 font-mono block">
                            {doc.ownerDetails?.email || doc.ownerId}
                          </span>
                          {(doc.ownerDetails?.phone || doc.ownerDetails?.phoneNumber) && (
                            <span className="text-[10px] text-slate-400 font-mono block">
                              {doc.ownerDetails?.phone || doc.ownerDetails?.phoneNumber}
                            </span>
                          )}
                          {(doc.ownerDetails?.commercialRegister || (doc as any).entityDetails?.commercialRegister) && (
                            <span className="text-[10px] text-indigo-600 font-mono block">
                              س.ت: {doc.ownerDetails?.commercialRegister || (doc as any).entityDetails?.commercialRegister}
                            </span>
                          )}
                          {(doc.ownerDetails?.taxNumber || (doc as any).entityDetails?.taxNumber) && (
                            <span className="text-[10px] text-slate-500 font-mono block">
                              ضريبي: {doc.ownerDetails?.taxNumber || (doc as any).entityDetails?.taxNumber}
                            </span>
                          )}
                        </div>
                      </td>

                      {/* Owner Type */}
                      <td className="py-3.5 px-4">
                        {doc.ownerType === 'COMPANY' ? (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200">
                            <Building2 className="w-3 h-3" /> شركة
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-700 border border-slate-200">
                            <User className="w-3 h-3" /> تاجر مستقل
                          </span>
                        )}
                      </td>

                      {/* File Details */}
                      <td className="py-3.5 px-4 font-mono text-[11px] text-slate-600">
                        <div>{doc.originalFileName || 'ملف المستند'}</div>
                        <div className="text-[10px] text-slate-400">
                          {formatFileSize(doc.fileSizeBytes)} • {doc.mimeType || 'unknown'}
                        </div>
                      </td>

                      {/* Submission Date */}
                      <td className="py-3.5 px-4 text-slate-600 text-[11px]">
                        {doc.submittedAt || doc.createdAt
                          ? new Date(doc.submittedAt || doc.createdAt).toLocaleString('ar-EG')
                          : 'غير محدد'}
                      </td>

                      {/* Version */}
                      <td className="py-3.5 px-4 text-center font-bold text-slate-700">
                        v{doc.version}
                      </td>

                      {/* Status */}
                      <td className="py-3.5 px-4 text-center">
                        {doc.status === 'APPROVED' && (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                            <CheckCircle2 className="w-3 h-3" /> معتمد
                          </span>
                        )}
                        {doc.status === 'PENDING_REVIEW' && (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 text-amber-700 border border-amber-200">
                            <Clock className="w-3 h-3" /> قيد المراجعة
                          </span>
                        )}
                        {doc.status === 'REJECTED' && (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-rose-50 text-rose-700 border border-rose-200">
                            <XCircle className="w-3 h-3" /> مرفوض
                          </span>
                        )}
                      </td>

                      {/* Actions */}
                      <td className="py-3.5 px-4 text-center">
                        <div className="flex items-center justify-center gap-2">
                          {/* Preview Button */}
                          <button
                            onClick={() => handleOpenPreview(doc)}
                            className="p-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg transition-colors"
                            title="معاينة المستند"
                          >
                            <Eye className="w-4 h-4" />
                          </button>

                          {/* Quick Approve Button */}
                          {doc.status !== 'APPROVED' && (
                            <button
                              onClick={() => handleApprove(doc)}
                              disabled={reviewMutation.isPending}
                              className="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-lg text-[11px] transition-colors shadow-sm"
                            >
                              اعتماد
                            </button>
                          )}

                          {/* Quick Reject Button */}
                          {doc.status !== 'REJECTED' && (
                            <button
                              onClick={() => handleOpenReject(doc)}
                              disabled={reviewMutation.isPending}
                              className="px-2.5 py-1 bg-rose-600 hover:bg-rose-700 text-white font-bold rounded-lg text-[11px] transition-colors shadow-sm"
                            >
                              رفض
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {/* Pagination Footer */}
        {totalPages > 1 && (
          <div className="p-4 bg-slate-50 border-t border-slate-200/80 flex items-center justify-between text-xs text-slate-600">
            <span>
              إجمالي المستندات: <strong>{total}</strong> (الصفحة {page} من {totalPages})
            </span>
            <div className="flex items-center gap-2">
              <button
                onClick={() => setPage((p) => Math.max(p - 1, 1))}
                disabled={page <= 1}
                className="p-1.5 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-40"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
              <button
                onClick={() => setPage((p) => Math.min(p + 1, totalPages))}
                disabled={page >= totalPages}
                className="p-1.5 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-40"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Presigned Inspection & Preview Modal */}
      {previewDoc && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-sm animate-fade-in">
          <div className="bg-white rounded-3xl shadow-2xl max-w-4xl w-full p-6 space-y-4 text-right border border-slate-200 relative overflow-hidden flex flex-col max-h-[92vh]">
            <div className="flex items-center justify-between border-b border-slate-100 pb-4">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 bg-amber-50 text-amber-600 rounded-xl flex items-center justify-center font-bold">
                  <FileCheck className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-extrabold text-slate-900 text-base">
                    تدقيق: {getDocTypeLabel(previewDoc.documentType)}
                  </h3>
                  <div className="text-xs text-slate-500 flex flex-wrap gap-2 mt-0.5">
                    <span>
                      المالك:{' '}
                      <strong className="text-slate-800">
                        {previewDoc.ownerDetails?.tradeName ||
                          previewDoc.ownerDetails?.companyLegalName ||
                          previewDoc.ownerDetails?.userName ||
                          previewDoc.ownerId}
                      </strong>
                    </span>
                    {previewDoc.ownerDetails?.email && (
                      <span className="text-slate-400">({previewDoc.ownerDetails.email})</span>
                    )}
                    {previewDoc.ownerDetails?.phoneNumber && (
                      <span className="text-slate-400">• هاتف: {previewDoc.ownerDetails.phoneNumber}</span>
                    )}
                  </div>
                </div>
              </div>
              <button
                onClick={() => {
                  setPreviewDoc(null);
                  setPreviewUrl(null);
                }}
                className="p-2 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-xl transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Document Viewer */}
            <div className="flex-1 overflow-auto flex items-center justify-center bg-slate-100 rounded-2xl border border-slate-200 p-2 min-h-[350px]">
              {loadingPreview ? (
                <div className="text-center space-y-2">
                  <Loader2 className="w-8 h-8 animate-spin text-amber-500 mx-auto" />
                  <span className="text-xs font-semibold text-slate-500">جاري فك تشفير وتجهيز المعاينة...</span>
                </div>
              ) : previewUrl ? (
                (previewDoc.mimeType === 'application/pdf' ||
                previewDoc.originalFileName?.toLowerCase().endsWith('.pdf') ||
                previewUrl.toLowerCase().includes('.pdf')) ? (
                  <iframe
                    src={previewUrl}
                    title="معاينة المستند"
                    className="w-full h-[520px] rounded-xl border-none"
                  />
                ) : (
                  <img
                    src={previewUrl}
                    alt="معاينة المستند"
                    className="max-h-[520px] w-auto object-contain rounded-xl shadow-md"
                  />
                )
              ) : (
                <div className="text-xs text-slate-400">تعذر تحميل المعاينة</div>
              )}
            </div>

            {/* Decision Bar inside preview */}
            <div className="flex items-center justify-between border-t border-slate-100 pt-4">
              {previewUrl && (
                <a
                  href={previewUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 text-xs text-blue-600 font-bold hover:underline"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>فتح في نافذة كاملة</span>
                </a>
              )}

              <div className="flex items-center gap-3">
                <button
                  onClick={() => {
                    handleApprove(previewDoc);
                  }}
                  disabled={reviewMutation.isPending}
                  className="px-5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-xl text-xs transition-colors shadow-md shadow-emerald-600/20"
                >
                  اعتماد المستند (APPROVE)
                </button>

                <button
                  onClick={() => {
                    handleOpenReject(previewDoc);
                  }}
                  disabled={reviewMutation.isPending}
                  className="px-5 py-2 bg-rose-600 hover:bg-rose-700 text-white font-bold rounded-xl text-xs transition-colors shadow-md shadow-rose-600/20"
                >
                  رفض المستند (REJECT)
                </button>

                <button
                  onClick={() => {
                    setPreviewDoc(null);
                    setPreviewUrl(null);
                  }}
                  className="px-4 py-2 bg-slate-200 hover:bg-slate-300 text-slate-700 font-bold rounded-xl text-xs transition-colors"
                >
                  إغلاق
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Rejection Modal with Mandatory Reason */}
      {rejectingDoc && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-sm animate-fade-in">
          <div className="bg-white rounded-3xl shadow-2xl max-w-lg w-full p-6 space-y-4 text-right border border-slate-200 relative">
            <button
              onClick={() => setRejectingDoc(null)}
              className="absolute top-4 left-4 p-2 text-slate-400 hover:text-slate-700 rounded-xl"
            >
              <X className="w-5 h-5" />
            </button>

            <div className="flex items-center gap-3 border-b border-slate-100 pb-3">
              <div className="w-10 h-10 bg-rose-50 text-rose-600 rounded-xl flex items-center justify-center font-bold">
                <ShieldAlert className="w-5 h-5" />
              </div>
              <div>
                <h3 className="font-extrabold text-slate-900 text-base">رفض مستند التوثيق</h3>
                <span className="text-xs text-slate-400">
                  {getDocTypeLabel(rejectingDoc.documentType)}
                </span>
              </div>
            </div>

            <p className="text-xs text-slate-600 leading-relaxed">
              يرجى كتابة سبب الرفض بدقة وبشكل تفصيلي ليتم إرساله في إشعار للمستخدم حتى يتمكن من تعديله
              وإعادة رفعه.
            </p>

            {rejectionError && (
              <div className="bg-rose-50 border border-rose-200 p-3 rounded-xl text-xs text-rose-800 font-semibold flex items-center gap-2">
                <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                <span>{rejectionError}</span>
              </div>
            )}

            <textarea
              value={rejectionReason}
              onChange={(e) => {
                setRejectionReason(e.target.value);
                setRejectionError(null);
              }}
              rows={4}
              placeholder="مثال: صورة بطاقة الرقم القومي غير واضحة وبها انعكاس ضوئي يحجب الأرقام / السجل التجاري منتهي الصلاحية..."
              className="w-full p-3 bg-slate-50 border border-slate-200 rounded-2xl text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-rose-500/20 focus:border-rose-500 resize-none font-medium leading-relaxed"
            />

            <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-100">
              <button
                onClick={() => setRejectingDoc(null)}
                className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold rounded-xl text-xs transition-colors"
              >
                إلغاء
              </button>
              <button
                onClick={handleConfirmReject}
                disabled={reviewMutation.isPending}
                className="px-5 py-2 bg-rose-600 hover:bg-rose-700 text-white font-bold rounded-xl text-xs transition-colors shadow-md shadow-rose-600/20 flex items-center gap-2"
              >
                {reviewMutation.isPending && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>تأكيد الرفض والإشعار</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default AdminKycReviewPage;
