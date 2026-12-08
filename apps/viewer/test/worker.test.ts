import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { signToken, verifyToken } from '../src/token';
import { ARTIFACT_CSP, createHandler, safeArtifactPath } from '../src/worker';
import { hasSqlite, testEnv } from './fakes';

const BASE = 'https://viewer.test';
const up = { authorization: 'Bearer upload-secret', 'content-type': 'application/json' };
const MANIFEST = {
  components: [
    {
      id: 'EmptyCart',
      display_name: 'EmptyCart',
      file: 'src/EmptyCart.tsx',
      status: 'ready',
      bundle: { path: 'components/EmptyCart/index.html' },
      props_schema: { big: true },
    },
  ],
  checklist: [],
};

async function uploadedRun(env = testEnv(), handle = createHandler()) {
  const created = await handle(
    new Request(`${BASE}/api/runs`, {
      method: 'POST',
      headers: up,
      body: JSON.stringify({ repo: 'acme/shop', pr: 7, sha: 'abc1234def' }),
    }),
    env,
  );
  expect(created.status).toBe(201);
  const { runId } = (await created.json()) as { runId: string };
  const put = await handle(
    new Request(`${BASE}/api/runs/${runId}/files/components/EmptyCart/index.html`, {
      method: 'PUT',
      headers: { authorization: up.authorization },
      body: '<p>hi</p>',
    }),
    env,
  );
  expect(put.status).toBe(200);
  const done = await handle(
    new Request(`${BASE}/api/runs/${runId}/complete`, {
      method: 'POST',
      headers: up,
      body: JSON.stringify({ manifest: MANIFEST }),
    }),
    env,
  );
  const { viewerUrl } = (await done.json()) as { viewerUrl: string };
  const member = new URL(viewerUrl).searchParams.get('t')!;
  return { env, handle, runId, viewerUrl, member };
}
const get = (handle: ReturnType<typeof createHandler>, env: ReturnType<typeof testEnv>, p: string, t?: string) =>
  handle(new Request(`${BASE}${p}${t ? `${p.includes('?') ? '&' : '?'}t=${encodeURIComponent(t)}` : ''}`), env);
