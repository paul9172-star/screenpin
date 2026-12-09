// Local viewer with in-memory R2 and SQLite standing in for D1.
//   pnpm --filter @screenpin/viewer dev -- --from <.pr-artifact folder> [--port 8787] [--repo owner/name] [--pr 1]
// Uploads the folder through the real upload API, then prints the viewer link. GitHub comments are logged.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { createHandler } from '../src/worker';
import { testEnv } from '../test/fakes';

const { values } = parseArgs({
  options: {
    from: { type: 'string' },
    port: { type: 'string', default: '8787' },
    repo: { type: 'string', default: 'local/dev' },
    pr: { type: 'string', default: '1' },
  },
});
const port = Number(values.port);
const origin = `http://localhost:${port}`;
const fakeGitHub = (async (url: string, init: RequestInit) => {
  console.log(`\n[GitHub] POST ${url}\n${JSON.parse(String(init.body)).body}\n`);
  return new Response(JSON.stringify({ id: Math.floor(Math.random() * 1e6) }), { status: 201 });
}) as unknown as typeof fetch;
const env = testEnv({ GITHUB_TOKEN: 'dev', PUBLIC_ORIGIN: origin });
const handle = createHandler({ fetch: fakeGitHub });

const server = http.createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const body = chunks.length ? Buffer.concat(chunks) : undefined;
  const r = await handle(
    new Request(`${origin}${req.url}`, {
      method: req.method,
      headers: req.headers as HeadersInit,
      body: body && req.method !== 'GET' ? body : undefined,
    }),
    env,
  );
  res.writeHead(r.status, Object.fromEntries(r.headers));
  res.end(Buffer.from(await r.arrayBuffer()));
});

server.listen(port, async () => {
  console.log(`viewer dev server: ${origin}`);
  if (!values.from) return;
  const dir = path.resolve(values.from);
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  const auth = { authorization: `Bearer ${env.UPLOAD_TOKEN}` };
  const { runId } = (await (
    await fetch(`${origin}/api/runs`, {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ repo: values.repo, pr: Number(values.pr), sha: manifest.head_sha ?? 'dev' }),
    })
  ).json()) as { runId: string };
  const walk = (d: string): string[] =>
    fs
      .readdirSync(d, { withFileTypes: true })
      .flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
  let n = 0;
  for (const f of walk(path.join(dir, 'components'))) {
    const rel = path.relative(dir, f).split(path.sep).join('/');
    const r = await fetch(`${origin}/api/runs/${runId}/files/${rel}`, {
      method: 'PUT',
      headers: auth,
      body: fs.readFileSync(f),
    });
    if (r.ok) n++;
  }
  const { viewerUrl } = (await (
    await fetch(`${origin}/api/runs/${runId}/complete`, {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ manifest }),
    })
  ).json()) as { viewerUrl: string };
  console.log(`uploaded ${n} files\nVIEWER ${viewerUrl}`);
});
