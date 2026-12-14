<p align="center">
  <img src="docs/images/overview-ko.png" alt="Screenpin: PR을 올리면 바뀐 화면만 5가지 상태로 자동 생성되고, 뷰어에서 찍은 핀이 PR 댓글로 동기화됩니다. 설치부터 Cloudflare 웹 뷰어까지 한 번에" width="100%">
</p>

<p align="center">
  <a href="action.yml"><img alt="GitHub Action v1" src="https://img.shields.io/badge/GitHub%20Action-v1-2088FF?logo=githubactions&logoColor=white"></a>
  <img alt="Node.js 20+" src="https://img.shields.io/badge/Node.js-20%2B-339933?logo=nodedotjs&logoColor=white">
  <img alt="TypeScript strict" src="https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white">
  <img alt="tests 227 passed" src="https://img.shields.io/badge/tests-227%20passed-047857">
  <a href="https://github.com/paul9172-star/screenpin/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/paul9172-star/screenpin/actions/workflows/ci.yml/badge.svg"></a>
  <img alt="Playwright 1.65" src="https://img.shields.io/badge/Playwright-1.65-2EAD33?logo=playwright&logoColor=white">
  <img alt="Cloudflare Workers · R2 · D1" src="https://img.shields.io/badge/Cloudflare-Workers%20%C2%B7%20R2%20%C2%B7%20D1-F38020?logo=cloudflare&logoColor=white">
</p>

> [!NOTE]
> **Storybook을 따로 짜지 않아도, PR만 열면 바뀐 화면을 5가지 상태로 그려 주는 오픈소스 UI 리뷰 봇입니다.** 워크플로 파일 하나(`uses: paul9172-star/screenpin@v1`)를 붙이면 바로 돌고, 기획자·디자이너는 로그인 없이 게스트 링크로 화면을 보며 핀 코멘트를 남길 수 있습니다 — 유료 AI API 키도, 별도 스토리 작성도 필요 없습니다. *(Cloudflare 기반 뷰어 셀프 호스팅도 지원하며, 남긴 핀은 PR 댓글로 자동 동기화됩니다. 원클릭 설치 `npx screenpin init`은 npm 배포 후에 쓸 수 있습니다.)*

<p align="center">
  <a href="#시작하기"><b>시작하기</b></a> ·
  <a href="#핵심-기능">핵심 기능</a> ·
  <a href="#설정">설정</a> ·
  <a href="#호스팅-뷰어">호스팅 뷰어</a> ·
  <a href="#지원-범위와-동작-방식">지원 범위</a> ·
  <a href="#문서">문서</a>
</p>

PR이 열리면 **바뀐 화면 컴포넌트만** 떼어 상태 5가지(기본·로딩·빈값·에러·긴 글)로 렌더하고, PR에 리뷰 코멘트와 뷰어 링크를 남기는 GitHub 봇입니다.
**Storybook 스토리를 쓰지 않아도** 동작하고, 기획자·디자이너는 로그인 없이 링크로 화면을 보고 핀 코멘트를 남길 수 있습니다.

<p align="center">
  <img src="docs/images/viewer.png" alt="Screenpin 뷰어: 바뀐 컴포넌트를 상태별로 보고, 화면에 핀을 찍어 코멘트를 남깁니다" width="100%">
  <br><sub>뷰어 화면. 기획자(멤버)와 디자이너(게스트 링크)가 결제 요약 화면에 핀 코멘트를 남겼고, 같은 내용이 PR 댓글로도 달립니다.</sub>
</p>

## 시작하기

레포에 붙이는 데 필요한 건 워크플로 파일 하나입니다. 가장 짧은 형태는 아래 네 단계이고, 비밀값이 PR 코드와 같은 job에 있지 않도록 `render`·`publish` 두 job으로 나눈 완성본이 [`docs/workflows/screenpin.yml`](docs/workflows/screenpin.yml)에 있습니다 — 복사해 그 레포의 `.github/workflows/screenpin.yml`로 두고 `paths`만 맞추면 됩니다.

