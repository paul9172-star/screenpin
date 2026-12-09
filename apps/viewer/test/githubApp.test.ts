import { createPublicKey, generateKeyPairSync, verify } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { Env } from '../src/env';
import { appJwt, canComment, clearTokenCache, commentToken, pemToPkcs8 } from '../src/githubApp';
import { createHandler } from '../src/worker';
import { hasSqlite, testEnv } from './fakes';

// GitHub's "Generate a private key" downloads PKCS#1
const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});
const fromB64url = (s: string) => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');

describe('GitHub App JWT', () => {
  it('signs RS256 with a PKCS#1 key, verifiable with the public key', async () => {
    const now = Date.UTC(2026, 11, 9);
    const jwt = await appJwt('123456', privateKey, now);
    const [h, b, s] = jwt.split('.');
    expect(JSON.parse(fromB64url(h!).toString())).toEqual({ alg: 'RS256', typ: 'JWT' });
    const claims = JSON.parse(fromB64url(b!).toString());
    expect(claims.iss).toBe('123456');
    expect(claims.exp - claims.iat).toBe(600);
    expect(claims.iat).toBeLessThan(now / 1000);
    expect(verify('RSA-SHA256', Buffer.from(`${h}.${b}`), createPublicKey(publicKey), fromB64url(s!))).toBe(true);
  });

  it('accepts keys pasted with literal \\n and PKCS#8 keys', async () => {
    const oneLine = privateKey.replace(/\n/g, '\\n');
    expect(pemToPkcs8(oneLine)).toEqual(pemToPkcs8(privateKey));
    const pkcs8 = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    }).privateKey;
    await expect(appJwt('1', pkcs8, Date.now())).resolves.toMatch(/^[\w-]+\.[\w-]+\.[\w-]+$/);
  });
});

// commentToken reads only the GitHub settings; no D1 needed (so these run on Node 20 too)
const ghEnv = (extra: Partial<Env>) => ({ SIGNING_KEY: 'k', UPLOAD_TOKEN: 'u', ...extra }) as Env;

describe('commentToken', () => {
  it('prefers the App, exchanges for an installation token once per repo, and caches it', async () => {
    clearTokenCache();
    const calls: string[] = [];
    const fake = (async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${url}`);
      if (url.endsWith('/repos/acme/shop/installation')) return Response.json({ id: 42 });
      if (url.endsWith('/app/installations/42/access_tokens'))
        return Response.json(
          { token: 'ghs_install', expires_at: new Date(Date.now() + 3600_000).toISOString() },
          { status: 201 },
        );
      return new Response('nope', { status: 404 });
    }) as unknown as typeof fetch;
    const env = ghEnv({ GITHUB_APP_ID: '1', GITHUB_APP_PRIVATE_KEY: privateKey, GITHUB_TOKEN: 'pat' });
    expect(canComment(env)).toBe(true);
    expect(await commentToken(env, 'acme/shop', fake)).toBe('ghs_install');
    expect(await commentToken(env, 'acme/shop', fake)).toBe('ghs_install');
    expect(calls).toEqual([
      'GET https://api.github.com/repos/acme/shop/installation',
      'POST https://api.github.com/app/installations/42/access_tokens',
    ]);
  });

  it('falls back to GITHUB_TOKEN, and to nothing', async () => {
    expect(await commentToken(ghEnv({ GITHUB_TOKEN: 'pat' }), 'a/b')).toBe('pat');
    expect(canComment(ghEnv({}))).toBe(false);
    expect(await commentToken(ghEnv({}), 'a/b')).toBeNull();
  });
});

describe.skipIf(!hasSqlite)('pins through the App', () => {
  it('posts the pin comment with the installation token', async () => {
    clearTokenCache();
    let auth = '';
    const fake = (async (url: string, init?: RequestInit) => {
      if (url.endsWith('/installation')) return Response.json({ id: 7 });
      if (url.endsWith('/access_tokens')) return Response.json({ token: 'ghs_x', expires_at: '2099-01-01T00:00:00Z' });
      auth = new Headers(init?.headers).get('authorization') ?? '';
      return Response.json({ id: 99 }, { status: 201 });
    }) as unknown as typeof fetch;
    const env = testEnv({ GITHUB_APP_ID: '1', GITHUB_APP_PRIVATE_KEY: privateKey });
    const handle = createHandler({ fetch: fake });
    const up = { authorization: 'Bearer upload-secret', 'content-type': 'application/json' };
    const base = 'https://viewer.test';
    const { runId } = (await (
      await handle(
        new Request(`${base}/api/runs`, {
          method: 'POST',
          headers: up,
          body: JSON.stringify({ repo: 'acme/shop', pr: 3, sha: 'abc' }),
        }),
        env,
      )
    ).json()) as { runId: string };
    const { viewerUrl } = (await (
      await handle(
        new Request(`${base}/api/runs/${runId}/complete`, {
          method: 'POST',
          headers: up,
          body: JSON.stringify({ manifest: { components: [] } }),
        }),
        env,
      )
    ).json()) as { viewerUrl: string };
    const t = new URL(viewerUrl).searchParams.get('t')!;
    const res = await handle(
      new Request(`${base}/api/runs/${runId}/pins`, {
        method: 'POST',
        headers: { authorization: `Bearer ${t}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          componentId: 'A',
          state: 'default',
          viewport: 1280,
          x: 1,
          y: 1,
          body: 'hi',
          author: '김',
        }),
      }),
      env,
    );
    expect(((await res.json()) as any).pin.sync_state).toBe('synced');
    expect(auth).toBe('Bearer ghs_x');
  });
});
