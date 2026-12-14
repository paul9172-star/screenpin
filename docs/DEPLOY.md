# 호스팅 뷰어 배포 가이드 (Cloudflare)

PR 코멘트에 "뷰어에서 검수하기" 링크가 달리게 하는 설정입니다. 한 번만 하면 되고, 10~15분 걸립니다.
코드는 `apps/viewer`에 모두 준비돼 있어서, 여기서는 **계정을 만들고 키를 넣는 일**만 합니다.

> 배포하지 않아도 Screenpin는 지금처럼 동작합니다. 그 경우 코멘트에는 아티팩트 zip 링크가 달립니다.

> Cloudflare에 만드는 Worker·R2·D1 이름은 이전 이름(`screenproof-…`)을 그대로 씁니다. 이미 배포된 뷰어 주소를 바꾸지 않기 위해서입니다.

## 준비물

- Cloudflare 계정 (무료 플랜으로 시작할 수 있습니다. 한도와 요금은 Cloudflare 요금 페이지에서 확인하세요)
  - R2를 처음 켤 때 결제 수단 등록을 요구할 수 있습니다
- Node.js 20 이상이 설치된 컴퓨터 (레포를 받아 둔 Mac이면 됩니다)
- 최신 코드: `git checkout main && git pull && pnpm install`

## 1. Cloudflare 로그인

```bash
cd screenpin/apps/viewer
npx wrangler login
```

`Need to install wrangler?`라고 물으면 `y`. 브라우저가 열리면 Cloudflare 계정으로 허용을 누릅니다.

## 2. 저장소와 데이터베이스 만들기

```bash
npx wrangler r2 bucket create screenproof-artifacts
npx wrangler d1 create screenproof
```

두 번째 명령이 출력하는 `database_id` 값을 복사해서 `wrangler.toml`의 `REPLACE_WITH_D1_DATABASE_ID` 자리에 붙여 넣습니다.
(이 값은 비밀이 아니라 커밋해도 됩니다. 커밋하지 않으면 나중에 `git pull` 때 충돌이 날 수 있어요.)

그다음 테이블을 만듭니다. `migrations/` 안의 파일이 순서대로 모두 적용됩니다. 이미 배포한 뷰어를 업데이트할 때도 새 마이그레이션이 있으면 `wrangler deploy`보다 먼저 이 명령을 다시 실행하세요.

```bash
npx wrangler d1 migrations apply screenproof --remote
```

## 3. 배포

```bash
npx wrangler deploy
```

마지막에 나오는 주소(예: `https://screenproof-viewer.<계정>.workers.dev`)를 복사합니다. 주소 끝에 `/healthz`를 붙여 열었을 때 `ok`가 나오면 성공입니다.
출력에 `schedule: 17 18 * * *`가 보이면 매일 새벽 정리 작업(아래 "운영")도 등록된 것입니다.

비밀 값은 다음 단계에서 넣습니다. 아직 없는 Worker에 비밀 값을 먼저 넣으면 "새로 만들까요?"라는 질문이 끼어들어 값이 꼬일 수 있어서, 배포를 먼저 합니다.

## 4. 비밀 값 넣기

```bash
openssl rand -hex 32 | npx wrangler secret put SIGNING_KEY
openssl rand -hex 32 > upload-token.txt
npx wrangler secret put UPLOAD_TOKEN < upload-token.txt
```

`upload-token.txt`의 값은 5단계에서 GitHub에도 넣어야 합니다. 넣은 뒤에는 파일을 지우세요.

업로드를 허용할 레포를 정합니다. 쉼표로 여러 개를 적을 수 있습니다. 비공개 레포 이름이 코드에 남지 않도록 파일이 아니라 비밀 값으로 넣습니다.

```bash
printf '내계정/내레포,내계정/screenpin' | npx wrangler secret put ALLOWED_REPOS
```

`ALLOWED_REPOS`는 **필수**입니다. 비워 두면 공용 `UPLOAD_TOKEN`으로는 업로드가 거부됩니다.
레포가 여럿이면 레포마다 토큰을 따로 주는 쪽이 안전합니다. 한 레포의 CI에서 토큰이 새도 다른 레포 이름으로는 올릴 수 없습니다. `UPLOAD_TOKENS`에 적힌 레포는 공용 `UPLOAD_TOKEN`으로는 올릴 수 없습니다.

