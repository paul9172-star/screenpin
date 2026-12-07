import { create } from 'zustand';

type CartState = { cartId: string; count: number };
export const useCartStore = create<CartState>(() => ({ cartId: 'c_1', count: 3 }));
