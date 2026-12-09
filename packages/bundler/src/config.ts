import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { transformWithEsbuild } from 'vite';

/**
 * `screenpin.config.ts` at the project root: the escape hatch for what auto-detection cannot know,
 * modelled on Storybook's preview decorators. Every field is optional.
 */
export type ScreenpinConfig = {
  /** Global stylesheet(s), relative to the project root. Replaces the auto-detected one. */
  css?: string | string[];
  /**
   * A module whose default export wraps every component, e.g.
   * `export default ({ children, state }) => <Providers>{children}</Providers>`.
   * `state` is the UI state being rendered (default, loading, empty, error, longText).
   */
  decorator?: string;
  /** Environment values, applied over the built-in placeholders (process.env and import.meta.env). */
  env?: Record<string, string>;
  /** Replace modules: `{ '@/lib/api': './screenpin/mocks/api.ts' }` (exact import specifiers). */
  mocks?: Record<string, string>;
  /** Files to leave out, as globs relative to the project root (`src/legacy/**`). */
  exclude?: string[];
};

/** Lets a config file get types without depending on anything at runtime: `export default defineConfig({...})`. */
export const defineConfig = (c: ScreenpinConfig) => c;

export type LoadedConfig = {
  file: string;
  config: ScreenpinConfig;
  /** absolute paths derived from the config */
  css: string[];
  decorator: string | null;
  mocks: { find: RegExp; replacement: string }[];
  exclude: RegExp[];
};

const NAMES = [
  'screenpin.config.ts',
  'screenpin.config.mts',
  'screenpin.config.js',
  'screenpin.config.mjs',
  'screenpin.config.json',
  // before the rename
  'screenproof.config.ts',
  'screenproof.config.mts',
  'screenproof.config.js',
  'screenproof.config.mjs',
  'screenproof.config.json',
];

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** `src/**\/*.tsx` → RegExp over posix paths relative to the root. */
export function globToRegExp(glob: string): RegExp {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === '*' && glob[i + 1] === '*') {
      re += '.*';
      i++;
      if (glob[i + 1] === '/') i++;
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += escapeRe(c);
  }
  return new RegExp(`^${re}$`);
}

/**
 * Find and load the project's config. TypeScript configs are transpiled with esbuild (through Vite) into a
 * temporary module next to node_modules so their imports resolve like the project's own.
 */
export async function loadConfig(root: string): Promise<LoadedConfig | null> {
  const file = NAMES.map((n) => path.join(root, n)).find((f) => fs.existsSync(f));
  if (!file) return null;
  let config: ScreenpinConfig;
  if (file.endsWith('.json')) {
    config = JSON.parse(fs.readFileSync(file, 'utf8'));
  } else {
    const src = fs.readFileSync(file, 'utf8');
    let code = src;
    if (/\.m?ts$/.test(file)) code = (await transformWithEsbuild(src, file, { loader: 'ts', format: 'esm' })).code;
    // `import { defineConfig } from 'screenpin'` is only for types; give it a local stand-in
    code = code.replace(
      /import\s*\{\s*defineConfig\s*\}\s*from\s*["'](?:screenpin|screenproof|@screen(?:pin|proof)\/[\w-]+)(?:\/config)?["'];?/g,
      'const defineConfig = (c) => c;',
    );
    const dir = path.join(root, 'node_modules', '.screenpin');
    fs.mkdirSync(dir, { recursive: true });
    const tmp = path.join(dir, `config.${createHash('sha1').update(code).digest('hex').slice(0, 10)}.mjs`);
    fs.writeFileSync(tmp, code);
    const mod: any = await import(pathToFileURL(tmp).href);
    config = (mod.default ?? mod) as ScreenpinConfig;
  }
  const abs = (p: string) => (path.isAbsolute(p) ? p : path.resolve(root, p));
  const css = (Array.isArray(config.css) ? config.css : config.css ? [config.css] : []).map(abs);
  for (const f of css) if (!fs.existsSync(f)) throw new Error(`screenpin 설정의 css 파일이 없습니다: ${f}`);
  const decorator = config.decorator ? abs(config.decorator) : null;
  if (
    decorator &&
    !fs.existsSync(decorator) &&
    !['.tsx', '.ts', '.jsx', '.js'].some((e) => fs.existsSync(decorator + e))
  )
    throw new Error(`screenpin 설정의 decorator 파일이 없습니다: ${decorator}`);
  return {
    file,
    config,
    css,
    decorator,
    mocks: Object.entries(config.mocks ?? {}).map(([spec, target]) => ({
      find: new RegExp(`^${escapeRe(spec)}$`),
      replacement: target.startsWith('.') || path.isAbsolute(target) ? abs(target) : target,
    })),
    exclude: (config.exclude ?? []).map(globToRegExp),
  };
}
