'use client';
import { useCartStore } from '@/stores/cart';
import { useQuery } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';

type Coupon = { code: string; rate: number };
type Item = { id: string; name: string; price: number; qty: number };
type Props = { coupon?: Coupon | null };

export function CheckoutSummary({ coupon }: Props) {
  const router = useRouter();
  const cartId = useCartStore((s) => s.cartId);
  const { data, isLoading, isError, refetch } = useQuery<Item[]>({
    queryKey: ['cart', cartId],
    queryFn: () => fetch(`/api/cart/${cartId}`).then((r) => r.json()),
  });

  if (isLoading) {
    return (
      <section className="rounded-xl border border-slate-200 bg-white p-4">
        <div className="h-16 animate-pulse rounded bg-slate-100" />
      </section>
    );
  }
  if (isError) {
    return (
      <section className="rounded-xl border border-slate-200 bg-white p-6 text-center">
        <p className="font-semibold">주문 정보를 불러오지 못했어요</p>
        <button type="button" className="mt-3 rounded-lg border px-4 py-2" onClick={() => refetch()}>
          다시 시도
        </button>
      </section>
    );
  }
  const items = data ?? [];
  const subtotal = items.reduce((n, i) => n + i.price * i.qty, 0);
  const discount = coupon ? Math.round(subtotal * coupon.rate) : 0;
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4">
      <h2 className="mb-2 text-lg font-bold">주문 내역</h2>
      <ul>
        {items.map((i) => (
          <li key={i.id} className="flex justify-between py-1">
            <span className="truncate">{i.name}</span>
            <span>{(i.price * i.qty).toLocaleString('ko-KR')}원</span>
          </li>
        ))}
      </ul>
      {coupon && (
        <p className="text-sm text-blue-700">
          {coupon.code} 할인 -{discount.toLocaleString('ko-KR')}원
        </p>
      )}
      <button
        type="button"
        className="mt-4 w-full rounded-lg bg-blue-600 py-3 font-semibold text-white"
        onClick={() => router.push('/pay')}
      >
        {(subtotal - discount).toLocaleString('ko-KR')}원 결제하기
      </button>
    </section>
  );
}
