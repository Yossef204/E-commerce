import React from 'react';
import { ShieldCheck } from 'lucide-react';
import { KycDocumentUploadSection } from '../components/KycDocumentUploadSection';

export const VendorVerificationPage: React.FC = () => {
  return (
    <div className="max-w-5xl mx-auto space-y-8 p-4 sm:p-6 lg:p-8" dir="rtl">
      {/* Top Header Card */}
      <div className="bg-white rounded-3xl p-6 sm:p-8 shadow-sm border border-slate-200/80 relative overflow-hidden">
        <div className="flex items-start gap-4">
          <div className="w-14 h-14 bg-gradient-to-tr from-blue-600 to-indigo-600 text-white rounded-2xl flex items-center justify-center shadow-lg shadow-blue-500/20 shrink-0">
            <ShieldCheck className="w-8 h-8" />
          </div>
          <div>
            <h1 className="text-2xl font-black text-slate-900 tracking-tight">
              توثيق الهوية والنشاط التجاري (KYC)
            </h1>
            <p className="text-slate-500 text-sm mt-1 leading-relaxed max-w-2xl">
              تنفيذاً للضوابط الأمنية والتنظيمية للتجارة الإلكترونية، يرجى رفع صور واضحة لمستنداتك
              الرسمية لتمكين متجرك من استقبال المدفوعات وسحب الأرباح وتأكيد المنتجات.
            </p>
          </div>
        </div>
      </div>

      {/* Reusable KYC Document Upload Component */}
      <KycDocumentUploadSection showTitle={false} />
    </div>
  );
};

export default VendorVerificationPage;
