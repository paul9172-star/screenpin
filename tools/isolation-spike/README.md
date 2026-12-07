# Screenproof 격리 렌더 스파이크

실제 레포의 컴포넌트가 앱 없이 단일 HTML로 렌더되는 비율을 잽니다. W1 착수 전에 "성공률 70%를 넘는가"를 확인하는 용도입니다.

## 하는 일

1. 레포에서 컴포넌트 후보를 찾습니다. `.tsx`/`.jsx` 중 대문자로 시작하는 export가 있고 JSX를 쓰는 파일이 대상입니다. 테스트, 스토리, `api/`, `layout.tsx` 같은 파일은 뺍니다.
2. 기본값으로 최근 git 커밋에서 바뀐 파일부터 20개를 고릅니다. 실제 PR에 가까운 표본입니다.
3. 원본 기획서 §5.3-a-4의 규칙으로 분류합니다. `needs_app_shell`(server-only, async 컴포넌트 등)은 시도하지 않고 실패로 셉니다. 원본의 지표 정의와 같습니다.
4. 컴포넌트마다 레포 안 `.pr-artifact-spike/`에 하네스를 만들고 Vite + `vite-plugin-singlefile`로 단일 HTML을 빌드합니다.
   - 레포의 `tsconfig` paths, PostCSS/Tailwind 설정, 전역 CSS(`globals.css` 등)를 그대로 씁니다.
   - `next/navigation`, `next/router`, `next/link`, `next/image`, `next/dynamic`, `next/font/*`, `next/head`, `next/script`는 shim으로 바꿉니다.
   - 레포에 있으면 React Query, Redux, next-intl, next-auth Provider를 감쌉니다.
   - `fetch`는 응답하지 않는 Promise로 바꿔, 데이터 훅이 오류 대신 로딩 상태로 머물게 합니다.
5. 헤드리스 Chromium으로 외부 네트워크를 막은 채 열고, 에러 경계와 콘솔 오류로 성공·실패를 판정한 뒤 스크린샷을 남깁니다.
6. `report.md`, `results.json`, `shots/`를 만들고 레포의 임시 폴더를 지웁니다.

## 실행

```bash
cd isolation-spike
npm install
npx playwright install chromium     # 최초 1회 (이미 설치된 Chrome을 쓰려면 아래 SPIKE_CHROME)

# 대상 레포는 의존성이 설치돼 있어야 합니다
(cd ~/code/monun && pnpm install)

node spike.mjs ~/code/monun
node spike.mjs ~/code/pm-job-dashboard --max 30 --pick spread
```

이미 설치된 Chrome을 쓰려면 경로를 지정합니다.

```bash
SPIKE_CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" node spike.mjs ~/code/monun
```

| 옵션 | 기본값 | 설명 |
| --- | --- | --- |
| `--max <n>` | 20 | 검사할 컴포넌트 수 |
| `--pick recent\|spread` | recent | 최근 커밋 우선 / 전체에서 고르게 |
| `--include <dirs>` | src,app,components,pages 중 있는 것 | 찾을 폴더(쉼표 구분) |
| `--only <text>` | — | 경로에 이 문자열이 있는 파일만 |
| `--out <dir>` | `./spike-report-<시각>` | 리포트 폴더 |
| `--timeout <s>` | 120 | 컴포넌트 1개 빌드 제한 시간 |
| `--no-render` | — | 번들만 만들고 렌더 확인 생략 |
| `--keep` | — | 레포의 `.pr-artifact-spike/`를 남김(디버깅용) |

## 결과 읽는 법

- **격리 성공률 (전체 기준)**: 원본 §1.6 지표와 같은 정의입니다. 이 값으로 판정합니다.
  - 70% 이상이면 계획대로 W1을 시작합니다.
  - 50~70%면 실패 상위 원인을 보고 W2 shim 범위를 먼저 늘립니다.
  - 50% 미만이면 D2(지원 범위)와 D3(격리 방식)를 다시 봅니다.
- **props 목 상한**: 이 스파이크는 props를 비워서 렌더합니다. "props·데이터 없음" 실패는 W2의 타입 기반 Mock으로 상당 부분 회복될 수 있어서, 그 경우의 최대치를 따로 보여 줍니다.

실패 원인 분류는 다음과 같습니다.

| 원인 | 뜻 | W1~W2에서 할 일 |
| --- | --- | --- |
| 격리 대상 아님(폴백) | server-only, async 컴포넌트 등 | 폴백 경로(F-14)로 처리 |
| 모듈 해석 실패 | alias·모노레포 경로를 못 찾음 | 경로 해석 보강 |
| CSS 처리 실패 | PostCSS/Tailwind 설정 문제 | CSS 파이프라인 보강 |
| Provider/Context 없음 | 커스텀 Context 훅이 Provider를 요구 | `providers.json` 등록제(§6.1.5) |
| props·데이터 없음 | props를 비워서 생긴 오류 | W2 타입 기반 Mock |
| 빈 화면 | 컴포넌트가 null을 반환 | 대개 props 문제. 스크린샷 확인 |

## 알아 둘 것

- 실행 중에는 레포 루트에 `.pr-artifact-spike/` 폴더가 잠깐 생깁니다. 끝나면 지워집니다(`--keep`이면 남음). `.gitignore`에 넣어 두면 실수로 커밋될 일이 없습니다.
- 분류는 정규식 휴리스틱입니다. 실제 제품은 ts-morph와 import 그래프로 판정합니다(원본 §5.3-a).
- 컴포넌트는 순서대로 하나씩 빌드합니다. 20개면 보통 1~3분입니다.
- 이 스크립트는 레포의 `postcss.config` 같은 설정 코드를 실행합니다. 믿을 수 있는 레포에서만 돌리세요.
