# demo-next

Screenproof가 PR마다 실제로 다루게 될 컴포넌트를 모아 둔 데모 앱입니다 (Next 15 · React 19 · Tailwind v4).

| 컴포넌트 | 일부러 넣은 난이도 | 기대 결과 |
| --- | --- | --- |
| `CheckoutSummary` | react-query + zustand + `next/navigation` | needs_mock → 렌더 |
| `CouponInput` | 로컬 상태만 | isolatable → 렌더 |
| `EmptyCart` | 서버 액션 import, async 컴포넌트 | needs_app_shell → 폴백 카드 |

이 폴더의 컴포넌트를 바꾸는 PR을 열면 `.github/workflows/screenproof.yml`이 돌아 PR에 코멘트를 남깁니다.
