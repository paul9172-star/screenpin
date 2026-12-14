# 호스팅 뷰어 배포 가이드 (Cloudflare)

PR 코멘트에 "뷰어에서 검수하기" 링크가 달리게 하는 설정입니다. 한 번만 하면 되고, 10~15분 걸립니다.
코드는 `apps/viewer`에 모두 준비돼 있어서, 여기서는 **계정을 만들고 키를 넣는 일**만 합니다.

> 배포하지 않아도 Screenproof는 지금처럼 동작합니다. 그 경우 코멘트에는 아티팩트 zip 링크가 달립니다.

## 준비물

- Cloudflare 계정 (무료 플랜으로 시작할 수 있습니다. 한도와 요금은 Cloudflare 요금 페이지에서 확인하세요)
  - R2를 처음 켤 때 결제 수단 등록을 요구할 수 있습니다
- Node.js 20 이상이 설치된 컴퓨터 (레포를 받아 둔 Mac이면 됩니다)
- 최신 코드: `git checkout main && git pull && pnpm install`

## 1. Cloudflare 로그인

```bash
cd screenproof/apps/viewer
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

그다음 테이블을 만듭니다. `migrations/` 안의 파일(0001, 0002)이 순서대로 모두 적용됩니다.

```bash
npx wrangler d1 migrations apply screenproof --remote
```

## 3. 비밀 값 넣기

```bash
openssl rand -hex 32 | npx wrangler secret put SIGNING_KEY
openssl rand -hex 32 > upload-token.txt
npx wrangler secret put UPLOAD_TOKEN < upload-token.txt
```

`upload-token.txt`의 값은 5단계에서 GitHub에도 넣어야 합니다. 넣은 뒤에는 파일을 지우세요.

업로드를 허용할 레포를 정합니다. 쉼표로 여러 개를 적을 수 있습니다. 비공개 레포 이름이 코드에 남지 않도록 파일이 아니라 비밀 값으로 넣습니다.

```bash
npx wrangler secret put ALLOWED_REPOS
# 입력 예: 내계정/내레포,내계정/screenproof
```

핀 코멘트·승인 의사를 PR 댓글로도 남기려면 (선택) 댓글을 쓸 GitHub 토큰을 넣습니다.
fine-grained 토큰을 만들고 **Repository access는 댓글을 달 레포만**, 권한은 **Pull requests: Read and write** 하나만 줍니다.
본인 계정으로 만든 토큰이면 댓글이 본인 이름으로 달립니다 (봇 이름으로 달리게 하려면 봇 계정에서 만드세요).

```bash
npx wrangler secret put GITHUB_TOKEN
```

## 4. 배포

```bash
npx wrangler deploy
```

마지막에 나오는 주소(예: `https://screenproof-viewer.<계정>.workers.dev`)를 복사합니다. 주소 끝에 `/healthz`를 붙여 열었을 때 `ok`가 나오면 성공입니다.
출력에 `schedule: 17 18 * * *`가 보이면 매일 새벽 정리 작업(아래 "운영")도 등록된 것입니다.

## 5. GitHub 레포에 연결

### 5-1. 비밀 값과 변수

레포의 **Settings → Secrets and variables → Actions**에서:

| 종류 | 이름 | 값 |
|---|---|---|
| Secret | `SCREENPROOF_UPLOAD_TOKEN` | `upload-token.txt`의 값 |
| Variable (Variables 탭) | `SCREENPROOF_VIEWER_URL` | 4단계의 주소 (끝 `/` 없이) |
| Secret | `SCREENPROOF_REPO_TOKEN` | screenproof 레포가 **비공개인 동안만**. fine-grained 토큰, Repository access는 `screenproof` 하나, 권한은 **Contents: Read-only** |

### 5-2. 워크플로

[`docs/workflows/screenproof.yml`](workflows/screenproof.yml)을 대상 레포의 `.github/workflows/screenproof.yml`로 복사해 **기본 브랜치(main)에 먼저** 올립니다.
PR 브랜치는 main에서 새로 따야 워크플로가 들어 있습니다. ✏️ 표시가 있는 세 곳(화면 폴더, Node 버전, 설치 명령)은 레포에 맞게 고칩니다.
기본값은 npm, Node 22, `app/`·`src/`·`design-system/` 폴더 기준입니다.

