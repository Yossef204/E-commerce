export interface CartItem {
  productId: string;
  variantSku: string;
  title: string;
  price: number;
  sellingEntityId: string;
  quantity: number;
  image?: string;
  vendorName?: string;
  isAvailable?: boolean;
  unavailableReason?: string | null;
  isVerified?: boolean;
}

export interface CartStore {
  items: CartItem[];
  isSyncing: boolean;
  syncError: string | null;
  addToCart: (item: CartItem) => void;
  removeFromCart: (productId: string, variantSku: string) => void;
  updateQuantity: (productId: string, variantSku: string, quantity: number) => void;
  clearCart: () => void;
  resetCart: () => void;
  initUserCart: (userId?: string | null) => void;
  setCartItems: (items: CartItem[]) => void;
  syncWithBackend: () => Promise<void>;
  getTotalPrice: () => number;
  getTotalItems: () => number;
  hasUnavailableItems: () => boolean;
  hasUnverifiedItems: () => boolean;
  isCheckoutAllowed: () => boolean;
  getItemsByVendor: () => Record<string, CartItem[]>;
}
