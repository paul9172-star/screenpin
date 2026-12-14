# Screenproof (가칭)

PR이 열리면 **바뀐 화면 컴포넌트만** 떼어 단일 HTML로 렌더하고, PR에 결과 코멘트를 남기는 리뷰 봇입니다. **Storybook 스토리를 쓰지 않아도** 동작합니다.

> 2주차 범위(상태 5종 Mock, 렌더 확인, 규칙 기반 체크리스트)가 들어왔습니다. LLM 보강은 선택 기능으로 남겨 두었고, 호스팅 뷰어는 3주차입니다. 기획·개발 명세는 별도 문서(v1.1)를 따릅니다.

## 지금 되는 것 (W1)

- merge-base 기준 diff → 변경 라인을 감싸는 컴포넌트 식별 (rename·삭제만 있는 hunk 포함)
- Props 타입 → JSON Schema
- 격리 가능성 분류: `isolatable` / `needs_mock` / `needs_app_shell` (로컬 import를 2단계까지 따라가 서버 코드 탐지)
- 컴포넌트별 단일 HTML 번들 (Vite + `vite-plugin-singlefile`, CSS/JS/자산 인라인, 소스맵 없음)
- 격리 실패 시 사유가 적힌 폴백 카드 (서버 전용 코드가 원인이면 어떤 API/패턴 때문인지, import 경로와 분리 지점까지 구체적으로 표기)
- **상태 5종** (기본·로딩·빈값·에러·긴 글): Props 타입에서 한국어 Mock을 만들어 번들 하나에 담습니다. 데이터 요청은 상태별로 대기(로딩)·실패(에러)·빈 응답(빈값)·추정 응답(기본·긴 글)으로 답합니다. HTML을 그냥 열면 아래쪽 툴바(키보드 1~5)로, 뷰어에서는 `?state=`나 `postMessage`(nonce 검증)로 바꿉니다
- 상태마다 실제로 화면이 달라지는지 판정해 PR 코멘트에 `상태 커버리지`(예: `⚠️ 3/5 (로딩·에러 없음)`)로 표시
- **기획 관점 체크리스트** (API 키 불필요): 빈 상태에 다음 행동이 없음, 빈 목록 안내 없음, 오류 화면에 복구 방법 없음, 로딩 화면 없음, 동작 중·실패 화면을 표현할 방법 없음, `key={index}`, 이미지 `alt` 없음, 아이콘 버튼 `aria-label` 없음, 제출 중복 클릭, 삭제 확인 없음, 금액 형식, 그리고 렌더 결과에서 나온 상태별 렌더 오류·빈 화면·모바일 가로 넘침·레이아웃 이상(글자 겹침, 화면 밖 잘림, 텍스트 잘림, 크기 0인 버튼·링크). 정확도가 높은 패턴만 잡아 심각도 순으로 최대 10건을 코멘트에 붙입니다
- **렌더 확인**: 설치된 Chrome(또는 `SCREENPROOF_CHROME`에 지정한 브라우저)으로 번들을 열어 5개 상태를 차례로 바꿔 보고, 상태별로 정상·빈 화면·렌더 오류를 판정합니다. 정상 상태에서는 레이아웃 이상도 함께 봅니다: 흐름 속 글자끼리 겹침, 스크롤로도 볼 수 없게 화면 밖으로 잘린 요소, 말줄임 없이 잘린 텍스트, 크기 0이라 누를 수 없는 버튼·링크. 의도한 겹침(absolute 배지), 말줄임·line-clamp, sr-only, 캐러셀, 화면 밖 드로어는 제외합니다. 상태별 스크린샷은 `components/<id>/shots/`에 남습니다. 브라우저가 없으면 건너뛰고 코멘트에 "렌더 미확인"으로 적습니다 (`--no-render`로 끌 수 있음)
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

## 설정 파일 (`screenproof.config.ts`)

자동 감지로 안 되는 것만 적습니다. 모든 항목은 선택입니다. Storybook의 `preview.tsx` 데코레이터와 같은 역할입니다.

```ts
// screenproof.config.ts (프로젝트 루트)
export default {
  // 모든 컴포넌트를 감쌀 컴포넌트. 앱 레이아웃의 Provider를 옮겨 오면 됩니다
  decorator: './screenproof/decorator.tsx',
  // 전역 스타일시트 (자동 감지 대신)
  css: './app/globals.css',
  // 환경변수 값 (기본 placeholder 위에 덮어씀, 비밀 값은 넣지 마세요)
  env: { NEXT_PUBLIC_API_URL: 'https://api.example.com' },
  // 모듈 바꿔치기: API 호출 모듈을 Mock으로
  mocks: { '@/lib/api': './screenproof/mocks/api.ts' },
  // 측정에서 뺄 파일
  exclude: ['src/legacy/**'],
};
```

```tsx
// screenproof/decorator.tsx
import { SidebarProvider } from '@/components/ui/sidebar';
import { SearchProvider } from '@/context/search-provider';

export default function Decorator({ children, state }: { children: React.ReactNode; state: string }) {
  return (
    <SearchProvider>
      <SidebarProvider>{children}</SidebarProvider>
    </SearchProvider>
  );
}
```

PR 코멘트에 "🧩 단독 렌더 불가"나 "⚠️ 스타일 미적용 의심"이 나오면 이 파일로 해결할 수 있습니다.

## 호스팅 뷰어

