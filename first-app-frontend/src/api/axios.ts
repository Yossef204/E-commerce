import axios from 'axios';

// قراءة الرابط من .env مع fallback لرابط ngrok وتجريد أي /api لاحقة
const rawBaseUrl =
  import.meta.env.VITE_API_BASE_URL ||
  'https://meadow-unfactual-hyun.ngrok-free.dev';

const baseURL = rawBaseUrl.replace(/\/api\/?$/, '').replace(/\/+$/, '');

const resolveStoredToken = (): string | null => {
  const direct =
    localStorage.getItem('token') ||
    localStorage.getItem('accessToken') ||
    localStorage.getItem('access_token');
  if (direct) return direct;

  try {
    const rawAuth = localStorage.getItem('auth-storage');
    if (!rawAuth) return null;
    const parsed = JSON.parse(rawAuth);
    return (
      parsed?.state?.token ||
      parsed?.state?.accessToken ||
      parsed?.state?.access_token ||
      parsed?.state?.user?.token ||
      parsed?.state?.user?.accessToken ||
      parsed?.token ||
      parsed?.accessToken ||
      null
    );
  } catch {
    return null;
  }
};

export const apiClient = axios.create({
  baseURL,
  headers: {
    'Content-Type': 'application/json',
    'ngrok-skip-browser-warning': 'true', // تخطي شاشة حماية ngrok تلقائياً
  },
  withCredentials: true,
});

// Interceptor لإضافة التوكن تلقائياً مع كل طلب
apiClient.interceptors.request.use(
  (config) => {
    const token = resolveStoredToken();
    if (config.headers) {
      if (token) {
        config.headers.Authorization = `Bearer ${token}`;
      }
      config.headers['ngrok-skip-browser-warning'] = 'true';
    }
    return config;
  },
  (error) => Promise.reject(error),
);

// Interceptor للتعامل التلقائي مع انتهاء صلاحية الجلسة (401)
apiClient.interceptors.response.use(
  (response) => response,
  (error) => {
    if (
      error?.response?.status === 401 &&
      typeof window !== 'undefined' &&
      !window.location.pathname.includes('/login') &&
      !error?.config?.url?.includes('/auth/login')
    ) {
      localStorage.removeItem('auth-storage');
      localStorage.removeItem('token');
      localStorage.removeItem('accessToken');
      localStorage.removeItem('access_token');
      window.location.href = '/login';
    }
    return Promise.reject(error);
  },
);