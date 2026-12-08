import { create } from 'zustand';
import type { CartItem, CartStore } from '../types/cart';
import { customerApi } from '../api/customer';

/**
 * استخراج معرف المستخدم الحالي من التخزين المحلي لجلسة المصادقة
 */
export const getStoredUserId = (): string | null => {
  try {
    const rawAuth = localStorage.getItem('auth-storage');
    if (!rawAuth) return null;
    const parsed = JSON.parse(rawAuth);
    return (
      parsed?.state?.user?.id ||
      parsed?.state?.user?._id ||
      parsed?.state?.user?.sub ||
      null
    );
  } catch {
    return null;
  }
};

/**
 * تحديد مفتاح التخزين الخاص بالسلة:
 * cart_storage_${userId} للمستخدم المسجل
 * cart_storage_guest للزائر
 */
export const getCartStorageKey = (userId?: string | null): string => {
  const uid = userId !== undefined ? userId : getStoredUserId();
  return uid ? `cart_storage_${uid}` : 'cart_storage_guest';
};

const loadCartFromStorage = (key: string): CartItem[] => {
  try {
    const stored = localStorage.getItem(key);
    if (!stored) return [];
    const parsed = JSON.parse(stored);
    let rawItems: CartItem[] = [];
    if (Array.isArray(parsed)) rawItems = parsed;
    else if (Array.isArray(parsed?.items)) rawItems = parsed.items;
    else if (Array.isArray(parsed?.state?.items)) rawItems = parsed.state.items;
    // Initial local items must always start unverified until backend confirmation
    return rawItems.map((item) => ({
      ...item,
      isVerified: false,
    }));
  } catch {
    return [];
  }
};

const saveCartToStorage = (key: string, items: CartItem[]) => {
  try {
    localStorage.setItem(key, JSON.stringify({ items }));
  } catch (err) {
    console.error('فشل حفظ السلة في التخزين المحلي:', err);
  }
};

let activeUserId: string | null = getStoredUserId();
const initialKey = getCartStorageKey(activeUserId);
const initialItems = loadCartFromStorage(initialKey);