`apps/viewer`는 Cloudflare Workers·R2·D1로 도는 뷰어입니다. `--upload <뷰어 주소>`(또는 `SCREENPROOF_VIEWER_URL`)와 `SCREENPROOF_UPLOAD_TOKEN`을 주면 결과를 올리고, PR 코멘트에 뷰어 링크를 답니다. 뷰어에서 상태 5종·모바일을 바꿔 보고, 화면에 핀을 찍어 코멘트를 남기면 PR 댓글로도 달립니다. 링크 만료는 기본 30일이고 `--link-days <n>`·`--link-hours <n>`으로 실행마다 줄일 수 있으며, `SCREENPROOF_LINK_PASSWORD` 환경변수를 주면 링크를 열 때 비밀번호를 한 번 묻습니다(게스트 링크에도 같은 비밀번호가 적용되고, 비밀번호는 해시로만 저장됩니다). 배포 방법은 [`docs/DEPLOY.md`](docs/DEPLOY.md)를 보세요.

## 같은 PR의 재실행 캐시

`--cache-dir <dir>`을 주면 지난 실행 이후 바뀌지 않은 컴포넌트(파일과 그 import 전체, lock 파일, 설정, 전역 CSS, 레이아웃이 같은 경우)의 번들과 렌더 결과를 재사용합니다. GitHub Actions에서는 `actions/cache`로 PR별로 보관합니다(`.github/workflows/screenproof.yml` 참고). 18개 컴포넌트 레포에서 재실행이 47초에서 4초로 줄었습니다.

## 측정 코퍼스

공개 레포 21개로 렌더 정상률·크래시·스타일 미적용·시간·용량을 한 번에 재고, 기준선 대비 회귀를 표시합니다. 사용법은 [`tools/corpus/README.md`](tools/corpus/README.md)를 보세요.

## 구조

```
packages/core      diff · git · 컴포넌트 추출(ts-morph) · Props 스키마 · 분류
packages/bundler   하네스 · Next.js shim · Vite 단일 HTML 빌드 · 폴백 카드
packages/github    코멘트 마커 · 템플릿 · upsert · REST 클라이언트
cli                run / doctor · 번들 캐시 · 빌드(cli/dist, plain node 실행)
examples/demo-next Next 15 · React 19 · Tailwind v4 데모 (PR 시 dogfooding)
tools/isolation-spike  착수 전 격리 성공률 측정 스크립트
tools/corpus       공개 레포 측정 코퍼스
```

## 지원 범위와 동작 방식

Screenproof는 바뀐 **클라이언트 컴포넌트**를 앱 없이 떼어 내 시각 검수하는 데 집중합니다. 그 범위 밖의 것은 숨기지 않고, 아래 방식대로 표기합니다.

- **렌더 범위 — 클라이언트 컴포넌트**: App Router의 레이아웃과 서버 컴포넌트는 재현 대상이 아닙니다. 서버 전용 코드(`next/headers`의 `cookies()`·`headers()`, Node API, DB/ORM, async 서버 컴포넌트 등)가 있으면 폴백 카드로 표기하고, 카드에 어떤 서버 전용 API/패턴 때문인지와 import 경로, 분리하면 격리 렌더할 수 있는 지점을 구체적으로 적습니다. 그 서버 컴포넌트가 `'use client'` 자식 컴포넌트를 렌더하면, 클라이언트 경계 안쪽만 따로 번들해 폴백 카드 아래에 부분 렌더로 함께 보여 줍니다(최대 3개, 부모가 넘기는 실제 props 대신 자식의 props 타입에서 만든 상태별 예시 값 사용). 자식이 서버 코드에 닿거나 번들에 실패하면 그 부분은 빼고 폴백 카드만 남습니다. 전체 화면은 Preview 링크로 확인할 수 있습니다.
- **API 가짜 데이터의 정확도**: 응답 타입이 코드에 적혀 있을 때 정확합니다. 타입 없는 요청은 axios·tRPC·Supabase·fetch 호출 패턴과 응답 사용처(`data.items`, `data.map`, `.single()`)에서 형태를 추정해 기본·긴 글 상태에 추정 응답을 답합니다. 호출이 훅·API 클라이언트 같은 별도 모듈에 숨어 있어도 import(배럴 re-export 포함)를 3단계까지 따라가며 찾고, tRPC `useInfiniteQuery`는 한 페이지(`{items, nextCursor: null}`) 형태로, Supabase 조인 select(`author:profiles(id, name)`, `comments(id, body)`)는 중첩 객체·배열로 답합니다. 조인이 객체인지 배열인지는 이름의 단·복수로 추정하므로 실제 관계와 다를 수 있고, 추정이 실제 계약과 다르면 화면이 실제와 다르게 보일 수 있습니다.
- **렌더 확인 범위**: "오류 없이, 스타일이 입혀진 채 무언가 그려졌는가"와 겹침·잘림·크기 0 같은 레이아웃 이상까지 봅니다. 간격·정렬·색처럼 디자인이 맞는지는 스크린샷이나 HTML로 사람이 확인하는 영역입니다. 레이아웃 검사는 데스크톱 너비(1280px)와 모바일 너비(390px) 양쪽에서 실행하고, 체크리스트에 어느 너비에서 깨졌는지(데스크톱·모바일·양쪽)를 구분해 적습니다. 모바일에서 숨기거나 말줄임·가로 스크롤로 처리한 반응형 패턴은 이상으로 보지 않습니다.
- **번들 코드의 공개 범위**: 번들은 브라우저에서 실행되는 코드라, 링크를 받은 사람은 코드를 볼 수 있습니다. 보안 경계는 링크 접근 통제입니다: 서명 링크는 만료되고(기본 30일, 실행마다 시간 단위로 단축 가능), 게스트 링크는 즉시 취소할 수 있으며, 선택적으로 비밀번호 게이트를 걸 수 있습니다.

## 라이선스

MIT. 기여는 DCO(`git commit -s`)로 받습니다. [CONTRIBUTING.md](CONTRIBUTING.md)를 보세요.
