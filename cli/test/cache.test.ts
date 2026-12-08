import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Project } from 'ts-morph';
import { describe, expect, it } from 'vitest';
import { cacheKey, restore, store } from '../src/cache';

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-cache-'));
  fs.writeFileSync(path.join(root, 'package.json'), '{}');
  fs.mkdirSync(path.join(root, 'src'));
  fs.writeFileSync(path.join(root, 'src/util.ts'), 'export const label = "a";');
  fs.writeFileSync(path.join(root, 'src/A.tsx'), "import { label } from './util';\nexport const A = () => label;");
  return root;
}
const key = (root: string) => {
  const p = new Project({ compilerOptions: { allowJs: true, jsx: 1 } });
  const sf = p.addSourceFileAtPath(path.join(root, 'src/A.tsx'));
  p.resolveSourceFileDependencies();
  return cacheKey({ version: '0.1.0', id: 'A', exportName: 'A', sf, projectRoot: root, extraFiles: [] });
};

describe('bundle cache', () => {
  it('keeps the key while nothing changes and changes it when an imported module changes', () => {
    const root = setup();
    const k1 = key(root);
    expect(key(root)).toBe(k1);
    fs.writeFileSync(path.join(root, 'src/util.ts'), 'export const label = "b";');
    expect(key(root)).not.toBe(k1);
  });

  it('changes the key when the lockfile changes', () => {
    const root = setup();
    const k1 = key(root);
    fs.writeFileSync(path.join(root, 'pnpm-lock.yaml'), 'lockfileVersion: 9');
    expect(key(root)).not.toBe(k1);
  });

  it('stores and restores an artifact with its metadata', () => {
    const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-cache-dir-'));
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-cache-out-'));
    fs.writeFileSync(path.join(out, 'index.html'), '<html></html>');
    fs.mkdirSync(path.join(out, 'shots'));
    fs.writeFileSync(path.join(out, 'shots/default.png'), 'x');
    const meta = { bundle: { bytes: 13, ms: 5 }, warnings: [], render: { checked: true, states: [] } };
    store(cache, 'k', out, meta);
    const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-cache-dest-'));
    expect(restore(cache, 'k', dest)).toEqual(meta);
    expect(fs.existsSync(path.join(dest, 'shots/default.png'))).toBe(true);
    expect(fs.existsSync(path.join(dest, 'meta.json'))).toBe(false);
    expect(restore(cache, 'missing', dest)).toBeNull();
  });
});
