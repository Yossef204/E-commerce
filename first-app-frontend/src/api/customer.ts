import { apiClient } from './axios';

export const customerApi = {
  getProducts: () => apiClient.get('/products'),
  getCart: () => apiClient.get('/cart'),
  addToCart: (item: {
    productId: string;
    variantSku: string;
    quantity?: number;
    title?: string;
    price?: number;
    sellingEntityId?: string;
    image?: string;
    vendorName?: string;
  }) => apiClient.post('/cart/add', item),
  updateCartItem: (payload: {
    productId: string;
    variantSku: string;
    quantity: number;
  }) => apiClient.patch('/cart/item', payload),
  removeCartItem: (productId: string, variantSku?: string) =>
    apiClient.delete('/cart/item', { params: { productId, variantSku } }),
  clearCart: () => apiClient.delete('/cart'),
  initiatePayment: (orderData: any) =>
    apiClient.post('/payments/paymob/initiate', orderData),
};