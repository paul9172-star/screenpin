import { CheckoutSummary } from '@/components/CheckoutSummary';
import { CouponInput } from '@/components/CouponInput';
import { EmptyCart } from '@/components/EmptyCart';

export default function Page() {
  return (
    <main className="mx-auto grid max-w-4xl gap-6 p-8">
      <CheckoutSummary coupon={{ code: 'WINTER10', rate: 0.1 }} />
      <CouponInput availableCoupons={['WINTER10', 'FREESHIP']} onApply={() => {}} />
      <EmptyCart />
    </main>
  );
}
