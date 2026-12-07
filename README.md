# Screenproof (가칭)

PR이 열리면 **바뀐 화면 컴포넌트만** 떼어 단일 HTML로 렌더하고, PR에 결과 코멘트를 남기는 리뷰 봇입니다. **Storybook 스토리를 쓰지 않아도** 동작합니다.

> 1주차(W1) 뼈대입니다. 상태 5종 Mock과 체크리스트는 2주차, 호스팅 뷰어는 3주차에 붙습니다. 기획·개발 명세는 별도 문서(v1.1)를 따릅니다.

## 지금 되는 것 (W1)

- merge-base 기준 diff → 변경 라인을 감싸는 컴포넌트 식별 (rename·삭제만 있는 hunk 포함)
- Props 타입 → JSON Schema
- 격리 가능성 분류: `isolatable` / `needs_mock` / `needs_app_shell` (로컬 import를 2단계까지 따라가 서버 코드 탐지)
- 컴포넌트별 단일 HTML 번들 (Vite + `vite-plugin-singlefile`, CSS/JS/자산 인라인, 소스맵 없음)
- 격리 실패 시 사유가 적힌 폴백 카드
- PR 코멘트 1개 유지(upsert), `.pr-artifact/manifest.json`

## 빠른 시작

```bash
corepack enable
pnpm install

# 레포 안의 데모 앱으로 실행 (최근 1커밋 대비)
pnpm sp run --root examples/demo-next --base HEAD~1 --dry-run

# 다른 레포에서 실행 (그 레포의 의존성이 설치돼 있어야 합니다)
pnpm sp doctor --root ~/code/my-app
pnpm sp run --root ~/code/my-app --base origin/main --dry-run
```

결과는 `<root>/.pr-artifact/`에 생깁니다.

```
.pr-artifact/
├── manifest.json
├── comment.md                       # --dry-run 또는 --comment일 때
└── components/<id>/index.html       # 렌더 번들 또는 폴백 카드
```

## 구조

```
packages/core      diff · git · 컴포넌트 추출(ts-morph) · Props 스키마 · 분류
packages/bundler   하네스 · Next.js shim · Vite 단일 HTML 빌드 · 폴백 카드
packages/github    코멘트 마커 · 템플릿 · upsert · REST 클라이언트
cli                run / doctor
examples/demo-next Next 15 · React 19 · Tailwind v4 데모 (PR 시 dogfooding)
tools/isolation-spike  착수 전 격리 성공률 측정 스크립트
```

## 한계

- App Router의 레이아웃과 서버 컴포넌트를 재현하지 않습니다. 클라이언트 컴포넌트의 시각 검수에 맞춰져 있고, 나머지는 폴백으로 정직하게 표기합니다.
- W1은 props를 비운 `default` 상태 하나만 렌더합니다.
- 번들은 브라우저에서 실행되는 코드라, 링크를 받은 사람은 코드를 볼 수 있습니다. 보안 경계는 접근 통제입니다.

## 라이선스

MIT. 기여는 DCO(`git commit -s`)로 받습니다. [CONTRIBUTING.md](CONTRIBUTING.md)를 보세요.
