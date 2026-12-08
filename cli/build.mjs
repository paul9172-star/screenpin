// Bundle the CLI and the workspace packages into one Node ESM file (cli/dist/index.mjs).
// Third-party dependencies stay external and are installed with the package.
// Running the built file with plain node matters: under tsx, tsx's module hooks also intercept files the
// user's project loads at build time (e.g. a Tailwind `@plugin './hero.ts'`) and broke them.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const deps = new Set();
for (const pkg of ['cli', 'packages/core', 'packages/bundler', 'packages/github']) {
  const json = JSON.parse(fs.readFileSync(path.join(root, pkg, 'package.json'), 'utf8'));
  for (const d of Object.keys({ ...json.dependencies, ...json.peerDependencies }))
    if (!d.startsWith('@screenproof/')) deps.add(d);
}

await build({
  entryPoints: [path.join(here, 'src/index.ts')],
  outfile: path.join(here, 'dist/index.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  sourcemap: true,
  external: [...deps].flatMap((d) => [d, `${d}/*`]),
  banner: {
    js: "import { createRequire as __spCreateRequire } from 'node:module'; const require = __spCreateRequire(import.meta.url);",
  },
  logLevel: 'warning',
});
console.log('built cli/dist/index.mjs');
