# 기여 안내

## 개발 환경

```bash
corepack enable          # pnpm 9를 package.json의 packageManager 버전으로 맞춥니다
pnpm install
pnpm check               # lint + typecheck + test
```

## 커밋 서명 (DCO)

CLA 대신 [DCO](https://developercertificate.org/)를 씁니다. 커밋할 때 `-s`를 붙여 주세요.

```bash
git commit -s -m "fix(core): 삭제만 있는 hunk의 앵커 라인 처리"
```

커밋 메시지 끝에 `Signed-off-by: 이름 <이메일>`이 붙으면 됩니다.

## 렌더 실패 제보

격리 렌더가 실패했다면 이슈의 `render-failure` 템플릿을 써 주세요. 레포 URL(또는 최소 재현), 컴포넌트 경로, `.pr-artifact/manifest.json`의 해당 항목이 있으면 가장 빨리 고칠 수 있습니다.
