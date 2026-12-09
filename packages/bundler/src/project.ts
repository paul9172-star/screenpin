import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { canonical } from '@screenproof/core';
import { firstFile, workspaceSourceEntry } from './workspace';

export type Alias = { find: RegExp; replacement: string };

export type ProjectContext = {
  root: string;
  deps: Record<string, string>;
  reactVersion: string | null;
  reactMajor: number;
  aliases: Alias[];
  /** tsconfig `baseUrl`, absolute, when the project sets one (bare imports like `components/x` resolve from it) */
  baseUrl: string | null;
  globalCss: string | null;
  /** screenproof.config.ts, when the project has one (set by the CLI after loading) */
  config?: import('./config').LoadedConfig | null;
  has(name: string): boolean;
  installed(name: string): string | null;
  resolve(name: string): string | null;
};

/** tsconfig allows comments and trailing commas; strip them without touching strings. */
export function readJsonLoose(file: string): any {
  const src = fs.readFileSync(file, 'utf8');
  let out = '';
  let inStr = false;
  for (let i = 0; i < src.length; ) {
    const c = src[i]!;
    const n = src[i + 1];
    if (inStr) {
      out += c;
      if (c === '\\') {
        out += n ?? '';
        i += 2;
        continue;
      }
      if (c === '"') inStr = false;
      i++;
      continue;
    }
    if (c === '"') {
      inStr = true;
      out += c;
      i++;
      continue;
    }
    if (c === '/' && n === '/') {
      while (i < src.length && src[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && n === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    out += c;
    i++;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
}

export function tsconfigBaseUrl(root: string): string | null {
  for (const name of ['tsconfig.json', 'jsconfig.json']) {
    const file = path.join(root, name);
    if (!fs.existsSync(file)) continue;
    const baseUrl = readJsonLoose(file).compilerOptions?.baseUrl;
    return typeof baseUrl === 'string' ? path.resolve(root, baseUrl) : null;
  }
  return null;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * `paths` and the folder they resolve from. Vite templates keep options in referenced configs
 * (`tsconfig.json` → `references: [{ path: './tsconfig.app.json' }]`), so look there when the root has none.
 */
export function tsconfigPaths(root: string): { base: string; paths: Record<string, string[]> } | null {
  for (const name of ['tsconfig.json', 'jsconfig.json']) {
    const file = path.join(root, name);
    if (!fs.existsSync(file)) continue;
    const json = readJsonLoose(file);
    const configs: [string, any][] = [[file, json]];
    for (const ref of json.references ?? []) {
      let refFile = path.resolve(root, ref.path ?? '');
      if (fs.existsSync(refFile) && fs.statSync(refFile).isDirectory()) refFile = path.join(refFile, 'tsconfig.json');
      if (fs.existsSync(refFile)) {
        try {
          configs.push([refFile, readJsonLoose(refFile)]);
        } catch {}
      }
    }
    for (const [f, cfg] of configs) {
      const co = cfg.compilerOptions ?? {};
      if (co.paths && Object.keys(co.paths).length)
        return { base: path.resolve(path.dirname(f), co.baseUrl ?? '.'), paths: co.paths };
    }
    return null;
  }
  return null;
}

type ScopedAlias = Alias & { find: RegExp; replacement: string; keyPrefix?: string; targetPrefix?: string };
const pkgAliasCache = new Map<string, ScopedAlias[] | null>();

/** The workspace package (outside `root`) an importer lives in, with its own tsconfig paths. */
function foreignAliases(importer: string, root: string): ScopedAlias[] | null {
  let file = importer.split('?')[0]!;
  try {
    file = fs.realpathSync(file);
  } catch {
    return null;
  }
  const realRoot = fs.realpathSync(root);
  if (file.startsWith(realRoot + path.sep) || file.includes(`${path.sep}node_modules${path.sep}`)) return null;
  let d = path.dirname(file);
  while (!fs.existsSync(path.join(d, 'package.json'))) {
    const up = path.dirname(d);
    if (up === d) return null;
    d = up;
  }
  if (!pkgAliasCache.has(d)) {
    const own = fs.existsSync(path.join(d, 'tsconfig.json')) ? (tsconfigAliases(d, false) as ScopedAlias[]) : [];
    pkgAliasCache.set(d, own.length ? own : null);
  }
  return pkgAliasCache.get(d)!;
}

/**
 * Monorepos: `@/components/x` inside an internal package means that package's src, not the app's.
 * Vite applies one alias table to every file, so a root `@/*` alias re-resolves itself for foreign importers.
 */
function withPackageScope(a: Alias, root: string): Alias {
  const s = a as ScopedAlias;
  if (!s.keyPrefix || s.targetPrefix === undefined) return a;
  const { keyPrefix, targetPrefix } = s;
  return {
    find: s.find,
    replacement: s.replacement,
    async customResolver(this: any, updatedId: string, importer: string | undefined, options: any) {
      const foreign = importer ? foreignAliases(importer, root) : null;
      if (foreign && updatedId.startsWith(targetPrefix)) {
        const original = keyPrefix + updatedId.slice(targetPrefix.length);
        for (const f of foreign)
          if (f.find.test(original)) {
            const hit = firstFile(original.replace(f.find, f.replacement));
            if (hit) return hit;
          }
      }
      const resolved = await this.resolve(updatedId, importer, { skipSelf: true, ...options });
      return resolved ?? { id: updatedId };
    },
  } as Alias;
}

export function tsconfigAliases(root: string, scoped = true): Alias[] {
  const found = tsconfigPaths(root);
  if (!found) return [];
  {
    const base = found.base;
    const aliases: Alias[] = [];
    for (const [key, targets] of Object.entries<string[]>(found.paths)) {
      // paths that point at type declarations (`"react": ["./node_modules/@types/react"]`) help tsc only
      const first = targets.find((t) => !/(^|\/)@types\/|\.d\.ts$/.test(t));
      if (!first) continue;
      const target = path.resolve(base, first);
      if (key.endsWith('/*')) {
        aliases.push({
          find: new RegExp(`^${escapeRe(key.slice(0, -1))}(.*)$`),
          replacement: `${target.replace(/\*$/, '')}$1`,
          // remembered so a foreign importer's own `@/` can be recovered (withPackageScope)
          keyPrefix: key.slice(0, -1),
          targetPrefix: target.replace(/\*$/, ''),
        } as Alias);
      } else {
        // `"@acme/ui": ["../ui"]` names a package directory: use its source entry, not the folder
        const pkgDir = fs.existsSync(path.join(target, 'package.json'));
        const entry = pkgDir ? workspaceSourceEntry(target, '') : target;
        if (entry) aliases.push({ find: new RegExp(`^${escapeRe(key)}$`), replacement: entry });
      }
    }
    // like tsc, the most specific pattern wins: `@/public/*` before `@/*`
    aliases.sort((a, b) => b.find.source.length - a.find.source.length);
    return scoped ? aliases.map((a) => withPackageScope(a, root)) : aliases;
  }
}

const GLOBAL_CSS = [
  'src/app/globals.css',
  'app/globals.css',
  'src/styles/globals.css',
  'styles/globals.css',
  'src/index.css',
  'src/globals.css',
  'src/global.css',
  'src/styles/index.css',
  'src/App.css',
];

const ENTRY_FILES = [
  'src/app/layout.tsx',
  'app/layout.tsx',
  'src/app/layout.jsx',
  'app/layout.jsx',
  'src/app/layout.js',
  'app/layout.js',
  'src/pages/_app.tsx',
  'pages/_app.tsx',
  'src/pages/_app.jsx',
  'pages/_app.jsx',
  'src/main.tsx',
  'src/main.jsx',
  'src/index.tsx',
  'src/index.jsx',
];

/**
 * The global stylesheet the app itself imports from its root layout or entry (`import './ui/global.css'`).
 * Guessing fixed paths misses layouts such as next-learn's `app/ui/global.css`, and the component then
 * renders without any Tailwind styles while still "rendering fine".
 */
/**
 * Layouts one or two segments below app/ also count as roots: `app/[locale]/layout.tsx` (next-intl) and
 * `app/(marketing)/layout.tsx` (route groups) often hold the global CSS import when there is no app/layout.tsx.
 */
export function nestedLayouts(root: string): string[] {
  const out: string[] = [];
  for (const appDir of ['app', 'src/app']) {
    const base = path.join(root, appDir);
    if (!fs.existsSync(base)) continue;
    const walk = (dir: string, depth: number) => {
      if (depth > 2) return;
      let entries: fs.Dirent[] = [];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        if (!e.isDirectory() || !/^[[(]/.test(e.name)) continue;
        const sub = path.join(dir, e.name);
        for (const ext of ['tsx', 'jsx', 'js']) {
          const f = path.join(sub, `layout.${ext}`);
          if (fs.existsSync(f)) out.push(f);
        }
        walk(sub, depth + 1);
      }
    };
    walk(base, 1);
  }
  return out;
}

export function entryCss(root: string, aliases: Alias[]): string | null {
  for (const file of [...ENTRY_FILES.map((rel) => path.join(root, rel)), ...nestedLayouts(root)]) {
    if (!fs.existsSync(file)) continue;
    const src = fs.readFileSync(file, 'utf8');
    for (const m of src.matchAll(/import\s+["']([^"']+\.css)["']/g)) {
      let spec = m[1]!;
      if (/\.module\.css$/.test(spec)) continue;
      if (spec.startsWith('.')) spec = path.resolve(path.dirname(file), spec);
      else {
        const a = aliases.find((x) => x.find.test(spec));
        // tsconfig baseUrl without paths: `import 'styles/main.css'` resolves from the baseUrl folder
        const base = tsconfigBaseUrl(root);
        if (a) spec = spec.replace(a.find, a.replacement);
        else if (base && fs.existsSync(path.join(base, spec))) spec = path.join(base, spec);
        else continue;
      }
      if (fs.existsSync(spec)) return spec;
    }
  }
  return null;
}

export function loadProject(rootArg: string): ProjectContext {
  const root = canonical(rootArg);
  const pkgFile = path.join(root, 'package.json');
  const pkg = fs.existsSync(pkgFile) ? JSON.parse(fs.readFileSync(pkgFile, 'utf8')) : {};
  const deps: Record<string, string> = { ...pkg.peerDependencies, ...pkg.devDependencies, ...pkg.dependencies };
  const req = createRequire(pkgFile);
  const resolve = (name: string) => {
    try {
      return req.resolve(name);
    } catch {
      return null;
    }
  };
  // packages with an `exports` map often hide ./package.json (next-intl v4, @tailwindcss/postcss), and
  // ESM-only ones have no require entry: read the version from node_modules or the resolved entry instead
  const installed = (name: string) => {
    const candidates = [resolve(`${name}/package.json`), path.join(root, 'node_modules', name, 'package.json')];
    const entry = resolve(name);
    if (entry) {
      let dir = path.dirname(entry);
      for (let i = 0; i < 6 && dir !== path.dirname(dir); i++, dir = path.dirname(dir))
        candidates.push(path.join(dir, 'package.json'));
    }
    for (const file of candidates) {
      if (!file || !fs.existsSync(file)) continue;
      try {
        const json = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (json.name === name && json.version) return json.version as string;
      } catch {}
    }
    return null;
  };
  const reactVersion = installed('react');
  const aliases = tsconfigAliases(root);
  return {
    root,
    deps,
    reactVersion,
    reactMajor: reactVersion ? Number(reactVersion.split('.')[0]) : 0,
    aliases,
    baseUrl: tsconfigBaseUrl(root),
    globalCss:
      entryCss(root, aliases) ?? GLOBAL_CSS.map((c) => path.join(root, c)).find((f) => fs.existsSync(f)) ?? null,
    has: (name) => Object.hasOwn(deps, name),
    installed,
    resolve,
  };
}

const LAYOUTS = [
  'src/app/layout.tsx',
  'app/layout.tsx',
  'src/app/layout.jsx',
  'app/layout.jsx',
  'src/main.tsx',
  'src/App.tsx',
];

/**
 * The providers the app wraps every page in (`<Providers>`, `<NuqsAdapter>`, `<TooltipProvider>` in the root
 * layout), outermost first, as importable references. Pieces that call useX() of an app-wide provider render inside
 * these. Props written in the layout are not copied; providers that need them fail and the retry moves on.
 */
export function layoutProviders(ctx: ProjectContext): { from: string; exportName: string }[] {
  const file = [...LAYOUTS.map((f) => path.join(ctx.root, f)), ...nestedLayouts(ctx.root)].find((f) =>
    fs.existsSync(f),
  );
  if (!file) return [];
  const src = fs.readFileSync(file, 'utf8');
  const imports = new Map<string, { spec: string; exportName: string }>();
  for (const m of src.matchAll(/import\s+([\w$]+)?\s*,?\s*(?:\{([^}]*)\})?\s*from\s*["']([^"']+)["']/g)) {
    const [, def, named, spec] = m;
    if (def) imports.set(def, { spec: spec!, exportName: 'default' });
    for (const part of (named ?? '').split(',')) {
      const [orig, local] = part
        .trim()
        .replace(/^type\s+/, '')
        .split(/\s+as\s+/);
      if (orig) imports.set((local ?? orig).trim(), { spec: spec!, exportName: orig.trim() });
    }
  }
  const out: { from: string; exportName: string }[] = [];
  const seen = new Set<string>();
  for (const m of src.matchAll(/<([A-Z][\w$]*)[\s>/]/g)) {
    const name = m[1]!;
    // a self-closing provider (`<RouterProvider router={router} />`) renders the whole app, not its children
    if (selfClosing(src, m.index!)) continue;
    if (seen.has(name)) continue;
    seen.add(name);
    const imp = imports.get(name);
    const PROVIDER = /(Provider|Providers|Adapter)$/;
    if (!imp || !(PROVIDER.test(name) || PROVIDER.test(imp.exportName))) continue;
    let from = imp.spec;
    if (from.startsWith('.')) from = path.resolve(path.dirname(file), from);
    else
      for (const a of ctx.aliases)
        if (a.find.test(from)) {
          from = from.replace(a.find, a.replacement);
          break;
        }
    out.push({ from, exportName: imp.exportName });
  }
  return out;
}

/** Whether the JSX tag starting at `at` ends with `/>` (skips braces and strings inside attributes). */
function selfClosing(src: string, at: number): boolean {
  let depth = 0;
  for (let i = at + 1; i < src.length; i++) {
    const c = src[i]!;
    if (c === '{') depth++;
    else if (c === '}') depth--;
    else if (depth === 0 && (c === '"' || c === "'")) {
      const end = src.indexOf(c, i + 1);
      if (end === -1) return false;
      i = end;
    } else if (depth === 0 && c === '>') return src[i - 1] === '/';
  }
  return false;
}
