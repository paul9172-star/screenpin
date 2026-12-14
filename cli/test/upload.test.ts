import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { uploadRun } from '../src/upload';

describe('uploadRun', () => {
  it('creates a run, uploads only components/** and completes with the manifest', async () => {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-up-'));
    fs.mkdirSync(path.join(out, 'components/A/shots'), { recursive: true });
    fs.writeFileSync(path.join(out, 'components/A/index.html'), '<p>a</p>');
    fs.writeFileSync(path.join(out, 'components/A/shots/default.png'), 'png');
    fs.writeFileSync(path.join(out, 'manifest.json'), '{}');
    fs.writeFileSync(path.join(out, 'comment.md'), 'x');
    const calls: { method: string; url: string; auth: string; body?: string }[] = [];
    const fakeFetch = (async (url: string, init: RequestInit) => {
      calls.push({
        method: String(init.method),
        url,
        auth: String((init.headers as Record<string, string>).authorization),
        body: typeof init.body === 'string' ? init.body : undefined,
      });
      if (url.endsWith('/api/runs')) return new Response(JSON.stringify({ runId: 'r1' }), { status: 201 });
      if (url.endsWith('/complete')) return new Response(JSON.stringify({ viewerUrl: 'https://v.test/r/r1?t=abc' }));
      return new Response('{"ok":true}');
    }) as unknown as typeof fetch;
    const res = await uploadRun({
      api: 'https://v.test/',
      token: 'tok',
      repo: 'a/b',
      pr: 3,
      sha: 's',
      outRoot: out,
      manifest: { components: [] },
      linkHours: 12,
      linkPassword: 'pw-1234',
      fetchImpl: fakeFetch,
    });
    expect(res).toEqual({ viewerUrl: 'https://v.test/r/r1?t=abc', files: 2, bytes: 11 });
    const puts = calls
      .filter((c) => c.method === 'PUT')
      .map((c) => c.url)
      .sort();
    expect(puts).toEqual([
      'https://v.test/api/runs/r1/files/components/A/index.html',
      'https://v.test/api/runs/r1/files/components/A/shots/default.png',
    ]);
    expect(calls.every((c) => c.auth === 'Bearer tok')).toBe(true);
  });

  it('throws with the server message on failure', async () => {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-up-'));
    const fakeFetch = (async () => new Response('{"error":"bad token"}', { status: 401 })) as unknown as typeof fetch;
    await expect(
      uploadRun({
        api: 'https://v.test',
        token: 'x',
        repo: 'a/b',
        pr: 1,
        sha: 's',
        outRoot: out,
        manifest: {},
        fetchImpl: fakeFetch,
      }),
    ).rejects.toThrow('401');
  });
});
