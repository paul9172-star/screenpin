import { getCart } from '@/app/actions';

// Imports a server action, so it cannot render in isolation: Screenproof shows a fallback card.
export async function EmptyCart() {
  const items = await getCart();
  if (items.length) return null;
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-10 text-center">
      <p className="text-lg font-semibold">장바구니가 비었어요</p>
      <p className="text-slate-500">마음에 드는 상품을 골라 담아 보세요.</p>
    </section>
  );
}
