import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { transformWithEsbuild } from 'vite';
import { describe, expect, it } from 'vitest';
import {
  classifyBuildError,
  fallbackHtml,
  hoistCssImports,
  layoutProviders,
  loadConfig,
  loadProject,
  placeholderEnv,
  readJsonLoose,
  rewriteNextFont,
  serverActionStub,
  serverOnlyDetail,
  tsconfigAliases,
  tsconfigBaseUrl,
  viteEnvKeys,
  writeHarness,
} from '../src';

function tmp(files: Record<string, string>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-bundler-'));
  for (const [name, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), body);
  }
  return dir;
}

describe('tsconfig', () => {
  it('reads comments and trailing commas', () => {
    const dir = tmp({
      'tsconfig.json':
        '{\n // c\n "compilerOptions": { /* x */ "baseUrl": ".", "paths": { "@/*": ["./src/*"], }, },\n}',
    });
    expect(readJsonLoose(path.join(dir, 'tsconfig.json')).compilerOptions.baseUrl).toBe('.');
  });

  it('turns paths into regex aliases', () => {
    const dir = tmp({
      'tsconfig.json':
        '{ "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["./src/*"], "~ui": ["./src/ui/index.ts"] } } }',
    });
    const [wild, exact] = tsconfigAliases(dir);
    expect('@/lib/x'.replace(wild!.find, wild!.replacement)).toBe(`${path.join(dir, 'src')}/lib/x`);
    expect(exact!.find.test('~ui')).toBe(true);
  });
});

describe('tsconfigBaseUrl', () => {
  it('returns the absolute baseUrl only when the project sets one', () => {
    const withBase = tmp({ 'tsconfig.json': '{ "compilerOptions": { "baseUrl": "src" } }' });
    expect(tsconfigBaseUrl(withBase)).toBe(path.join(withBase, 'src'));
    const without = tmp({ 'tsconfig.json': '{ "compilerOptions": { "paths": { "@/*": ["./*"] } } }' });
    expect(tsconfigBaseUrl(without)).toBeNull();
    expect(tsconfigBaseUrl(tmp({}))).toBeNull();
  });
});

describe('hoistCssImports', () => {
  it('moves a mid-file @import to the leading import block, in order', () => {
    const css =
      "@import 'tailwindcss';\n@custom-variant dark (&:is(.dark *));\n@utility x { a: b; }\n@import './theme.css';\n@layer base { * { @apply border-border; } }";
    const out = hoistCssImports(css)!;
    expect(out.indexOf("@import './theme.css'")).toBeLessThan(out.indexOf('@custom-variant'));
    expect(out.indexOf("@import 'tailwindcss'")).toBeLessThan(out.indexOf("@import './theme.css'"));
    expect(out).toContain('@apply border-border');
  });

  it('leaves well-formed files and imports inside blocks or comments alone', () => {
    expect(hoistCssImports("@import 'a.css';\n@import 'b.css';\nbody { color: red; }")).toBeNull();
    expect(hoistCssImports("body {}\n/* @import 'x.css'; */")).toBeNull();
  });
});

describe('serverActionStub', () => {
  it('turns a "use server" module into no-op exports with the same names', () => {
    const out = serverActionStub(
      "// actions\n'use server';\nimport { db } from './db';\nexport async function save() {}\nexport const remove = async () => {};\nconst a = 1;\nexport { a as renamed };\nexport default async function main() {}",
    )!;
    for (const name of ['save', 'remove', 'renamed']) expect(out).toContain(`export const ${name} = __noop;`);
    expect(out).toContain('export default __noop;');
    expect(out).not.toContain('./db');
  });

  it('leaves ordinary modules and inline directives alone', () => {
    expect(serverActionStub('export const x = 1;')).toBeNull();
    expect(serverActionStub("export function f() { 'use server'; }")).toBeNull();
  });
});

describe('rewriteNextFont', () => {
  it('replaces named and default font imports with stubs', () => {
    const out = rewriteNextFont(
      "import { Inter, Noto_Sans_KR as Noto } from 'next/font/google';\nimport local from 'next/font/local';\nconst a = Inter({});",
    )!;
    expect(out).toContain('const Inter = (');
    expect(out).toContain('const Noto = (');
    expect(out).toContain('const local = (');
    expect(out).not.toContain('next/font');
  });

  it('leaves other code alone', () => {
    expect(rewriteNextFont("import x from 'react';")).toBeNull();
  });
});

