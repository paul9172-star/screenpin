import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { type ComponentStates, canonical } from '@screenproof/core';
import react from '@vitejs/plugin-react';
import { type Plugin, build } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';
import { type BundleErrorCode, classifyBuildError } from './errors';
import { type HarnessTarget, writeHarness } from './harness';
import type { ProjectContext } from './project';
import { SHIM_ALIAS, rewriteNextFont } from './shims';

export const MAX_BUNDLE_BYTES = 5 * 1024 * 1024;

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

async function extraPlugins(ctx: ProjectContext): Promise<Plugin[]> {
  if (!ctx.has('@tailwindcss/vite')) return [];
  const resolved = ctx.resolve('@tailwindcss/vite');
  if (!resolved) return [];
  const mod: any = await import(pathToFileURL(resolved).href);
  return [(mod.default ?? mod)()];
}

/** Run with the project as cwd: Tailwind v3 resolves `content` globs from it. Builds run one at a time. */
async function inProject<T>(root: string, fn: () => Promise<T>): Promise<T> {
  const prev = process.cwd();
  process.chdir(root);
  try {
    return await fn();
  } finally {
    process.chdir(prev);
  }
}

/** vite-plugin-singlefile logs every inlined file with console.debug. */
async function quiet<T>(fn: () => Promise<T>): Promise<T> {
  const keep = { log: console.log, debug: console.debug };
  console.log = console.debug = () => {};
  try {
    return await fn();
  } finally {
    Object.assign(console, keep);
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
            plugins: [nextFontPlugin(), react(), ...plugins, viteSingleFile({ removeViteModuleLoader: true })],
            resolve: { alias: [...shimAliases, ...ctx.aliases], dedupe: ['react', 'react-dom'] },
            // Vite would turn every other process.env.X into undefined; route them to the harness stub instead
            define: { 'process.env.NODE_ENV': '"production"', 'process.env': 'globalThis.process.env' },
            css: { postcss: ctx.root },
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
