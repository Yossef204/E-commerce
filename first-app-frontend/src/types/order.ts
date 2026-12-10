export type CheckoutPaymentMethod = 'COD' | 'CARD' | 'WALLET' | 'INSTAPAY';

export interface CheckoutItemInput {
  productId?: string;
  sku: string;
  quantity: number;
}

export interface CheckoutRequest {
  items: CheckoutItemInput[];
  shippingAddress: string;
  idempotencyKey: string;
  paymentMethod: CheckoutPaymentMethod;
  couponCode?: string;
  walletNumber?: string;
  transferReference?: string;
}

export interface OrderLine {
  productId?: string;
  sku: string;
  quantity: number;
  unitPrice: number;
  totalPrice: number;
  titleSnapshot?: string;
}

export interface EntityOrderSummary {
  _id: string;
  mainOrderId: string;
  sellingEntityId: string;
  subtotal: number;
  status: string;
  items: OrderLine[];
}

export interface MainOrder {
  _id: string;
  orderNumber: string;
  status: string;
  paymentMethod: CheckoutPaymentMethod | string;
  shippingAddress: string;
  itemsSubtotal: number;
  shippingFee: number;
  discountAmount: number;
  tax: number;
  totalAmount: number;
  entityOrders: EntityOrderSummary[];
}

export interface MainOrderResponse {
  success: boolean;
  mainOrder: MainOrder;
  entityOrders: EntityOrderSummary[];
}
