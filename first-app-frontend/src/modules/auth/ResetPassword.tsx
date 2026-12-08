import React, { useState } from 'react';
import { useNavigate, useSearchParams, Link } from 'react-router-dom';
import {
  KeyRound,
  Mail,
  Lock,
  AlertCircle,
  CheckCircle2,
  ArrowRight,
  Eye,
  EyeOff,
  Check,
  RefreshCw,
} from 'lucide-react';
import { authService } from '../../services/auth.service';

export const ResetPassword: React.FC = () => {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const [email, setEmail] = useState(searchParams.get('email') || '');
  const [otp, setOtp] = useState('');
  const [resetToken, setResetToken] = useState<string | null>(null);

  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);

  const [step, setStep] = useState<'VERIFY_OTP' | 'SET_PASSWORD'>(
    searchParams.get('token') ? 'SET_PASSWORD' : 'VERIFY_OTP',
  );

  const [isLoading, setIsLoading] = useState(false);
  const [isResending, setIsResending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Real-time password requirement checkers matching backend regex
  const hasMinLength = newPassword.length >= 8;
  const hasUppercase = /[A-Z]/.test(newPassword);
  const hasLowercase = /[a-z]/.test(newPassword);
  const hasNumber = /\d/.test(newPassword);
  const hasSpecial = /[@$!%*?&_\-#]/.test(newPassword);
  const isPasswordValid =
    hasMinLength && hasUppercase && hasLowercase && hasNumber && hasSpecial;
  const isMatching = newPassword === confirmPassword && confirmPassword.length > 0;

  // Step 2: Verify OTP and obtain short-lived cryptographic resetToken
  const handleVerifyOtp = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setError(null);
    setSuccessMsg(null);

    const cleanEmail = email.trim();
    const cleanOtp = otp.trim();

    if (!cleanEmail) {
      setError('يرجى إدخال البريد الإلكتروني');
      return;
    }

    if (cleanOtp.length !== 6) {
      setError('يجب إدخال رمز التحقق (OTP) المكون من 6 أرقام');
      return;
    }

    setIsLoading(true);

    try {
      const response = await authService.verifyResetOtp(cleanEmail, cleanOtp);
      const token =
        response?.data?.resetToken ||
        response?.resetToken ||
        response?.data?.token;

      if (!token) {
        throw new Error('لم يتم استلام رمز الاستعادة من الخادم');
      }

      setResetToken(token);
      setSuccessMsg('تم التحقق من رمز OTP بنجاح! يمكنك الآن تعيين كلمة المرور الجديدة.');
      setStep('SET_PASSWORD');
      return token;
    } catch (err: any) {
      const msg =
        err.response?.data?.message ||
        err.message ||
        'رمز التحقق غير صحيح أو انتهت صلاحيته. يرجى التأكد والمحاولة مرة أخرى.';
      setError(Array.isArray(msg) ? msg.join(' | ') : msg);
      return null;
    } finally {
      setIsLoading(false);
    }
  };

  // Resend OTP helper
  const handleResendOtp = async () => {
    const cleanEmail = email.trim();
    if (!cleanEmail) {
      setError('يرجى إدخال البريد الإلكتروني أولاً');
      return;
    }

    setIsResending(true);
    setError(null);
    setSuccessMsg(null);

    try {
      const res = await authService.forgotPassword(cleanEmail);
      setSuccessMsg(
        res?.message || 'تم إرسال رمز تحقق جديد إلى بريدك الإلكتروني.',
      );
    } catch (err: any) {
      const msg =
        err.response?.data?.message || 'تعذر إعادة إرسال رمز التحقق في الوقت الحالي.';
      setError(Array.isArray(msg) ? msg.join(' | ') : msg);
    } finally {
      setIsResending(false);
    }
  };

  // Step 3: Reset password using verified resetToken
  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccessMsg(null);

    if (!isPasswordValid) {
      setError(
        'كلمة المرور يجب أن تحتوي على 8 أحرف على الأقل، وحرف كبير، وحرف صغير، ورقم، ورمز خاص واحد على الأقل (@$!%*?&_-#)',
      );
      return;
    }

    if (newPassword !== confirmPassword) {
      setError('كلمتا المرور غير متطابقتين');
      return;
    }

    let activeResetToken = resetToken;

    // If somehow token is missing but OTP is filled, auto-verify first
    if (!activeResetToken) {
      if (otp.trim().length === 6) {
        activeResetToken = await handleVerifyOtp();
        if (!activeResetToken) return;
      } else {
        setError('يرجى التحقق من رمز OTP أولاً قبل حفظ كلمة المرور');
        setStep('VERIFY_OTP');
        return;
      }
    }

    setIsLoading(true);

    try {
      const response = await authService.resetPassword({
        newPassword,
        resetToken: activeResetToken,
      });

      const msg =
        response?.message ||
        'تم إعادة تعيين كلمة المرور بنجاح! يمكنك الآن تسجيل الدخول بكلمة المرور الجديدة.';
      setSuccessMsg(msg);

      // Auto redirect to login with prefilled email
      setTimeout(() => {
        navigate(
          `/login?email=${encodeURIComponent(email.trim())}&resetSuccess=true`,
        );
      }, 1500);
    } catch (err: any) {
      const msg =
        err.response?.data?.message ||
        err.message ||
        'فشل إعادة تعيين كلمة المرور. قد تكون الجلسة منتهية أو الرمز مستخدم مسبقاً.';
      setError(Array.isArray(msg) ? msg.join(' | ') : msg);
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4" dir="rtl">
      <div className="max-w-md w-full bg-white rounded-2xl shadow-xl border border-slate-100 overflow-hidden">
        {/* Header Banner */}
        <div className="bg-gradient-to-r from-blue-600 to-indigo-700 p-8 text-white text-center">
          <div className="w-16 h-16 bg-white/10 backdrop-blur-md rounded-2xl flex items-center justify-center mx-auto mb-4 border border-white/20 shadow-inner">
            <Lock className="w-8 h-8 text-white" />
          </div>
          <h2 className="text-2xl font-bold tracking-tight">إعادة تعيين كلمة المرور</h2>
          <p className="text-blue-100 text-xs mt-1 leading-relaxed">
            {step === 'VERIFY_OTP'
              ? 'الخطوة 1: أدخل رمز OTP المكون من 6 أرقام لتأكيد هويتك'
              : 'الخطوة 2: أدخل كلمة المرور الجديدة لحسابك'}
          </p>

          {/* Steps Indicator */}
          <div className="flex items-center justify-center gap-2 mt-4">
            <span
              className={`h-2 rounded-full transition-all ${
                step === 'VERIFY_OTP' ? 'w-8 bg-white' : 'w-2 bg-white/40'
              }`}
            />
            <span
              className={`h-2 rounded-full transition-all ${
                step === 'SET_PASSWORD' ? 'w-8 bg-white' : 'w-2 bg-white/40'
              }`}
            />
          </div>
        </div>

        {/* Content Body */}
        <div className="p-8 space-y-5">
          {error && (
            <div className="bg-red-50 text-red-700 text-xs sm:text-sm p-4 rounded-xl flex items-start gap-3 border border-red-200 shadow-sm animate-fade-in font-medium">
              <AlertCircle className="w-5 h-5 text-red-500 shrink-0 mt-0.5" />
              <div className="flex-1 leading-relaxed">{error}</div>
            </div>
          )}

          {successMsg && (
            <div className="bg-emerald-50 text-emerald-700 text-xs sm:text-sm p-4 rounded-xl flex items-start gap-3 border border-emerald-200 shadow-sm animate-fade-in font-medium">
              <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
              <div className="flex-1 leading-relaxed">{successMsg}</div>
            </div>
          )}

          {step === 'VERIFY_OTP' ? (
            /* ================= STEP 1: VERIFY RESET OTP ================= */
            <form onSubmit={handleVerifyOtp} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  البريد الإلكتروني
                </label>
                <div className="relative">
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="example@domain.com"
                    autoComplete="email"
                    className="w-full pr-10 pl-4 py-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 focus:bg-white transition-all text-sm text-slate-800"
                  />
                  <Mail className="w-4 h-4 text-slate-400 absolute right-3.5 top-3" />
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="block text-xs font-semibold text-slate-700">
                    رمز التحقق (OTP)
                  </label>
                  <button
                    type="button"
                    onClick={handleResendOtp}
                    disabled={isResending || isLoading}
                    className="text-xs text-blue-600 hover:text-blue-700 hover:underline flex items-center gap-1 font-semibold disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3 h-3 ${isResending ? 'animate-spin' : ''}`} />
                    <span>إعادة إرسال الرمز</span>
                  </button>
                </div>
                <div className="relative">
                  <input
                    type="text"
                    required
                    maxLength={6}
                    value={otp}
                    onChange={(e) => setOtp(e.target.value.replace(/\D/g, ''))}
                    placeholder="123456"
                    autoComplete="one-time-code"
                    className="w-full pr-10 pl-4 py-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 focus:bg-white transition-all text-base font-mono tracking-widest text-slate-900 text-center"
                  />
                  <KeyRound className="w-4 h-4 text-slate-400 absolute right-3.5 top-3.5" />
                </div>
                <span className="text-[11px] text-slate-400 mt-1 block">
                  أدخل الرمز المكون من 6 أرقام المرسل إلى بريدك الإلكتروني
                </span>
              </div>

              <button
                type="submit"
                disabled={isLoading || otp.trim().length !== 6}
                className="w-full py-3 bg-blue-600 hover:bg-blue-700 active:bg-blue-800 text-white font-semibold rounded-xl shadow-lg shadow-blue-500/25 transition-all flex items-center justify-center gap-2 text-sm disabled:opacity-60 disabled:cursor-not-allowed"
              >
                {isLoading ? (
                  <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                ) : (
                  <>
                    <span>التحقق من الرمز ومتابعة</span>
                    <ArrowRight className="w-4 h-4 rotate-180" />
                  </>
                )}
              </button>
            </form>
          ) : (
            /* ================= STEP 2: SET NEW PASSWORD ================= */
            <form onSubmit={handleResetPassword} className="space-y-4">
              <div className="bg-blue-50/70 border border-blue-100 rounded-xl p-3 flex items-center justify-between text-xs text-blue-900">
                <span className="truncate max-w-[200px] font-medium">{email}</span>
                <button
                  type="button"
                  onClick={() => setStep('VERIFY_OTP')}
                  className="text-blue-600 hover:underline font-bold text-[11px]"
                >
                  تغيير الحساب / الرمز
                </button>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  كلمة المرور الجديدة
                </label>
                <div className="relative">
                  <input
                    type={showNewPassword ? 'text' : 'password'}
                    required
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="••••••••"
                    autoComplete="new-password"
                    spellCheck="false"
                    className="w-full pr-10 pl-11 py-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 focus:bg-white transition-all text-sm text-slate-800"
                  />
                  <Lock className="w-4 h-4 text-slate-400 absolute right-3.5 top-3" />
                  <button
                    type="button"
                    onClick={() => setShowNewPassword(!showNewPassword)}
                    className="absolute left-3.5 top-3 text-slate-400 hover:text-slate-600 focus:outline-none"
                    tabIndex={-1}
                  >
                    {showNewPassword ? (
                      <EyeOff className="w-4 h-4" />
                    ) : (
                      <Eye className="w-4 h-4" />
                    )}
                  </button>
                </div>
              </div>

              {/* Password Requirement Checklist */}
              <div className="bg-slate-50 border border-slate-100 rounded-xl p-3 text-xs space-y-1.5">
                <span className="font-bold text-slate-600 block text-[11px] mb-1">
                  شروط كلمة المرور:
                </span>
                <div className="grid grid-cols-2 gap-1.5 text-[11px]">
                  <div
                    className={`flex items-center gap-1.5 ${
                      hasMinLength ? 'text-emerald-600 font-bold' : 'text-slate-400'
                    }`}
                  >
                    <Check className={`w-3.5 h-3.5 ${hasMinLength ? 'opacity-100' : 'opacity-30'}`} />
                    <span>8 أحرف على الأقل</span>
                  </div>
                  <div
                    className={`flex items-center gap-1.5 ${
                      hasUppercase ? 'text-emerald-600 font-bold' : 'text-slate-400'
                    }`}
                  >
                    <Check className={`w-3.5 h-3.5 ${hasUppercase ? 'opacity-100' : 'opacity-30'}`} />
                    <span>حرف كبير (A-Z)</span>
                  </div>
                  <div
                    className={`flex items-center gap-1.5 ${
                      hasLowercase ? 'text-emerald-600 font-bold' : 'text-slate-400'
                    }`}
                  >
                    <Check className={`w-3.5 h-3.5 ${hasLowercase ? 'opacity-100' : 'opacity-30'}`} />
                    <span>حرف صغير (a-z)</span>
                  </div>
                  <div
                    className={`flex items-center gap-1.5 ${
                      hasNumber ? 'text-emerald-600 font-bold' : 'text-slate-400'
                    }`}
                  >
                    <Check className={`w-3.5 h-3.5 ${hasNumber ? 'opacity-100' : 'opacity-30'}`} />
                    <span>رقم واحد على الأقل</span>
                  </div>
                  <div
                    className={`flex items-center gap-1.5 col-span-2 ${
                      hasSpecial ? 'text-emerald-600 font-bold' : 'text-slate-400'
                    }`}
                  >
                    <Check className={`w-3.5 h-3.5 ${hasSpecial ? 'opacity-100' : 'opacity-30'}`} />
                    <span>رمز خاص (@$!%*?&_-#)</span>
                  </div>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  تأكيد كلمة المرور الجديدة
                </label>
                <div className="relative">
                  <input
                    type={showConfirmPassword ? 'text' : 'password'}
                    required
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="••••••••"
                    autoComplete="new-password"
                    spellCheck="false"
                    className="w-full pr-10 pl-11 py-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 focus:bg-white transition-all text-sm text-slate-800"
                  />
                  <Lock className="w-4 h-4 text-slate-400 absolute right-3.5 top-3" />
                  <button
                    type="button"
                    onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                    className="absolute left-3.5 top-3 text-slate-400 hover:text-slate-600 focus:outline-none"
                    tabIndex={-1}
                  >
                    {showConfirmPassword ? (
                      <EyeOff className="w-4 h-4" />
                    ) : (
                      <Eye className="w-4 h-4" />
                    )}
                  </button>
                </div>
                {confirmPassword && !isMatching && (
                  <span className="text-[11px] text-red-500 mt-1 block">
                    كلمتا المرور غير متطابقتين
                  </span>
                )}
              </div>

              <button
                type="submit"
                disabled={isLoading || !isPasswordValid || !isMatching}
                className="w-full py-3 bg-blue-600 hover:bg-blue-700 active:bg-blue-800 text-white font-semibold rounded-xl shadow-lg shadow-blue-500/25 transition-all flex items-center justify-center gap-2 text-sm disabled:opacity-60 disabled:cursor-not-allowed"
              >
                {isLoading ? (
                  <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                ) : (
                  <>
                    <span>حفظ كلمة المرور الجديدة</span>
                    <ArrowRight className="w-4 h-4 rotate-180" />
                  </>
                )}
              </button>
            </form>
          )}

          <div className="pt-4 border-t border-slate-100 flex items-center justify-between text-xs text-slate-500">
            <Link
              to="/login"
              className="font-bold text-blue-600 hover:text-blue-700 hover:underline flex items-center gap-1"
            >
              <ArrowRight className="w-3.5 h-3.5" />
              العودة لتسجيل الدخول
            </Link>

            <Link
              to="/forgot-password"
              className="text-slate-500 hover:text-slate-800 underline"
            >
              طلب رمز تحقق جديد
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
};

export default ResetPassword;