describe('classifyBuildError', () => {
  it.each([
    ['src/lib/sites.ts (1:9): "readFileSync" is not exported by "__vite-browser-external"', 'E_SERVER_ONLY'],
    ['Could not resolve "lucide-react"', 'E_MODULE_NOT_FOUND'],
    ['[postcss] Cannot apply unknown utility class', 'E_CSS_MISSING'],
    [
      'The "fileName" or "name" properties of emitted chunks and assets must be strings that are neither absolute nor relative paths',
      'E_PATH',
    ],
    ['TIMEOUT 240s', 'E_TIMEOUT'],
    ['something else', 'E_BUILD_FAIL'],
  ])('%s → %s', (msg, code) => {
    expect(classifyBuildError(msg)).toBe(code);
  });
});

describe('writeHarness', () => {
  it('writes shims, env, entry and html, wiring providers the project has', () => {
    const root = tmp({
      'package.json': JSON.stringify({ dependencies: { react: '19.0.0' } }),
      'src/app/globals.css': 'body{}',
    });
    const ctx = {
      ...loadProject(root),
      reactMajor: 19,
      installed: () => '1.0.0',
      has: (n: string) => n === '@tanstack/react-query',
    };
    const dir = path.join(root, '.pr-artifact/.work/x');
    writeHarness(dir, { file: path.join(root, 'src/A.tsx'), exportName: 'default', displayName: 'A' }, ctx);
    const main = fs.readFileSync(path.join(dir, 'main.tsx'), 'utf8');
    expect(main.startsWith("import './_env';")).toBe(true);
    expect(main).toContain('QueryClientProvider');
    expect(main).toContain('createRoot');
    expect(main).toContain('globals.css');
    expect(fs.existsSync(path.join(dir, 'next-navigation.tsx'))).toBe(true);
    expect(fs.readFileSync(path.join(dir, 'index.html'), 'utf8')).toContain('<title>A · Screenproof</title>');
    const states = JSON.parse(fs.readFileSync(path.join(dir, '__states.json'), 'utf8'));
    expect(states.order).toEqual(['default', 'loading', 'empty', 'error', 'longText']);
    expect(main).toContain('e.source !== window.parent');
    expect(main).toContain('NONCE && d.nonce !== NONCE');
    expect(fs.existsSync(path.join(dir, '_toolbar.ts'))).toBe(true);
  });
});

describe('env stub', () => {
  it('gives public env vars a placeholder so import-time validators do not throw', async () => {
    const dir = tmp({ 'package.json': '{}', 'src/A.tsx': 'export function A() { return null; }' });
    const project = loadProject(dir);
    const out = path.join(dir, '.h');
    writeHarness(out, { file: path.join(dir, 'src/A.tsx'), exportName: 'A', displayName: 'A' }, project);
    const src = fs.readFileSync(path.join(out, '_env.ts'), 'utf8');
    // evaluate the stub the way the bundle does (types stripped by esbuild, as Vite would)
    const { code } = await transformWithEsbuild(src, '_env.ts', { loader: 'ts' });
    const g: any = {};
    new Function('globalThis', code)(g);
    expect(g.process.env.NEXT_PUBLIC_APP_URL).toBe('http://localhost:3000');
    expect(g.process.env.NEXT_PUBLIC_CONTACT_EMAIL).toBe('user@example.com');
    expect(g.process.env.NEXT_PUBLIC_KEY).toBe('screenproof-placeholder');
    expect(g.process.env.SKIP_ENV_VALIDATION).toBe('1');
    expect(g.process.env.DATABASE_URL).toBeUndefined();
    expect('NEXT_PUBLIC_X' in g.process.env).toBe(true);
    // dotenv/config and friends read these at import time
    expect(g.process.argv).toEqual([]);
    expect(g.process.cwd()).toBe('/');
  });
});

