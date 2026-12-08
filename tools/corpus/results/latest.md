# Screenproof 코퍼스 결과 (2026-12-08 08:30 UTC, f7a60ca)

**합계 75.0%** (345/460) · 크래시 0 · 단독 렌더 불가 51 · 스타일 미적용 5 · 번들 실패 3 · 1880.6s · 552.7MB

| 레포 | 렌더 정상 | 이전 | 부모 필요 | 스타일 X | 번들 실패 | 시간 | 산출물 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| commerce | 85.0% (17/20) | 90.0% | 2 | 0 | 0 | 47s | 7MB |
| subscription-payments | 86.4% (19/22) | 90.9% | 1 | 0 | 0 | 50s | 6.1MB |
| taxonomy | 83.3% (15/18) | 83.3% | 0 | 0 | 1 | 40s | 7.2MB |
| ai-chatbot | 90.0% (27/30) | 86.7% | 1 | 0 | 0 | 272s | 115.5MB |
| saas-stripe-starter | 87.5% (14/16) | 87.5% | 0 | 0 | 0 | 50s | 11.1MB |
| shadcn-dashboard | 86.7% (13/15) | 86.7% | 1 | 0 | 0 | 81s | 9.8MB |
| bulletproof-vite | 66.7% (20/30) | 66.7% | 2 | 0 | 0 | 94s | 15.8MB |
| tablecn | 76.2% (16/21) | 76.2% | 4 | 0 | 0 | 162s | 32.9MB |
| shadcn-admin | 70.0% (21/30) | 70.0% | 2 | 0 | 0 | 121s | 16.8MB |
| saas-starter | 76.2% (16/21) | 76.2% | 5 | 0 | 0 | 65s | 7.7MB |
| next-learn | 94.4% (17/18) | 100.0% | 0 | 0 | 0 | 35s | 6MB |
| next-boilerplate | 100.0% (6/6) | 100.0% | 0 | 0 | 0 | 16s | 2.6MB |
| platforms | 82.4% (14/17) | 82.4% | 1 | 0 | 0 | 48s | 6MB |
| react-shadcn-dashboard | 20.0% (6/30) | 23.3% | 16 | 0 | 0 | 162s | 110.5MB |
| material-kit | 60.0% (18/30) | 60.0% | 5 | 5 | 2 | 86s | 99.4MB |
| portfolio | 76.2% (16/21) | 81.0% | 3 | 0 | 0 | 65s | 8.4MB |
| bulletproof-next-app | 76.5% (13/17) | 76.5% | 0 | 0 | 0 | 56s | 6.3MB |
| bulletproof-next-pages | 50.0% (15/30) | 50.0% | 2 | 0 | 0 | 103s | 12.5MB |
| tanstacked | 100.0% (8/8) | 100.0% | 0 | 0 | 0 | 18s | 3.2MB |
| shadcn-landing | 86.7% (26/30) | 86.7% | 4 | 0 | 0 | 141s | 29.4MB |
| nextjs-starter-kit | 93.3% (28/30) | 93.3% | 2 | 0 | 0 | 168s | 38.5MB |

## ⚠️ 회귀

- commerce: 렌더 정상 18 → 17
- subscription-payments: 렌더 정상 20 → 19
- next-learn: 렌더 정상 18 → 17
- react-shadcn-dashboard: 렌더 정상 7 → 6
- portfolio: 렌더 정상 17 → 16

## 실패 원인 (상위)

- 24× needs_parent: App Provider
- 16× blank: (메시지 없음)
- 5× needs_parent: Menu
- 5× needs_parent: UserProvider
- 5× unstyled: (메시지 없음)
- 4× error: User does not exist!
- 3× bundle: E_MODULE_NOT_FOUND
- 3× error: Cannot read properties of undefined (reading 'filter')
- 3× needs_parent: Dialog
- 3× error: e.get is not a function
- 2× needs_parent: CartProvider
- 2× error: Cannot read properties of undefined (reading 'split')
- 2× error: [MDX] this macro was not compiled by the bundler plugin of `fumadocs-mdx`. To use `fumadoc
- 2× needs_parent: Avatar
- 2× error: EmojiPicker.Root is missing.
- 2× error: su.resolve is not a function
- 2× needs_parent: DataProvider
- 1× error: Cannot read properties of null (reading 'interval')
- 1× needs_parent: ToastProvider
- 1× error: WINTER10 is not defined
- 1× error: Failed to execute 'getComputedStyle' on 'Window': parameter 1 is not of type 'Element'.
- 1× needs_parent: PromptInput
- 1× error: require is not defined
- 1× error: Cannot read properties of undefined (reading 'rowSelection')
- 1× needs_parent: SidebarProvider
