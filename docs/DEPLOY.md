# 호스팅 뷰어 배포 가이드 (Cloudflare)

PR 코멘트에 "뷰어에서 검수하기" 링크가 달리게 하는 설정입니다. 한 번만 하면 되고, 10~15분 걸립니다.
코드는 `apps/viewer`에 모두 준비돼 있어서, 여기서는 **계정을 만들고 키를 넣는 일**만 합니다.

> 배포하지 않아도 Screenproof는 지금처럼 동작합니다. 그 경우 코멘트에는 아티팩트 zip 링크가 달립니다.

## 준비물

- Cloudflare 계정 (무료 플랜으로 시작할 수 있습니다. 한도와 요금은 Cloudflare 요금 페이지에서 확인하세요)
  - R2를 처음 켤 때 결제 수단 등록을 요구할 수 있습니다
- Node.js 20 이상이 설치된 컴퓨터 (레포를 받아 둔 Mac이면 됩니다)

## 1. Cloudflare 로그인

```bash
cd screenproof/apps/viewer
npx wrangler login
```

브라우저가 열리면 Cloudflare 계정으로 허용을 누릅니다.

## 2. 저장소와 데이터베이스 만들기

```bash
npx wrangler r2 bucket create screenproof-artifacts
npx wrangler d1 create screenproof
```

두 번째 명령이 출력하는 `database_id` 값을 복사해서 `wrangler.toml`의 `REPLACE_WITH_D1_DATABASE_ID` 자리에 붙여 넣습니다. 그다음 테이블을 만듭니다.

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

핀 코멘트를 PR 댓글로도 남기려면 (선택) 댓글을 쓸 GitHub 토큰을 넣습니다. 봇 계정의 fine-grained 토큰에 해당 레포의 Issues·Pull requests 쓰기 권한만 주는 것을 권합니다.

```bash
npx wrangler secret put GITHUB_TOKEN
```

## 4. 배포

```bash
npx wrangler deploy
```

마지막에 나오는 주소(예: `https://screenproof-viewer.<계정>.workers.dev`)를 복사합니다. 주소 끝에 `/healthz`를 붙여 열었을 때 `ok`가 나오면 성공입니다.

## 5. GitHub 레포에 연결

레포의 **Settings → Secrets and variables → Actions**에서:

| 종류 | 이름 | 값 |
|---|---|---|
| Secret | `SCREENPROOF_UPLOAD_TOKEN` | `upload-token.txt`의 값 |
| Variable | `SCREENPROOF_VIEWER_URL` | 4단계의 주소 |

## 6. 확인

화면 파일을 바꾼 PR을 하나 열면, Screenproof 코멘트에 **"🔗 뷰어에서 검수하기"**가 나타납니다. 링크를 열어 상태를 바꿔 보고, 📍 코멘트로 핀을 하나 찍어 보세요. 3단계에서 `GITHUB_TOKEN`을 넣었다면 PR에 댓글이 달립니다.

## 보안 메모

- 링크는 서명돼 있고 만료됩니다: PR 코멘트 링크 30일(`LINK_TTL_DAYS`), 게스트 링크 1~30일, 미리보기 iframe은 15분.
- 미리보기는 별도 출처(opaque origin)에서 돌고 네트워크를 쓸 수 없습니다 (CSP `sandbox`, `connect-src 'none'`).
- 특정 레포만 업로드하게 하려면 `wrangler.toml`의 `ALLOWED_REPOS`를 설정하세요.
- 아직 없는 것: 만료된 실행 자동 삭제, 게스트 링크 폐기, 요청 수 제한. 파일럿 전에 추가할 예정입니다.

## 로컬에서 먼저 보기

배포 전에 화면만 보고 싶다면:

```bash
pnpm --filter @screenproof/viewer dev -- --from <프로젝트>/.pr-artifact
```

출력되는 `VIEWER` 링크를 브라우저로 엽니다 (메모리 저장소라 서버를 끄면 사라집니다).