describe('api fixture stub', () => {
  it('answers fetch, XHR(axios), tRPC and Supabase with inferred payloads in data mode', async () => {
    const dir = tmp({ 'package.json': '{}', 'src/A.tsx': 'export function A() { return null; }' });
    const out = path.join(dir, '.h');
    const states: any = {
      fixtures: {
        default: {
          props: {},
          fetch: 'data',
          api: [
            { kind: 'axios', match: '/api/users', shape: 'paged', fields: ['name'] },
            { kind: 'trpc', match: 'post.list', shape: 'list', fields: ['title'] },
            {
              kind: 'supabase',
              match: 'posts',
              shape: 'list',
              fields: ['title'],
              joins: [
                { name: 'author', fields: ['id', 'name'], many: false },
                { name: 'comments', fields: ['id', 'body'], many: true },
              ],
            },
            { kind: 'trpc', match: 'post.feed', shape: 'paged', fields: ['title'], infinite: true },
          ],
        },
      },
      coverage: [],
    };
    writeHarness(
      out,
      { file: path.join(dir, 'src/A.tsx'), exportName: 'A', displayName: 'A' },
      loadProject(dir),
      states,
    );
    const src = fs.readFileSync(path.join(out, '_env.ts'), 'utf8');
    const { code } = await transformWithEsbuild(src, '_env.ts', { loader: 'ts' });
    const g: any = {};
    new Function('globalThis', 'Headers', 'TextEncoder', code)(g, Headers, TextEncoder);
    g.__SP_FETCH__ = 'data';

    // axios 패턴: paged 형태
    const users = await (await g.fetch('/api/users')).json();
    expect(users.items).toHaveLength(3);
    expect(users.total).toBe(3);
    // 패턴 없는 fetch: 배열이면서 items/total도 읽히는 하이브리드
    const hybrid = await (await g.fetch('/api/products')).json();
    expect(hybrid.map((x: any) => x.title)).toHaveLength(3);
    expect(hybrid.items).toHaveLength(3);
    expect(hybrid.total).toBe(3);
    // tRPC 봉투와 batch
    const trpc = await (await g.fetch('/api/trpc/post.list?input=%7B%7D')).json();
    expect(trpc.result.data).toHaveLength(3);
    const batch = await (await g.fetch('/api/trpc/post.list?batch=1')).json();
    expect(batch[0].result.data).toHaveLength(3);
    // Supabase PostgREST 행 배열 + auth user
    const rows = await (await g.fetch('https://x.supabase.co/rest/v1/posts?select=*')).json();
    expect(rows).toHaveLength(3);
    // 조인 select 중첩: author는 객체, comments는 배열
    expect(rows[0].author.name).toBeTruthy();
    expect(rows[0].comments).toHaveLength(2);
    // useInfiniteQuery 한 페이지
    const feed = await (await g.fetch('/api/trpc/post.feed?input=%7B%7D')).json();
    expect(feed.result.data.items).toHaveLength(3);
    expect(feed.result.data.nextCursor).toBeNull();
    const user = await (await g.fetch('https://x.supabase.co/auth/v1/user')).json();
    expect(user.email).toBe('minsu.kim@example.com');
    // XHR (axios 기본 어댑터)
    const xhrBody: any = await new Promise((resolve) => {
      const xhr = new g.XMLHttpRequest();
      xhr.open('get', '/api/users');
      xhr.onloadend = () => resolve(JSON.parse(xhr.responseText));
      xhr.send();
    });
    expect(xhrBody.items).toHaveLength(3);
    // empty / reject 모드 유지
    g.__SP_FETCH__ = 'empty';
    expect(await (await g.fetch('/api/users')).json()).toMatchObject({ items: [], total: 0 });
    g.__SP_FETCH__ = 'reject';
    await expect(g.fetch('/api/users')).rejects.toThrow('Failed to fetch');
  });
});

