import fs from 'node:fs';
import path from 'node:path';
import type { Plugin } from 'vite';

const VIRTUAL = '\0screenproof:prisma-client';
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.next', '.turbo', 'coverage']);

/** schema.prisma files in the repository (multi-file schemas included), searched a few levels deep. */
export function findPrismaSchemas(root: string): string[] {
  let top = root;
  for (let d = root; ; ) {
    if (fs.existsSync(path.join(d, '.git')) || fs.existsSync(path.join(d, 'pnpm-workspace.yaml'))) {
      top = d;
      break;
    }
    const up = path.dirname(d);
    if (up === d) break;
    d = up;
  }
  const out: string[] = [];
  const walk = (dir: string, depth: number) => {
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.isDirectory()) {
        if (depth < 5 && !SKIP_DIRS.has(e.name)) walk(path.join(dir, e.name), depth + 1);
      } else if (e.name.endsWith('.prisma')) out.push(path.join(dir, e.name));
    }
  };
  walk(top, 0);
  return out.sort();
}

/** `enum Role { ADMIN USER }` blocks → `export const Role = { ADMIN: 'ADMIN', … }`. */
export function prismaEnumModule(schemas: string[]): string {
  const enums = new Map<string, string[]>();
  for (const file of schemas) {
    const src = fs.readFileSync(file, 'utf8').replace(/\/\/.*$/gm, '');
    for (const m of src.matchAll(/^\s*enum\s+(\w+)\s*\{([^}]*)\}/gm)) {
      const values = m[2]!
        .split('\n')
        .map((l) => /^\s*(\w+)/.exec(l)?.[1])
        .filter((v): v is string => !!v);
      enums.set(m[1]!, values);
    }
  }
  const lines = [...enums].map(
    ([name, values]) =>
      `export const ${name} = Object.freeze({ ${values.map((v) => `${v}: ${JSON.stringify(v)}`).join(', ')} });`,
  );
  return [
    '// screenproof: generated Prisma client was missing, so enums come from schema.prisma',
    ...lines,
    `export const $Enums = { ${[...enums.keys()].join(', ')} };`,
    'class Decimal { constructor(v) { this.v = v; } toString() { return String(this.v); } toNumber() { return Number(this.v); } toFixed(d) { return Number(this.v).toFixed(d); } }',
    "export const Prisma = { Decimal, DbNull: 'DbNull', JsonNull: 'JsonNull', AnyNull: 'AnyNull', sql: () => ({}), join: () => ({}) };",
    "export class PrismaClient { constructor() { throw new Error('PrismaClient은 브라우저에서 쓸 수 없습니다'); } }",
    'export default { Prisma, PrismaClient, $Enums };',
  ].join('\n');
}

/** True when `prisma generate` has not run: @prisma/client is installed but .prisma/client is not. */
function clientMissing(root: string): boolean {
  for (let d = root; ; ) {
    const pkg = path.join(d, 'node_modules/@prisma/client');
    if (fs.existsSync(pkg)) {
      const real = fs.realpathSync(pkg);
      return !fs.existsSync(path.join(real, '../../.prisma/client/index-browser.js'));
    }
    const up = path.dirname(d);
    if (up === d) return false;
    d = up;
  }
}

/**
 * Prisma enums (`Role.ADMIN`) are runtime values from a generated client that most checkouts never build.
 * When it is missing, serve the enums straight from schema.prisma.
 */
export function prismaEnumPlugin(root: string): Plugin {
  let missing: boolean | null = null;
  return {
    name: 'screenproof:prisma-enums',
    enforce: 'pre',
    resolveId(source) {
      if (
        source !== '@prisma/client' &&
        !source.startsWith('@prisma/client/index-browser') &&
        !source.startsWith('.prisma/client')
      )
        return null;
      missing ??= clientMissing(root);
      return missing ? VIRTUAL : null;
    },
    load(id) {
      return id === VIRTUAL ? prismaEnumModule(findPrismaSchemas(root)) : null;
    },
  };
}
