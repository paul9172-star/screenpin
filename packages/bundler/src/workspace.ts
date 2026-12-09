import fs from 'node:fs';
import path from 'node:path';

const SOURCE_EXTS = [
  '',
  '.ts',
  '.tsx',
  '.mts',
  '.js',
  '.jsx',
  '.mjs',
  '/index.ts',
  '/index.tsx',
  '/index.js',
  '/index.jsx',
];

export function firstFile(base: string): string | null {
  for (const ext of SOURCE_EXTS) {
    const f = base + ext;
    try {
      if (fs.statSync(f).isFile() && !f.endsWith('.d.ts')) return f;
    } catch {}
  }
  return null;
}

/** A build-output path in package.json (`./dist/index.mjs`) mapped back to its source (`./src/index`). */
const toSource = (p: string) =>
  p.replace(/^\.?\/?(dist|build|lib|out|esm|cjs)\//, 'src/').replace(/\.(d\.)?(m|c)?[jt]sx?$/, '');

/**
 * Source entry of a workspace package for `name/sub`: the exports target or main field if it exists,
 * otherwise the same path under src/, otherwise src/<sub>/index.* conventions.
 */
export function workspaceSourceEntry(dir: string, sub: string): string | null {
  let pkg: any = {};
  try {
    pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  } catch {}
  const targets: string[] = [];
  const key = sub ? `./${sub}` : '.';
  const exp = typeof pkg.exports === 'string' && !sub ? { '.': pkg.exports } : pkg.exports;
  const pick = (v: unknown): void => {
    if (typeof v === 'string') targets.push(v);
    else if (v && typeof v === 'object')
      for (const c of ['source', 'development', 'import', 'module', 'browser', 'default', 'require', 'types'])
        if (c in (v as Record<string, unknown>)) pick((v as Record<string, unknown>)[c]);
  };
  if (exp && typeof exp === 'object') {
    if (key in exp) pick(exp[key]);
    // "./*" patterns
    for (const [k, v] of Object.entries(exp))
      if (k.endsWith('/*') && key.startsWith(k.slice(0, -1))) {
        const rest = key.slice(k.length - 1);
        const tpl: string[] = [];
        const before = targets.length;
        pick(v);
        tpl.push(...targets.splice(before));
        targets.push(...tpl.map((t) => t.replace('*', rest)));
      }
  }
  if (!sub)
    for (const f of ['source', 'module', 'main', 'types', 'typings'])
      if (typeof pkg[f] === 'string') targets.push(pkg[f]);
  for (const t of targets) {
    const direct = path.join(dir, t);
    if (fs.existsSync(direct) && !direct.endsWith('.d.ts') && fs.statSync(direct).isFile()) return direct;
    const src = firstFile(path.join(dir, toSource(t)));
    if (src) return src;
  }
  for (const base of sub ? [`src/${sub}`, sub] : ['src/index', 'index']) {
    const f = firstFile(path.join(dir, base));
    if (f) return f;
  }
  return null;
}