describe('app providers and Vite env', () => {
  it('lists the root layout providers outermost first, resolving aliases', () => {
    const dir = tmp({
      'package.json': '{}',
      'tsconfig.json': '{ "compilerOptions": { "paths": { "@/*": ["./src/*"] } } }',
      'src/app/layout.tsx': `import Providers from '@/components/providers';
import { NuqsAdapter } from 'nuqs/adapters/next/app';
import { TooltipProvider as TP } from './tooltip';
export default function L({ children }: any) {
  return <html><body><NuqsAdapter><TP delayDuration={0}><Providers theme="x">{children}</Providers></TP></NuqsAdapter></body></html>;
}`,
    });
    expect(layoutProviders(loadProject(dir))).toEqual([
      { from: 'nuqs/adapters/next/app', exportName: 'NuqsAdapter' },
      { from: path.join(fs.realpathSync(dir), 'src/app/tooltip'), exportName: 'TooltipProvider' },
      { from: path.join(fs.realpathSync(dir), 'src/components/providers'), exportName: 'default' },
    ]);
  });

  it('writes wrappers into the entry, opening the innermost parent', () => {
    const dir = tmp({ 'package.json': '{}', 'src/A.tsx': 'export function A() { return null; }' });
    const out = path.join(dir, '.h');
    writeHarness(
      out,
      {
        file: path.join(dir, 'src/A.tsx'),
        exportName: 'A',
        displayName: 'A',
        wrap: [
          { from: 'nuqs/adapters/next/app', exportName: 'NuqsAdapter' },
          { from: '/x/popover', exportName: 'Popover', open: true },
        ],
      },
      loadProject(dir),
    );
    const main = fs.readFileSync(path.join(out, 'main.tsx'), 'utf8');
    expect(main).toContain('import { NuqsAdapter as SpWrap0 } from "nuqs/adapters/next/app";');
    expect(main).toContain('<SpWrap0><SpWrap1 defaultOpen><Comp {...FIXTURES[state]!.props} /></SpWrap1></SpWrap0>');
  });

  it('wraps components in a MemoryRouter for React Router projects, unless they build their own router', () => {
    const dir = tmp({
      'package.json': '{ "dependencies": { "react-router-dom": "6.0.0" } }',
      'node_modules/react-router-dom/package.json': '{ "name": "react-router-dom", "version": "6.0.0" }',
      'src/Route.tsx': 'export function R() { return null; }',
      'src/AppRouter.tsx':
        "import { RouterProvider } from 'react-router-dom';\nexport function AppRouter() { return null; }",
    });
    const entry = (file: string, name: string) => {
      const out = path.join(dir, `.h-${name}`);
      writeHarness(out, { file: path.join(dir, file), exportName: name, displayName: name }, loadProject(dir));
      return fs.readFileSync(path.join(out, 'main.tsx'), 'utf8');
    };
    expect(entry('src/Route.tsx', 'R')).toContain("<MemoryRouter initialEntries={['/']}>");
    expect(entry('src/AppRouter.tsx', 'AppRouter')).not.toContain('MemoryRouter');
  });

  it('collects VITE_ keys from env examples and source, with placeholders', () => {
    const dir = tmp({
      '.env.example': 'VITE_APP_API_URL=https://api.example.com\nVITE_APP_ENABLE_API_MOCKING=true\nSECRET=x',
      'src/a.ts': 'const p = import.meta.env.VITE_APP_PORT;',
    });
    expect(viteEnvKeys(dir)).toEqual(['VITE_APP_API_URL', 'VITE_APP_ENABLE_API_MOCKING', 'VITE_APP_PORT']);
    expect(placeholderEnv('VITE_APP_API_URL')).toBe('http://localhost:3000');
    expect(placeholderEnv('VITE_APP_ENABLE_API_MOCKING')).toBe('false');
    expect(placeholderEnv('VITE_APP_PORT')).toBe('8080');
  });
});

describe('global css', () => {
  it('finds the stylesheet in a dynamic-segment root layout (app/[locale]/layout.tsx)', () => {
    const dir = tmp({
      'package.json': '{}',
      'src/styles/global.css': 'body{}',
      'src/app/[locale]/layout.tsx': "import '@/styles/global.css';\nexport default function L() { return null }",
      'tsconfig.json': '{ "compilerOptions": { "paths": { "@/*": ["./src/*"] } } }',
    });
    expect(loadProject(dir).globalCss).toBe(path.join(fs.realpathSync(dir), 'src/styles/global.css'));
  });

  it('resolves a baseUrl-relative stylesheet import', () => {
    const dir = tmp({
      'package.json': '{}',
      'styles/main.css': 'body{}',
      'app/layout.tsx': "import 'styles/main.css';\nexport default function L() { return null }",
      'tsconfig.json': '{ "compilerOptions": { "baseUrl": "." } }',
    });
    expect(loadProject(dir).globalCss).toBe(path.join(fs.realpathSync(dir), 'styles/main.css'));
  });

  it('follows the stylesheet the root layout imports, before guessing fixed paths', () => {
    const dir = tmp({
      'package.json': '{}',
      'app/globals.css': '/* not used */',
      'app/ui/global.css': 'body{}',
      'app/layout.tsx':
        "import '@/app/ui/global.css';\nimport s from './x.module.css';\nexport default function L() { return null }",
      'tsconfig.json': '{ "compilerOptions": { "paths": { "@/*": ["./*"] } } }',
    });
    expect(loadProject(dir).globalCss).toBe(path.join(fs.realpathSync(dir), 'app/ui/global.css'));
  });
});

