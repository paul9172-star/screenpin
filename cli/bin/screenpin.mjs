#!/usr/bin/env node
// Prefer the bundled build (plain node, as published). From a source checkout without a build, fall back to tsx.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.join(here, '../dist/index.mjs');
if (fs.existsSync(dist)) {
  await import(pathToFileURL(dist).href);
} else {
  const require = createRequire(import.meta.url);
  const tsx = require.resolve('tsx/cli');
  const res = spawnSync(process.execPath, [tsx, path.join(here, '../src/index.ts'), ...process.argv.slice(2)], {
    stdio: 'inherit',
  });
  process.exit(res.status ?? 1);
}
