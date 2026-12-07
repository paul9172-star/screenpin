#!/usr/bin/env node
// Screenproof isolation spike
// Picks real components from a React/Next.js repo, bundles each one into a single
// self-contained HTML file with Vite, opens it headless with the network blocked,
// and reports how many actually render. Answers one question before W1:
// "Does isolated rendering reach the 70% line on our own code?"

import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import { viteSingleFile } from 'vite-plugin-singlefile';

// ---------------------------------------------------------------- args
const HELP = `
사용법: node spike.mjs <레포 경로> [옵션]

  --max <n>         검사할 컴포넌트 수 (기본 20)
  --pick <방식>     recent: 최근 git 커밋에서 바뀐 파일 우선 (기본)
                    spread: 전체 후보에서 고르게
  --include <dirs>  찾을 폴더, 쉼표 구분 (기본: src,app,components 중 있는 것)
  --only <text>     경로에 이 문자열이 들어간 파일만
  --out <dir>       리포트 폴더 (기본: ./spike-report-<시각>)
  --timeout <s>     컴포넌트 1개 빌드 제한 시간 (기본 120)
  --no-render       번들만 만들고 브라우저 렌더 확인은 건너뜀
  --keep            레포 안의 임시 폴더(.pr-artifact-spike)를 지우지 않음
`;
const argv = process.argv.slice(2);
if (!argv.length || argv.includes('-h') || argv.includes('--help')) { console.log(HELP); process.exit(argv.length ? 0 : 1); }
const opt = { max: 20, pick: 'recent', include: null, only: null, out: null, timeout: 120, render: true, keep: false };
let repoArg = null;
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--max') opt.max = Number(argv[++i]);
  else if (a === '--pick') opt.pick = argv[++i];
  else if (a === '--include') opt.include = argv[++i].split(',').map(s => s.trim()).filter(Boolean);
  else if (a === '--only') opt.only = argv[++i];
  else if (a === '--out') opt.out = argv[++i];
  else if (a === '--timeout') opt.timeout = Number(argv[++i]);
  else if (a === '--no-render') opt.render = false;
  else if (a === '--keep') opt.keep = true;
  else if (!a.startsWith('--')) repoArg = a;
  else { console.error(`알 수 없는 옵션: ${a}`); process.exit(1); }
}
// macOS can store Korean folder names in a different Unicode form (NFD) than the terminal passes (NFC).
// Vite then sees two spellings of the same folder and computes paths like "../..". Use the on-disk spelling.
const REPO = canonical(path.resolve(repoArg));
function canonical(p) { try { return fs.realpathSync.native(p); } catch { return p; } }
if (!fs.existsSync(path.join(REPO, 'package.json'))) { console.error(`package.json이 없습니다: ${REPO}`); process.exit(1); }
if (!fs.existsSync(path.join(REPO, 'node_modules'))) { console.error('레포에 node_modules가 없습니다. 먼저 레포에서 pnpm install(또는 npm install)을 실행해 주세요.'); process.exit(1); }
const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15);
const OUT = path.resolve(opt.out || `spike-report-${stamp}`);
const WORK = path.join(REPO, '.pr-artifact-spike');
const log = (...a) => console.log(...a);

// ---------------------------------------------------------------- repo facts
const pkg = JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8'));
const deps = { ...pkg.dependencies, ...pkg.devDependencies, ...pkg.peerDependencies };
const has = name => Object.prototype.hasOwnProperty.call(deps, name);
const repoRequire = createRequire(path.join(REPO, 'package.json'));
function installedVersion(name) {
  try { return JSON.parse(fs.readFileSync(repoRequire.resolve(`${name}/package.json`), 'utf8')).version; } catch { return null; }
}
const reactVersion = installedVersion('react');
if (!reactVersion) { console.error('레포에서 react를 찾을 수 없습니다.'); process.exit(1); }
const reactMajor = Number(reactVersion.split('.')[0]);