```bash
npx wrangler secret put UPLOAD_TOKENS
# 입력 예: 내계정/내레포=<토큰1>,내계정/다른레포=<토큰2>
```

워크플로는 `render`(PR 코드 실행, 비밀값 없음)와 `publish`(비밀값, PR 코드 실행 안 함) 두 job으로 나뉩니다. `screenpin init`이 만든 파일이나 `docs/workflows/screenpin.yml`을 그대로 쓰고, 비밀값을 `render` job에 넣지 마세요.

핀 코멘트·승인 의사를 PR 댓글로도 남기려면 (선택) 아래 "PR 댓글 연동" 중 하나를 설정합니다.

다 넣은 뒤 `npx wrangler secret list`로 확인하고, `/healthz`가 여전히 `ok`인지 봅니다. 비밀 값은 넣는 즉시 반영돼서 다시 배포할 필요가 없습니다.

## 5. GitHub 레포에 연결

### 5-1. 비밀 값과 변수

레포의 **Settings → Secrets and variables → Actions**에서:

| 종류 | 이름 | 값 |
|---|---|---|
| Secret | `SCREENPIN_UPLOAD_TOKEN` | `upload-token.txt`의 값 |
| Variable (Variables 탭) | `SCREENPIN_VIEWER_URL` | 3단계의 주소 (끝 `/` 없이) |

### 5-2. 워크플로와 설정 초안: `screenpin init`

대상 레포 폴더에서 실행하면 그 레포에 맞춘 파일 두 개를 만들어 줍니다 (패키지 매니저, Node 버전, 화면 폴더, 모노레포 앱 폴더를 자동으로 맞춥니다).

```bash
npx screenpin init                 # 레포 루트가 앱이면
npx screenpin init --root apps/web # 모노레포면 앱 폴더
npx screenpin init --dry-run       # 쓰지 않고 내용만 보기
```

- `.github/workflows/screenpin.yml`: PR마다 Screenpin Action(`paul9172-star/screenpin@v1`)을 돌립니다
- `screenpin.config.ts`: 자동 감지 결과를 주석으로 적은 설정 초안 (모두 선택 항목, 필요 없으면 지워도 됨)

npm 패키지를 아직 올리지 않았다면 [`docs/workflows/screenpin.yml`](workflows/screenpin.yml)을 복사해도 같습니다 (npm, Node 22, `app/`·`src/`·`design-system/` 기준).
두 파일은 **기본 브랜치(main)에 먼저** 올리세요. PR 브랜치는 그 뒤에 main에서 딴 것부터 워크플로가 들어 있습니다.

### 5-3. screenpin 레포가 비공개인 동안 (한 번만)

다른 레포의 워크플로가 비공개 레포의 Action을 쓰려면 허락이 필요합니다.
**screenpin 레포 → Settings → Actions → General → Access**에서
**"Accessible from repositories owned by the user 'paul9172-star'"**를 고르고 Save.
이렇게 하면 예전 방식의 `SCREENPIN_REPO_TOKEN`은 필요 없습니다 (이미 넣었다면 지워도 됩니다).

## 6. 확인

**Draft가 아닌 일반 PR**로 화면 파일을 하나 고쳐 올립니다 (Draft는 건너뜁니다. Draft로 열었다면 "Ready for review"를 누르세요).
Screenpin 코멘트에 **"🔗 뷰어에서 검수하기"**가 나타나면 성공입니다. 링크를 열어 상태를 바꿔 보고, 📍 코멘트로 핀을 하나 찍어 보세요.
"PR 댓글 연동"을 설정했다면 PR에 댓글이 달립니다.

안 될 때:
- 링크 대신 "아티팩트 다운로드"만 보이면: `SCREENPIN_VIEWER_URL`(Variable)과 `SCREENPIN_UPLOAD_TOKEN`(Secret)이 둘 다 있는지, 종류가 바뀌지 않았는지 확인하세요.
- Actions 로그에 `허용되지 않은 레포입니다`: `npx wrangler secret put ALLOWED_REPOS`로 그 레포를 목록에 넣으세요 (다시 배포할 필요 없음).
- `Unable to resolve action paul9172-star/screenpin` 오류: 5-3의 Access 설정을 확인하세요.

## PR 댓글 연동 (선택)

뷰어에서 찍은 핀과 승인 의사를 PR 댓글로도 남깁니다. 둘 중 하나만 하면 됩니다. 둘 다 있으면 GitHub App을 씁니다.

