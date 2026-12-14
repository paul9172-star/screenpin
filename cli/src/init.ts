import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { layoutProviders, loadProject } from '@screenpin/bundler';

/**
 * `screenpin init`: the two files a new repository needs, tailored to it.
 *   .github/workflows/screenpin.yml  package manager, Node version, screen folders, monorepo root
 *   screenpin.config.ts              a commented draft showing what auto-detection found
 * Existing files are left alone unless --force.
 */

export const ACTION_REF = 'paul9172-star/screenpin@main';
const UI_DIRS = ['app', 'src', 'pages', 'components', 'ui', 'design-system', 'features', 'views', 'screens', 'lib'];

export type WorkflowInput = {
  /** app folder relative to the git root, '.' when they are the same */
  root: string;
  /** folders (relative to the git root) whose changes should run the job */
  paths: string[];
  node: string;
  pm: 'npm' | 'pnpm' | 'yarn' | 'bun';
};

const INSTALL: Record<WorkflowInput['pm'], string> = {
  npm: 'npm ci --ignore-scripts',
  pnpm: 'pnpm install --frozen-lockfile --ignore-scripts',
  yarn: 'yarn install --immutable --mode=skip-build',
  bun: 'bun install --frozen-lockfile --ignore-scripts',
};

export function workflowYaml(w: WorkflowInput): string {
  const setup =
    w.pm === 'pnpm'
      ? `      - uses: pnpm/action-setup@v4
      - uses: actions/setup-node@v4
        with:
          node-version: ${w.node}
          cache: pnpm
`
      : w.pm === 'bun'
        ? `      - uses: oven-sh/setup-bun@v2
      - uses: actions/setup-node@v4
        with:
          node-version: ${w.node}
`
        : `${w.pm === 'yarn' ? '      - run: corepack enable\n' : ''}      - uses: actions/setup-node@v4
        with:
          node-version: ${w.node}
          cache: ${w.pm}
`;
  return `# Screenpin: 화면 파일을 바꾼 PR마다 바뀐 컴포넌트를 상태 5가지로 그려 PR에 코멘트와 뷰어 링크를 남깁니다.
# 필요한 값 (Settings → Secrets and variables → Actions):
#   Secret   SCREENPIN_UPLOAD_TOKEN   호스팅 뷰어 업로드 토큰
#   Variable SCREENPIN_VIEWER_URL     호스팅 뷰어 주소 (끝 / 없이)
# 둘 다 없으면 뷰어 링크 대신 아티팩트 zip 링크를 답니다.
name: Screenpin

on:
  pull_request:
    types: [opened, synchronize, reopened, ready_for_review]
    # 이 폴더를 건드리지 않은 PR은 건너뜁니다 (Actions 시간 절약)
    paths:
${[...w.paths.map((p) => `${p}/**`), `${w.root === '.' ? '' : `${w.root}/`}screenpin.config.*`].map((p) => `      - "${p}"`).join('\n')}

concurrency:
  group: screenpin-\${{ github.event.pull_request.number }}
  cancel-in-progress: true

permissions:
  contents: read

jobs:
  # PR 코드를 실행하는 job: 비밀값을 넣지 않습니다
  render:
    # Draft PR은 건너뜁니다. "Ready for review"를 누르면 돌아요
    if: github.event.pull_request.draft == false
    runs-on: ubuntu-latest
    timeout-minutes: 15
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0 # base…head 비교
${setup}      - name: Install dependencies (no lifecycle scripts)
        run: ${INSTALL[w.pm]}
      - uses: ${ACTION_REF}
        with:
          mode: render
${w.root === '.' ? '' : `          root: ${w.root}\n`}
  # 비밀값을 쓰는 job: PR 코드를 받지도 실행하지도 않고, render 결과만 올리고 코멘트합니다
  publish:
    needs: render
    runs-on: ubuntu-latest
    timeout-minutes: 10
    permissions:
      contents: read
      pull-requests: write # PR 코멘트
    steps:
      - uses: ${ACTION_REF}
        with:
          mode: publish
          viewer-url: \${{ vars.SCREENPIN_VIEWER_URL }}
          upload-token: \${{ secrets.SCREENPIN_UPLOAD_TOKEN }}
`;
}

function gitRoot(dir: string): string {
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: dir, encoding: 'utf8' }).trim();
  } catch {
    return dir;
  }
}

/** Lockfile nearest to the app, up to the git root. */
export function detectPm(appRoot: string, top: string): WorkflowInput['pm'] {
  for (let d = appRoot; ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, 'pnpm-lock.yaml'))) return 'pnpm';
    if (fs.existsSync(path.join(d, 'yarn.lock'))) return 'yarn';
    if (fs.existsSync(path.join(d, 'bun.lockb')) || fs.existsSync(path.join(d, 'bun.lock'))) return 'bun';
    if (fs.existsSync(path.join(d, 'package-lock.json'))) return 'npm';
    if (d === top || path.dirname(d) === d) return 'npm';
  }
}

