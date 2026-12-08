import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { SourceFile } from 'ts-morph';

/**
 * Bundle cache across runs of the same PR. Each push re-runs the whole PR (merge-base → head), but most
 * components did not change since the last push: reuse their bundle, screenshots and render result.
 *
 * The key covers everything a bundle depends on: the component file and every local module it imports
 * (transitively), the lockfile, the project's config, global CSS and root layout, and the CLI version.
 */

const PROJECT_FILES = [
  'package.json',
  'pnpm-lock.yaml',
  'package-lock.json',
  'yarn.lock',
  'bun.lock',
  'bun.lockb',
  'tsconfig.json',
  'postcss.config.js',
  'postcss.config.mjs',
  'postcss.config.cjs',
  'tailwind.config.js',
  'tailwind.config.ts',
  'tailwind.config.mjs',
  'app/layout.tsx',
  'src/app/layout.tsx',
  'src/main.tsx',
  'src/App.tsx',
  'pages/_app.tsx',
  'src/pages/_app.tsx',
];

const MAX_CLOSURE = 800;

function localClosure(sf: SourceFile): SourceFile[] {
  const seen = new Map<string, SourceFile>();
  const queue = [sf];
  while (queue.length && seen.size < MAX_CLOSURE) {
    const f = queue.shift()!;
    if (seen.has(f.getFilePath())) continue;
    seen.set(f.getFilePath(), f);
    const specs = [...f.getImportDeclarations(), ...f.getExportDeclarations()];
    for (const d of specs) {
      const t = d.getModuleSpecifierSourceFile();
      if (t && !t.isDeclarationFile() && !t.getFilePath().includes('/node_modules/')) queue.push(t);
    }
  }
  return [...seen.values()];
}

export function cacheKey(o: {
  version: string;
  id: string;
  exportName: string;
  sf: SourceFile;
  projectRoot: string;
  extraFiles: (string | null | undefined)[];
}): string {
  const h = createHash('sha256');
  h.update(`screenproof ${o.version}\0${o.id}\0${o.exportName}\0`);
  const files = new Map<string, string>();
  for (const f of localClosure(o.sf)) files.set(f.getFilePath(), f.getFullText());
  for (const rel of PROJECT_FILES) {
    const abs = path.join(o.projectRoot, rel);
    if (fs.existsSync(abs)) files.set(abs, fs.readFileSync(abs, 'utf8'));
  }
  for (const abs of o.extraFiles)
    if (abs && fs.existsSync(abs) && fs.statSync(abs).isFile()) files.set(abs, fs.readFileSync(abs, 'utf8'));
  for (const [file, text] of [...files.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    h.update(path.relative(o.projectRoot, file));
    h.update('\0');
    h.update(text);
    h.update('\0');
  }
  return h.digest('hex').slice(0, 32);
}

export type CacheMeta = {
  bundle: { bytes: number; ms: number };
  warnings: string[];
  render: unknown;
  wrapped_by?: string;
  needs_parent?: string;
  unstyled?: boolean;
};

/** Copy a cached artifact into `outDir`; returns its metadata, or null on a miss. */
export function restore(cacheDir: string, key: string, outDir: string): CacheMeta | null {
  const dir = path.join(cacheDir, key);
  const metaFile = path.join(dir, 'meta.json');
  if (!fs.existsSync(metaFile) || !fs.existsSync(path.join(dir, 'index.html'))) return null;
  try {
    const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8')) as CacheMeta;
    fs.mkdirSync(outDir, { recursive: true });
    fs.cpSync(dir, outDir, { recursive: true, filter: (src) => path.basename(src) !== 'meta.json' });
    return meta;
  } catch {
    return null;
  }
}

/** Store a freshly built and rendered artifact. Failures to write the cache never fail the run. */
export function store(cacheDir: string, key: string, outDir: string, meta: CacheMeta): void {
  try {
    const dir = path.join(cacheDir, key);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    fs.cpSync(outDir, dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(meta));
  } catch {}
}
