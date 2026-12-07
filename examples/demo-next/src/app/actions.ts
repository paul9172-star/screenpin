'use server';

export type CartItem = { id: string; name: string; price: number; qty: number };

export async function getCart(): Promise<CartItem[]> {
  return [];
}
