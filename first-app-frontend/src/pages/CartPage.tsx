import React, { useEffect } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ShoppingBag,
  Trash2,
  Plus,
  Minus,
  ArrowRight,
  ShieldCheck,
  AlertTriangle,
  AlertCircle,
  RefreshCw,
} from 'lucide-react';
import { useCartStore } from '../store/useCartStore';
import { getImageUrl, handleImageError } from '../utils/imageHelper';

export const CartPage: React.FC = () => {
  const navigate = useNavigate();
  const {
    items,
    isSyncing,
    syncError,
    updateQuantity,
    removeFromCart,
    clearCart,
    getTotalPrice,
    getTotalItems,
    hasUnavailableItems,
    hasUnverifiedItems,
    isCheckoutAllowed,
    syncWithBackend,
  } = useCartStore();

  useEffect(() => {
    syncWithBackend();
  }, [syncWithBackend]);

  const totalPrice = getTotalPrice();
  const totalItems = getTotalItems();
  const hasUnavailable = hasUnavailableItems();
  const hasUnverified = hasUnverifiedItems();
  const canCheckout = isCheckoutAllowed();

  if (items.length === 0) {
    return (
      <div className="max-w-3xl mx-auto py-16 px-4 text-center space-y-6" dir="rtl">
        <div className="w-24 h-24 bg-blue-50 text-blue-600 rounded-3xl mx-auto flex items-center justify-center shadow-inner">
          <ShoppingBag className="w-12 h-12 stroke-[1.5]" />
        </div>
        <div className="space-y-2">
          <h2 className="text-2xl md:text-3xl font-black text-slate-800">
            سلتك فارغة حالياً
          </h2>
          <p className="text-slate-500 text-sm max-w-md mx-auto leading-relaxed">
            لم تقم بإضافة أي منتجات إلى سلة المشتريات بعد. استكشف مجموعتنا الواسعة وابدأ التسوق الآن!
          </p>
        </div>
        <Link
          to="/"
          className="inline-flex items-center gap-2 bg-blue-600 hover:bg-blue-700 active:bg-blue-800 text-white font-bold px-8 py-3.5 rounded-xl shadow-lg shadow-blue-500/25 transition-all text-sm"
        >
          <span>تصفح المنتجات</span>
          <ArrowRight className="w-4 h-4 rotate-180" />
        </Link>
      </div>
    );
  }

  return (
    <div className="max-w-6xl mx-auto py-6 space-y-8" dir="rtl">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-5">
        <div>
          <h1 className="text-2xl md:text-3xl font-black text-slate-900 flex items-center gap-2.5">
            <ShoppingBag className="w-7 h-7 text-blue-600" />
            عربة التسوق
          </h1>
          <p className="text-xs text-slate-500 mt-1 font-medium">
            لديك <span className="font-bold text-blue-600">{totalItems}</span> منتجات متاحة للشراء في السلة
          </p>
        </div>
        <button
          onClick={clearCart}
          className="text-xs font-bold text-rose-600 hover:text-rose-700 hover:bg-rose-50 px-3 py-2 rounded-lg transition-colors flex items-center gap-1.5"
        >
          <Trash2 className="w-4 h-4" />
          <span>إفراغ السلة</span>
        </button>
      </div>

      {/* Synchronization Error Banner */}
      {syncError && (
        <div className="bg-rose-50 border border-rose-200 text-rose-900 p-4 rounded-2xl flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 shadow-sm">
          <div className="flex items-start gap-3">
            <AlertCircle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
            <div className="text-sm space-y-1">
              <p className="font-bold">تعذر التحقق من توفر المنتجات مع الخادم</p>
              <p className="text-xs text-rose-700 leading-relaxed">
                حدث خطأ أثناء الاتصال بالخادم للتأكد من حالة البائعين وتوفر المنتجات. تم تعطيل المتابعة لإتمام الطلب حتى يتم التحقق بنجاح.
              </p>
            </div>
          </div>
          <button
            onClick={() => syncWithBackend()}
            disabled={isSyncing}
            className="inline-flex items-center gap-1.5 px-4 py-2 bg-rose-600 hover:bg-rose-700 active:bg-rose-800 text-white rounded-xl text-xs font-bold transition-all shadow shrink-0 disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
            <span>إعادة المحاولة</span>
          </button>
        </div>
      )}

      {/* Unavailable Items Warning Banner */}
      {hasUnavailable && (
        <div className="bg-amber-50 border border-amber-200 text-amber-900 p-4 rounded-2xl flex items-start gap-3 shadow-sm">
          <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
          <div className="text-sm space-y-1">
            <p className="font-bold">تحتوي سلة التسوق على منتجات غير متوفرة حالياً</p>
            <p className="text-xs text-amber-700 leading-relaxed">
              تعذر إتاحة بعض المنتجات في السلة لأن متجر البائع معلق أو المنتج غير معتمد. تم استبعادها من الإجمالي، ويرجى إزالتها لمتابعة إتمام الطلب.
            </p>
          </div>
        </div>
      )}

      {/* Unverified Items Warning Banner */}
      {hasUnverified && !syncError && (
        <div className="bg-amber-50 border border-amber-200 text-amber-900 p-4 rounded-2xl flex items-start gap-3 shadow-sm">
          <AlertCircle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
          <div className="text-sm space-y-1">
            <p className="font-bold">توجد منتجات بانتظار التحقق من توفرها</p>
            <p className="text-xs text-amber-700 leading-relaxed">
              لم يتم تأكيد حالة بعض المنتجات مع الخادم بعد. تم تعطيل إتمام الطلب حتى يكتمل التحقق أو إزالتها من السلة.
            </p>
          </div>
        </div>
      )}

      {/* Main Grid: Items + Summary */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
        {/* Items List */}
        <div className="lg:col-span-2 space-y-4">
          {items.map((item) => {
            const isItemVerified = item.isVerified === true;
            const isItemAvailable = isItemVerified && item.isAvailable !== false;
            const lineTotal = (Number(item.price) || 0) * item.quantity;

            return (
              <div
                key={`${item.productId}-${item.variantSku}`}
                className={`rounded-2xl border p-4 sm:p-5 flex flex-col sm:flex-row items-center gap-4 transition-all ${
                  isItemAvailable
                    ? 'bg-white border-slate-200/80 hover:shadow-sm'
                    : !isItemVerified
                    ? 'bg-amber-50/40 border-dashed border-amber-200 opacity-90'
                    : 'bg-slate-50 border-dashed border-rose-200 opacity-90'
                }`}
              >
                {/* Product Image */}
                <div className="w-20 h-20 sm:w-24 sm:h-24 bg-white rounded-xl overflow-hidden shrink-0 flex items-center justify-center border border-slate-100 relative">
                  <img
                    src={getImageUrl(item.image)}
                    alt={item.title}
                    onError={handleImageError}
                    className={`w-full h-full object-cover ${
                      !isItemAvailable ? 'grayscale opacity-75' : ''
                    }`}
                    loading="lazy"
                  />
                  {!isItemVerified ? (
                    <div className="absolute inset-0 bg-slate-900/10 flex items-center justify-center">
                      <span className="text-[10px] font-bold bg-amber-600 text-white px-1.5 py-0.5 rounded shadow">
                        بانتظار التحقق
                      </span>
                    </div>
                  ) : !isItemAvailable ? (
                    <div className="absolute inset-0 bg-slate-900/10 flex items-center justify-center">
                      <span className="text-[10px] font-bold bg-rose-600 text-white px-1.5 py-0.5 rounded shadow">
                        غير متوفر
                      </span>
                    </div>
                  ) : null}
                </div>

                {/* Details */}
                <div className="flex-1 text-center sm:text-right space-y-1.5">
                  <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2">
                    {item.vendorName && (
                      <span className="text-[11px] font-bold text-blue-600 bg-blue-50 px-2 py-0.5 rounded inline-block">
                        البائع: {item.vendorName}
                      </span>
                    )}
                    {!isItemVerified ? (
                      <span className="inline-flex items-center gap-1 text-[11px] font-bold text-amber-700 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded">
                        <AlertCircle className="w-3 h-3 text-amber-600" />
                        {item.unavailableReason || 'المنتج بانتظار التحقق من الخادم'}
                      </span>
                    ) : !isItemAvailable ? (
                      <span className="inline-flex items-center gap-1 text-[11px] font-bold text-rose-700 bg-rose-50 border border-rose-200 px-2 py-0.5 rounded">
                        <AlertCircle className="w-3 h-3 text-rose-600" />
                        {item.unavailableReason || 'المتجر معلق أو المنتج غير متاح'}
                      </span>
                    ) : null}
                  </div>

                  <h3 className={`font-bold text-sm leading-snug ${
                    isItemAvailable ? 'text-slate-800' : 'text-slate-500 line-through'
                  }`}>
                    {item.title}
                  </h3>

                  <div className="flex items-center justify-center sm:justify-start gap-2 text-xs text-slate-400 font-mono">
                    <span>SKU: {item.variantSku}</span>
                    <span>•</span>
                    <span className="text-slate-600 font-semibold font-sans">
                      {Number(item.price).toFixed(2)} ج.م للقطعة
                    </span>
                  </div>
                </div>

                {/* Quantity Controls & Line Total */}
                <div className="flex sm:flex-col items-center sm:items-end justify-between w-full sm:w-auto gap-3 pt-2 sm:pt-0 border-t sm:border-0 border-slate-100">
                  <div className="text-left sm:text-right">
                    <span className="text-[10px] text-slate-400 block font-bold">الإجمالي</span>
                    <span className={`font-black text-base ${
                      isItemAvailable ? 'text-slate-900' : 'text-slate-400 line-through'
                    }`}>
                      {lineTotal.toFixed(2)}{' '}
                      <span className="text-xs font-bold text-slate-500">ج.م</span>
                    </span>
                  </div>

                  <div className="flex items-center gap-2">
                    {isItemAvailable ? (
                      <div className="flex items-center border border-slate-200 rounded-xl bg-slate-50 overflow-hidden">
                        <button
                          onClick={() =>
                            updateQuantity(
                              item.productId,
                              item.variantSku,
                              item.quantity - 1
                            )
                          }
                          className="p-1.5 hover:bg-slate-200 text-slate-600 transition-colors"
                          title="تقليل الكمية"
                        >
                          <Minus className="w-3.5 h-3.5" />
                        </button>
                        <span className="px-3 py-1 font-bold text-slate-800 text-xs min-w-[28px] text-center">
                          {item.quantity}
                        </span>
                        <button
                          onClick={() =>
                            updateQuantity(
                              item.productId,
                              item.variantSku,
                              item.quantity + 1
                            )
                          }
                          className="p-1.5 hover:bg-slate-200 text-slate-600 transition-colors"
                          title="زيادة الكمية"
                        >
                          <Plus className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ) : (
                      <span className="text-xs text-slate-500 font-semibold px-2 py-1 bg-slate-100 rounded-lg">
                        الكمية: {item.quantity} ({!isItemVerified ? 'معلق للتحقق' : 'معطل'})
                      </span>
                    )}

                    <button
                      onClick={() =>
                        removeFromCart(item.productId, item.variantSku)
                      }
                      className="p-2 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-xl transition-colors"
                      title="حذف من السلة"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {/* Order Summary */}
        <div className="space-y-6">
          <div className="bg-white rounded-2xl border border-slate-200/80 p-6 shadow-sm space-y-5">
            <h2 className="font-extrabold text-slate-900 text-lg border-b border-slate-100 pb-3">
              ملخص الطلب
            </h2>

            <div className="space-y-3 text-sm">
              <div className="flex justify-between text-slate-600">
                <span>إجمالي المنتجات المتاحة ({totalItems})</span>
                <span className="font-bold text-slate-900">
                  {totalPrice.toFixed(2)} ج.م
                </span>
              </div>
              <div className="flex justify-between text-slate-600">
                <span>رسوم التوصيل</span>
                <span className="font-bold text-emerald-600">
                  {totalPrice >= 500 ? 'مجاناً' : '50.00 ج.م'}
                </span>
              </div>
              <div className="border-t border-slate-100 pt-3 flex justify-between items-baseline">
                <span className="font-bold text-slate-900">المجموع الكلي</span>
                <span className="font-black text-2xl text-blue-600">
                  {(totalPrice + (totalPrice >= 500 ? 0 : 50)).toFixed(2)}{' '}
                  <span className="text-xs font-bold text-slate-600">ج.م</span>
                </span>
              </div>
            </div>

            {isSyncing ? (
              <div className="space-y-2">
                <button
                  disabled
                  className="w-full bg-slate-200 text-slate-400 font-bold py-3.5 rounded-xl cursor-not-allowed flex items-center justify-center gap-2 text-sm"
                >
                  <RefreshCw className="w-4 h-4 animate-spin text-slate-400" />
                  <span>جاري التحقق من توفر المنتجات...</span>
                </button>
                <p className="text-[11px] text-slate-500 text-center font-medium leading-relaxed">
                  يتم الآن التأكد من توفر جميع المنتجات وحالة البائعين مع الخادم
                </p>
              </div>
            ) : syncError ? (
              <div className="space-y-2">
                <button
                  disabled
                  className="w-full bg-slate-200 text-slate-400 font-bold py-3.5 rounded-xl cursor-not-allowed flex items-center justify-center gap-2 text-sm"
                >
                  <span>المتابعة لإتمام الطلب</span>
                  <ArrowRight className="w-4 h-4 rotate-180" />
                </button>
                <p className="text-[11px] text-rose-600 text-center font-medium leading-relaxed">
                  تعذر التحقق من توفر المنتجات مع الخادم. يرجى إعادة المحاولة أعلاه
                </p>
              </div>
            ) : hasUnavailable ? (
              <div className="space-y-2">
                <button
                  disabled
                  className="w-full bg-slate-200 text-slate-400 font-bold py-3.5 rounded-xl cursor-not-allowed flex items-center justify-center gap-2 text-sm"
                >
                  <span>المتابعة لإتمام الطلب</span>
                  <ArrowRight className="w-4 h-4 rotate-180" />
                </button>
                <p className="text-[11px] text-rose-600 text-center font-medium leading-relaxed">
                  يرجى إزالة المنتجات غير المتوفرة من السلة لمتابعة إتمام الطلب
                </p>
              </div>
            ) : hasUnverified ? (
              <div className="space-y-2">
                <button
                  disabled
                  className="w-full bg-slate-200 text-slate-400 font-bold py-3.5 rounded-xl cursor-not-allowed flex items-center justify-center gap-2 text-sm"
                >
                  <span>المتابعة لإتمام الطلب</span>
                  <ArrowRight className="w-4 h-4 rotate-180" />
                </button>
                <p className="text-[11px] text-amber-600 text-center font-medium leading-relaxed">
                  يرجى انتظار اكتمال التحقق من المنتجات أو إزالتها لمتابعة الطلب
                </p>
              </div>
            ) : canCheckout ? (
              <button
                onClick={() => navigate('/checkout')}
                className="w-full bg-blue-600 hover:bg-blue-700 active:bg-blue-800 text-white font-extrabold py-3.5 rounded-xl shadow-lg shadow-blue-500/25 transition-all flex items-center justify-center gap-2 text-sm"
              >
                <span>المتابعة لإتمام الطلب</span>
                <ArrowRight className="w-4 h-4 rotate-180" />
              </button>
            ) : (
              <button
                disabled
                className="w-full bg-slate-200 text-slate-400 font-bold py-3.5 rounded-xl cursor-not-allowed flex items-center justify-center gap-2 text-sm"
              >
                <span>المتابعة لإتمام الطلب</span>
                <ArrowRight className="w-4 h-4 rotate-180" />
              </button>
            )}

            <div className="pt-2 flex items-center justify-center gap-2 text-xs text-slate-500">
              <ShieldCheck className="w-4 h-4 text-emerald-600" />
              <span>دفع آمن 100% مع حماية المشتري Escrow</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default CartPage;
