import { create } from 'zustand';
import type { CartItem, CartStore } from '../types/cart';
import { customerApi } from '../api/customer';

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

const mapBackendItems = (backendItems: any[]): CartItem[] => {
  return backendItems.map((bi: any) => {
    const pid = (bi.productId?._id || bi.productId || '').toString();
    return {
      productId: pid,
      variantSku: bi.variantSku,
      quantity: Number(bi.quantity) || 1,
      title: bi.title || bi.productId?.title || '',
      price: Number(bi.price ?? bi.unitPrice ?? 0),
      sellingEntityId: (bi.sellingEntityId?._id || bi.sellingEntityId || 'platform').toString(),
      image: bi.image || '',
      vendorName: bi.vendorName || '',
      isAvailable: bi.isAvailable !== false,
      unavailableReason: bi.unavailableReason || null,
      isVerified: true,
    };
  });
};

let activeUserId: string | null = getStoredUserId();
const initialKey = getCartStorageKey(activeUserId);
const initialItems = loadCartFromStorage(initialKey);

export const useCartStore = create<CartStore>()((set, get) => ({
  items: initialItems,
  isSyncing: false,
  syncError: null,

  addToCart: (newItem: CartItem) => {
    const uid = getStoredUserId();
    activeUserId = uid;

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

      const key = getCartStorageKey(uid);
      saveCartToStorage(key, updatedItems);
      return { items: updatedItems };
    });

    if (uid) {
      customerApi
        .addToCart({
          productId: newItem.productId,
          variantSku: newItem.variantSku,
          quantity: newItem.quantity || 1,
          title: newItem.title,
          price: Number(newItem.price) || 0,
          sellingEntityId: newItem.sellingEntityId,
          image: newItem.image,
          vendorName: newItem.vendorName,
        })
        .then((res) => {
          const backendItems = res?.data?.data?.items;
          if (Array.isArray(backendItems)) {
            get().setCartItems(mapBackendItems(backendItems));
            set({ syncError: null });
          } else {
            void get().syncWithBackend();
          }
        })
        .catch(() => {
          void get().syncWithBackend();
        });
    }
  },

  removeFromCart: (productId: string, variantSku: string) => {
    const uid = getStoredUserId();
    set((state) => {
      const updatedItems = state.items.filter(
        (i) => !(i.productId === productId && i.variantSku === variantSku),
      );
      const key = getCartStorageKey(uid);
      saveCartToStorage(key, updatedItems);
      return { items: updatedItems };
    });

    if (uid) {
      customerApi.removeCartItem(productId, variantSku).catch(() => {});
    }
  },

  updateQuantity: (
    productId: string,
    variantSku: string,
    quantity: number,
  ) => {
    const item = get().items.find(
      (i) => i.productId === productId && i.variantSku === variantSku,
    );
    if (item && item.isAvailable === false) {
      return;
    }

    if (quantity <= 0) {
      get().removeFromCart(productId, variantSku);
      return;
    }

    const uid = getStoredUserId();
    set((state) => {
      const updatedItems = state.items.map((i) =>
        i.productId === productId && i.variantSku === variantSku
          ? { ...i, quantity }
          : i,
      );
      const key = getCartStorageKey(uid);
      saveCartToStorage(key, updatedItems);
      return { items: updatedItems };
    });

    if (uid) {
      customerApi
        .updateCartItem({ productId, variantSku, quantity })
        .then((res) => {
          const backendItems = res?.data?.data?.items;
          if (Array.isArray(backendItems)) {
            get().setCartItems(mapBackendItems(backendItems));
          }
        })
        .catch(() => {});
    }
  },

  setCartItems: (items: CartItem[]) => {
    const uid = getStoredUserId();
    activeUserId = uid;
    const key = getCartStorageKey(uid);
    saveCartToStorage(key, items);
    set({ items });
  },

  syncWithBackend: async () => {
    const uid = getStoredUserId();
    if (!uid || get().isSyncing) return;
    set({ isSyncing: true, syncError: null });

    try {
      const res = await customerApi.getCart();
      let backendItems = res?.data?.data?.items;
      const currentItems = get().items;

      if (Array.isArray(backendItems)) {
        const missingOnServer = currentItems.filter(
          (localItem) =>
            !backendItems.some(
              (bi: any) =>
                (bi.productId?._id || bi.productId)?.toString() ===
                  localItem.productId && bi.variantSku === localItem.variantSku,
            ),
        );

        if (missingOnServer.length > 0) {
          for (const item of missingOnServer) {
            try {
              const addRes = await customerApi.addToCart({
                productId: item.productId,
                variantSku: item.variantSku,
                quantity: item.quantity || 1,
                title: item.title,
                price: Number(item.price) || 0,
                sellingEntityId: item.sellingEntityId,
                image: item.image,
                vendorName: item.vendorName,
              });
              if (Array.isArray(addRes?.data?.data?.items)) {
                backendItems = addRes.data.data.items;
              }
            } catch {}
          }
        }

        get().setCartItems(mapBackendItems(backendItems));
      }
      set({ syncError: null });
    } catch (err) {
      console.error('فشل مزامنة السلة مع الخادم:', err);
      set({
        syncError: 'تعذر التحقق من توفر المنتجات مع الخادم',
      });
    } finally {
      set({ isSyncing: false });
    }
  },

  clearCart: () => {
    const uid = getStoredUserId();
    const key = getCartStorageKey(uid);
    localStorage.removeItem(key);
    localStorage.removeItem('cart-storage');
    set({ items: [], syncError: null });
    if (uid) {
      customerApi.clearCart().catch(() => {});
    }
  },

  resetCart: () => {
    const key = getCartStorageKey(activeUserId);
    localStorage.removeItem(key);
    localStorage.removeItem('cart-storage');
    localStorage.removeItem('cart_storage_guest');
    activeUserId = null;
    set({ items: [], isSyncing: false, syncError: null });
  },

  initUserCart: (newUserId?: string | null) => {
    const uid = newUserId !== undefined ? newUserId : getStoredUserId();
    activeUserId = uid;
    const key = getCartStorageKey(uid);
    const loadedItems = loadCartFromStorage(key);
    set({ items: loadedItems, isSyncing: false, syncError: null });
    if (uid) {
      void get().syncWithBackend();
    }
  },

  getTotalPrice: () => {
    return get().items.reduce((acc, item) => {
      if (item.isAvailable === false) return acc;
      return acc + (Number(item.price) || 0) * item.quantity;
    }, 0);
  },

  getTotalItems: () => {
    return get().items.reduce((acc, item) => {
      if (item.isAvailable === false) return acc;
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