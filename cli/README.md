# @screenproof/cli

PR에서 바뀐 화면 컴포넌트만 상태 5가지(기본·로딩·빈값·에러·긴 글)로 렌더하고, PR에 리뷰 코멘트와 뷰어 링크를 남기는 CLI입니다.

```bash
npx @screenproof/cli init      # 이 레포에 맞는 GitHub Actions 워크플로와 설정 초안 만들기
npx @screenproof/cli doctor    # 실행 환경 점검
npx @screenproof/cli run --base origin/main --dry-run
```

GitHub Actions에서는 `paul9172-star/screenproof@main` Action으로 씁니다. 자세한 내용은 [저장소 README](https://github.com/paul9172-star/screenproof#readme)를 보세요.

Node.js 20 이상, 렌더 확인에는 Chrome(또는 `SCREENPROOF_CHROME`에 지정한 Chromium)이 필요합니다.
