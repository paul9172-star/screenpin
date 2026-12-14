# Screenpin

![Screenpin: PR을 올리면 바뀐 화면만 5가지 상태로 자동 생성되고, 뷰어에서 찍은 핀이 PR 댓글로 동기화됩니다. 설치부터 Cloudflare 웹 뷰어까지 한 번에](docs/images/overview-ko.png)

![Screenpin 뷰어: 바뀐 컴포넌트를 상태별로 보고, 화면에 핀을 찍어 코멘트를 남깁니다](docs/images/viewer.png)

<sub>뷰어 화면. 기획자(멤버)와 디자이너(게스트 링크)가 결제 요약 화면에 핀 코멘트를 남겼고, 같은 내용이 PR 댓글로도 달립니다.</sub>

PR이 열리면 **바뀐 화면 컴포넌트만** 떼어 상태 5가지(기본·로딩·빈값·에러·긴 글)로 렌더하고, PR에 리뷰 코멘트와 뷰어 링크를 남기는 GitHub 봇입니다.
**Storybook 스토리를 쓰지 않아도** 동작하고, 기획자·디자이너는 로그인 없이 링크로 화면을 보고 핀 코멘트를 남길 수 있습니다.

- **바뀐 것만:** merge-base 대비 diff에서 변경 라인을 감싸는 컴포넌트를 찾아, 컴포넌트마다 단일 HTML로 빌드합니다
- **상태 5가지:** Props 타입과 컴포넌트가 부르는 API의 응답 타입에서 한국어 가짜 데이터를 만들어 각 상태를 그립니다
- **렌더 확인:** 헤드리스 Chrome으로 상태마다 열어 보고, 오류·빈 화면·모바일 가로 넘침을 잡습니다
- **기획 관점 체크리스트:** 빈 상태에 다음 행동이 없음, 오류에 복구 방법 없음, 아이콘 버튼 이름 없음 같은 항목을 오탐이 적은 규칙으로만 짚습니다 (API 키 불필요)
- **호스팅 뷰어:** 상태·모바일을 바꿔 보고 화면에 핀을 찍으면 PR 댓글로도 남습니다. 게스트 링크는 기간을 정해 보내고 언제든 취소할 수 있습니다

![같은 컴포넌트를 상태 5가지로 렌더한 결과: 기본, 로딩, 빈값, 에러, 긴 글](docs/images/states.png)

<sub>컴포넌트 하나를 상태 5가지로 그린 결과. 데이터는 코드에 적힌 타입(`useQuery<Item[]>`)에서 자동으로 만들었고, "긴 글"에서는 큰 금액이 줄바꿈되는 것까지 보입니다.</sub>

## 시작하기

레포에 붙이는 데 필요한 건 워크플로 파일 하나입니다. 대상 레포 폴더에서:

```bash
npx screenpin init                 # 워크플로와 설정 초안을 그 레포에 맞춰 만듭니다
npx screenpin init --root apps/web # 모노레포면 앱 폴더를 지정
```

만들어지는 워크플로의 핵심은 이렇습니다.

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

뷰어 없이도 동작합니다. 그 경우 코멘트에는 뷰어 링크 대신 결과 zip 링크가 달립니다.
호스팅 뷰어 배포와 레포 연결은 [`docs/DEPLOY.md`](docs/DEPLOY.md)에 단계별로 있습니다.

### Action 입력값

| 입력 | 기본값 | 설명 |
|---|---|---|
| `root` | `.` | 앱 폴더 (package.json 위치) |
| `viewer-url` | | 호스팅 뷰어 주소 |
| `upload-token` | | 뷰어 업로드 토큰 |
| `github-token` | `github.token` | PR 코멘트를 쓸 토큰 (`pull-requests: write` 권한 필요) |
| `cache` | `true` | 바뀌지 않은 컴포넌트의 번들을 다음 푸시에 재사용 |
| `keep-artifacts` | `true` | 결과 폴더를 Actions 아티팩트로 7일 보관 |

## 로컬에서 실행

```bash
npx screenpin doctor                              # 실행 환경 점검
npx screenpin run --base origin/main --dry-run    # PR 코멘트 대신 파일로 저장
```