### A. GitHub App (권장: 댓글이 `앱이름[bot]`으로 달림)

1. GitHub → Settings → Developer settings → **GitHub Apps → New GitHub App**
   - GitHub App name: 겹치지 않는 이름 (예: `screenpin-내계정`)
   - Homepage URL: 뷰어 주소
   - Webhook: **Active 체크 해제**
   - Repository permissions → **Pull requests: Read and write** (나머지는 No access)
   - Where can this GitHub App be installed: **Only on this account**
2. 만든 뒤 **App ID**를 확인하고, 아래 **Generate a private key**로 `.pem` 파일을 받습니다.
3. 왼쪽 **Install App** → 댓글을 달 레포만 골라 설치합니다.
4. 뷰어에 넣습니다 (`apps/viewer`에서):
   ```bash
   printf '<App ID>' | npx wrangler secret put GITHUB_APP_ID
   npx wrangler secret put GITHUB_APP_PRIVATE_KEY < ~/Downloads/<앱이름>.<날짜>.private-key.pem
   ```
   넣은 뒤 `.pem` 파일은 지우세요.

### B. 개인 토큰 (간단: 댓글이 토큰 주인 이름으로 달림)

fine-grained 토큰을 만들고 **Repository access는 댓글을 달 레포만**, 권한은 **Pull requests: Read and write** 하나만 줍니다.

```bash
npx wrangler secret put GITHUB_TOKEN
```

## 운영

- **게스트 링크 취소**: 뷰어의 "게스트 초대" 창에서 만든 링크 목록을 보고 바로 취소할 수 있습니다. PR 댓글에 달린 링크도 `(PR 댓글)`로 목록에 있어 같이 끌 수 있습니다.
- **실행 지우기**: 잘못 올라간 화면이 있으면 뷰어의 "정보" 탭에서 "이 실행 지금 지우기"를 누르면 파일까지 즉시 지워집니다 (PR 코멘트 링크로 연 멤버만 보입니다).
- **자동 정리**: 매일 03:17(KST)에 만료된 실행(기본 30일, `LINK_TTL_DAYS`)과 24시간 넘게 업로드가 끝나지 않은 실행을 파일까지 지웁니다. 로컬에서 시험: `npx wrangler dev --test-scheduled` 후 `curl "http://localhost:8787/__scheduled"`.
- **요청 수 제한** (`src/limits.ts`): 핀은 사람당 분당 20개·실행당 하루 300개, 승인 의사는 실행당 시간당 10번, 게스트 초대는 시간당 20개, 새 실행은 레포당 시간당 60번, 파일은 실행당 1500개. 넘으면 429와 `Retry-After`로 답합니다.

## 보안 메모

- 링크는 서명돼 있고 만료됩니다: PR 코멘트 링크 30일(`LINK_TTL_DAYS`, 업로드 때 `--link-days`·`--link-hours`로 단축 가능), 게스트 링크 1시간~30일, 미리보기 iframe은 15분. 게스트 링크는 실행 만료를 넘기지 않습니다.
- `SCREENPIN_LINK_PASSWORD`를 주면 그 실행의 멤버·게스트 링크 모두 비밀번호를 한 번 입력해야 열립니다. 비밀번호는 솔트 붙인 PBKDF2 해시로만 저장되고, 시도 횟수는 분당 10회로 제한됩니다. 마이그레이션 `0003_link_password.sql` 적용이 필요합니다.
- 게스트 링크는 서명에 더해 D1의 링크 기록을 확인하므로, 취소하면 즉시 막힙니다. 멤버 링크(PR 코멘트)는 실행을 지우거나 만료될 때까지 유효합니다.
- 미리보기는 별도 출처(opaque origin)에서 돌고 네트워크를 쓸 수 없습니다 (CSP `sandbox`, `connect-src 'none'`).
- 비공개 레포의 화면도 뷰어 링크를 가진 사람은 볼 수 있습니다. 링크를 외부에 붙여 넣지 마세요.

## 로컬에서 먼저 보기

배포 전에 화면만 보고 싶다면:

```bash
pnpm --filter @screenpin/viewer dev -- --from <프로젝트>/.pr-artifact
```

출력되는 `VIEWER` 링크를 브라우저로 엽니다 (메모리 저장소라 서버를 끄면 사라집니다).
