import fs from 'node:fs';
import path from 'node:path';

/**
 * Upload a run's artifacts to the hosted viewer (apps/viewer) and return the member link for the PR comment.
 * Only `components/**` (bundles and screenshots) and the manifest leave the runner.
 */
export async function uploadRun(o: {
  api: string;
  token: string;
  repo: string;
  pr: number;
  sha: string;
  outRoot: string;
  manifest: unknown;
  concurrency?: number;
  /** shorten the viewer link life (default: viewer LINK_TTL_DAYS) */
  linkDays?: number;
  linkHours?: number;
  /** optional password gate for the viewer link; sent once over HTTPS, stored only as a hash */
  linkPassword?: string;
  fetchImpl?: typeof fetch;
}): Promise<{ viewerUrl: string; files: number; bytes: number }> {
  const f = o.fetchImpl ?? fetch;
  const api = o.api.replace(/\/$/, '');
  const auth = { authorization: `Bearer ${o.token}` };
  const call = async (url: string, init: RequestInit) => {
    const res = await f(url, init);
    if (!res.ok) throw new Error(`뷰어 업로드 실패 ${res.status}: ${(await res.text()).slice(0, 200)}`);
    return res;
  };

  const created = (await (
    await call(`${api}/api/runs`, {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({
        repo: o.repo,
        pr: o.pr,
        sha: o.sha,
        ...(o.linkDays ? { expiresInDays: o.linkDays } : {}),
        ...(o.linkHours ? { expiresInHours: o.linkHours } : {}),
        ...(o.linkPassword ? { password: o.linkPassword } : {}),
      }),
    })
  ).json()) as { runId: string };

  const root = path.join(o.outRoot, 'components');
  const walk = (d: string): string[] =>
    fs.existsSync(d)
      ? fs
          .readdirSync(d, { withFileTypes: true })
          // regular files only: a symlink in a PR-built artifact could point anywhere on the runner
          .flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : e.isFile() ? [path.join(d, e.name)] : []))
      : [];
  const files = walk(root);
  let bytes = 0;
  let next = 0;
  const worker = async () => {
    while (next < files.length) {
      const file = files[next++]!;
      const rel = path.relative(o.outRoot, file).split(path.sep).map(encodeURIComponent).join('/');
      const data = fs.readFileSync(file);
      bytes += data.byteLength;
      await call(`${api}/api/runs/${created.runId}/files/${rel}`, { method: 'PUT', headers: auth, body: data });
    }
  };
  await Promise.all(Array.from({ length: Math.min(o.concurrency ?? 6, files.length || 1) }, worker));

  const done = (await (
    await call(`${api}/api/runs/${created.runId}/complete`, {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ manifest: o.manifest }),
    })
  ).json()) as { viewerUrl: string };
  return { viewerUrl: done.viewerUrl, files: files.length, bytes };
}
