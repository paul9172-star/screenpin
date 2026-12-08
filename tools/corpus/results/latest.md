# Screenproof 코퍼스 결과 (2026-12-08 06:28 UTC, c782590)

**합계 66.7%** (60/90) · 크래시 0 · 단독 렌더 불가 19 · 스타일 미적용 0 · 번들 실패 1 · 309.8s · 168.5MB

| 레포 | 렌더 정상 | 이전 | 부모 필요 | 스타일 X | 번들 실패 | 시간 | 산출물 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| commerce | 90.0% (18/20) | 90.0% | 2 | 0 | 0 | 47s | 7MB |
| subscription-payments | 90.9% (20/22) | 0.0% | 1 | 0 | 0 | 48s | 6MB |
| taxonomy | 83.3% (15/18) | 83.3% | 0 | 0 | 1 | 37s | 6.7MB |
| react-shadcn-dashboard | 23.3% (7/30) | — | 16 | 0 | 0 | 178s | 148.8MB |

회귀 없음

## 실패 원인 (상위)

- 16× needs_parent: App Provider
- 3× blank: (메시지 없음)
- 3× error: Cannot destructure property 'unsubscribe' of 'e.subscribe(...)' as it is undefined.
- 2× needs_parent: CartProvider
- 2× error: Cannot read properties of undefined (reading 'filter')
- 1× error: Cannot read properties of null (reading 'interval')
- 1× needs_parent: ToastProvider
- 1× bundle: E_MODULE_NOT_FOUND
- 1× error: WINTER10 is not defined
