import type { Env } from './env';

/**
 * Who writes PR comments for pins and verdicts:
 *   GitHub App (GITHUB_APP_ID + GITHUB_APP_PRIVATE_KEY)  comments appear as "<app name>[bot]", one app for many repos
 *   GITHUB_TOKEN                                          a personal or bot-account token (comments show that account)
 * The App wins when both are set. Installation tokens last an hour; they are cached per repo inside the isolate.
 */

const enc = new TextEncoder();
const b64url = (bytes: Uint8Array) => {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

function derLength(n: number): number[] {
  if (n < 0x80) return [n];
  const bytes: number[] = [];
  for (let v = n; v > 0; v >>= 8) bytes.unshift(v & 0xff);
  return [0x80 | bytes.length, ...bytes];
}
const der = (tag: number, body: Uint8Array) => new Uint8Array([tag, ...derLength(body.length), ...body]);

/** GitHub hands out PKCS#1 keys ("BEGIN RSA PRIVATE KEY"); WebCrypto imports PKCS#8. Wrap when needed. */
export function pemToPkcs8(pem: string): Uint8Array {
  const pkcs1 = /BEGIN RSA PRIVATE KEY/.test(pem);
  const b64 = pem
    .replace(/-----(BEGIN|END)[^-]+-----/g, '')
    .replace(/\\n/g, '') // keys pasted with literal \n
    .replace(/\s+/g, '');
  const raw = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  if (!pkcs1) return raw;
  // PrivateKeyInfo { version 0, AlgorithmIdentifier { rsaEncryption, NULL }, OCTET STRING { RSAPrivateKey } }
  const version = new Uint8Array([0x02, 0x01, 0x00]);
  const algorithm = new Uint8Array([
    0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00,
  ]);
  const key = der(0x04, raw);
  return der(0x30, new Uint8Array([...version, ...algorithm, ...key]));
}

/** RS256 JWT the App uses to ask GitHub for installation tokens (valid ~9 minutes, backdated for clock skew). */
export async function appJwt(appId: string, privateKeyPem: string, nowMs: number): Promise<string> {
  const key = await crypto.subtle.importKey(
    'pkcs8',
    pemToPkcs8(privateKeyPem),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const iat = Math.floor(nowMs / 1000) - 60;
  const head = b64url(enc.encode(JSON.stringify({ alg: 'RS256', typ: 'JWT' })));
  const body = b64url(enc.encode(JSON.stringify({ iat, exp: iat + 600, iss: appId })));
  const sig = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, enc.encode(`${head}.${body}`)));
  return `${head}.${body}.${b64url(sig)}`;
}

const GH = 'https://api.github.com';
const headers = (auth: string) => ({
  authorization: `Bearer ${auth}`,
  accept: 'application/vnd.github+json',
  'user-agent': 'screenproof-viewer',
  'x-github-api-version': '2022-11-28',
});

const cache = new Map<string, { token: string; expires: number }>();
export const clearTokenCache = () => cache.clear();

async function installationToken(env: Env, repo: string, fetchImpl: typeof fetch, nowMs: number): Promise<string> {
  const hit = cache.get(repo);
  if (hit && hit.expires - nowMs > 5 * 60_000) return hit.token;
  const jwt = await appJwt(env.GITHUB_APP_ID!, env.GITHUB_APP_PRIVATE_KEY!, nowMs);
  const inst = await fetchImpl(`${GH}/repos/${repo}/installation`, { headers: headers(jwt) });
  if (!inst.ok) throw new Error(`GitHub App이 ${repo}에 설치돼 있지 않습니다 (${inst.status})`);
  const { id } = (await inst.json()) as { id: number };
  const res = await fetchImpl(`${GH}/app/installations/${id}/access_tokens`, {
    method: 'POST',
    headers: headers(jwt),
    body: JSON.stringify({ repositories: [repo.split('/')[1]] }),
  });
  if (!res.ok) throw new Error(`GitHub App 토큰 발급 실패 (${res.status})`);
  const t = (await res.json()) as { token: string; expires_at: string };
  cache.set(repo, { token: t.token, expires: Date.parse(t.expires_at) || nowMs + 3_600_000 });
  return t.token;
}

/** Whether the viewer can comment at all (App or token configured). */
export const canComment = (env: Env) => Boolean((env.GITHUB_APP_ID && env.GITHUB_APP_PRIVATE_KEY) || env.GITHUB_TOKEN);

/** A token that may comment on `repo`, or null when nothing is configured. Throws when the App is misconfigured. */
export async function commentToken(
  env: Env,
  repo: string,
  fetchImpl: typeof fetch = fetch,
  nowMs = Date.now(),
): Promise<string | null> {
  if (env.GITHUB_APP_ID && env.GITHUB_APP_PRIVATE_KEY) return installationToken(env, repo, fetchImpl, nowMs);
  return env.GITHUB_TOKEN ?? null;
}