function readJsonLoose(file) {
  // tsconfig allows comments and trailing commas; strip them without touching strings
  const src = fs.readFileSync(file, 'utf8');
  let out = '', i = 0, inStr = false;
  while (i < src.length) {
    const c = src[i], n = src[i + 1];
    if (inStr) { out += c; if (c === '\\') { out += n; i += 2; continue; } if (c === '"') inStr = false; i++; continue; }
    if (c === '"') { inStr = true; out += c; i++; continue; }
    if (c === '/' && n === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (c === '/' && n === '*') { i += 2; while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++; i += 2; continue; }
    out += c; i++;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
}

function pathAliases() {
  const aliases = [];
  for (const name of ['tsconfig.json', 'jsconfig.json']) {
    const file = path.join(REPO, name);
    if (!fs.existsSync(file)) continue;
    try {
      const co = readJsonLoose(file).compilerOptions || {};
      const base = path.resolve(REPO, co.baseUrl || '.');
      for (const [key, targets] of Object.entries(co.paths || {})) {
        const target = path.resolve(base, targets[0]);
        if (key.endsWith('/*')) {
          const prefix = key.slice(0, -1).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          aliases.push({ find: new RegExp(`^${prefix}(.*)$`), replacement: target.replace(/\*$/, '') + '$1' });
        } else {
          aliases.push({ find: new RegExp(`^${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`), replacement: target });
        }
      }
    } catch (e) { log(`  ! ${name}을 읽지 못했습니다: ${e.message}`); }
    break;
  }
  return aliases;
}

function findGlobalCss() {
  const candidates = ['src/app/globals.css', 'app/globals.css', 'src/styles/globals.css', 'styles/globals.css', 'src/index.css', 'src/global.css', 'src/globals.css', 'src/App.css', 'src/styles/index.css'];
  return candidates.map(c => path.join(REPO, c)).find(f => fs.existsSync(f)) || null;
}

// ---------------------------------------------------------------- candidates
const SKIP_DIRS = new Set(['node_modules', '.next', 'dist', 'build', 'out', '.git', '.turbo', 'coverage', '.pr-artifact-spike', '.pr-artifact', 'storybook-static', 'public']);
function walk(dir, acc) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return acc; }
  for (const e of entries) {
    if (e.name.startsWith('.') && e.name !== '.') continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) walk(full, acc); }
    else if (/\.(tsx|jsx)$/.test(e.name)) acc.push(full);
  }
  return acc;
}
const EXCLUDE = [/\.(test|spec|stories)\.[jt]sx$/, /\.d\.ts$/, /__tests__|__mocks__/, /[\\/]api[\\/]/, /[\\/](layout|template|not-found|error|global-error|loading|route|middleware|opengraph-image|icon)\.[jt]sx$/];