`screenproof.config.ts`는 선택입니다. 앱 전용 Provider(로그인 세션, 데이터 클라이언트 등)가 없으면 화면을 못 그리는 컴포넌트가 있을 때만 추가하세요.

## 6. 확인

**Draft가 아닌 일반 PR**로 화면 파일을 하나 고쳐 올립니다 (Draft는 건너뜁니다. Draft로 열었다면 "Ready for review"를 누르세요).
Screenproof 코멘트에 **"🔗 뷰어에서 검수하기"**가 나타나면 성공입니다. 링크를 열어 상태를 바꿔 보고, 📍 코멘트로 핀을 하나 찍어 보세요.
3단계에서 `GITHUB_TOKEN`을 넣었다면 PR에 댓글이 달립니다.

안 될 때:
- 링크 대신 "아티팩트 다운로드"만 보이면: `SCREENPROOF_VIEWER_URL`(Variable)과 `SCREENPROOF_UPLOAD_TOKEN`(Secret)이 둘 다 있는지, 종류가 바뀌지 않았는지 확인하세요.
- Actions 로그에 `허용되지 않은 레포입니다`: `npx wrangler secret put ALLOWED_REPOS`로 그 레포를 목록에 넣으세요 (다시 배포할 필요 없음).
- `Checkout Screenproof` 단계 실패: `SCREENPROOF_REPO_TOKEN`의 레포 범위와 Contents 읽기 권한을 확인하세요.

## 운영

- **게스트 링크 취소**: 뷰어의 "게스트 초대" 창에서 만든 링크 목록을 보고 바로 취소할 수 있습니다. PR 댓글에 달린 링크도 `(PR 댓글)`로 목록에 있어 같이 끌 수 있습니다.
- **실행 지우기**: 잘못 올라간 화면이 있으면 뷰어의 "정보" 탭에서 "이 실행 지금 지우기"를 누르면 파일까지 즉시 지워집니다 (PR 코멘트 링크로 연 멤버만 보입니다).
- **자동 정리**: 매일 03:17(KST)에 만료된 실행(기본 30일, `LINK_TTL_DAYS`)과 24시간 넘게 업로드가 끝나지 않은 실행을 파일까지 지웁니다. 로컬에서 시험: `npx wrangler dev --test-scheduled` 후 `curl "http://localhost:8787/__scheduled"`.
- **요청 수 제한** (`src/limits.ts`): 핀은 사람당 분당 20개·실행당 하루 300개, 승인 의사는 실행당 시간당 10번, 게스트 초대는 시간당 20개, 새 실행은 레포당 시간당 60번, 파일은 실행당 1500개. 넘으면 429와 `Retry-After`로 답합니다.

## 보안 메모

- 링크는 서명돼 있고 만료됩니다: PR 코멘트 링크 30일(`LINK_TTL_DAYS`, 업로드 때 `--link-days`·`--link-hours`로 단축 가능), 게스트 링크 1시간~30일, 미리보기 iframe은 15분. 게스트 링크는 실행 만료를 넘기지 않습니다.
- `SCREENPROOF_LINK_PASSWORD`를 주면 그 실행의 멤버·게스트 링크 모두 비밀번호를 한 번 입력해야 열립니다. 비밀번호는 솔트 붙인 PBKDF2 해시로만 저장되고, 시도 횟수는 분당 10회로 제한됩니다. 마이그레이션 `0003_link_password.sql` 적용이 필요합니다.
- 게스트 링크는 서명에 더해 D1의 링크 기록을 확인하므로, 취소하면 즉시 막힙니다. 멤버 링크(PR 코멘트)는 실행을 지우거나 만료될 때까지 유효합니다.
- 미리보기는 별도 출처(opaque origin)에서 돌고 네트워크를 쓸 수 없습니다 (CSP `sandbox`, `connect-src 'none'`).
- 비공개 레포의 화면도 뷰어 링크를 가진 사람은 볼 수 있습니다. 링크를 외부에 붙여 넣지 마세요.

## 로컬에서 먼저 보기

배포 전에 화면만 보고 싶다면:

```bash
pnpm --filter @screenproof/viewer dev -- --from <프로젝트>/.pr-artifact
```

출력되는 `VIEWER` 링크를 브라우저로 엽니다 (메모리 저장소라 서버를 끄면 사라집니다).
