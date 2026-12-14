import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { LIMITS, STALE_UPLOAD_MS, cleanup } from '../src/limits';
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

describe.skipIf(!hasSqlite)('upload auth is bound to a repo', () => {
  const create = (env: ReturnType<typeof testEnv>, token: string, repo: string) =>
    createHandler()(
      new Request(`${BASE}/api/runs`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ repo, pr: 1, sha: 'abc' }),
      }),
      env,
    );

  it('refuses the shared token when no repo is allowed', async () => {
    expect((await create(testEnv({ ALLOWED_REPOS: '' }), 'upload-secret', 'acme/shop')).status).toBe(403);
  });

  it('a per-repo token works only for its repo', async () => {
    const env = testEnv({ UPLOAD_TOKENS: 'acme/shop=shop-tok,acme/blog=blog-tok', ALLOWED_REPOS: '' });
    expect((await create(env, 'shop-tok', 'acme/shop')).status).toBe(201);
    expect((await create(env, 'shop-tok', 'acme/blog')).status).toBe(401);
    // the shared token cannot stand in for a repo that has its own
    expect((await create(env, 'upload-secret', 'acme/shop')).status).toBe(401);
  });

  it('a run cannot be completed twice', async () => {
    const { env, handle, runId } = await uploadedRun();
    const again = await handle(
      new Request(`${BASE}/api/runs/${runId}/complete`, {
        method: 'POST',
        headers: up,
        body: JSON.stringify({ manifest: { components: [] } }),
      }),
      env,
    );
    expect(again.status).toBe(409);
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
    expect(calls[0]!.body.body).toContain('📍 **김기획** (member, via Screenpin)');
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
    // guests cannot post approve / request-changes comments through the bot
    expect(
      (await post(handle, env, `/api/runs/${runId}/verdict`, guest, { verdict: 'approve', author: 'x' })).status,
    ).toBe(403);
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

  it('folds guest pins into one summary comment up to the daily cap: 1 create, then edits', async () => {
    const calls: { method: string; url: string; body: any }[] = [];
    let nextId = 100;
    const fakeFetch = (async (url: string, init: RequestInit) => {
      calls.push({ method: init.method ?? 'GET', url, body: JSON.parse(String(init.body)) });
      const id = init.method === 'PATCH' ? Number(url.split('/').pop()) : nextId++;
      return new Response(JSON.stringify({ id }), { status: init.method === 'PATCH' ? 200 : 201 });
    }) as unknown as typeof fetch;
    const env = testEnv({ GITHUB_TOKEN: 'gh-token' });
    const { handle, runId, member } = await uploadedRun(env, createHandler({ fetch: fakeFetch }));
    const { url } = (await (
      await post(handle, env, `/api/runs/${runId}/guest-links`, member, { days: 3, name: '박디자인' })
    ).json()) as any;
    const guest = new URL(url).searchParams.get('t')!;
    for (let i = 1; i <= LIMITS.guestPinPostDay.max; i++) {
      const res = await post(handle, env, `/api/runs/${runId}/pins`, guest, {
        componentId: 'EmptyCart',
        state: 'default',
        viewport: 375,
        x: 5,
        y: 5,
        body: `내용-${String(i).padStart(2, '0')}`,
      });
      expect(res.status).toBe(201);
      expect(((await res.json()) as any).pin.sync_state).toBe('synced');
    }
    const creates = calls.filter((c) => c.method === 'POST');
    const edits = calls.filter((c) => c.method === 'PATCH');
    expect(creates).toHaveLength(1);
    expect(creates[0]!.url).toBe('https://api.github.com/repos/acme/shop/issues/7/comments');
    expect(edits).toHaveLength(LIMITS.guestPinPostDay.max - 1);
    expect(edits.every((c) => c.url === 'https://api.github.com/repos/acme/shop/issues/comments/100')).toBe(true);
    const last = edits[edits.length - 1]!.body.body as string;
    expect(last).toContain(`게스트 핀 ${LIMITS.guestPinPostDay.max}개`);
    expect(last).toContain(`내용-${String(LIMITS.guestPinPostDay.max).padStart(2, '0')}`);
    expect(last).toContain(`내용-${String(LIMITS.guestPinPostDay.max - 9).padStart(2, '0')}`);
    expect(last).not.toContain(`내용-${String(LIMITS.guestPinPostDay.max - 10).padStart(2, '0')}`);
    expect(last).toContain('최근 10개만 표시');
    const run = await env.DB.prepare('SELECT guest_comment_id FROM runs WHERE id = ?').bind(runId).first<any>();
    expect(run.guest_comment_id).toBe(100);
    const pins = (
      await env.DB.prepare('SELECT sync_state, github_comment_id FROM pins WHERE run_id = ?').bind(runId).all<any>()
    ).results;
    expect(pins).toHaveLength(LIMITS.guestPinPostDay.max);
    expect(pins.every((p) => p.sync_state === 'synced' && p.github_comment_id === null)).toBe(true);
  });

  it('syncs guest pins to the PR only up to the daily cap, then keeps them in the viewer', async () => {
    const methods: string[] = [];
    let nextId = 400;
    const fakeFetch = (async (url: string, init: RequestInit) => {
      methods.push(init.method ?? 'GET');
      const id = init.method === 'PATCH' ? Number(url.split('/').pop()) : nextId++;
      return new Response(JSON.stringify({ id }), { status: init.method === 'PATCH' ? 200 : 201 });
    }) as unknown as typeof fetch;
    const env = testEnv({ GITHUB_TOKEN: 'gh-token' });
    const { handle, runId, member } = await uploadedRun(env, createHandler({ fetch: fakeFetch }));
    const { url } = (await (
      await post(handle, env, `/api/runs/${runId}/guest-links`, member, { name: '누구나' })
    ).json()) as any;
    const guest = new URL(url).searchParams.get('t')!;
    const pin = async (t: string) =>
      (
        (await (
          await post(handle, env, `/api/runs/${runId}/pins`, t, {
            componentId: 'EmptyCart',
            state: 'default',
            viewport: 375,
            x: 1,
            y: 1,
            body: 'spam',
            author: 'x',
          })
        ).json()) as any
      ).pin.sync_state;
    const states = [];
    for (let i = 0; i <= LIMITS.guestPinPostDay.max; i++) states.push(await pin(guest));
    expect(states.filter((st) => st === 'synced')).toHaveLength(LIMITS.guestPinPostDay.max);
    expect(states.at(-1)).toBe('local');
    // the synced guest pins are one summary comment: 1 create + edits, never a comment each
    expect(methods.filter((m) => m === 'POST')).toHaveLength(1);
    expect(methods.filter((m) => m === 'PATCH')).toHaveLength(LIMITS.guestPinPostDay.max - 1);
    // members are not capped by the guest limit and still post individually
    expect(await pin(member)).toBe('synced');
    expect(methods.filter((m) => m === 'POST')).toHaveLength(2);
  });

  it('still posts member pins as individual comments', async () => {
    const calls: { method: string; url: string }[] = [];
    let nextId = 200;
    const fakeFetch = (async (url: string, init: RequestInit) => {
      calls.push({ method: init.method ?? 'GET', url });
      return new Response(JSON.stringify({ id: nextId++ }), { status: 201 });
    }) as unknown as typeof fetch;
    const env = testEnv({ GITHUB_TOKEN: 'gh-token' });
    const { handle, runId, member } = await uploadedRun(env, createHandler({ fetch: fakeFetch }));
    const pin = { componentId: 'EmptyCart', state: 'default', viewport: 1280, x: 1, y: 1, body: 'a', author: '김' };
    await post(handle, env, `/api/runs/${runId}/pins`, member, pin);
    await post(handle, env, `/api/runs/${runId}/pins`, member, pin);
    expect(calls.map((c) => c.method)).toEqual(['POST', 'POST']);
    const pins = (
      await env.DB.prepare('SELECT github_comment_id FROM pins WHERE run_id = ? ORDER BY rowid').bind(runId).all<any>()
    ).results;
    expect(pins.map((p) => p.github_comment_id)).toEqual([200, 201]);
  });

  it('recreates the guest summary comment when the stored one is gone (404)', async () => {
    const calls: { method: string; url: string }[] = [];
    let nextId = 300;
    let summaryDeleted = false;
    const fakeFetch = (async (url: string, init: RequestInit) => {
      calls.push({ method: init.method ?? 'GET', url });
      if (init.method === 'PATCH' && summaryDeleted)
        return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
      const id = init.method === 'PATCH' ? Number(url.split('/').pop()) : nextId++;
      return new Response(JSON.stringify({ id }), { status: init.method === 'PATCH' ? 200 : 201 });
    }) as unknown as typeof fetch;
    const env = testEnv({ GITHUB_TOKEN: 'gh-token' });
    const { handle, runId, member } = await uploadedRun(env, createHandler({ fetch: fakeFetch }));
    const { url } = (await (await post(handle, env, `/api/runs/${runId}/guest-links`, member, {})).json()) as any;
    const guest = new URL(url).searchParams.get('t')!;
    const pin = (body: string) =>
      post(handle, env, `/api/runs/${runId}/pins`, guest, {
        componentId: 'EmptyCart',
        state: 'default',
        viewport: 375,
        x: 5,
        y: 5,
        body,
        author: '게스트',
      });
    expect(((await (await pin('첫 핀')).json()) as any).pin.sync_state).toBe('synced');
    summaryDeleted = true;
    expect(((await (await pin('둘째 핀')).json()) as any).pin.sync_state).toBe('synced');
    summaryDeleted = false;
    expect(((await (await pin('셋째 핀')).json()) as any).pin.sync_state).toBe('synced');
    expect(calls.map((c) => `${c.method} ${c.url.split('/').slice(-2).join('/')}`)).toEqual([
      'POST 7/comments',
      'PATCH comments/300',
      'POST 7/comments',
      'PATCH comments/301',
    ]);
    const run = await env.DB.prepare('SELECT guest_comment_id FROM runs WHERE id = ?').bind(runId).first<any>();
    expect(run.guest_comment_id).toBe(301);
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

const del = (handle: ReturnType<typeof createHandler>, env: ReturnType<typeof testEnv>, p: string, t: string) =>
  handle(new Request(`${BASE}${p}`, { method: 'DELETE', headers: { authorization: `Bearer ${t}` } }), env);

describe.skipIf(!hasSqlite)('pilot hardening', () => {
  it('revokes a guest link at once and lists it as revoked', async () => {
    const { env, handle, runId, member } = await uploadedRun();
    const made = (await (
      await post(handle, env, `/api/runs/${runId}/guest-links`, member, { days: 7, name: '박디자인' })
    ).json()) as { id: string; url: string };
    const guest = new URL(made.url).searchParams.get('t')!;
    expect((await get(handle, env, `/api/runs/${runId}`, guest)).status).toBe(200);
    expect((await get(handle, env, `/r/${runId}`, guest)).status).toBe(200);
    // guests cannot list or revoke
    expect((await get(handle, env, `/api/runs/${runId}/guest-links`, guest)).status).toBe(403);
    expect((await del(handle, env, `/api/runs/${runId}/guest-links/${made.id}`, guest)).status).toBe(403);

    expect((await del(handle, env, `/api/runs/${runId}/guest-links/${made.id}`, member)).status).toBe(200);
    expect((await get(handle, env, `/api/runs/${runId}`, guest)).status).toBe(401);
    expect((await get(handle, env, `/r/${runId}`, guest)).status).toBe(401);
    const { links } = (await (await get(handle, env, `/api/runs/${runId}/guest-links`, member)).json()) as any;
    expect(links).toHaveLength(1);
    expect(links[0].name).toBe('박디자인');
    expect(links[0].revoked_at).toBeTypeOf('number');
    // the member link still works; revoking twice is a 404
    expect((await get(handle, env, `/api/runs/${runId}`, member)).status).toBe(200);
    expect((await del(handle, env, `/api/runs/${runId}/guest-links/${made.id}`, member)).status).toBe(404);
  });

  it('rejects guest tokens that name no guest link, even when signed', async () => {
    const { env, handle, runId } = await uploadedRun();
    const e = Math.floor(Date.now() / 1000) + 600;
    const bare = await signToken(env.SIGNING_KEY, { r: runId, s: 'guest', e });
    const madeUp = await signToken(env.SIGNING_KEY, { r: runId, s: 'guest', e, g: '0123456789abcdef' });
    expect((await get(handle, env, `/api/runs/${runId}`, bare)).status).toBe(401);
    expect((await get(handle, env, `/api/runs/${runId}`, madeUp)).status).toBe(401);
  });

  it('reuses one revocable link for PR comments', async () => {
    const fakeFetch = (async () => new Response(JSON.stringify({ id: 1 }), { status: 201 })) as unknown as typeof fetch;
    const env = testEnv({ GITHUB_TOKEN: 'gh' });
    const { handle, runId, member } = await uploadedRun(env, createHandler({ fetch: fakeFetch }));
    const pin = { componentId: 'EmptyCart', state: 'default', viewport: 1280, x: 10, y: 10, body: 'a', author: '김' };
    await post(handle, env, `/api/runs/${runId}/pins`, member, pin);
    await post(handle, env, `/api/runs/${runId}/pins`, member, pin);
    const { links } = (await (await get(handle, env, `/api/runs/${runId}/guest-links`, member)).json()) as any;
    expect(links).toHaveLength(1);
    expect(links[0].kind).toBe('pr');
  });

  it('limits pins per client per minute with 429 and Retry-After', async () => {
    let t = Date.UTC(2026, 11, 9, 3, 0, 5);
    const env = testEnv();
    const { handle, runId, member } = await uploadedRun(env, createHandler({ now: () => t }));
    const pin = { componentId: 'EmptyCart', state: 'default', viewport: 1280, x: 1, y: 1, body: 'a', author: '김' };
    for (let i = 0; i < LIMITS.pinMinute.max; i++)
      expect((await post(handle, env, `/api/runs/${runId}/pins`, member, pin)).status).toBe(201);
    const over = await post(handle, env, `/api/runs/${runId}/pins`, member, pin);
    expect(over.status).toBe(429);
    expect(Number(over.headers.get('retry-after'))).toBe(55);
    t += 60_000;
    expect((await post(handle, env, `/api/runs/${runId}/pins`, member, pin)).status).toBe(201);
  });

  it('limits new runs per repo per hour', async () => {
    const env = testEnv({ ALLOWED_REPOS: 'acme/busy' });
    const handle = createHandler();
    const create = () =>
      handle(
        new Request(`${BASE}/api/runs`, {
          method: 'POST',
          headers: up,
          body: JSON.stringify({ repo: 'acme/busy', pr: 1, sha: 'abc' }),
        }),
        env,
      );
    for (let i = 0; i < LIMITS.runHour.max; i++) expect((await create()).status).toBe(201);
    expect((await create()).status).toBe(429);
  });

  it('lets a member delete a run with its files; guests cannot', async () => {
    const { env, handle, runId, member } = await uploadedRun();
    const made = (await (await post(handle, env, `/api/runs/${runId}/guest-links`, member, {})).json()) as any;
    const guest = new URL(made.url).searchParams.get('t')!;
    expect((await del(handle, env, `/api/runs/${runId}`, guest)).status).toBe(403);
    expect((await del(handle, env, `/api/runs/${runId}`, member)).status).toBe(200);
    expect((env.ARTIFACTS as any).store.size).toBe(0);
    expect((await get(handle, env, `/api/runs/${runId}`, member)).status).toBe(404);
  });

  it('cron deletes expired runs and abandoned uploads, keeps live ones', async () => {
    const env = testEnv();
    const live = await uploadedRun(env);
    const old = await uploadedRun(env);
    await env.DB.prepare('UPDATE runs SET expires_at = ? WHERE id = ?')
      .bind(Date.now() - 1, old.runId)
      .run();
    const abandoned = await live.handle(
      new Request(`${BASE}/api/runs`, {
        method: 'POST',
        headers: up,
        body: JSON.stringify({ repo: 'acme/shop', pr: 8, sha: 'x' }),
      }),
      env,
    );
    const { runId: stale } = (await abandoned.json()) as { runId: string };
    await env.DB.prepare('UPDATE runs SET created_at = ? WHERE id = ?')
      .bind(Date.now() - STALE_UPLOAD_MS - 1, stale)
      .run();
    const r = await cleanup(env, Date.now());
    expect(r.runs).toBe(2);
    expect(r.files).toBe(2); // artifact + manifest of the expired run; the abandoned upload had none
    const ids = (await env.DB.prepare('SELECT id FROM runs').all<{ id: string }>()).results.map((x) => x.id);
    expect(ids).toEqual([live.runId]);
    const keys = [...(env.ARTIFACTS as any).store.keys()] as string[];
    expect(keys.every((k) => k.startsWith(`runs/${live.runId}/`))).toBe(true);
  });
});

describe.skipIf(!hasSqlite)('link expiry and password gate', () => {
  async function gatedRun(extra: Record<string, unknown>) {
    const env = testEnv();
    const handle = createHandler();
    const created = await handle(
      new Request(`${BASE}/api/runs`, {
        method: 'POST',
        headers: up,
        body: JSON.stringify({ repo: 'acme/shop', pr: 7, sha: 'abc', ...extra }),
      }),
      env,
    );
    expect(created.status).toBe(201);
    const { runId, expiresAt } = (await created.json()) as any;
    await handle(
      new Request(`${BASE}/api/runs/${runId}/complete`, {
        method: 'POST',
        headers: up,
        body: JSON.stringify({ manifest: MANIFEST }),
      }),
      env,
    );
    const done = await env.DB.prepare('SELECT expires_at, password_hash FROM runs WHERE id = ?')
      .bind(runId)
      .first<any>();
    return { env, handle, runId, expiresAt, row: done };
  }

  it('shortens link life per upload and clamps it', async () => {
    const before = Date.now();
    const { expiresAt, row } = await gatedRun({ expiresInHours: 2 });
    expect(expiresAt).toBeGreaterThanOrEqual(before + 2 * 3600_000);
    expect(expiresAt).toBeLessThan(before + 2 * 3600_000 + 60_000);
    expect(row.expires_at).toBe(expiresAt);
    const clamped = await gatedRun({ expiresInDays: 999 });
    expect(clamped.expiresAt - before).toBeLessThanOrEqual(90 * 86400_000 + 60_000);
  });

  it('gates member and guest links behind the password until unlocked', async () => {
    const env = testEnv();
    const handle = createHandler();
    const created = await handle(
      new Request(`${BASE}/api/runs`, {
        method: 'POST',
        headers: up,
        body: JSON.stringify({ repo: 'acme/shop', pr: 7, sha: 'abc', password: 'open-sesame' }),
      }),
      env,
    );
    const { runId, passwordProtected } = (await created.json()) as any;
    expect(passwordProtected).toBe(true);
    const row = await env.DB.prepare('SELECT password_hash FROM runs WHERE id = ?').bind(runId).first<any>();
    expect(row.password_hash).not.toContain('open-sesame');
    const done = await handle(
      new Request(`${BASE}/api/runs/${runId}/complete`, {
        method: 'POST',
        headers: up,
        body: JSON.stringify({ manifest: MANIFEST }),
      }),
      env,
    );
    const member = new URL(((await done.json()) as any).viewerUrl).searchParams.get('t')!;

    const page = await get(handle, env, `/r/${runId}`, member);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('data-locked="true"');
    const lockedRes = await get(handle, env, `/api/runs/${runId}`, member);
    expect(lockedRes.status).toBe(401);
    expect(((await lockedRes.json()) as any).locked).toBe(true);
    expect((await post(handle, env, `/api/runs/${runId}/unlock`, member, { password: 'wrong' })).status).toBe(401);

    const unlocked = (await (
      await post(handle, env, `/api/runs/${runId}/unlock`, member, { password: 'open-sesame' })
    ).json()) as any;
    expect(unlocked.token).toBeTruthy();
    expect((await get(handle, env, `/api/runs/${runId}`, unlocked.token)).status).toBe(200);
    // the original link stays locked; guest links inherit the gate
    expect((await get(handle, env, `/api/runs/${runId}`, member)).status).toBe(401);
    const guestUrl = (
      (await (await post(handle, env, `/api/runs/${runId}/guest-links`, unlocked.token, { hours: 3 })).json()) as any
    ).url;
    const guest = new URL(guestUrl).searchParams.get('t')!;
    expect((await get(handle, env, `/api/runs/${runId}`, guest)).status).toBe(401);
    const guestUnlocked = (
      (await (await post(handle, env, `/api/runs/${runId}/unlock`, guest, { password: 'open-sesame' })).json()) as any
    ).token;
    expect((await get(handle, env, `/api/runs/${runId}`, guestUnlocked)).status).toBe(200);
  });

  it('rejects too-short passwords and keeps ungated runs unchanged', async () => {
    const env = testEnv();
    const bad = await createHandler()(
      new Request(`${BASE}/api/runs`, {
        method: 'POST',
        headers: up,
        body: JSON.stringify({ repo: 'acme/shop', pr: 1, sha: 'x', password: 'abc' }),
      }),
      env,
    );
    expect(bad.status).toBe(400);
    const { env: env2, handle, runId, member } = await uploadedRun();
    expect((await get(handle, env2, `/api/runs/${runId}`, member)).status).toBe(200);
    const page = await get(handle, env2, `/r/${runId}`, member);
    expect(await page.text()).toContain('data-locked="false"');
  });
});

describe('ui assets', () => {
  it('are regenerated from app.js and app.css', () => {
    execFileSync('node', [path.join(__dirname, '../scripts/build-ui.mjs'), '--check']);
  });
});

describe('worker entry', () => {
  it('exports only the default handler (workerd rejects other named exports)', async () => {
    const mod = await import('../src/index');
    expect(Object.keys(mod)).toEqual(['default']);
    expect(typeof mod.default.fetch).toBe('function');
    expect(typeof mod.default.scheduled).toBe('function');
  });
});