function exportInfo(src) {
  // Prefer the default export; otherwise the first capitalised named export.
  let m = /export\s+default\s+(?:async\s+)?function\s*([A-Z]\w*)?/.exec(src);
  if (m) return { exportName: 'default', label: m[1] || null };
  m = /export\s+default\s+(?:React\.)?(?:memo|forwardRef)\s*\(/.exec(src);
  if (m) return { exportName: 'default', label: null };
  m = /export\s+default\s+([A-Z]\w*)\s*;?\s*$/m.exec(src);
  if (m) return { exportName: 'default', label: m[1] };
  m = /export\s+(?:async\s+)?function\s+([A-Z]\w*)/.exec(src) || /export\s+const\s+([A-Z]\w*)\s*(?::[^=]+)?=/.exec(src);
  if (m) return { exportName: m[1], label: m[1] };
  return null;
}

const SERVER_ONLY = [
  [/^\s*import\s+["']server-only["']/m, 'server-only import'],
  [/^\s*["']use server["']/m, '"use server"'],
  [/from\s+["']next\/headers["']/, 'next/headers'],
  [/from\s+["']next\/server["']/, 'next/server'],
  [/\b(cookies|headers|draftMode)\(\)/, 'cookies()/headers()'],
  [/from\s+["'](node:)?(fs|path|crypto|child_process)["']/, 'Node API import'],
  [/from\s+["'](@prisma\/client|drizzle-orm|pg|mongoose|mysql2|@supabase\/ssr)["']/, 'DB/ORM import'],
  [/export\s+default\s+async\s+function/, 'async 컴포넌트(RSC)'],
  [/export\s+async\s+function\s+[A-Z]/, 'async 컴포넌트(RSC)']
];
const PROVIDERS = [
  ['@tanstack/react-query', 'query'], ['react-query', 'query'], ['swr', 'swr'], ['react-redux', 'redux'], ['zustand', 'zustand'],
  ['next-auth/react', 'session'], ['next/navigation', 'router'], ['next/router', 'router'], ['next-intl', 'i18n'], ['react-i18next', 'i18n'],
  ['@apollo/client', 'apollo'], ['react-router-dom', 'react-router'], ['react-router', 'react-router'], ['jotai', 'jotai'], ['recoil', 'recoil']
];
function classify(src) {
  for (const [re, why] of SERVER_ONLY) if (re.test(src)) return { kind: 'needs_app_shell', reason: why };
  const found = [];
  for (const [mod, kind] of PROVIDERS) {
    const re = new RegExp(`from\\s+["']${mod.replace(/[/.-]/g, m => '\\' + m)}(/[^"']*)?["']`);
    if (re.test(src) && !found.includes(kind)) found.push(kind);
  }
  if (/\buseContext\s*\(/.test(src) && !found.includes('context')) found.push('context');
  return found.length ? { kind: 'needs_mock', reason: found.join(', ') } : { kind: 'isolatable', reason: '외부 의존 없음' };
}

function gitRecentFiles() {
  try {
    const out = execSync(`git -C "${REPO}" log --name-only --pretty=format: -n 400 -- "*.tsx" "*.jsx"`, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const seen = new Set(), list = [];
    for (const line of out.split('\n')) { const f = line.trim(); if (f && !seen.has(f)) { seen.add(f); list.push(path.join(REPO, f)); } }
    return list;
  } catch { return []; }
}

function pickCandidates() {
  const roots = (opt.include || ['src', 'app', 'components', 'pages'].filter(d => fs.existsSync(path.join(REPO, d)))).map(d => path.join(REPO, d));
  if (!roots.length) roots.push(REPO);
  const all = roots.flatMap(r => walk(r, [])).filter(f => !EXCLUDE.some(re => re.test(f))).filter(f => !opt.only || f.includes(opt.only));
  const usable = [];
  for (const file of [...new Set(all)].sort()) {
    const src = fs.readFileSync(file, 'utf8');
    const exp = exportInfo(src);
    if (!exp || !/<\/?[A-Za-z][\w.]*[\s/>]/.test(src)) continue;
    usable.push({ file, src, ...exp });
  }
  let ordered = usable;
  if (opt.pick === 'recent') {
    const recent = gitRecentFiles();
    const rank = new Map(recent.map((f, i) => [path.resolve(f), i]));
    ordered = [...usable].sort((a, b) => (rank.get(a.file) ?? 1e9) - (rank.get(b.file) ?? 1e9));
  } else if (opt.pick === 'spread' && usable.length > opt.max) {
    const step = usable.length / opt.max;
    ordered = Array.from({ length: opt.max }, (_, i) => usable[Math.floor(i * step)]);
  }
  return { total: usable.length, picked: ordered.slice(0, opt.max) };
}

// ---------------------------------------------------------------- harness files
const SHIMS = {
  'next-navigation.tsx': `
const noop = () => {};
const router = { push: noop, replace: noop, back: noop, forward: noop, refresh: noop, prefetch: noop };
export const useRouter = () => router;
export const usePathname = () => '/';
export const useSearchParams = () => new URLSearchParams();
export const useParams = () => ({});
export const useSelectedLayoutSegment = () => null;
export const useSelectedLayoutSegments = () => [];
export const redirect = noop; export const permanentRedirect = noop; export const notFound = noop;
export const RedirectType = { push: 'push', replace: 'replace' };`,
  'next-router.tsx': `
const noop = () => {};
const router = { route: '/', pathname: '/', query: {}, asPath: '/', basePath: '', isReady: true, isFallback: false, isPreview: false, locale: 'ko',
  push: async () => true, replace: async () => true, back: noop, reload: noop, prefetch: async () => {}, beforePopState: noop,
  events: { on: noop, off: noop, emit: noop } };
export const useRouter = () => router;
export const withRouter = (C) => (p) => <C {...p} router={router} />;
export default router;`,
  'next-link.tsx': `
import React from 'react';
const Link = React.forwardRef(function Link({ href, children, prefetch, replace, scroll, shallow, passHref, legacyBehavior, locale, ...rest }: any, ref: any) {
  const url = typeof href === 'string' ? href : (href && (href.pathname || '/')) || '#';
  if (legacyBehavior && React.isValidElement(children)) return React.cloneElement(children as any, { href: url, ref });
  return <a ref={ref} href={url} onClick={(e) => e.preventDefault()} {...rest}>{children}</a>;
});
export default Link;`,
  'next-image.tsx': `
import React from 'react';
const Image = React.forwardRef(function Image({ src, alt = '', fill, priority, placeholder, blurDataURL, loader, quality, unoptimized, sizes, style, ...rest }: any, ref: any) {
  const s = typeof src === 'string' ? src : (src && (src.default?.src || src.src)) || '';
  const st = fill ? { position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover', ...style } : style;
  return <img ref={ref} src={s} alt={alt} style={st} {...rest} />;
});
export default Image;`,
  'next-dynamic.tsx': `
import React from 'react';
export default function dynamic(loader: any, opts: any = {}) {
  const Lazy = React.lazy(async () => { const m = await (typeof loader === 'function' ? loader() : loader); return { default: m.default ?? m }; });
  const Fallback = opts.loading || (() => null);
  return (p: any) => <React.Suspense fallback={<Fallback />}><Lazy {...p} /></React.Suspense>;
}`,
  'next-null.tsx': `export default function Null() { return null; }`
};
const SHIM_ALIAS = {
  'next/navigation': 'next-navigation.tsx', 'next/router': 'next-router.tsx', 'next/link': 'next-link.tsx',
  'next/image': 'next-image.tsx', 'next/legacy/image': 'next-image.tsx', 'next/dynamic': 'next-dynamic.tsx',
  'next/head': 'next-null.tsx', 'next/script': 'next-null.tsx'
};

// next/font/* exports are named per font family, so rewrite those imports in place
function nextFontPlugin() {
  return {
    name: 'spike:next-font',
    enforce: 'pre',
    transform(code, id) {
      if (!/\.[cm]?[jt]sx?$/.test(id) || !code.includes('next/font')) return null;
      const stub = '(() => ({ className: "", variable: "", style: { fontFamily: "inherit" } }))';
      let out = code.replace(/import\s*\{([^}]+)\}\s*from\s*["']next\/font\/(?:google|local)["'];?/g, (_, names) =>
        names.split(',').map(n => n.trim()).filter(Boolean).map(n => {
          const [orig, local] = n.split(/\s+as\s+/).map(s => s.trim());
          return `const ${local || orig} = ${stub};`;
        }).join('\n'));
      out = out.replace(/import\s+(\w+)\s+from\s*["']next\/font\/(?:google|local)["'];?/g, (_, n) => `const ${n} = ${stub};`);
      return out === code ? null : { code: out, map: null };
    }
  };
}

function writeHarness(dir, comp, globalCss) {
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, body] of Object.entries(SHIMS)) fs.writeFileSync(path.join(dir, name), body.trimStart());
  fs.writeFileSync(path.join(dir, '_env.ts'), `
const g: any = globalThis;
g.process = g.process || { env: { NODE_ENV: 'production' } };
g.global = g.global || g;
// No real network inside an artifact: requests stay pending so data hooks show loading instead of crashing.
g.fetch = () => new Promise(() => {});
`.trimStart());

  const providers = [];
  const imports = [];
  if (has('@tanstack/react-query') && installedVersion('@tanstack/react-query')) {
    imports.push(`import { QueryClient, QueryClientProvider } from '@tanstack/react-query';`);
    providers.push(['QueryClientProvider', `client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}`]);
  }
  if (has('react-redux') && installedVersion('react-redux')) {
    imports.push(`import { Provider as ReduxProvider } from 'react-redux';`);
    providers.push(['ReduxProvider', `store={{ getState: () => ({}), subscribe: () => () => {}, dispatch: (a: any) => a, replaceReducer: () => {}, [Symbol.observable]: () => ({}) } as any}`]);
  }
  if (has('next-intl') && installedVersion('next-intl')) {
    imports.push(`import { NextIntlClientProvider } from 'next-intl';`);
    providers.push(['NextIntlClientProvider', `locale="ko" messages={{}} onError={() => {}} getMessageFallback={({ key }: any) => key}`]);
  }
  if (has('next-auth') && installedVersion('next-auth')) {
    imports.push(`import { SessionProvider } from 'next-auth/react';`);
    providers.push(['SessionProvider', `session={null}`]);
  }
  const open = providers.map(([n, p]) => `<${n} ${p}>`).join('');
  const close = providers.map(([n]) => `</${n}>`).reverse().join('');
  const mount = reactMajor >= 18
    ? `import { createRoot } from 'react-dom/client';\nconst mount = (el: any) => createRoot(document.getElementById('root')!).render(el);`
    : `import ReactDOM from 'react-dom';\nconst mount = (el: any) => (ReactDOM as any).render(el, document.getElementById('root'));`;

  fs.writeFileSync(path.join(dir, 'main.tsx'), `import './_env';
import React from 'react';
${mount}
${globalCss ? `import ${JSON.stringify(globalCss)};` : ''}
${imports.join('\n')}
import * as Mod from ${JSON.stringify(comp.file)};

const Comp: any = (Mod as any)[${JSON.stringify(comp.exportName)}] ?? (Mod as any).default;
const w: any = window;
w.__SPIKE__ = { status: 'mounting' };

class Boundary extends React.Component<any, { err: any }> {
  state = { err: null as any };
  static getDerivedStateFromError(err: any) { return { err }; }
  componentDidCatch(err: any) { w.__SPIKE__ = { status: 'error', message: String(err?.message ?? err), stack: String(err?.stack ?? '').split('\\n').slice(0, 6).join('\\n') }; }
  componentDidMount() { if (w.__SPIKE__.status === 'mounting') w.__SPIKE__ = { status: 'mounted' }; }
  render() { return this.state.err ? <pre id="spike-error">{String(this.state.err?.message ?? this.state.err)}</pre> : this.props.children; }
}

if (typeof Comp !== 'function' && typeof Comp !== 'object') {
  w.__SPIKE__ = { status: 'error', message: 'export를 찾지 못했습니다: ${comp.exportName}' };
} else {
  mount(<Boundary>${open}<React.Suspense fallback={null}><Comp /></React.Suspense>${close}</Boundary>);
}
`);
  fs.writeFileSync(path.join(dir, 'index.html'), `<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${comp.name}</title></head><body><div id="root"></div><script type="module" src="./main.tsx"></script></body></html>`);
}

// ---------------------------------------------------------------- build
async function extraPlugins() {
  const list = [];
  if (has('@tailwindcss/vite')) {
    try { const mod = await import(pathToFileURL(repoRequire.resolve('@tailwindcss/vite')).href); list.push((mod.default || mod)()); }
    catch (e) { log(`  ! @tailwindcss/vite를 불러오지 못했습니다: ${e.message}`); }
  }
  return list;
}

function withTimeout(promise, ms) {
  let t;
  return Promise.race([promise, new Promise((_, rej) => { t = setTimeout(() => rej(new Error(`TIMEOUT ${ms / 1000}s`)), ms); })]).finally(() => clearTimeout(t));
}

async function bundle(dir, aliases, plugins) {
  // vite-plugin-singlefile prints "Inlining: …" for every file; keep the spike's own log readable
  const keep = { log: console.log, debug: console.debug };
  console.log = console.debug = () => {};
  try { return await bundleInner(dir, aliases, plugins); } finally { Object.assign(console, keep); }
}

async function bundleInner(rawDir, aliases, plugins) {
  const dir = canonical(rawDir);
  const shimAliases = Object.entries(SHIM_ALIAS).map(([mod, file]) => ({ find: new RegExp(`^${mod.replace(/\//g, '\\/')}$`), replacement: path.join(dir, file) }));
  await build({
    configFile: false, root: dir, base: './', logLevel: 'silent', mode: 'production', publicDir: false,
    plugins: [nextFontPlugin(), react(), ...plugins, viteSingleFile({ removeViteModuleLoader: true })],
    resolve: { alias: [...shimAliases, ...aliases], dedupe: ['react', 'react-dom'] },
    define: { 'process.env.NODE_ENV': '"production"' },
    css: { postcss: REPO },
    build: {
      outDir: path.join(dir, 'dist'), emptyOutDir: true, assetsInlineLimit: 100_000_000, cssCodeSplit: false,
      sourcemap: false, minify: 'esbuild', target: 'es2020', reportCompressedSize: false, chunkSizeWarningLimit: 1e6,
      rollupOptions: {
        input: path.join(dir, 'index.html'),
        onwarn(w) { if (w.code === 'UNRESOLVED_IMPORT') throw new Error(`Could not resolve "${w.exporter || w.id}" (${w.message})`); }
      }
    }
  });
  const html = path.join(dir, 'dist', 'index.html');
  return { html, bytes: fs.statSync(html).size };
}

function buildCategory(msg) {
  if (/TIMEOUT/.test(msg)) return 'timeout';
  if (/__vite-browser-external|node:(fs|path|crypto)|"(readFileSync|writeFileSync|existsSync)" is not exported/.test(msg)) return 'server_import';
  if (/neither absolute nor relative paths/.test(msg)) return 'path_issue';
  if (/Could not resolve|Failed to resolve|Cannot find module|ENOENT|is not exported by/i.test(msg)) return 'module_not_found';
  if (/postcss|tailwind|\.s?css|@apply|Unknown at rule/i.test(msg)) return 'css';
  return 'build_other';
}
function runtimeCategory(msg) {
  if (/must be used within|must be wrapped|outside of|No QueryClient|could not find react-redux context|within a .*Provider|Provider/i.test(msg)) return 'provider_missing';
  if (/Cannot read propert(y|ies) of (undefined|null)|is not a function|is not iterable|undefined is not an object|Cannot destructure|reading '/i.test(msg)) return 'props_or_data';
  return 'runtime_other';
}
const CATEGORY_KO = {
  ok: '성공', app_shell: '격리 대상 아님(폴백)', server_import: '서버 코드 간접 import(폴백 대상)', path_issue: '경로 처리 오류(스크립트 문제)', module_not_found: '모듈 해석 실패', css: 'CSS 처리 실패', timeout: '빌드 시간 초과', build_other: '기타 빌드 실패',
  provider_missing: 'Provider/Context 없음', props_or_data: 'props·데이터 없음(목 미적용)', runtime_other: '기타 런타임 오류', blank: '빈 화면', not_checked: '렌더 확인 안 함'
};

// ---------------------------------------------------------------- render check
async function renderCheck(results) {
  let chromium;
  try { ({ chromium } = await import('playwright')); }
  catch { log('  ! playwright를 불러오지 못해 렌더 확인을 건너뜁니다.'); return false; }
  let browser;
  // SPIKE_CHROME lets you reuse an installed Chrome/Chromium instead of downloading Playwright's
  const executablePath = process.env.SPIKE_CHROME || undefined;
  try { browser = await chromium.launch({ executablePath }); }
  catch (e) { log(`  ! 브라우저 실행 실패: ${e.message.split('\n')[0]}\n    'npx playwright install chromium'을 실행한 뒤 다시 시도해 주세요.`); return false; }
  fs.mkdirSync(path.join(OUT, 'shots'), { recursive: true });
  for (const r of results.filter(x => x.build === 'ok')) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    await page.route('**/*', route => route.request().url().startsWith('file:') || route.request().url().startsWith('data:') ? route.continue() : route.abort());
    const t0 = Date.now();
    try {
      await page.goto(pathToFileURL(r.htmlPath).href, { waitUntil: 'load', timeout: 15000 });
      await page.waitForTimeout(1200);
      const probe = await page.evaluate(() => {
        const root = document.getElementById('root');
        const rect = root.getBoundingClientRect();
        return { spike: window.__SPIKE__ || null, htmlLen: root.innerHTML.length, textLen: root.innerText.trim().length, height: Math.round(rect.height) };
      });
      r.renderMs = Date.now() - t0;
      r.pageErrors = [...new Set(errors)].slice(0, 5);
      if (probe.spike?.status === 'error') { r.render = 'fail'; r.category = runtimeCategory(probe.spike.message); r.detail = probe.spike.message; }
      else if (probe.htmlLen === 0) {
        const first = r.pageErrors[0];
        r.render = 'fail'; r.category = first ? runtimeCategory(first) : 'blank'; r.detail = first || 'root가 비어 있습니다 (컴포넌트가 null을 반환했거나 마운트 전에 오류)';
      } else { r.render = 'ok'; r.category = 'ok'; r.detail = r.pageErrors.length ? `렌더됨, 콘솔 오류 ${r.pageErrors.length}건` : ''; }
      r.textLen = probe.textLen; r.height = probe.height;
      const shot = path.join('shots', `${r.index}-${r.name}.png`);
      await page.screenshot({ path: path.join(OUT, shot), fullPage: false });
      r.shot = shot;
    } catch (e) { r.render = 'fail'; r.category = 'runtime_other'; r.detail = e.message.split('\n')[0]; }
    await page.close();
    log(`  ${r.render === 'ok' ? '✔' : '✖'} 렌더 ${r.name.padEnd(28)} ${r.render === 'ok' ? '' : CATEGORY_KO[r.category] + ' · ' + String(r.detail).slice(0, 80)}`);
  }
  await browser.close();
  return true;
}

// ---------------------------------------------------------------- report
const pct = (a, b) => b ? Math.round(a / b * 1000) / 10 : 0;
function writeReport(results, meta) {
  const N = results.length;
  const ok = results.filter(r => r.category === 'ok').length;
  const shell = results.filter(r => r.classify === 'needs_app_shell').length;
  const props = results.filter(r => r.category === 'props_or_data').length;
  const built = results.filter(r => r.build === 'ok').length;
  const attempted = N - shell;
  const rate = pct(ok, N);
  const verdict = !built ? '빌드에 성공한 컴포넌트가 없어 렌더 확인을 하지 않았습니다. 아래 실패 원인을 먼저 확인해 주세요.'
    : !meta.rendered ? '렌더 확인을 하지 않아 판정할 수 없습니다. 브라우저를 설치한 뒤 다시 실행해 주세요.'
    : rate >= 70 ? '70% 이상: 계획(D2·D3)대로 W1을 시작해도 됩니다.'
    : rate >= 50 ? '50~70%: 구조는 유지하되, 실패 상위 원인을 보고 W2 shim 범위를 먼저 늘리세요.'
    : '50% 미만: D2(지원 범위)와 D3(격리 방식)를 다시 검토한 뒤 W1을 시작하세요.';
  const byCat = {};
  for (const r of results) if (r.category !== 'ok') byCat[r.category] = (byCat[r.category] || 0) + 1;
  const cats = Object.entries(byCat).sort((a, b) => b[1] - a[1]);
  const rows = results.map(r => `| ${r.index} | \`${r.name}\` | \`${r.rel}\` | ${r.classify}${r.classifyReason ? ` (${r.classifyReason})` : ''} | ${r.build === 'ok' ? '✔' : r.build === 'skip' ? '—' : '✖'} | ${r.render === 'ok' ? '✔' : r.render === 'skip' ? '—' : r.render === 'fail' ? '✖' : '?'} | ${CATEGORY_KO[r.category]}${r.detail ? ': ' + String(r.detail).replace(/\|/g, '\\|').replace(/\n/g, ' ').slice(0, 140) : ''} | ${r.bytes ? (r.bytes / 1024).toFixed(0) : ''} | ${r.buildMs ? (r.buildMs / 1000).toFixed(1) : ''} |`).join('\n');
  const md = `# 격리 렌더 스파이크 결과

- 레포: \`${meta.repo}\` (react ${reactVersion}${meta.next ? `, next ${meta.next}` : ''})
- 실행: ${meta.date} · 소요 ${(meta.ms / 1000).toFixed(0)}초
- 대상: 후보 ${meta.total}개 중 ${N}개 (선택 방식: ${opt.pick})

## 판정

**격리 성공률 ${rate}%** (${ok}/${N}) · ${verdict}

| 지표 | 값 |
| --- | --- |
| 격리 성공률 (전체 기준, 원본 §1.6 지표) | ${rate}% (${ok}/${N}) |
| 시도 대상 기준 성공률 (needs_app_shell 제외) | ${pct(ok, attempted)}% (${ok}/${attempted}) |
| 번들 빌드 성공 | ${built}/${attempted} |
| props 목을 넣으면 기대할 수 있는 상한 | ${pct(ok + props, N)}% (props·데이터 없음 ${props}건 포함) |
| needs_app_shell (폴백 대상) | ${shell}개 |

이 스파이크는 props를 비워서 렌더합니다(W2의 타입 기반 Mock 미적용). 그래서 "props·데이터 없음" 실패는 W2에서 상당 부분 회복될 수 있고, 위의 상한은 그 경우의 최대치입니다.

## 실패 원인

| 원인 | 건수 |
| --- | --- |
${cats.map(([c, n]) => `| ${CATEGORY_KO[c]} | ${n} |`).join('\n') || '| 없음 | 0 |'}

## 컴포넌트별 결과

| # | 컴포넌트 | 파일 | 분류 | 빌드 | 렌더 | 결과 | KB | 빌드 s |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
${rows}

스크린샷은 \`shots/\` 폴더에 있습니다. 원본 데이터는 \`results.json\`입니다.
`;
  fs.writeFileSync(path.join(OUT, 'report.md'), md);
  fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify({ meta: { ...meta, reactVersion, options: opt }, summary: { N, ok, rate, shell, built, props }, results: results.map(({ htmlPath, src, ...r }) => r) }, null, 2));
  return { rate, ok, N, verdict, cats };
}

// ---------------------------------------------------------------- main
async function main() {
  const t0 = Date.now();
  const origCwd = process.cwd();
  log(`▸ isolation spike · ${REPO}`);
  log(`  react ${reactVersion}${has('next') ? ` · next ${installedVersion('next') || deps.next}` : ''}${has('tailwindcss') ? ` · tailwind ${installedVersion('tailwindcss') || deps.tailwindcss}` : ''}`);
  const { total, picked } = pickCandidates();
  if (!picked.length) { console.error('컴포넌트 후보를 찾지 못했습니다. --include로 폴더를 지정해 보세요.'); process.exit(1); }
  log(`  후보 ${total}개 중 ${picked.length}개 선택 (${opt.pick})`);
  const aliases = pathAliases();
  const globalCss = findGlobalCss();
  log(`  path alias ${aliases.length}개 · 전역 CSS ${globalCss ? path.relative(REPO, globalCss) : '없음'}`);
  const plugins = await extraPlugins();

  fs.rmSync(WORK, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  fs.rmSync(path.join(OUT, 'shots'), { recursive: true, force: true });
  const cleanup = () => { if (!opt.keep) fs.rmSync(WORK, { recursive: true, force: true }); };
  process.on('SIGINT', () => { cleanup(); process.exit(130); });
  process.chdir(REPO); // Tailwind resolves its content globs from the working directory

  const results = [];
  try {
    for (const [i, c] of picked.entries()) {
      const name = c.label || path.basename(c.file).replace(/\.[jt]sx$/, '');
      const cls = classify(c.src);
      const r = { index: i + 1, name, rel: path.relative(REPO, c.file), exportName: c.exportName, classify: cls.kind, classifyReason: cls.reason, build: 'skip', render: 'skip', category: 'app_shell', detail: '' };
      results.push(r);
      if (cls.kind === 'needs_app_shell') { r.detail = cls.reason; log(`  – ${name.padEnd(30)} needs_app_shell (${cls.reason}) → 시도 안 함`); continue; }
      const dir = path.join(WORK, `${String(i + 1).padStart(2, '0')}-${name.replace(/[^\w-]/g, '_')}`);
      writeHarness(dir, { ...c, name }, globalCss);
      const b0 = Date.now();
      try {
        const out = await withTimeout(bundle(dir, aliases, plugins), opt.timeout * 1000);
        r.build = 'ok'; r.bytes = out.bytes; r.htmlPath = out.html; r.render = opt.render ? 'pending' : 'skip'; r.category = opt.render ? 'ok' : 'not_checked';
        log(`  ✔ 번들 ${name.padEnd(28)} ${(out.bytes / 1024).toFixed(0)}KB · ${((Date.now() - b0) / 1000).toFixed(1)}s · ${cls.kind}`);
      } catch (e) {
        const msg = String(e?.message || e);
        r.build = 'fail'; r.category = buildCategory(msg); r.detail = msg.split('\n').find(l => l.trim()) || msg;
        log(`  ✖ 번들 ${name.padEnd(28)} ${CATEGORY_KO[r.category]} · ${r.detail.slice(0, 100)}`);
      }
      r.buildMs = Date.now() - b0;
    }
    let rendered = false;
    if (opt.render && results.some(r => r.build === 'ok')) { log('▸ 렌더 확인 (네트워크 차단, 1280px)'); rendered = await renderCheck(results); }
    if (!rendered) for (const r of results) if (r.build === 'ok') { r.render = 'skip'; r.category = 'not_checked'; }
    process.chdir(origCwd);
    const s = writeReport(results, { repo: REPO, date: new Date().toISOString(), ms: Date.now() - t0, total, rendered, next: has('next') ? installedVersion('next') : null });
    log(`\n✔ 격리 성공률 ${s.rate}% (${s.ok}/${s.N})`);
    log(`  ${s.verdict}`);
    if (s.cats.length) log(`  실패 원인: ${s.cats.map(([c, n]) => `${CATEGORY_KO[c]} ${n}`).join(' · ')}`);
    log(`  리포트: ${path.join(OUT, 'report.md')}`);
  } finally {
    process.chdir(origCwd);
    cleanup();
  }
}

main().catch(e => { console.error(e); process.exit(1); });
