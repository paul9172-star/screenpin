import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { configDraft, detectNode, detectPm, init, workflowYaml } from '../src/init';

describe('workflowYaml', () => {
  it('matches the documented template for a plain npm app', () => {
    const doc = fs.readFileSync(path.join(__dirname, '../../docs/workflows/screenpin.yml'), 'utf8');
    expect(workflowYaml({ root: '.', paths: ['app', 'src', 'design-system'], node: '22', pm: 'npm' })).toBe(doc);
  });
  it('passes the app folder and installs with the repo package manager', () => {
    const y = workflowYaml({ root: 'apps/web', paths: ['apps/web/app', 'packages'], node: '20', pm: 'pnpm' });
    expect(y).toContain('root: apps/web');
    expect(y).toContain('pnpm/action-setup@v4');
    expect(y).toContain('pnpm install --frozen-lockfile --ignore-scripts');
    expect(y).toContain('- "packages/**"');
    expect(y).toContain('- "apps/web/screenpin.config.*"');
    // secrets live only in the publish job, which never runs the PR's code
    const publishJob = y.indexOf('\n  publish:');
    expect(publishJob).toBeGreaterThan(y.indexOf('mode: render'));
    expect(y.indexOf('secrets.')).toBeGreaterThan(publishJob);
  });
});

describe('detection', () => {
  it('finds the lockfile up to the git root and the Node version', () => {
    const top = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-init-'));
    const app = path.join(top, 'apps/web');
    fs.mkdirSync(app, { recursive: true });
    fs.writeFileSync(path.join(top, 'pnpm-lock.yaml'), '');
    fs.writeFileSync(path.join(top, '.nvmrc'), 'v20.11.1\n');
    expect(detectPm(app, top)).toBe('pnpm');
    expect(detectNode(app, top)).toBe('20');
  });
  it('defaults to npm and Node 22', () => {
    const top = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-init-'));
    fs.writeFileSync(path.join(top, 'package.json'), '{}');
    expect(detectPm(top, top)).toBe('npm');
    expect(detectNode(top, top)).toBe('22');
  });
});

describe('init', () => {
  it('writes both files once and leaves existing ones alone', async () => {
    const top = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-init-'));
    execFileSync('git', ['init', '-q'], { cwd: top });
    fs.writeFileSync(path.join(top, 'package.json'), JSON.stringify({ dependencies: { react: '19.0.0' } }));
    fs.writeFileSync(path.join(top, 'package-lock.json'), '{}');
    fs.mkdirSync(path.join(top, 'src'));
    const log = console.log;
    console.log = () => {};
    try {
      expect(await init({ root: top })).toBe(0);
      const wf = path.join(top, '.github/workflows/screenpin.yml');
      expect(fs.readFileSync(wf, 'utf8')).toContain('- "src/**"');
      expect(fs.existsSync(path.join(top, 'screenpin.config.ts'))).toBe(true);
      fs.writeFileSync(wf, 'mine');
      await init({ root: top });
      expect(fs.readFileSync(wf, 'utf8')).toBe('mine');
    } finally {
      console.log = log;
    }
  });
  it('drafts a config that is valid as a module with every field commented out', () => {
    const d = configDraft({ css: 'app/globals.css', providers: ['ThemeProvider'], framework: 'Next.js' });
    expect(d).toContain('export default {');
    expect(d).toContain('ThemeProvider');
    expect(d.split('\n').filter((l) => /^\s+\w+:/.test(l))).toEqual([]);
  });
});