describe('Vite-style tsconfig and app shells', () => {
  it('reads paths from a referenced tsconfig when the root has only references', () => {
    const dir = tmp({
      'tsconfig.json': '{ "files": [], "references": [{ "path": "./tsconfig.app.json" }] }',
      'tsconfig.app.json': '{ "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["./src/*"] } } }',
    });
    const [a] = tsconfigAliases(dir);
    expect('@/x'.replace(a!.find, a!.replacement)).toBe(`${path.join(dir, 'src')}/x`);
  });

  it('skips self-closing providers such as RouterProvider, which render the app instead of children', () => {
    const dir = tmp({
      'package.json': '{}',
      'src/main.tsx': `import { RouterProvider } from '@tanstack/react-router';
import { ThemeProvider } from './theme';
createRoot(el).render(<ThemeProvider defaultTheme="light"><RouterProvider router={router} /></ThemeProvider>);`,
    });
    expect(layoutProviders(loadProject(dir)).map((p) => p.exportName)).toEqual(['ThemeProvider']);
  });

  it('renders TanStack Router projects inside a memory router that reports route errors', () => {
    const dir = tmp({
      'package.json': '{ "dependencies": { "@tanstack/react-router": "1.0.0" } }',
      'node_modules/@tanstack/react-router/package.json': '{ "name": "@tanstack/react-router", "version": "1.0.0" }',
      'src/Nav.tsx': 'export function Nav() { return null; }',
    });
    const out = path.join(dir, '.h');
    writeHarness(out, { file: path.join(dir, 'src/Nav.tsx'), exportName: 'Nav', displayName: 'Nav' }, loadProject(dir));
    const main = fs.readFileSync(path.join(out, 'main.tsx'), 'utf8');
    expect(main).toContain('<SpRouted><div id="artifact-root"');
    expect(main).toContain('defaultErrorComponent: SpRouteError');
  });
});

describe('alias specificity', () => {
  it('prefers the more specific tsconfig pattern', () => {
    const dir = tmp({
      'tsconfig.json':
        '{ "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["./src/*"], "@/public/*": ["./public/*"] } } }',
    });
    const aliases = tsconfigAliases(dir);
    const hit = aliases.find((a) => a.find.test('@/public/logo.svg'))!;
    expect('@/public/logo.svg'.replace(hit.find, hit.replacement)).toBe(`${path.join(dir, 'public')}/logo.svg`);
  });
});

describe('fallbackHtml', () => {
  it('states the reason and escapes user text', () => {
    const html = fallbackHtml({
      componentName: 'EmptyCart',
      file: 'src/<x>.tsx',
      code: 'E_SERVER_ONLY',
      reason: '서버 액션 "getCart"',
      previewUrl: 'https://p.example/cart?a=1&b=2',
    });
    expect(html).toContain('격리 렌더 실패');
    expect(html).toContain('src/&lt;x&gt;.tsx');
    expect(html).toContain('&quot;getCart&quot;');
    expect(html).toContain('a=1&amp;b=2');
    expect(html).not.toMatch(/<script/i);
  });

  it('shows the concrete server-only cause when a detail is given', () => {
    const html = fallbackHtml({
      componentName: 'SitesPage',
      file: 'src/SitesPage.tsx',
      code: 'E_SERVER_ONLY',
      reason: '서버에서만 도는 코드라 앱 없이 그릴 수 없어요. (간접: src/lib/sites.ts (Node API import))',
      detail: '`src/lib/sites.ts`가 Node 전용 API `readFileSync` <파일 읽기>를 가져옵니다.',
    });
    expect(html).toContain('class="detail"');
    expect(html).toContain('readFileSync');
    expect(html).toContain('&lt;파일 읽기&gt;');
    // detail이 없으면 구체 사유 박스도 없다
    expect(fallbackHtml({ componentName: 'A', file: 'a.tsx', code: 'E_BUILD_FAIL', reason: 'x' })).not.toContain(
      'class="detail"',
    );
  });
});