export const useCartStore = create<CartStore>()((set, get) => ({
  items: initialItems,
  isSyncing: false,
  syncError: null,

  addToCart: (newItem: CartItem) => {
    set((state) => {
      const existingIndex = state.items.findIndex(
        (i) =>
          i.productId === newItem.productId &&
          i.variantSku === newItem.variantSku,
      );

      let updatedItems: CartItem[];
      if (existingIndex > -1) {
        updatedItems = [...state.items];
        updatedItems[existingIndex] = {
          ...updatedItems[existingIndex],
          quantity:
            updatedItems[existingIndex].quantity + (newItem.quantity || 1),
          isAvailable: newItem.isAvailable !== false,
          unavailableReason: newItem.unavailableReason || null,
          isVerified: false,
        };
      } else {
        updatedItems = [
          ...state.items,
          {
            ...newItem,
            quantity: newItem.quantity || 1,
            isAvailable: newItem.isAvailable !== false,
            unavailableReason: newItem.unavailableReason || null,
            isVerified: false,
          },
        ];
      }

      const key = getCartStorageKey(activeUserId);
      saveCartToStorage(key, updatedItems);
      return { items: updatedItems };
    });
  },

  removeFromCart: (productId: string, variantSku: string) => {
    set((state) => {
      const updatedItems = state.items.filter(
        (i) => !(i.productId === productId && i.variantSku === variantSku),
      );
      const key = getCartStorageKey(activeUserId);
      saveCartToStorage(key, updatedItems);
      return { items: updatedItems };
    });
  },

  updateQuantity: (
    productId: string,
    variantSku: string,
    quantity: number,
  ) => {
    const item = get().items.find(
      (i) => i.productId === productId && i.variantSku === variantSku,
    );
    // منع تعديل كمية المنتجات غير المتوفرة أو غير المؤكدة
    if (item && (item.isAvailable === false || !item.isVerified)) {
      return;
    }

    if (quantity <= 0) {
      get().removeFromCart(productId, variantSku);
      return;
    }

    set((state) => {
      const updatedItems = state.items.map((i) =>
        i.productId === productId && i.variantSku === variantSku
          ? { ...i, quantity }
          : i,
      );
      const key = getCartStorageKey(activeUserId);
      saveCartToStorage(key, updatedItems);
      return { items: updatedItems };
    });
  },

  setCartItems: (items: CartItem[]) => {
    const key = getCartStorageKey(activeUserId);
    saveCartToStorage(key, items);
    set({ items });
  },

  syncWithBackend: async () => {
    if (get().isSyncing) return;
    set({ isSyncing: true, syncError: null });

    try {
      const res = await customerApi.getCart();
      const backendItems = res?.data?.data?.items;
      if (Array.isArray(backendItems)) {
        const currentItems = get().items;
        const updated = currentItems.map((localItem) => {
          const match = backendItems.find(
            (bi: any) =>
              (bi.productId?._id || bi.productId)?.toString() ===
                localItem.productId && bi.variantSku === localItem.variantSku,
          );
          if (match) {
            return {
              ...localItem,
              isAvailable: match.isAvailable !== false,
              unavailableReason: match.unavailableReason || null,
              isVerified: true,
              price:
                match.price !== undefined ? match.price : localItem.price,
            };
          }
          // Item exists locally but is omitted from backend response:
          // Do not delete, do not assume available, mark as unverified.
          return {
            ...localItem,
            isAvailable: false,
            isVerified: false,
            unavailableReason:
              'المنتج غير موجود في سلة حسابك أو بانتظار التحقق',
          };
        });

        get().setCartItems(updated);
      }
      set({ syncError: null });
    } catch (err) {
      console.error('فشل مزامنة السلة مع الخادم:', err);
      // Preserve cart items, do not clear or trust stale availability
      set({
        syncError: 'تعذر التحقق من توفر المنتجات مع الخادم',
      });
    } finally {
      set({ isSyncing: false });
    }
  },

  /**
   * تفريغ السلة ومسح مفتاحها من التخزين المحلي
   */
  clearCart: () => {
    const key = getCartStorageKey(activeUserId);
    localStorage.removeItem(key);
    localStorage.removeItem('cart-storage');
    set({ items: [], syncError: null });
  },

  /**
   * إعادة تعيين السلة لحالتها الافتراضية الفارغة عند تسجيل الخروج
   * ومسح أي مفاتيح متعلقة من localStorage
   */
  resetCart: () => {
    const key = getCartStorageKey(activeUserId);
    localStorage.removeItem(key);
    localStorage.removeItem('cart-storage');
    localStorage.removeItem('cart_storage_guest');
    activeUserId = null;
    set({ items: [], isSyncing: false, syncError: null });
  },

  /**
   * تهيئة السلة الخاصة بالمستخدم فور تسجيل الدخول أو التبديل
   */
  initUserCart: (newUserId?: string | null) => {
    const uid = newUserId !== undefined ? newUserId : getStoredUserId();
    activeUserId = uid;
    const key = getCartStorageKey(uid);
    const loadedItems = loadCartFromStorage(key);
    set({ items: loadedItems, isSyncing: false, syncError: null });
  },

  getTotalPrice: () => {
    return get().items.reduce((acc, item) => {
      if (item.isAvailable === false || !item.isVerified) return acc;
      return acc + (Number(item.price) || 0) * item.quantity;
    }, 0);
  },

  getTotalItems: () => {
    return get().items.reduce((acc, item) => {
      if (item.isAvailable === false || !item.isVerified) return acc;
      return acc + item.quantity;
    }, 0);
  },

  hasUnavailableItems: () => {
    return get().items.some(
      (i) => i.isVerified === true && i.isAvailable === false,
    );
  },

  hasUnverifiedItems: () => {
    return get().items.some((i) => !i.isVerified);
  },

  isCheckoutAllowed: () => {
    const { isSyncing, syncError, items } = get();
    return (
      !isSyncing &&
      !syncError &&
      items.length > 0 &&
      items.every((i) => i.isVerified === true && i.isAvailable === true)
    );
  },

  getItemsByVendor: () => {
    const items = get().items;
    return items.reduce(
      (acc, item) => {
        const key = item.sellingEntityId || 'platform';
        if (!acc[key]) {
          acc[key] = [];
        }
        acc[key].push(item);
        return acc;
      },
      {} as Record<string, CartItem[]>,
    );
  },
}));
