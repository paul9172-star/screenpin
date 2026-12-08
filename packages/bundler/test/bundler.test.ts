import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  classifyBuildError,
  fallbackHtml,
  loadProject,
  readJsonLoose,
  rewriteNextFont,
  serverActionStub,
  tsconfigAliases,
  tsconfigBaseUrl,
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
    // evaluate the stub the way the bundle does (types stripped)
    const js = src
      .replace(/: Record<string, string>/g, '')
      .replace(/\(k: string\)/g, '(k)')
      .replace(/\(t as any\)/g, 't');
    const g: any = {};
    new Function('globalThis', js.replace(/const g: any = globalThis;/, 'const g = globalThis;'))(g);
    expect(g.process.env.NEXT_PUBLIC_APP_URL).toBe('http://localhost:3000');
    expect(g.process.env.NEXT_PUBLIC_CONTACT_EMAIL).toBe('user@example.com');
    expect(g.process.env.NEXT_PUBLIC_KEY).toBe('screenproof-placeholder');
    expect(g.process.env.SKIP_ENV_VALIDATION).toBe('1');
    expect(g.process.env.DATABASE_URL).toBeUndefined();
    expect('NEXT_PUBLIC_X' in g.process.env).toBe(true);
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
});
