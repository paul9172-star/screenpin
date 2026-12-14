import { parseArgs } from 'node:util';
import { envValue } from '@screenpin/core';
import { doctor } from './doctor';
import { init } from './init';
import { publish } from './publish';
import { VERSION, run } from './run';

const HELP = `screenpin ${VERSION}

사용법:
  screenpin run [옵션]      바뀐 컴포넌트를 찾아 단일 HTML로 렌더하고 PR 코멘트를 남깁니다
  screenpin doctor [--root] 실행 환경을 점검합니다
  screenpin init [옵션]     이 레포에 맞는 워크플로와 설정 초안을 만듭니다

init 옵션:
  --root <dir>        앱 폴더 (모노레포면 apps/web 처럼, 기본: 현재 폴더)
  --dry-run           파일을 쓰지 않고 내용만 출력
  --force             이미 있는 파일도 덮어쓰기
  --no-workflow       설정 초안만 만들기

  screenpin publish [옵션]  run --dry-run 결과(--out 폴더)를 뷰어에 올리고 PR 코멘트를 답니다.
                            프로젝트 코드를 실행하지 않으므로 비밀값이 있는 job에서 이것만 실행하세요

publish 옵션:
  --out <dir>         run이 만든 출력 폴더 (publish.json, manifest.json, components/)
  --repo <owner/name> 저장소 (기본: GITHUB_REPOSITORY) — 파일 내용이 아니라 이 값을 믿습니다
  --pr <number>       PR 번호
  --sha <commit>      head 커밋
  --comment           PR 코멘트 작성/갱신 (GITHUB_TOKEN 필요)
  --upload <url>      호스팅 뷰어 주소 (SCREENPIN_UPLOAD_TOKEN 필요, 기본: SCREENPIN_VIEWER_URL)
  --link-days / --link-hours / SCREENPIN_LINK_PASSWORD   run과 같음

run 옵션:
  --root <dir>        앱 폴더 (package.json 위치, 기본: 현재 폴더)
  --base <ref>        기준 커밋/브랜치 (기본: origin/main 등 자동)
  --head <ref>        대상 커밋 (기본: HEAD)
  --pr <number>       PR 번호 (코멘트용)
  --repo <owner/name> 저장소 (기본: GITHUB_REPOSITORY)
  --comment           PR 코멘트 작성/갱신 (GITHUB_TOKEN 필요)
  --dry-run           코멘트를 게시하지 않고 .pr-artifact/comment.md로 저장
  --out <dir>         출력 폴더 (기본: <root>/.pr-artifact)
  --max <n>           최대 컴포넌트 수 (기본 12)
  --timeout <sec>     컴포넌트당 빌드 제한 (기본 240)
  --concurrency <n>   동시에 번들·렌더할 개수 (기본 4, 2코어면 2)
  --preview-url <url> 격리 실패 시 안내할 Preview 주소
  --json              매니페스트를 stdout으로 출력 (로그는 stderr)
  --no-render         헤드리스 Chrome 렌더 확인을 건너뜀
  --keep              하네스 작업 폴더를 남김 (디버깅)
  --cache-dir <dir>   바뀌지 않은 컴포넌트의 번들·렌더 결과를 재사용 (같은 PR의 재실행)
  --upload <url>      호스팅 뷰어에 올리고 코멘트에 뷰어 링크를 답니다 (SCREENPIN_UPLOAD_TOKEN 필요)
  --link-days <n>     뷰어 링크 만료 일수 (기본: 뷰어 설정, 최대 90)
  --link-hours <n>    뷰어 링크 만료 시간 (시간 단위, --link-days보다 우선)
                      링크 비밀번호는 SCREENPIN_LINK_PASSWORD 환경변수로 설정
`;

async function main(): Promise<number> {
  const [cmd, ...rest] = process.argv.slice(2);
  if (!cmd || cmd === '-h' || cmd === '--help' || cmd === 'help') {
    console.log(HELP);
    return cmd ? 0 : 1;
  }
  if (cmd === '--version' || cmd === '-v') {
    console.log(VERSION);
    return 0;
  }
  if (cmd === 'doctor') {
    const { values } = parseArgs({ args: rest, options: { root: { type: 'string' } } });
    return doctor(values.root);
  }
  if (cmd === 'publish') {
    const { values } = parseArgs({
      args: rest,
      options: {
        out: { type: 'string' },
        repo: { type: 'string' },
        pr: { type: 'string' },
        sha: { type: 'string' },
        comment: { type: 'boolean', default: false },
        upload: { type: 'string' },
        'link-days': { type: 'string' },
        'link-hours': { type: 'string' },
      },
    });
    if (!values.out) throw new Error('publish에는 --out 폴더가 필요합니다');
    return publish({
      out: values.out,
      repo: values.repo ?? process.env.GITHUB_REPOSITORY ?? '',
      pr: Number(values.pr),
      sha: values.sha ?? '',
      comment: values.comment!,
      upload: values.upload ?? envValue('VIEWER_URL'),
      linkDays: values['link-days'] ? Number(values['link-days']) : undefined,
      linkHours: values['link-hours'] ? Number(values['link-hours']) : undefined,
    });
  }
  if (cmd === 'init') {
    const { values } = parseArgs({
      args: rest,
      options: {
        root: { type: 'string' },
        force: { type: 'boolean', default: false },
        'dry-run': { type: 'boolean', default: false },
        'no-workflow': { type: 'boolean', default: false },
      },
    });
    return init({
      root: values.root,
      force: values.force,
      dryRun: values['dry-run'],
      workflow: !values['no-workflow'],
    });
  }
  if (cmd === 'run') {
    const { values } = parseArgs({
      args: rest,
      options: {
        root: { type: 'string' },
        base: { type: 'string' },
        head: { type: 'string' },
        pr: { type: 'string' },
        repo: { type: 'string' },
        comment: { type: 'boolean', default: false },
        'dry-run': { type: 'boolean', default: false },
        out: { type: 'string' },
        max: { type: 'string', default: '12' },
        timeout: { type: 'string', default: '240' },
        concurrency: { type: 'string' },
        'preview-url': { type: 'string' },
        json: { type: 'boolean', default: false },
        keep: { type: 'boolean', default: false },
        'cache-dir': { type: 'string' },
        upload: { type: 'string' },
        'link-days': { type: 'string' },
        'link-hours': { type: 'string' },
        'no-render': { type: 'boolean', default: false },
      },
    });
    return run({
      root: values.root,
      base: values.base,
      head: values.head,
      pr: values.pr ? Number(values.pr) : undefined,
      repo: values.repo,
      comment: values.comment!,
      dryRun: values['dry-run']!,
      out: values.out,
      max: Number(values.max),
      timeoutSec: Number(values.timeout),
      concurrency: values.concurrency ? Number(values.concurrency) : undefined,
      previewUrl: values['preview-url'],
      json: values.json!,
      keep: values.keep!,
      cacheDir: values['cache-dir'] ?? envValue('CACHE_DIR'),
      upload: values.upload ?? envValue('VIEWER_URL'),
      linkDays: values['link-days'] ? Number(values['link-days']) : undefined,
      linkHours: values['link-hours'] ? Number(values['link-hours']) : undefined,
      render: !values['no-render'],
    });
  }
  console.error(`알 수 없는 명령: ${cmd}\n`);
  console.log(HELP);
  return 1;
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(`✖ ${e?.message ?? e}`);
    process.exit(1);
  },
);
