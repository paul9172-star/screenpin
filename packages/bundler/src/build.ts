import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { type ComponentStates, canonical } from '@screenproof/core';
import react from '@vitejs/plugin-react';
import { type Plugin, build } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';
import { type BundleErrorCode, classifyBuildError } from './errors';
import { type HarnessTarget, writeHarness } from './harness';
import type { ProjectContext } from './project';
import { SHIM_ALIAS, hoistCssImports, rewriteNextFont, serverActionStub } from './shims';

/** Hard limit. Single-file bundles are mostly JS text and shrink to about a quarter with gzip on the CDN. */
export const MAX_BUNDLE_BYTES = 15 * 1024 * 1024;
/** Above this the artifact still ships, with a warning (slow to open in the viewer). */
export const WARN_BUNDLE_BYTES = 5 * 1024 * 1024;

export type BundleResult =
  | { ok: true; htmlPath: string; bytes: number; ms: number; warnings: string[] }
  | { ok: false; code: BundleErrorCode; message: string; ms: number };

export type BundleOptions = {
  /** final artifact folder, e.g. <root>/.pr-artifact/<componentId> */
  outDir: string;
  /** scratch folder inside the project so node_modules resolution works */
  workDir: string;
  timeoutMs?: number;
  keepWorkDir?: boolean;
  /** the five state fixtures to embed; defaults to empty props in every state */
  states?: ComponentStates;
};

function nextFontPlugin(): Plugin {
  return {
    name: 'screenproof:next-font',
    enforce: 'pre',
    transform(code, id) {
      if (!/\.[cm]?[jt]sx?$/.test(id)) return null;
      const out = rewriteNextFont(code);
      return out ? { code: out, map: null } : null;
    },
  };
}

const SOURCE_FILE = /\.[cm]?[jt]sx?$/;
const RESOLVE_TRIES = [
  '',
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mts',
  '.mjs',
  '/index.ts',
  '/index.tsx',
  '/index.js',
  '/index.jsx',
];

/**
 * Load the project's PostCSS plugins ourselves, fresh for every build.
 * - Next accepts `plugins: ['@tailwindcss/postcss']` (names as strings); Vite's loader rejects that form.
 * - @tailwindcss/postcss caches its compile per input file inside the module; a second build in the same
 *   process got an empty stylesheet, so every component after the first rendered without styles.
 *   Requiring CommonJS plugins with a cleared require cache gives each build its own instance.
 * Shapes we cannot read (a function, plugin instances) keep Vite's own loading from the project root.
 */
async function postcssConfig(ctx: ProjectContext): Promise<string | { plugins: any[] }> {
  const file = ['postcss.config.mjs', 'postcss.config.js', 'postcss.config.cjs']
    .map((f) => path.join(ctx.root, f))
    .find((f) => fs.existsSync(f));
  if (!file) return ctx.root;
  let cfg: any;
  try {
    const mod: any = await import(pathToFileURL(file).href);
    cfg = mod.default ?? mod;
  } catch {
    return ctx.root;
  }
  const raw = cfg?.plugins;
  let entries: [string, unknown][] = [];
  if (Array.isArray(raw)) {
    if (!raw.every((p) => typeof p === 'string' || (Array.isArray(p) && typeof p[0] === 'string'))) return ctx.root;
    entries = raw.map((p) => (Array.isArray(p) ? [p[0], p[1]] : [p, undefined]));
  } else if (raw && typeof raw === 'object') {
    entries = Object.entries(raw).filter(([, opts]) => opts !== false);
  } else return ctx.root;
  const req = createRequire(path.join(ctx.root, 'package.json'));
  const plugins: any[] = [];
  for (const [name, opts] of entries) {
    const resolved = ctx.resolve(name);
    if (!resolved) continue;
    let mod: any;
    try {
      delete req.cache[resolved];
      mod = req(resolved);
    } catch {
      mod = await import(pathToFileURL(resolved).href);
    }
    const factory = mod?.default ?? mod;
    plugins.push(typeof factory === 'function' ? factory(opts ?? {}) : factory);
  }
  return { plugins };
}

