import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { findPrismaSchemas, loadConfig, prismaEnumModule, resolveCssPackage, tsconfigAliases } from '../src';

describe('tsconfig paths to a package directory', () => {
  it('alias the package source entry, not the folder', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-alias-'));
    fs.mkdirSync(path.join(root, 'ui/src'), { recursive: true });
    fs.writeFileSync(
      path.join(root, 'ui/package.json'),
      JSON.stringify({ name: '@acme/ui', exports: { '.': { import: './dist/index.js' } } }),
    );
    fs.writeFileSync(path.join(root, 'ui/src/index.ts'), 'export const x = 1;');
    fs.mkdirSync(path.join(root, 'app'));
    fs.writeFileSync(
      path.join(root, 'app/tsconfig.json'),
      JSON.stringify({ compilerOptions: { paths: { '@acme/ui': ['../ui'] } } }),
    );
    const [a] = tsconfigAliases(path.join(root, 'app'));
    expect(a?.replacement).toBe(path.join(root, 'ui/src/index.ts'));
  });
});

describe('CSS @import of an unbuilt workspace package', () => {
  it('falls back from the dist export to src', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-css-'));
    fs.mkdirSync(path.join(root, 'node_modules/shadcn/src'), { recursive: true });
    fs.writeFileSync(
      path.join(root, 'node_modules/shadcn/package.json'),
      JSON.stringify({ name: 'shadcn', exports: { './tailwind.css': './dist/tailwind.css' } }),
    );
    fs.writeFileSync(path.join(root, 'node_modules/shadcn/src/tailwind.css'), '');
    expect(resolveCssPackage('shadcn/tailwind.css', root)).toBe(
      fs.realpathSync(path.join(root, 'node_modules/shadcn/src/tailwind.css')),
    );
    expect(resolveCssPackage('missing/x.css', root)).toBeNull();
  });
});

describe('Prisma enums without a generated client', () => {
  it('come from schema.prisma', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-prisma-'));
    fs.mkdirSync(path.join(root, '.git'));
    fs.mkdirSync(path.join(root, 'packages/db'), { recursive: true });
    fs.writeFileSync(
      path.join(root, 'packages/db/schema.prisma'),
      'model User {\n  id Int @id\n}\n\nenum Role {\n  ADMIN // full access\n  USER\n}\n',
    );
    const schemas = findPrismaSchemas(path.join(root, 'packages/db'));
    expect(schemas).toHaveLength(1);
    const mod = prismaEnumModule(schemas);
    expect(mod).toContain('export const Role = Object.freeze({ ADMIN: "ADMIN", USER: "USER" });');
    expect(mod).toContain('export const $Enums = { Role };');
  });
});

describe('config file from before the rename', () => {
  it('loads screenproof.config.ts, but screenpin.config.ts wins', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-cfg-'));
    fs.writeFileSync(path.join(root, 'package.json'), '{}');
    fs.writeFileSync(path.join(root, 'screenproof.config.json'), JSON.stringify({ env: { A: 'old' } }));
    expect((await loadConfig(root))?.config.env?.A).toBe('old');
    fs.writeFileSync(path.join(root, 'screenpin.config.json'), JSON.stringify({ env: { A: 'new' } }));
    expect((await loadConfig(root))?.config.env?.A).toBe('new');
  });
});
