import React, { useState, useEffect } from 'react';
import {
  ShieldCheck,
  FileText,
  UploadCloud,
  CheckCircle2,
  Clock,
  XCircle,
  Eye,
  AlertCircle,
  Loader2,
  FileCheck,
  RefreshCw,
  ExternalLink,
  X,
  Lock,
  Ban,
  AlertTriangle,
} from 'lucide-react';
import { useAuthStore } from '../../../store/useAuthStore';
import verificationApi from '../../../api/verificationApi';
import type {
  VerificationDocumentType,
  MyVerificationStatusResponse,
  DocumentStatusItem,
} from '../../../types/verification';

interface DocumentConfig {
  type: VerificationDocumentType;
  title: string;
  subtitle: string;
  description: string;
  requiredFor: 'ALL' | 'COMPANY_ONLY' | 'SELLER_ONLY';
}

const DOCUMENT_CONFIGS: DocumentConfig[] = [
  {
    type: 'NATIONAL_ID_FRONT',
    title: 'بطاقة الرقم القومي (الوجه الأمامي)',
    subtitle: 'صورة واضحة للوجه الأمامي لبطاقة الرقم القومي السارية',
    description:
      'يجب أن تظهر كافة البيانات (الاسم، الرقم القومي، الصورة الشخصية) بوضوح تام وبدون انعكاسات ضوئية.',
    requiredFor: 'ALL',
  },
  {
    type: 'NATIONAL_ID_BACK',
    title: 'بطاقة الرقم القومي (الوجه الخلفي)',
    subtitle: 'صورة واضحة للوجه الخلفي لبطاقة الرقم القومي السارية',
    description:
      'يجب أن تكون خانة المهنة وتاريخ انتهاء الصلاحية واضحة ومقروءة بالكامل.',
    requiredFor: 'ALL',
  },
  {
    type: 'COMMERCIAL_REGISTER',
    title: 'مستخرج السجل التجاري الحديث',
    subtitle: 'مستخرج رسمي وحديث للسجل التجاري للشركة',
    description:
      'مطلوب حصراً للشركات. يجب أن يكون السجل حديثاً (لم يمر عليه أكثر من 3 أشهر) ومطابقاً لاسم الكيان.',
    requiredFor: 'COMPANY_ONLY',
  },
];

interface KycDocumentUploadSectionProps {
  onStatusChange?: (status: MyVerificationStatusResponse) => void;
  className?: string;
  showTitle?: boolean;
}

