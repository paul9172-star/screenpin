'use client';
import { useState } from 'react';

type Props = { availableCoupons: string[]; onApply: (code: string) => void };

export function CouponInput({ availableCoupons = [], onApply }: Props) {
  const [code, setCode] = useState('');
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4">
      <label className="text-sm font-semibold text-slate-600" htmlFor="coupon">
        Coupon code:
      </label>
      <div className="mt-2 flex gap-2">
        <input
          id="coupon"
          className="min-w-0 flex-1 rounded-lg border px-3 py-2"
          value={code}
          onChange={(e) => setCode(e.target.value)}
          placeholder="쿠폰 코드를 입력하세요"
        />
        <button type="button" className="rounded-lg bg-slate-900 px-4 text-white" onClick={() => onApply?.(code)}>
          적용하기
        </button>
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        {availableCoupons.map((c) => (
          <button
            key={c}
            type="button"
            className="rounded-full border border-dashed border-blue-600 px-3 py-1 text-sm text-blue-700"
            onClick={() => setCode(c)}
          >
            {c}
          </button>
        ))}
      </div>
    </section>
  );
}