```yaml
- uses: actions/checkout@v4
  with: { fetch-depth: 0 }
- uses: actions/setup-node@v4
  with: { node-version: 22, cache: npm }
- run: npm ci --ignore-scripts
- uses: paul9172-star/screenpin@v1
  with:
    viewer-url: ${{ vars.SCREENPIN_VIEWER_URL }}
    upload-token: ${{ secrets.SCREENPIN_UPLOAD_TOKEN }}
```

`init`은 이 워크플로와 `screenpin.config.ts` 초안을 그 레포 구조에 맞춰 만들어 주는 명령입니다. npm 배포 전이라 지금은 저장소를 클론해 CLI를 빌드한 뒤 내 레포 폴더에서 실행합니다.

```bash
git clone https://github.com/paul9172-star/screenpin.git && cd screenpin
pnpm install && pnpm --filter screenpin build

cd <내 레포 폴더>
node <screenpin 경로>/cli/bin/screenpin.mjs init       # 모노레포면 --root apps/web
```

(npm에 올라간 뒤에는 `npx screenpin init` 한 줄이 같은 일을 합니다.)

**코딩 AI로 바로 붙이기** — Cursor나 Claude Code에 이 저장소와 내 레포를 열어 두고 이렇게 요청하면 워크플로와 설정 초안까지 한 번에 붙습니다.
"`paul9172-star/screenpin@v1` 액션을 `.github/workflows/screenpin.yml`에 추가하고, 이 레포에 맞는 `screenpin.config.ts` 초안을 만들어 줘. 모노레포면 `--root apps/web`으로 앱 폴더를 지정하고, 비밀값은 `SCREENPIN_UPLOAD_TOKEN`·`SCREENPIN_VIEWER_URL`로 둬. 그다음 PR을 하나 열어서 코멘트가 다는지 확인해 줘."

뷰어 없이도 동작합니다. 그 경우 코멘트에는 뷰어 링크 대신 결과 zip 링크가 달립니다.
호스팅 뷰어 배포와 레포 연결은 [`docs/DEPLOY.md`](docs/DEPLOY.md)에 단계별로 있습니다.

<details>
<summary><b>Action 입력값</b></summary>

| 입력 | 기본값 | 설명 |
|---|---|---|
| `root` | `.` | 앱 폴더 (package.json 위치) |
| `viewer-url` | | 호스팅 뷰어 주소 |
| `upload-token` | | 뷰어 업로드 토큰 |
| `github-token` | `github.token` | PR 코멘트를 쓸 토큰 (`pull-requests: write` 권한 필요) |
| `cache` | `true` | 바뀌지 않은 컴포넌트의 번들을 다음 푸시에 재사용 |
| `keep-artifacts` | `true` | 결과 폴더를 Actions 아티팩트로 7일 보관 |
| `mode` | `all` | `render`(PR 코드 실행, 비밀값 없음) · `publish`(업로드·코멘트만)로 나눠 돌리면 PR 코드와 토큰이 같은 job에 있지 않습니다 |

</details>

## 핵심 기능

- **바뀐 것만:** merge-base 대비 diff에서 변경 라인을 감싸는 컴포넌트를 찾아, 컴포넌트마다 단일 HTML로 빌드합니다
- **상태 5가지:** Props 타입과 컴포넌트가 부르는 API의 응답 타입에서 한국어 가짜 데이터를 만들어 각 상태를 그립니다
- **렌더 확인:** 헤드리스 Chrome으로 상태마다 열어 보고, 오류·빈 화면·모바일 가로 넘침을 잡습니다
- **기획 관점 체크리스트:** 빈 상태에 다음 행동이 없음, 오류에 복구 방법 없음, 아이콘 버튼 이름 없음 같은 항목을 오탐이 적은 규칙으로만 짚습니다 (API 키 불필요)
- **호스팅 뷰어:** 상태·모바일을 바꿔 보고 화면에 핀을 찍으면 PR 댓글로도 남습니다. 게스트 링크는 기간을 정해 보내고 언제든 취소할 수 있습니다

<p align="center">
  <img src="docs/images/states.png" alt="같은 컴포넌트를 상태 5가지로 렌더한 결과: 기본, 로딩, 빈값, 에러, 긴 글" width="100%">
  <br><sub>컴포넌트 하나를 상태 5가지로 그린 결과. 데이터는 코드에 적힌 타입(<code>useQuery&lt;Item[]&gt;</code>)에서 자동으로 만들었고, "긴 글"에서는 큰 금액이 줄바꿈되는 것까지 보입니다.</sub>