/** .nvmrc / .node-version, then engines.node; 22 when nothing says. */
export function detectNode(appRoot: string, top: string): string {
  for (const d of [...new Set([appRoot, top])])
    for (const f of ['.nvmrc', '.node-version']) {
      const p = path.join(d, f);
      if (fs.existsSync(p)) {
        const m = /(\d{2})/.exec(fs.readFileSync(p, 'utf8'));
        if (m) return m[1]!;
      }
    }
  try {
    const engines = JSON.parse(fs.readFileSync(path.join(appRoot, 'package.json'), 'utf8')).engines?.node ?? '';
    const m = /(\d{2})/.exec(String(engines));
    if (m && Number(m[1]) >= 20) return m[1]!;
  } catch {}
  return '22';
}

const posix = (p: string) => p.split(path.sep).join('/');

export function configDraft(found: { css: string | null; providers: string[]; framework: string }): string {
  const lines = [
    '// Screenpin 설정 초안 (screenpin init이 만들었어요).',
    '// 모든 항목은 선택이에요. 자동 감지로 잘 그려지면 이 파일은 비워 두거나 지워도 됩니다.',
    `// 감지한 프레임워크: ${found.framework}`,
    'export default {',
    `  // 전역 스타일. 자동 감지: ${found.css ?? '찾지 못함 (화면이 스타일 없이 나오면 여기에 적어 주세요)'}`,
    `  // css: '${found.css ?? 'src/index.css'}',`,
    '',
    '  // 모든 컴포넌트를 감싸는 컴포넌트. 로그인 세션·데이터 클라이언트처럼 props가 필요한 앱 Provider가 있을 때 씁니다.',
    found.providers.length
      ? `  // 레이아웃에서 찾은 Provider (props 없이 쓰이는 것은 자동으로 감쌉니다): ${found.providers.join(', ')}`
      : '  // 레이아웃에서 찾은 Provider: 없음',
    '  // 예: export default ({ children, state }) => <SessionProvider session={null}>{children}</SessionProvider>',
    "  // decorator: './screenpin/decorator.tsx',",
    '',
    '  // 환경 변수. 기본은 안전한 가짜 값이 들어갑니다',
    "  // env: { NEXT_PUBLIC_API_URL: 'https://example.com' },",
    '',
    '  // 모듈 바꿔치기: 데이터를 불러오는 모듈을 가짜로 (import 경로 그대로)',
    "  // mocks: { '@/lib/api': './screenpin/mocks/api.ts' },",
    '',
    '  // 검사하지 않을 파일',
    "  // exclude: ['src/legacy/**'],",
    '};',
    '',
  ];
  return lines.join('\n');
}