결과는 `.pr-artifact/`에 생깁니다. `components/<id>/index.html`을 브라우저로 열면 아래쪽 툴바(키보드 1~5)로 상태를 바꿔 볼 수 있습니다.

## 설정 파일 (`screenpin.config.ts`)

자동 감지로 안 되는 것만 적습니다. 모든 항목은 선택이고, `init`이 감지 결과를 주석으로 적은 초안을 만들어 줍니다.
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

`apps/viewer`는 Cloudflare Workers·R2·D1로 도는 뷰어입니다. `--upload <뷰어 주소>`(또는 `SCREENPIN_VIEWER_URL`)와 `SCREENPIN_UPLOAD_TOKEN`을 주면 결과를 올리고, PR 코멘트에 뷰어 링크를 답니다. 뷰어에서 상태 5종·모바일을 바꿔 보고, 화면에 핀을 찍어 코멘트를 남기면 PR 댓글로도 달립니다(멤버 핀은 하나씩, 게스트 핀은 실행마다 요약 댓글 하나에 모아서 수정합니다). 링크 만료는 기본 30일이고 `--link-days <n>`·`--link-hours <n>`으로 실행마다 줄일 수 있으며, `SCREENPIN_LINK_PASSWORD` 환경변수를 주면 링크를 열 때 비밀번호를 한 번 묻습니다(게스트 링크에도 같은 비밀번호가 적용되고, 비밀번호는 해시로만 저장됩니다). 배포 방법은 [`docs/DEPLOY.md`](docs/DEPLOY.md)를 보세요.

## 가짜 데이터는 어디서 오나요

- **Props:** 타입에서 만듭니다. 이름을 보고 그럴듯한 값을 넣습니다 (email → 주소 형식, deadline → 앞으로의 날짜, price → 금액).
- **컴포넌트가 직접 부르는 API:** 코드에 응답 타입이 적혀 있으면 그 모양대로 응답합니다.
  `(await res.json()) as Payload`, `const data: Payload = await res.json()`, `async function getJobs(): Promise<Job[]>`, `useQuery<Item[]>({ queryFn: () => fetch(…) })`, `useSWR<Stats>('/api/stats', …)`처럼요.
  프로젝트 안의 훅과 함수를 두 단계까지 따라갑니다 (`useJobs()` → `getJobs()` → `fetch`).
- **타입 없는 요청:** axios·tRPC·Supabase·fetch 호출 패턴과 응답 사용처(`data.items`, `.single()`)에서 모양을 추정해 답합니다. 훅·API 클라이언트 모듈은 import를 세 단계까지 따라갑니다.
- **상태별:** 로딩은 응답을 멈춰 두고, 빈값은 빈 목록으로, 에러는 요청 실패로 답합니다.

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

## 지원 범위와 동작 방식

- App Router의 레이아웃과 서버 컴포넌트는 재현하지 않습니다. 그릴 수 없는 것은 폴백 카드에 어떤 서버 전용 API 때문인지와 분리 지점을 적고, 서버 컴포넌트가 렌더하는 `'use client'` 자식은 따로 번들해 카드 아래에 부분 렌더로 보여 줍니다(최대 3개).
- API 가짜 데이터는 응답 타입이 적혀 있으면 그 모양대로, 없으면 호출 패턴에서 추정해 만듭니다. 추정이 실제 응답과 다르면 화면도 다르게 보일 수 있습니다.
- 렌더 확인은 오류·빈 화면에 더해 겹침·잘림·크기 0 같은 레이아웃 이상을 데스크톱(1280px)과 모바일(390px) 너비에서 봅니다. 간격·정렬·색이 맞는지는 사람이 봐야 합니다.
- 번들은 브라우저에서 실행되는 코드라, 링크를 받은 사람은 코드를 볼 수 있습니다. 보안 경계는 링크 접근 통제입니다: 서명 링크는 만료되고(기본 30일, `--link-days`·`--link-hours`로 단축), 게스트 링크는 즉시 취소할 수 있으며, `SCREENPIN_LINK_PASSWORD`로 비밀번호를 걸 수 있습니다.

## 기여·라이선스

MIT. 기여는 DCO(`git commit -s`)로 받습니다. [CONTRIBUTING.md](CONTRIBUTING.md)를 보세요.