</p>

## 로컬에서 실행

클론한 저장소 안에서:

```bash
pnpm sp doctor                              # 실행 환경 점검
pnpm sp run --base origin/main --dry-run    # PR 코멘트 대신 파일로 저장
```

결과는 `.pr-artifact/`에 생깁니다. `components/<id>/index.html`을 브라우저로 열면 아래쪽 툴바(키보드 1~5)로 상태를 바꿔 볼 수 있습니다.
npm 배포 후에는 같은 명령을 `npx screenpin doctor` · `npx screenpin run …`으로 씁니다.

## 설정

자동 감지로 안 되는 것만 `screenpin.config.ts`에 적습니다. 모든 항목은 선택이고, `init`이 감지 결과를 주석으로 적은 초안을 만들어 줍니다.
Storybook의 `preview.tsx` 데코레이터와 같은 역할입니다.

```ts
export default {
  // 모든 컴포넌트를 감쌀 컴포넌트. props가 필요한 앱 Provider(로그인 세션, 데이터 클라이언트)를 옮겨 오면 됩니다
  decorator: './screenpin/decorator.tsx',
  // 전역 스타일시트 (자동 감지 대신)
  css: './app/globals.css',
  // 환경변수 값 (기본은 안전한 가짜 값, 비밀 값은 넣지 마세요)
  env: { NEXT_PUBLIC_API_URL: 'https://api.example.com' },
  // 모듈 바꿔치기: 데이터를 불러오는 모듈을 가짜로
  mocks: { '@/lib/api': './screenpin/mocks/api.ts' },
  // 검사하지 않을 파일
  exclude: ['src/legacy/**'],
};
```

```tsx
// screenpin/decorator.tsx
export default function Decorator({ children, state }: { children: React.ReactNode; state: string }) {
  return <SessionProvider session={null}>{children}</SessionProvider>;
}
```

PR 코멘트에 "🧩 단독 렌더 불가"나 "⚠️ 스타일 미적용 의심"이 나오면 이 파일로 해결할 수 있습니다.

## 호스팅 뷰어

`apps/viewer`는 Cloudflare Workers·R2·D1로 도는 뷰어입니다. `--upload <뷰어 주소>`(또는 `SCREENPIN_VIEWER_URL`)와 `SCREENPIN_UPLOAD_TOKEN`을 주면 결과를 올리고, PR 코멘트에 뷰어 링크를 답니다. 뷰어에서 상태 5종·모바일을 바꿔 보고 화면에 핀을 찍어 코멘트를 남기면 PR 댓글로도 달립니다. 배포 방법은 [`docs/DEPLOY.md`](docs/DEPLOY.md)를 보세요.

<details>
<summary><b>핀 코멘트·링크 만료·비밀번호 설정</b></summary>

- **핀 동기화 단위** — 멤버 핀은 하나씩, 게스트 핀은 실행마다 요약 댓글 하나에 모아서 수정합니다(댓글 목록이 길어지지 않습니다).
- **링크 만료** — 기본 30일이고 `--link-days <n>`·`--link-hours <n>`으로 실행마다 줄일 수 있습니다(최대 90일, 시간 단위가 우선).
- **링크 비밀번호** — `SCREENPIN_LINK_PASSWORD` 환경변수를 주면 링크를 열 때 비밀번호를 한 번 묻습니다. 게스트 링크에도 같은 비밀번호가 적용되고, 비밀번호는 해시로만 저장됩니다.
- **게스트 링크** — 기간을 정해 보내고 언제든 취소할 수 있습니다.

</details>

## 가짜 데이터는 어디서 오나요

- **Props:** 타입에서 만듭니다. 이름을 보고 그럴듯한 값을 넣습니다 (email → 주소 형식, deadline → 앞으로의 날짜, price → 금액).
- **컴포넌트가 직접 부르는 API:** 코드에 응답 타입이 적혀 있으면 그 모양대로 응답합니다.
  `(await res.json()) as Payload`, `const data: Payload = await res.json()`, `async function getJobs(): Promise<Job[]>`, `useQuery<Item[]>({ queryFn: () => fetch(…) })`, `useSWR<Stats>('/api/stats', …)`처럼요.
  프로젝트 안의 훅과 함수를 두 단계까지 따라갑니다 (`useJobs()` → `getJobs()` → `fetch`).