const post = (
  handle: ReturnType<typeof createHandler>,
  env: ReturnType<typeof testEnv>,
  p: string,
  t: string,
  body: unknown,
) =>
  handle(
    new Request(`${BASE}${p}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${t}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
    env,
  );

describe.skipIf(!hasSqlite)('upload', () => {
  it('rejects a missing or wrong upload token', async () => {
    const env = testEnv();
    const res = await createHandler()(new Request(`${BASE}/api/runs`, { method: 'POST', body: '{}' }), env);
    expect(res.status).toBe(401);
  });

  it('only accepts files under components/ and no path traversal', () => {
    expect(safeArtifactPath('components/A/index.html')).toBe('components/A/index.html');
    expect(safeArtifactPath('components/../manifest.json')).toBeNull();
    expect(safeArtifactPath('components/%2e%2e/x')).toBeNull();
    expect(safeArtifactPath('../../etc/passwd')).toBeNull();
  });

  it('refuses repos outside ALLOWED_REPOS', async () => {
    const env = testEnv({ ALLOWED_REPOS: 'acme/other' });
    const res = await createHandler()(
      new Request(`${BASE}/api/runs`, {
        method: 'POST',
        headers: up,
        body: JSON.stringify({ repo: 'acme/shop', pr: 1, sha: 'x' }),
      }),
      env,
    );
    expect(res.status).toBe(403);
  });
});

describe.skipIf(!hasSqlite)('viewer access', () => {
  it('serves the page and manifest with a member link, without props schemas', async () => {
    const { env, handle, runId, member } = await uploadedRun();
    const page = await get(handle, env, `/r/${runId}`, member);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('data-ok="true"');
    expect(page.headers.get('x-robots-tag')).toBe('noindex');
    const data = (await (await get(handle, env, `/api/runs/${runId}`, member)).json()) as any;
    expect(data.scope).toBe('member');
    expect(data.manifest.components[0].props_schema).toBeUndefined();
    expect(data.fileToken).toBeTruthy();
  });

  it('serves artifacts only with a file token, sandboxed by CSP', async () => {
    const { env, handle, runId, member } = await uploadedRun();
    const { fileToken } = (await (await get(handle, env, `/api/runs/${runId}`, member)).json()) as any;
    const art = await get(handle, env, `/a/${runId}/components/EmptyCart/index.html`, fileToken);
    expect(art.status).toBe(200);
    expect(await art.text()).toBe('<p>hi</p>');
    expect(art.headers.get('content-security-policy')).toBe(ARTIFACT_CSP);
    expect(ARTIFACT_CSP).toContain('sandbox allow-scripts');
    expect(ARTIFACT_CSP).toContain("connect-src 'none'");
    expect((await get(handle, env, `/a/${runId}/components/EmptyCart/index.html`, member)).status).toBe(401);
  });

  it('rejects tampered, expired and other-run tokens', async () => {
    const { env, handle, runId, member } = await uploadedRun();
    expect((await get(handle, env, `/api/runs/${runId}`, `${member}x`)).status).toBe(401);
    const expired = await signToken(env.SIGNING_KEY, { r: runId, s: 'member', e: Math.floor(Date.now() / 1000) - 10 });
    expect((await get(handle, env, `/api/runs/${runId}`, expired)).status).toBe(401);
    const other = await signToken(env.SIGNING_KEY, {
      r: 'f'.repeat(32),
      s: 'member',
      e: Math.floor(Date.now() / 1000) + 60,
    });
    expect((await get(handle, env, `/api/runs/${runId}`, other)).status).toBe(401);
    expect(await verifyToken('another-key', member)).toBeNull();
  });
});

describe.skipIf(!hasSqlite)('pins and review', () => {
  it('stores a pin and posts it to the PR with coordinates, state and author', async () => {
    const calls: { url: string; body: any }[] = [];
    const fakeFetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init.body)) });
      return new Response(JSON.stringify({ id: 4242 }), { status: 201 });
    }) as unknown as typeof fetch;
    const env = testEnv({ GITHUB_TOKEN: 'gh-token' });
    const { handle, runId, member } = await uploadedRun(env, createHandler({ fetch: fakeFetch }));
    const bad = await post(handle, env, `/api/runs/${runId}/pins`, member, {
      componentId: 'EmptyCart',
      state: 'empty',
      viewport: 375,
      x: 140,
      y: 10,
      body: 'x',
      author: '김기획',
    });
    expect(bad.status).toBe(400);
    const res = await post(handle, env, `/api/runs/${runId}/pins`, member, {
      componentId: 'EmptyCart',
      state: 'empty',
      viewport: 375,
      x: 42.1,
      y: 63.5,
      body: '여기 CTA가 없어요',
      author: '김기획',
    });
    expect(res.status).toBe(201);
    const { pin } = (await res.json()) as any;
    expect(pin.sync_state).toBe('synced');
    expect(calls[0]!.url).toBe('https://api.github.com/repos/acme/shop/issues/7/comments');
    expect(calls[0]!.body.body).toContain('📍 **김기획** (member, via Screenproof)');
    expect(calls[0]!.body.body).toContain('pin 42.1%, 63.5% · state=empty · viewport=375 · sha=abc1234');
    const list = (await (await get(handle, env, `/api/runs/${runId}/pins`, member)).json()) as any;
    expect(list.pins).toHaveLength(1);
    expect(list.pins[0].body).toBe('여기 CTA가 없어요');
  });

  it('keeps pins local when GitHub is not configured', async () => {
    const { env, handle, runId, member } = await uploadedRun();
    const res = await post(handle, env, `/api/runs/${runId}/pins`, member, {
      componentId: 'EmptyCart',
      state: 'default',
      viewport: 1280,
      x: 1,
      y: 2,
      body: 'ok',
      author: 'a',
    });
    expect(((await res.json()) as any).pin.sync_state).toBe('local');
  });

  it('lets members invite guests; guests pin as guests but cannot invite', async () => {
    const { env, handle, runId, member } = await uploadedRun();
    const { url } = (await (
      await post(handle, env, `/api/runs/${runId}/guest-links`, member, { days: 3, name: '박디자인' })
    ).json()) as any;
    const guest = new URL(url).searchParams.get('t')!;
    const g = (await (await get(handle, env, `/api/runs/${runId}`, guest)).json()) as any;
    expect(g.scope).toBe('guest');
    expect(g.name).toBe('박디자인');
    expect((await post(handle, env, `/api/runs/${runId}/guest-links`, guest, {})).status).toBe(403);
    const pin = (await (
      await post(handle, env, `/api/runs/${runId}/pins`, guest, {
        componentId: 'EmptyCart',
        state: 'error',
        viewport: 375,
        x: 5,
        y: 5,
        body: '에러 문구가 딱딱해요',
      })
    ).json()) as any;
    expect(pin.pin.author).toBe('박디자인');
    expect(pin.pin.author_kind).toBe('guest');
  });

  it('posts a verdict as a comment that says it is not a GitHub approval', async () => {
    let body = '';
    const fakeFetch = (async (_u: string, init: RequestInit) => {
      body = JSON.parse(String(init.body)).body;
      return new Response(JSON.stringify({ id: 1 }), { status: 201 });
    }) as unknown as typeof fetch;
    const env = testEnv({ GITHUB_TOKEN: 'gh' });
    const { handle, runId, member } = await uploadedRun(env, createHandler({ fetch: fakeFetch }));
    expect(
      (await post(handle, env, `/api/runs/${runId}/verdict`, member, { verdict: 'approve', author: '김기획' })).status,
    ).toBe(200);
    expect(body).toContain('승인 의사');
    expect(body).toContain('GitHub 승인(Approve)으로 집계되지 않아요');
  });
});

describe('ui assets', () => {
  it('are regenerated from app.js and app.css', () => {
    execFileSync('node', [path.join(__dirname, '../scripts/build-ui.mjs'), '--check']);
  });
});
