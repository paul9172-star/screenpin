import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { canonical } from '@screenproof/core';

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

export function tsconfigAliases(root: string): Alias[] {
  for (const name of ['tsconfig.json', 'jsconfig.json']) {
    const file = path.join(root, name);
    if (!fs.existsSync(file)) continue;
    const co = readJsonLoose(file).compilerOptions ?? {};
    const base = path.resolve(root, co.baseUrl ?? '.');
    const aliases: Alias[] = [];
    for (const [key, targets] of Object.entries<string[]>(co.paths ?? {})) {
      const first = targets[0];
      if (!first) continue;
      const target = path.resolve(base, first);
      if (key.endsWith('/*')) {
        aliases.push({
          find: new RegExp(`^${escapeRe(key.slice(0, -1))}(.*)$`),
          replacement: `${target.replace(/\*$/, '')}$1`,
        });
      } else {
        aliases.push({ find: new RegExp(`^${escapeRe(key)}$`), replacement: target });
      }
    }
    return aliases;
  }
  return [];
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
  const installed = (name: string) => {
    const p = resolve(`${name}/package.json`);
    return p ? (JSON.parse(fs.readFileSync(p, 'utf8')).version as string) : null;
  };
  const reactVersion = installed('react');
  return {
    root,
    deps,
    reactVersion,
    reactMajor: reactVersion ? Number(reactVersion.split('.')[0]) : 0,
    aliases: tsconfigAliases(root),
    baseUrl: tsconfigBaseUrl(root),
    globalCss: GLOBAL_CSS.map((c) => path.join(root, c)).find((f) => fs.existsSync(f)) ?? null,
    has: (name) => Object.hasOwn(deps, name),
    installed,
    resolve,
  };
}