export async function init(opts: { root?: string; force?: boolean; dryRun?: boolean; workflow?: boolean }) {
  const appRoot = path.resolve(opts.root ?? '.');
  if (!fs.existsSync(path.join(appRoot, 'package.json'))) {
    console.error(`✖ ${appRoot}에 package.json이 없습니다. --root로 앱 폴더를 지정하세요`);
    return 1;
  }
  const top = gitRoot(appRoot);
  const relRoot = posix(path.relative(top, appRoot)) || '.';
  const ctx = await loadProject(appRoot);
  const framework = ctx.has('next') ? 'Next.js' : ctx.has('vite') ? 'Vite' : ctx.has('react-scripts') ? 'CRA' : 'React';
  const providers = [
    ...new Set(
      layoutProviders(ctx).map((p) =>
        p.exportName === 'default' ? path.basename(p.from).replace(/\.\w+$/, '') : p.exportName,
      ),
    ),
  ];
  const dirs = UI_DIRS.filter(
    (d) => fs.existsSync(path.join(appRoot, d)) && fs.statSync(path.join(appRoot, d)).isDirectory(),
  );
  const paths = (dirs.length ? dirs : ['src']).map((d) => (relRoot === '.' ? d : `${relRoot}/${d}`));
  // monorepo: a shared UI package changes the app's screens too
  if (relRoot !== '.')
    for (const shared of ['packages', 'libs']) if (fs.existsSync(path.join(top, shared))) paths.push(shared);
  const files: { file: string; body: string; label: string }[] = [];
  if (opts.workflow !== false)
    files.push({
      file: path.join(top, '.github/workflows/screenpin.yml'),
      label: 'GitHub Actions 워크플로',
      body: workflowYaml({ root: relRoot, paths, node: detectNode(appRoot, top), pm: detectPm(appRoot, top) }),
    });
  files.push({
    file: path.join(appRoot, 'screenpin.config.ts'),
    label: '설정 초안',
    body: configDraft({
      css: ctx.globalCss ? posix(path.relative(appRoot, ctx.globalCss)) : null,
      providers,
      framework,
    }),
  });

  console.log(`▸ ${framework} · ${relRoot === '.' ? '레포 루트' : relRoot} · 화면 폴더: ${paths.join(', ')}`);
  for (const f of files) {
    const rel = posix(path.relative(process.cwd(), f.file));
    if (opts.dryRun) {
      console.log(`\n── ${rel} (${f.label}) ──\n${f.body}`);
      continue;
    }
    // an existing config may be named .js/.json; any of them counts
    const existing = /screenpin\.config\.ts$/.test(f.file)
      ? ['screenpin', 'screenproof']
          .flatMap((n) =>
            ['ts', 'mts', 'js', 'mjs', 'json'].map((e) => path.join(path.dirname(f.file), `${n}.config.${e}`)),
          )
          .find((x) => fs.existsSync(x))
      : fs.existsSync(f.file)
        ? f.file
        : undefined;
    if (existing && !opts.force) {
      console.log(`  · ${posix(path.relative(process.cwd(), existing))}: 이미 있어서 건너뜀 (--force로 덮어쓰기)`);
      continue;
    }
    fs.mkdirSync(path.dirname(f.file), { recursive: true });
    fs.writeFileSync(f.file, f.body);
    console.log(`  ✔ ${rel} (${f.label})`);
  }
  console.log(`
다음 단계
  1. 저장소 Settings → Secrets and variables → Actions에 뷰어 값을 넣으세요 (gh CLI 예시):
       gh secret set SCREENPIN_UPLOAD_TOKEN
       gh variable set SCREENPIN_VIEWER_URL --body "https://<뷰어 주소>"
  2. 두 파일을 기본 브랜치(main)에 커밋하세요. PR 브랜치는 그 뒤에 만든 것부터 워크플로가 돌아요.
  3. 화면 파일을 바꾼 PR(Draft 아님)을 열면 코멘트가 달립니다. 먼저 로컬에서 보려면:
       npx screenpin doctor${relRoot === '.' ? '' : ` --root ${relRoot}`}`);
  return 0;
}
