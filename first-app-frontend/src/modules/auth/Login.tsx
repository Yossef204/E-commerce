import React, { useState, useEffect } from 'react';
import { useNavigate, useSearchParams, Link } from 'react-router-dom';
import {
  Mail,
  Lock,
  AlertCircle,
  ArrowRight,
  ShieldCheck,
  Eye,
  EyeOff,
  CheckCircle2,
} from 'lucide-react';
import apiClient from '../../api/client';
import { useAuthStore, parseJwt } from '../../store/useAuthStore';
import type { UserRole } from '../../types/auth';

export const Login: React.FC = () => {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const setAuth = useAuthStore((state) => state.setAuth);

  const [email, setEmail] = useState(searchParams.get('email') || '');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successNotice, setSuccessNotice] = useState<string | null>(
    searchParams.get('resetSuccess') === 'true'
      ? 'تم إعادة تعيين كلمة المرور بنجاح! يرجى إدخال كلمة المرور الجديدة لتسجيل الدخول.'
      : null,
  );

  useEffect(() => {
    const emailParam = searchParams.get('email');
    if (emailParam && !email) {
      setEmail(emailParam);
    }
  }, [searchParams]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccessNotice(null);

    const cleanEmail = email.trim();
    const cleanPassword = password;

    if (!cleanEmail) {
      setError('يرجى إدخال البريد الإلكتروني');
      return;
    }

    if (!cleanPassword) {
      setError('يرجى إدخال كلمة المرور');
      return;
    }

    setIsLoading(true);

    try {
      const response = await apiClient.post('/auth/login', {
        email: cleanEmail,
        password: cleanPassword,
      });

      const responseData = response.data?.data || response.data;
      const { accessToken, refreshToken, sessionId, user: responseUser } = responseData;
      const parsedPayload = parseJwt(accessToken);

      const userRole: UserRole =
        (parsedPayload?.role as UserRole) || responseUser?.role || 'CUSTOMER';
      const sellingEntityId =
        responseUser?.sellingEntityId || parsedPayload?.sellingEntityId || undefined;
      const entityStatus =
        responseUser?.entityStatus ?? parsedPayload?.entityStatus ?? null;

      const userObj = {
        id: parsedPayload?.sub || responseUser?.id || '',
        email: parsedPayload?.email || responseUser?.email || cleanEmail,
        userName: responseUser?.userName || cleanEmail.split('@')[0],
        role: userRole,
        permissions: parsedPayload?.permissions || responseUser?.permissions || [],
        sellingEntityId,
        entityStatus,
      };

      setAuth({
        token: accessToken,
        refreshToken,
        sessionId,
        user: userObj,
      });

      const normalizedRole = (userRole || '').toLowerCase();
      const normalizedStatus = (entityStatus || '').toUpperCase();
      if (normalizedRole === 'customer' || normalizedRole === 'user') {
        navigate('/');
      } else if (
        normalizedRole === 'seller' ||
        normalizedRole === 'company_admin'
      ) {
        if (normalizedStatus === 'PENDING_APPROVAL') {
          navigate('/seller/pending-approval');
        } else if (normalizedStatus === 'ACTIVE' || normalizedStatus === 'APPROVED') {
          navigate('/seller/dashboard');
        } else if (!sellingEntityId) {
          navigate('/register-seller');
        } else {
          navigate('/seller/pending-approval');
        }
      } else if (normalizedRole === 'super_admin' || normalizedRole === 'admin') {
        navigate('/admin');
      } else {
        navigate('/');
      }
    } catch (err: any) {
      const msg =
        err.response?.data?.message ||
        err.message ||
        'فشل تسجيل الدخول. يرجى التحقق من صحة البريد الإلكتروني وكلمة المرور.';
      setError(Array.isArray(msg) ? msg.join(' | ') : msg);
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
      <div className="max-w-md w-full bg-white rounded-2xl shadow-xl border border-slate-100 overflow-hidden">
        {/* Header Banner */}
        <div className="bg-gradient-to-r from-blue-600 to-indigo-700 p-8 text-white text-center">
          <div className="w-16 h-16 bg-white/10 backdrop-blur-md rounded-2xl flex items-center justify-center mx-auto mb-4 border border-white/20 shadow-inner">
            <ShieldCheck className="w-9 h-9 text-white" />
          </div>
          <h2 className="text-2xl font-bold tracking-tight">تسجيل الدخول</h2>
          <p className="text-blue-100 text-sm mt-1">مرحباً بك مجدداً! يسعدنا رؤيتك مرة أخرى</p>
        </div>

        {/* Form Container */}
        <form onSubmit={handleSubmit} className="p-8 space-y-5" dir="rtl">
          {successNotice && (
            <div className="bg-emerald-50 text-emerald-800 text-xs sm:text-sm p-4 rounded-xl flex items-start gap-3 border border-emerald-200 shadow-sm animate-fade-in font-medium">
              <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
              <div className="flex-1 leading-relaxed">{successNotice}</div>
            </div>
          )}

          {error && (
            <div className="bg-red-50 text-red-700 text-xs sm:text-sm p-4 rounded-xl flex items-start gap-3 border border-red-200 shadow-sm animate-fade-in font-medium">
              <AlertCircle className="w-5 h-5 text-red-500 shrink-0 mt-0.5" />
              <div className="flex-1 leading-relaxed">{error}</div>
            </div>
          )}

          <div>
            <label htmlFor="login-email" className="block text-sm font-semibold text-slate-700 mb-2">
              البريد الإلكتروني
            </label>
            <div className="relative">
              <input
                id="login-email"
                name="email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="example@domain.com"
                autoComplete="email"
                spellCheck="false"
                className="w-full pr-11 pl-4 py-3 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 focus:bg-white transition-all text-sm text-slate-800"
              />
              <Mail className="w-5 h-5 text-slate-400 absolute right-3.5 top-3.5" />
            </div>
          </div>

          <div>
            <label htmlFor="login-password" className="block text-sm font-semibold text-slate-700 mb-2">
              كلمة المرور
            </label>
            <div className="relative">
              <input
                id="login-password"
                name="password"
                type={showPassword ? 'text' : 'password'}
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                autoComplete="current-password"
                spellCheck="false"
                autoCapitalize="off"
                autoCorrect="off"
                className="w-full pr-11 pl-11 py-3 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 focus:bg-white transition-all text-sm text-slate-800"
              />
              <Lock className="w-5 h-5 text-slate-400 absolute right-3.5 top-3.5" />
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                className="absolute left-3.5 top-3.5 text-slate-400 hover:text-slate-600 focus:outline-none"
                tabIndex={-1}
                aria-label={showPassword ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
              >
                {showPassword ? (
                  <EyeOff className="w-5 h-5" />
                ) : (
                  <Eye className="w-5 h-5" />
                )}
              </button>
            </div>
            <div className="flex justify-end mt-1.5">
              <Link
                to="/forgot-password"
                className="text-xs text-blue-600 hover:text-blue-700 hover:underline font-medium"
              >
                نسيت كلمة المرور؟
              </Link>
            </div>
          </div>

          <button
            type="submit"
            disabled={isLoading}
            className="w-full py-3.5 bg-blue-600 hover:bg-blue-700 active:bg-blue-800 text-white font-semibold rounded-xl shadow-lg shadow-blue-500/25 transition-all flex items-center justify-center gap-2 text-sm disabled:opacity-60 disabled:cursor-not-allowed"
          >
            {isLoading ? (
              <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin" />
            ) : (
              <>
                <span>تسجيل الدخول</span>
                <ArrowRight className="w-4 h-4 rotate-180" />
              </>
            )}
          </button>

          <div className="pt-4 border-t border-slate-100 text-center text-sm text-slate-600 space-y-2">
            <div>
              ليس لديك حساب بعد؟{' '}
              <Link to="/register" className="font-bold text-blue-600 hover:text-blue-700 hover:underline">
                إنشاء حساب جديد
              </Link>
            </div>
            <div className="pt-2 border-t border-slate-50 text-xs text-slate-500">
              ترغب في بيع منتجاتك معنا؟{' '}
              <Link to="/register-seller" className="font-bold text-indigo-600 hover:text-indigo-700 hover:underline">
                انضم كبائع / شركة من هنا
              </Link>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};

export const LoginPage = Login;
export default Login;