export const KycDocumentUploadSection: React.FC<KycDocumentUploadSectionProps> = ({
  onStatusChange,
  className = '',
  showTitle = true,
}) => {
  const { user } = useAuthStore();
  const [statusData, setStatusData] = useState<MyVerificationStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [uploadingType, setUploadingType] = useState<VerificationDocumentType | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Preview modal state
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewTitle, setPreviewTitle] = useState<string>('');
  const [loadingPreview, setLoadingPreview] = useState(false);

  const fetchStatus = async () => {
    try {
      setLoading(true);
      setErrorMsg(null);
      const res = await verificationApi.getMyStatus();
      setStatusData(res);
      if (onStatusChange) {
        onStatusChange(res);
      }
    } catch (err: any) {
      setErrorMsg(
        err.response?.data?.message ||
          'تعذر تحميل حالة مستندات التوثيق في الوقت الحالي.',
      );
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchStatus();
  }, []);

  // 1. Resolve SellingEntity Status and evaluate Access Control
  const currentEntityStatus = (
    statusData?.entityStatus ||
    user?.entityStatus ||
    ''
  ).toUpperCase().trim();

  const isUploadAllowed =
    currentEntityStatus === 'PENDING_APPROVAL' ||
    currentEntityStatus === 'APPROVED' ||
    currentEntityStatus === 'ACTIVE';

  const isSuspended = currentEntityStatus === 'SUSPENDED';
  const isRejected = currentEntityStatus === 'REJECTED';
  const isDeactivated = currentEntityStatus === 'DEACTIVATED';

  // 2. Resolve Entity Type (Tailor documents list)
  const resolvedEntityType =
    statusData?.entityType ||
    (user?.role?.toLowerCase() === 'company_admin'
      ? 'COMPANY'
      : 'INDEPENDENT_SELLER');
  const isCompany = resolvedEntityType === 'COMPANY';

  // Filter required documents strictly by entity type
  const relevantConfigs = DOCUMENT_CONFIGS.filter((cfg) => {
    if (cfg.requiredFor === 'COMPANY_ONLY') {
      return isCompany;
    }
    if (cfg.requiredFor === 'SELLER_ONLY') {
      return !isCompany;
    }
    return true;
  });

  const getDocStatus = (
    type: VerificationDocumentType,
  ): DocumentStatusItem | undefined => {
    if (!statusData) return undefined;
    if (type === 'COMMERCIAL_REGISTER') {
      return statusData.companyVerification?.documents?.find(
        (d) => d.documentType === type && d.isLatest,
      );
    }
    return statusData.userVerification?.documents?.find(
      (d) => d.documentType === type && d.isLatest,
    );
  };

  const handleFileUpload = async (
    type: VerificationDocumentType,
    event: React.ChangeEvent<HTMLInputElement>,
  ) => {
    if (!isUploadAllowed) {
      setErrorMsg('رفع وتعديل المستندات غير متاح في حالة المتجر الحالية.');
      return;
    }

    const file = event.target.files?.[0];
    if (!file) return;

    // Reset input so re-selecting same file triggers change
    event.target.value = '';

    // Validate size (5MB strict)
    if (file.size > 5 * 1024 * 1024) {
      setErrorMsg('حجم الملف يتجاوز الحد الأقصى المسموح به (5 ميجابايت).');
      return;
    }

    // Validate MIME whitelist
    const allowedTypes = [
      'image/jpeg',
      'image/png',
      'image/webp',
      'application/pdf',
    ];
    if (!allowedTypes.includes(file.type)) {
      setErrorMsg(
        'صيغة الملف غير مدعومة. الصيغ المسموح بها: JPG، PNG، WebP، أو PDF.',
      );
      return;
    }

    try {
      setUploadingType(type);
      setErrorMsg(null);
      setSuccessMsg(null);

      await verificationApi.uploadAndConfirmDocument(type, file);
      setSuccessMsg(`تم رفع وتأكيد المستند بنجاح وهو الآن قيد المراجعة والتدقيق.`);
      await fetchStatus();
    } catch (err: any) {
      setErrorMsg(
        err.response?.data?.message ||
          err.message ||
          'حدث خطأ أثناء رفع وتأكيد المستند. يرجى المحاولة مرة أخرى.',
      );
    } finally {
      setUploadingType(null);
    }
  };

  const handlePreview = async (documentId: string, title: string) => {
    try {
      setLoadingPreview(true);
      setPreviewTitle(title);
      const res = await verificationApi.getDocumentViewUrl(documentId);
      setPreviewUrl(res.viewUrl);
    } catch (err: any) {
      setErrorMsg(
        err.response?.data?.message || 'تعذر استخراج رابط المعاينة المؤقت للمستند.',
      );
    } finally {
      setLoadingPreview(false);
    }
  };

  const allVerified =
    statusData?.userVerification?.isVerified &&
    (!isCompany || statusData?.companyVerification?.isVerified);

  if (loading && !statusData) {
    return (
      <div className="flex flex-col items-center justify-center p-8 space-y-3" dir="rtl">
        <Loader2 className="w-8 h-8 animate-spin text-blue-600" />
        <p className="text-xs font-semibold text-slate-500">
          جاري تحميل مستندات التوثيق الرسمية...
        </p>
      </div>
    );
  }

  return (
    <div className={`space-y-6 text-right ${className}`} dir="rtl">
      {/* Header Bar */}
      {showTitle && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-white p-5 rounded-2xl border border-slate-200/80 shadow-sm">
          <div className="flex items-start gap-3.5">
            <div className="w-11 h-11 bg-blue-50 text-blue-600 rounded-xl flex items-center justify-center shadow-inner shrink-0">
              <ShieldCheck className="w-6 h-6" />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-base font-extrabold text-slate-900">
                  مستندات التوثيق وإثبات الهوية (KYC)
                </h3>
                <span className="text-xs px-2.5 py-0.5 rounded-full font-bold bg-slate-100 text-slate-700">
                  {isCompany ? 'كيان تجاري / شركة' : 'بائع فردي مستقل'}
                </span>
                {allVerified ? (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                    <CheckCircle2 className="w-3.5 h-3.5" /> موثق بالكامل
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold bg-amber-50 text-amber-700 border border-amber-200">
                    <Clock className="w-3.5 h-3.5" /> بانتظار استكمال التوثيق
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-500 mt-1">
                يرجى رفع صور واضحة للمستندات المطلوبة لاعتماد تفعيل حساب المتجر.
              </p>
            </div>
          </div>

          <button
            onClick={fetchStatus}
            disabled={loading}
            className="flex items-center justify-center gap-1.5 px-3 py-1.5 bg-slate-50 hover:bg-slate-100 text-slate-700 font-semibold rounded-xl text-xs border border-slate-200 transition-colors self-start sm:self-center shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>تحديث</span>
          </button>
        </div>
      )}

      {/* Status-Based Access Control Notice Banners */}
      {!isUploadAllowed && (
        <div className="space-y-3 animate-fade-in">
          {isSuspended && (
            <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 flex items-start gap-3 text-amber-900 text-sm font-medium">
              <Ban className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
              <div>
                <h4 className="font-bold text-amber-800">حساب المتجر معلق حالياً</h4>
                <p className="text-xs text-amber-700 mt-0.5 leading-relaxed">
                  تم تعليق حساب المتجر مؤقتاً من قبل الإدارة. رفع وتعديل المستندات غير متاح في الوقت الحالي. يرجى مراجعة إدارة المنصة لرفع التعليق.
                </p>
              </div>
            </div>
          )}

          {isRejected && (
            <div className="bg-rose-50 border border-rose-200 rounded-2xl p-4 flex items-start gap-3 text-rose-900 text-sm font-medium">
              <XCircle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
              <div>
                <h4 className="font-bold text-rose-800">تم رفض طلب المتجر من قبل الإدارة</h4>
                <p className="text-xs text-rose-700 mt-0.5 leading-relaxed">
                  نأسف، تم رفض طلب المتجر. لا يمكن رفع أو تعديل أي مستندات جديدة.
                </p>
              </div>
            </div>
          )}

          {isDeactivated && (
            <div className="bg-slate-100 border border-slate-300 rounded-2xl p-4 flex items-start gap-3 text-slate-800 text-sm font-medium">
              <Lock className="w-5 h-5 text-slate-600 shrink-0 mt-0.5" />
              <div>
                <h4 className="font-bold text-slate-800">حساب المتجر معطل</h4>
                <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">
                  تم تعطيل حساب المتجر من قبل الإدارة. خدمة رفع المستندات غير متاحة حالياً.
                </p>
              </div>
            </div>
          )}

          {!isSuspended && !isRejected && !isDeactivated && (
            <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 flex items-start gap-3 text-amber-900 text-sm font-medium">
              <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
              <div>
                <h4 className="font-bold text-amber-800">حالة المتجر غير مؤهلة لرفع المستندات</h4>
                <p className="text-xs text-amber-700 mt-0.5 leading-relaxed">
                  الحالة الحالية ({currentEntityStatus || 'غير محددة'}) لا تسمح برفع المستندات في الوقت الراهن.
                </p>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Messages */}
      {errorMsg && (
        <div className="bg-rose-50 border border-rose-200 rounded-2xl p-3.5 flex items-center gap-2.5 text-rose-800 text-xs font-semibold animate-fade-in">
          <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
          <span>{errorMsg}</span>
        </div>
      )}

      {successMsg && (
        <div className="bg-emerald-50 border border-emerald-200 rounded-2xl p-3.5 flex items-center gap-2.5 text-emerald-800 text-xs font-semibold animate-fade-in">
          <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
          <span>{successMsg}</span>
        </div>
      )}

      {/* Document Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {relevantConfigs.map((cfg) => {
          const doc = getDocStatus(cfg.type);
          const isUploaded = Boolean(doc);
          const status = doc?.status || 'NOT_SUBMITTED';
          const isUploading = uploadingType === cfg.type;

          return (
            <div
              key={cfg.type}
              className={`bg-white rounded-2xl p-5 border transition-all flex flex-col justify-between ${
                status === 'APPROVED'
                  ? 'border-emerald-200 shadow-sm shadow-emerald-500/5'
                  : status === 'REJECTED'
                  ? 'border-rose-200 shadow-sm shadow-rose-500/5'
                  : status === 'PENDING_REVIEW'
                  ? 'border-amber-200 shadow-sm shadow-amber-500/5'
                  : 'border-slate-200/80 hover:border-slate-300'
              }`}
            >
              <div className="space-y-3.5">
                {/* Header Icon + Status Badge */}
                <div className="flex items-center justify-between">
                  <div
                    className={`w-10 h-10 rounded-xl flex items-center justify-center font-bold ${
                      status === 'APPROVED'
                        ? 'bg-emerald-50 text-emerald-600'
                        : status === 'REJECTED'
                        ? 'bg-rose-50 text-rose-600'
                        : status === 'PENDING_REVIEW'
                        ? 'bg-amber-50 text-amber-600'
                        : 'bg-slate-100 text-slate-500'
                    }`}
                  >
                    <FileText className="w-5 h-5" />
                  </div>

                  {status === 'APPROVED' && (
                    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                      <CheckCircle2 className="w-3 h-3" /> معتمد ومطابق
                    </span>
                  )}
                  {status === 'PENDING_REVIEW' && (
                    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-50 text-amber-700 border border-amber-200">
                      <Clock className="w-3 h-3" /> قيد المراجعة
                    </span>
                  )}
                  {status === 'REJECTED' && (
                    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-rose-50 text-rose-700 border border-rose-200">
                      <XCircle className="w-3 h-3" /> مرفوض
                    </span>
                  )}
                  {status === 'NOT_SUBMITTED' && (
                    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-slate-100 text-slate-600 border border-slate-200">
                      لم يتم الرفع بعد
                    </span>
                  )}
                </div>

                <div>
                  <div className="flex items-center gap-2">
                    <h4 className="font-extrabold text-slate-900 text-sm">
                      {cfg.title}
                    </h4>
                    <span className="text-[10px] font-semibold text-rose-500 bg-rose-50 px-1.5 py-0.5 rounded">
                      مطلوب
                    </span>
                  </div>
                  <p className="text-slate-500 text-xs mt-1 leading-relaxed">
                    {cfg.subtitle}
                  </p>
                </div>

                <div className="text-[11px] text-slate-400 bg-slate-50 p-2.5 rounded-xl border border-slate-100 leading-relaxed">
                  {cfg.description}
                </div>

                {/* Rejection Notice */}
                {status === 'REJECTED' && doc?.rejectionReason && (
                  <div className="bg-rose-50 border border-rose-200 p-2.5 rounded-xl text-xs text-rose-800 space-y-1">
                    <span className="font-bold flex items-center gap-1 text-[11px]">
                      <AlertCircle className="w-3.5 h-3.5 text-rose-600" /> سبب الرفض:
                    </span>
                    <p className="pr-3 text-[11px] leading-relaxed">{doc.rejectionReason}</p>
                    <span className="text-[10px] text-rose-600 font-semibold block pt-0.5">
                      يرجى إعادة رفع صورة جديدة أوضح تتلافى أسباب الرفض الموضحة.
                    </span>
                  </div>
                )}

                {/* Metadata info */}
                {doc && (
                  <div className="flex items-center justify-between text-[10px] text-slate-400 font-mono border-t border-slate-100 pt-2">
                    <span>الإصدار: v{doc.version}</span>
                    {doc.reviewedAt && (
                      <span>
                        تمت المراجعة:{' '}
                        {new Date(doc.reviewedAt).toLocaleDateString('ar-EG')}
                      </span>
                    )}
                  </div>
                )}
              </div>

              {/* Actions Footer */}
              <div className="pt-4 border-t border-slate-100 mt-4 space-y-2">
                {/* View Document Button if uploaded */}
                {doc?.documentId && (
                  <button
                    onClick={() => handlePreview(doc.documentId, cfg.title)}
                    disabled={loadingPreview}
                    className="w-full flex items-center justify-center gap-1.5 py-2 px-3 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold rounded-xl text-xs transition-colors"
                  >
                    <Eye className="w-3.5 h-3.5" />
                    <span>معاينة المستند المرفوع</span>
                  </button>
                )}

                {/* Upload or Re-upload button (Strictly governed by status-based access control) */}
                {isUploadAllowed ? (
                  <label
                    className={`w-full flex items-center justify-center gap-2 py-2 px-3 font-bold rounded-xl text-xs transition-all cursor-pointer ${
                      isUploading
                        ? 'bg-slate-200 text-slate-500 cursor-not-allowed'
                        : status === 'REJECTED'
                        ? 'bg-rose-600 hover:bg-rose-700 text-white shadow-md shadow-rose-600/20'
                        : status === 'APPROVED'
                        ? 'bg-slate-800 hover:bg-slate-900 text-white shadow-sm'
                        : 'bg-blue-600 hover:bg-blue-700 text-white shadow-md shadow-blue-600/20'
                    }`}
                  >
                    {isUploading ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>جاري الرفع والتأكيد...</span>
                      </>
                    ) : (
                      <>
                        <UploadCloud className="w-3.5 h-3.5" />
                        <span>
                          {status === 'APPROVED'
                            ? 'تحديث / استبدال المستند'
                            : isUploaded
                            ? 'إعادة رفع مستند بديل'
                            : 'رفع المستند الآن'}
                        </span>
                      </>
                    )}
                    <input
                      type="file"
                      disabled={isUploading}
                      accept=".jpg,.jpeg,.png,.webp,.pdf"
                      onChange={(e) => handleFileUpload(cfg.type, e)}
                      className="hidden"
                    />
                  </label>
                ) : (
                  <button
                    disabled
                    className="w-full flex items-center justify-center gap-1.5 py-2 px-3 bg-slate-100 text-slate-400 font-semibold rounded-xl text-xs cursor-not-allowed border border-slate-200"
                  >
                    <Lock className="w-3.5 h-3.5" />
                    <span>الرفع غير متاح حالياً</span>
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Presigned Document Preview Modal */}
      {previewUrl && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-sm animate-fade-in">
          <div className="bg-white rounded-3xl shadow-2xl max-w-3xl w-full p-6 space-y-4 text-right border border-slate-200 relative overflow-hidden flex flex-col max-h-[90vh]">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 bg-blue-50 text-blue-600 rounded-xl flex items-center justify-center font-bold">
                  <FileCheck className="w-5 h-5" />
                </div>
                <div>
                  <h4 className="font-extrabold text-slate-900 text-sm">
                    {previewTitle}
                  </h4>
                  <span className="text-[11px] text-slate-400">
                    معاينة مؤقتة آمنة (تنتهي تلقائياً خلال 15 دقيقة)
                  </span>
                </div>
              </div>
              <button
                onClick={() => setPreviewUrl(null)}
                className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-xl transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-auto flex items-center justify-center bg-slate-50 rounded-2xl border border-slate-100 p-2 min-h-[300px]">
              {previewUrl.toLowerCase().includes('.pdf') ? (
                <iframe
                  src={previewUrl}
                  title={previewTitle}
                  className="w-full h-[500px] rounded-xl border-none"
                />
              ) : (
                <img
                  src={previewUrl}
                  alt={previewTitle}
                  className="max-h-[500px] w-auto object-contain rounded-xl shadow-sm"
                />
              )}
            </div>

            <div className="flex items-center justify-between pt-2">
              <a
                href={previewUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 text-xs text-blue-600 font-bold hover:underline"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>فتح في نافذة جديدة</span>
              </a>

              <button
                onClick={() => setPreviewUrl(null)}
                className="px-4 py-2 bg-slate-800 hover:bg-slate-900 text-white font-bold rounded-xl text-xs transition-colors"
              >
                إغلاق
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default KycDocumentUploadSection;
