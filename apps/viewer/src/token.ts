/**
 * Signed, expiring links. No session store: a token says which run, what it may do, and until when.
 *   member — from the PR comment: view, pin, create guest links
 *   guest  — from a guest link: view and pin, shown as "(guest)"; revocable (claim g → guest_links row)
 *   file   — short-lived (15 min), for the sandboxed artifact iframe only
 */

export type Scope = 'member' | 'guest' | 'file';
/** g: guest link id (guest scope only) — checked against D1 so a link can be revoked */
/** u: password gate passed for this run (only set by the unlock endpoint) */
export type TokenClaims = { r: string; s: Scope; e: number; n?: string; g?: string; u?: 1 };

const enc = new TextEncoder();

const b64url = (bytes: Uint8Array) => {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const fromB64url = (s: string) => {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
};

async function hmac(key: string, data: string): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(data)));
}

/** Constant-time comparison for equal-length byte arrays and strings. */
export function safeEqual(a: Uint8Array | string, b: Uint8Array | string): boolean {
  const x = typeof a === 'string' ? enc.encode(a) : a;
  const y = typeof b === 'string' ? enc.encode(b) : b;
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i]! ^ y[i]!;
  return diff === 0;
}

export async function signToken(key: string, claims: TokenClaims): Promise<string> {
  const body = b64url(enc.encode(JSON.stringify(claims)));
  return `${body}.${b64url(await hmac(key, body))}`;
}

export async function verifyToken(key: string, token: string | null, now = Date.now()): Promise<TokenClaims | null> {
  if (!token || token.length > 2048) return null;
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  let given: Uint8Array;
  try {
    given = fromB64url(sig);
  } catch {
    return null;
  }
  if (!safeEqual(await hmac(key, body), given)) return null;
  try {
    const claims = JSON.parse(new TextDecoder().decode(fromB64url(body))) as TokenClaims;
    if (typeof claims.r !== 'string' || typeof claims.e !== 'number' || !['member', 'guest', 'file'].includes(claims.s))
      return null;
    if (claims.e * 1000 < now) return null;
    return claims;
  } catch {
    return null;
  }
}

export const inSeconds = (seconds: number, now = Date.now()) => Math.floor(now / 1000) + seconds;