function cssImportPlugin(): Plugin {
  return {
    name: 'screenproof:css-imports',
    enforce: 'pre',
    transform(code, id) {
      if (!/\.css(\?|$)/.test(id) || id.includes('/node_modules/')) return null;
      // webpack-style `@import '~pkg/x.css'` means a package import; Vite wants the bare name
      const untilded = code.replace(/(@import\s+(?:url\(\s*)?["'])~(?=[^/])/g, '$1');
      const out = hoistCssImports(untilded) ?? (untilded !== code ? untilded : null);
      return out ? { code: out, map: null } : null;
    },
  };
}

/** A `"use server"` module becomes no-op functions: the action cannot run in an artifact, the form around it can render. */
function serverActionPlugin(): Plugin {
  return {
    name: 'screenproof:server-actions',
    enforce: 'pre',
    transform(code, id) {
      if (!SOURCE_FILE.test(id) || id.includes('/node_modules/')) return null;
      const out = serverActionStub(code);
      return out ? { code: out, map: null } : null;
    },
  };
}

/** tsconfig `baseUrl` without `paths`: `import x from 'components/grid'` resolves from the baseUrl folder first, like tsc. */
function baseUrlPlugin(baseUrl: string): Plugin {
  const isFile = (f: string) => {
    try {
      return fs.statSync(f).isFile();
    } catch {
      return false;
    }
  };
  return {
    name: 'screenproof:baseurl',
    enforce: 'pre',
    async resolveId(source, importer, options) {
      if (!importer || importer.includes('/node_modules/')) return null;
      if (
        source.startsWith('.') ||
        source.startsWith('/') ||
        source.startsWith('\0') ||
        /^[a-z][a-z0-9+.-]*:/i.test(source)
      )
        return null;
      const candidate = path.join(baseUrl, source);
      if (!RESOLVE_TRIES.some((ext) => isFile(candidate + ext))) return null;
      return this.resolve(candidate, importer, { ...options, skipSelf: true });
    },
  };
}

async function extraPlugins(ctx: ProjectContext): Promise<Plugin[]> {
  if (!ctx.has('@tailwindcss/vite')) return [];
  const resolved = ctx.resolve('@tailwindcss/vite');
  if (!resolved) return [];
  const mod: any = await import(pathToFileURL(resolved).href);
  return [(mod.default ?? mod)()];
}

let cwdUsers = 0;
let cwdPrev = '';
let cwdRoot = '';
/**
 * Run with the project as cwd: Tailwind resolves sources from it. Concurrent builds share one chdir
 * (all builds of a run target the same project); the original cwd comes back when the last one ends.
 */
async function inProject<T>(root: string, fn: () => Promise<T>): Promise<T> {
  if (cwdUsers === 0) {
    cwdPrev = process.cwd();
    cwdRoot = root;
    process.chdir(root);
  } else if (cwdRoot !== root) {
    throw new Error('concurrent builds must target the same project');
  }
  cwdUsers++;
  try {
    return await fn();
  } finally {
    cwdUsers--;
    if (cwdUsers === 0) process.chdir(cwdPrev);
  }
}

/** vite-plugin-singlefile logs every inlined file with console.debug. */
let quietUsers = 0;
let quietKeep = { log: console.log, debug: console.debug };
async function quiet<T>(fn: () => Promise<T>): Promise<T> {
  if (quietUsers++ === 0) {
    quietKeep = { log: console.log, debug: console.debug };
    console.log = console.debug = () => {};
  }
  try {
    return await fn();
  } finally {
    if (--quietUsers === 0) Object.assign(console, quietKeep);
  }
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let t: NodeJS.Timeout;
  return Promise.race([
    p,
    new Promise<never>((_, rej) => {
      t = setTimeout(() => rej(new Error(`TIMEOUT ${Math.round(ms / 1000)}s`)), ms);
    }),
  ]).finally(() => clearTimeout(t));
}

/** Bundle one component into a single HTML file with every script, style and asset inlined (spec FR-07). */
export async function bundleComponent(
  target: HarnessTarget,
  ctx: ProjectContext,
  opts: BundleOptions,
): Promise<BundleResult> {
  const t0 = Date.now();
  fs.rmSync(opts.workDir, { recursive: true, force: true });
  writeHarness(opts.workDir, target, ctx, opts.states);
  const dir = canonical(opts.workDir);
  const dist = path.join(dir, 'dist');
  try {
    const plugins = await extraPlugins(ctx);
    const postcss = await postcssConfig(ctx);
    const shimAliases = Object.entries(SHIM_ALIAS).map(([mod, file]) => ({
      find: new RegExp(`^${mod.replace(/\//g, '\\/')}$`),
      replacement: path.join(dir, file),
    }));
    await withTimeout(
      inProject(ctx.root, () =>
        quiet(() =>
          build({
            configFile: false,
            root: dir,
            base: './',
            logLevel: 'silent',
            mode: 'production',
            publicDir: false,
            plugins: [
              nextFontPlugin(),
              serverActionPlugin(),
              cssImportPlugin(),
              ...(ctx.baseUrl ? [baseUrlPlugin(ctx.baseUrl)] : []),
              react(),
              ...plugins,
              viteSingleFile({ removeViteModuleLoader: true }),
            ],
            resolve: {
              alias: [...(ctx.config?.mocks ?? []), ...shimAliases, ...ctx.aliases],
              dedupe: ['react', 'react-dom'],
            },
            // Vite would turn every other process.env.X into undefined; route them to the harness stub instead
            // Vite turns process.env (and globalThis.process.env) into {}; send every form to the harness stub instead
            define: {
              'process.env.NODE_ENV': '"production"',
              'process.env': 'globalThis.__SP_ENV__',
              'global.process.env': 'globalThis.__SP_ENV__',
              'globalThis.process.env': 'globalThis.__SP_ENV__',
            },
            css: { postcss },
            build: {
              outDir: dist,
              emptyOutDir: true,
              assetsInlineLimit: 100_000_000,
              cssCodeSplit: false,
              sourcemap: false, // never ship source maps: the bundle is already readable enough (spec §6.4.2)
              minify: 'esbuild',
              target: 'es2020',
              reportCompressedSize: false,
              chunkSizeWarningLimit: 1e6,
              rollupOptions: {
                input: path.join(dir, 'index.html'),
                onwarn(w) {
                  if (w.code === 'UNRESOLVED_IMPORT')
                    throw new Error(`Could not resolve "${w.exporter ?? w.id}" (${w.message})`);
                },
              },
            },
          }),
        ),
      ),
      opts.timeoutMs ?? 240_000,
    );
    const built = path.join(dist, 'index.html');
    const bytes = fs.statSync(built).size;
    if (bytes > MAX_BUNDLE_BYTES) throw new Error(`E_BUNDLE_TOO_LARGE ${(bytes / 1024 / 1024).toFixed(1)}MB`);
    const html = fs.readFileSync(built, 'utf8');
    const warnings: string[] = [];
    if (!ctx.globalCss && !ctx.config?.css.length && (ctx.has('tailwindcss') || ctx.has('@tailwindcss/postcss')))
      warnings.push('전역 CSS를 찾지 못해 스타일 없이 그려졌을 수 있습니다');
    if (bytes > WARN_BUNDLE_BYTES)
      warnings.push(`번들이 ${(bytes / 1024 / 1024).toFixed(1)}MB로 커서 뷰어에서 늦게 열릴 수 있습니다`);
    if (/<(script|link)[^>]+(src|href)=["']https?:/i.test(html))
      warnings.push('외부 URL을 참조하는 태그가 남아 있습니다');
    fs.mkdirSync(opts.outDir, { recursive: true });
    const htmlPath = path.join(opts.outDir, 'index.html');
    fs.writeFileSync(htmlPath, html);
    return { ok: true, htmlPath, bytes, ms: Date.now() - t0, warnings };
  } catch (e: any) {
    const message = String(e?.message ?? e);
    return {
      ok: false,
      code: classifyBuildError(message),
      message: message.split('\n').find((l) => l.trim()) ?? message,
      ms: Date.now() - t0,
    };
  } finally {
    if (!opts.keepWorkDir) fs.rmSync(opts.workDir, { recursive: true, force: true });
  }
}