describe('fallbackHtml partial reproduction', () => {
  it('shows bundled use-client children under the card via srcdoc', () => {
    const html = fallbackHtml({
      componentName: 'Page',
      file: 'src/page.tsx',
      code: 'E_SERVER_ONLY',
      reason: 'async 컴포넌트(RSC)',
      partials: [
        {
          name: 'Counter',
          file: 'src/Counter.tsx',
          html: '<!DOCTYPE html><html><body><button title="a & b">좋아요</button></body></html>',
        },
      ],
    });
    expect(html).toContain('격리 렌더 실패');
    expect(html).toContain('클라이언트 경계 부분 렌더');
    expect(html).toContain('Counter');
    expect(html).toContain('src/Counter.tsx');
    // srcdoc 안의 따옴표·&는 이스케이프되어 속성 밖으로 새지 않는다
    expect(html).toContain('title=&quot;a &amp; b&quot;');
    expect(html).not.toContain('title="a & b"');
  });

  it('keeps the plain card when there are no partials', () => {
    const html = fallbackHtml({ componentName: 'Page', file: 'src/page.tsx', code: 'E_SERVER_ONLY', reason: 'x' });
    expect(html).not.toContain('부분 렌더');
    expect(html).not.toContain('<iframe');
  });
});

describe('serverOnlyDetail', () => {
  it('names the file and Node API from a Vite browser-external error', () => {
    const detail = serverOnlyDetail(
      'src/lib/sites.ts (1:9): "readFileSync" is not exported by "__vite-browser-external"',
    );
    expect(detail).toContain('`src/lib/sites.ts`');
    expect(detail).toContain('`readFileSync`');
    expect(detail).toContain('파일 읽기');
  });

  it('returns undefined for unrelated build errors', () => {
    expect(serverOnlyDetail('Could not resolve "lucide-react"')).toBeUndefined();
  });
});

describe('screenproof.config', () => {
  it('loads a TypeScript config and applies css, decorator, env and mocks to the harness', async () => {
    const dir = tmp({
      'package.json': '{}',
      'styles/app.css': 'body{}',
      'screenproof/decorator.tsx': 'export default function D({ children }: any) { return children; }',
      'screenproof/api.ts': 'export const getUser = () => ({ name: "x" });',
      'src/A.tsx': 'export function A() { return null; }',
      'screenproof.config.ts': `import { defineConfig } from 'screenproof';
const env: Record<string, string> = { NEXT_PUBLIC_API_URL: 'https://api.test', VITE_FLAG: 'on' };
export default defineConfig({
  css: './styles/app.css',
  decorator: './screenproof/decorator.tsx',
  env,
  mocks: { '@/lib/api': './screenproof/api.ts' },
  exclude: ['src/legacy/**'],
});`,
    });
    const loaded = (await loadConfig(dir))!;
    const real = fs.realpathSync(dir);
    expect(loaded.css.map((c) => fs.realpathSync(c))).toEqual([path.join(real, 'styles/app.css')]);
    expect(loaded.exclude[0]!.test('src/legacy/old/Thing.tsx')).toBe(true);
    expect(loaded.exclude[0]!.test('src/Thing.tsx')).toBe(false);
    expect('@/lib/api'.replace(loaded.mocks[0]!.find, loaded.mocks[0]!.replacement)).toBe(
      path.join(dir, 'screenproof/api.ts'),
    );

    const ctx = loadProject(dir);
    ctx.config = loaded;
    const out = path.join(dir, '.h');
    writeHarness(out, { file: path.join(dir, 'src/A.tsx'), exportName: 'A', displayName: 'A' }, ctx);
    const main = fs.readFileSync(path.join(out, 'main.tsx'), 'utf8');
    expect(main).toContain('styles/app.css');
    expect(main).toContain('<SpDecorator state={state}>');
    expect(fs.readFileSync(path.join(out, '_env.ts'), 'utf8')).toContain('"NEXT_PUBLIC_API_URL":"https://api.test"');
    expect(fs.readFileSync(path.join(out, '.env'), 'utf8')).toContain('VITE_FLAG=on');
  });

  it('returns null without a config file', async () => {
    expect(await loadConfig(tmp({ 'package.json': '{}' }))).toBeNull();
  });
});