- **상태별:** 로딩은 응답을 멈춰 두고, 빈값은 빈 목록으로, 에러는 요청 실패로 답합니다.

<details>
<summary><b>타입이 없는 요청은 어떻게 추정하나요</b></summary>

axios·tRPC·Supabase·fetch 호출 패턴과 응답 사용처(`data.items`, `.single()`)에서 모양을 추정해 답합니다. 훅·API 클라이언트 모듈은 import를 세 단계까지 따라갑니다. 추정이 실제 응답과 다르면 화면도 다르게 보일 수 있습니다.

</details>

## 지원 범위와 동작 방식

- **지원:** Next.js(App Router)·React 프로젝트의 클라이언트 컴포넌트. 서버 컴포넌트가 렌더하는 `'use client'` 자식은 따로 번들해 폴백 카드 아래에 부분 렌더로 보여 줍니다(최대 3개).
- **렌더 확인:** 오류·빈 화면에 더해 겹침·잘림·크기 0 같은 레이아웃 이상을 데스크톱(1280px)과 모바일(390px) 너비에서 봅니다. 간격·정렬·색이 맞는지는 사람이 봐야 합니다.
- **보안 경계:** 번들은 브라우저에서 실행되는 코드라 링크를 받은 사람은 코드를 볼 수 있습니다. 접근 통제는 링크 쪽에서 합니다(만료·취소·비밀번호).
- **AI 없이 판정:** 체크리스트와 상태 렌더는 규칙 기반이라 유료 AI API 키가 필요 없습니다.

<details>
<summary><b>그릴 수 없는 경우와 한계</b></summary>

- App Router의 레이아웃과 서버 컴포넌트 자체는 재현하지 않습니다. 그릴 수 없는 것은 폴백 카드에 어떤 서버 전용 API 때문인지와 분리 지점을 적습니다.
- API 가짜 데이터는 응답 타입이 적혀 있으면 그 모양대로, 없으면 호출 패턴에서 추정해 만듭니다.
- 링크 만료 기본값은 30일이고, `--link-days`·`--link-hours`로 실행마다 단축할 수 있습니다. 게스트 링크는 즉시 취소할 수 있고 `SCREENPIN_LINK_PASSWORD`로 비밀번호를 걸 수 있습니다.

</details>

## 구조

```
packages/core      diff · 컴포넌트 추출(ts-morph) · Props·API 응답 스키마 · 가짜 데이터 · 분류 · 체크리스트 규칙
packages/bundler   하네스 · 프레임워크 shim · Vite 단일 HTML 빌드 · 렌더 확인 · 폴백 카드
packages/github    PR 코멘트 템플릿 · upsert
cli                run / doctor / init · 번들 캐시 · 뷰어 업로드
apps/viewer        호스팅 뷰어 (Cloudflare Workers · R2 · D1): 서명 링크 · 핀 코멘트 · 게스트 링크
action.yml         GitHub Action
examples/demo-next Next 15 · React 19 · Tailwind v4 데모 (이 레포의 PR에서 직접 돌려 봄)
tools/corpus       공개 레포 21개로 렌더 정상률·회귀를 재는 측정 코퍼스
```

## 문서

[`docs/DEPLOY.md`](docs/DEPLOY.md) 뷰어 배포·레포 연결 · [`docs/workflows/screenpin.yml`](docs/workflows/screenpin.yml) 복사해 쓰는 워크플로 예시 · [`action.yml`](action.yml) Action 입력·출력 · [`CONTRIBUTING.md`](CONTRIBUTING.md) 기여 방법(DCO) · [`examples/demo-next`](examples/demo-next) 데모 앱

## 라이선스

MIT. 기여는 DCO(`git commit -s`)로 받습니다.

## 피드백

직접 붙여 보시고 막히는 곳이 있거나, 있으면 좋을 기능이 떠오르면 [Issues](https://github.com/paul9172-star/screenpin/issues)에 남겨 주세요. 도움이 되셨다면 **⭐ Star** 하나가 다음 화면을 준비하는 데 큰 힘이 됩니다.
