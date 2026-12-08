# 측정 코퍼스

공개 레포를 고정 커밋으로 받아, "모든 컴포넌트 파일을 바꾼 PR"을 흉내 내고 `screenproof run --dry-run`을 돌립니다. 레포마다 다음을 기록합니다.

- **렌더 정상률**: 기본 상태가 오류·빈 화면 없이, 스타일이 입혀진 채로 그려진 비율. 서버 전용으로 의도된 폴백은 분모에서 뺍니다.
- 단독 렌더 불가(부모·앱 Provider 필요), 스타일 미적용, 번들 실패, 크래시
- 소요 시간, 단계별 시간, 산출물 크기

`baseline.json`과 비교해서 렌더 정상 수가 줄었거나 새로 크래시가 난 레포를 **회귀**로 표시합니다.

## 실행

```bash
node tools/corpus/run.mjs                          # 전체 (약 25분, 2코어 기준)
node tools/corpus/run.mjs --only taxonomy,platforms
node tools/corpus/run.mjs --group validation       # 새 검증용 레포만
node tools/corpus/run.mjs --check                  # 회귀가 있으면 exit 1
node tools/corpus/run.mjs --only a,b --save-baseline   # 해당 레포만 기준선에 반영
```

작업 폴더는 `/tmp/sp-corpus`(`SP_CORPUS_DIR`로 변경)이며, 클론과 설치는 처음 한 번만 합니다. 결과는 `results/latest.md`와 시각별 JSON으로 남습니다.

## 레포 묶음 (`repos.json`)

- `regression`: 이미 이 레포를 보며 고친 적이 있는 레포. 회귀 검사용이며, "처음 보는 레포에서 몇 %"라는 숫자로는 쓰지 않습니다.
- `validation`: 처음 측정할 때 코드 수정 없이 잰 첫 접촉 성공률을 기록하는 레포. 측정 후 고치면 `regression`으로 옮깁니다.

아이콘·에셋 폴더(`exclude`)는 변경 대상에서 뺍니다. 그리기 쉬운 아이콘이 상위 30개를 채우면 숫자가 부풀려지기 때문입니다.
