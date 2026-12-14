import type { Env } from './env';
import {
  GitHubApiError,
  guestPinSummaryBody,
  pinCommentBody,
  postPrComment,
  updatePrComment,
  verdictCommentBody,
} from './github';
import { canComment, commentToken } from './githubApp';
import { LIMITS, type Limit, clientOf, deleteRun, hit } from './limits';
import { type Scope, type TokenClaims, inSeconds, safeEqual, signToken, verifyToken } from './token';
import { viewerPage } from './ui/page';

/**
 * Routes
 *   POST /api/runs                       upload token   → { runId }
 *   PUT  /api/runs/:id/files/<path>      upload token   (components/** only)
 *   POST /api/runs/:id/complete          upload token   { manifest } → { viewerUrl }
 *   GET  /r/:id?t=                       member|guest   viewer page
 *   GET  /api/runs/:id?t=                member|guest   manifest + 15-min file token
 *   GET  /a/:id/<path>?t=                file           artifact, sandboxed by CSP (opaque origin)
 *   GET  /api/runs/:id/pins?t=           member|guest
 *   POST /api/runs/:id/pins?t=           member|guest   → also posted to the PR when a GitHub App or GITHUB_TOKEN is set
 *                                                       (guest pins fold into one summary comment per run, up to LIMITS.guestPinPostDay a day, then viewer only)
 *   GET  /api/runs/:id/guest-links?t=    member         → { links }
 *   POST /api/runs/:id/guest-links?t=    member         { days?, name? } → { id, url, days }
 *   DELETE /api/runs/:id/guest-links/:g  member         revoke: the link stops working at once
 *   POST /api/runs/:id/verdict?t=        member         { verdict, author, note? } → PR comment
 *   POST /api/runs/:id/unlock?t=         member|guest   { password } → { token } (password-gated runs)
 * A run may carry a password (set at upload): member/guest links then need one unlock before any data.
 * Link expiry defaults to LINK_TTL_DAYS; an upload may shorten it (expiresInHours/expiresInDays).
 *   DELETE /api/runs/:id?t=              member         delete the run and its files now
 * Cron (wrangler.toml [triggers]): expired runs and abandoned uploads are deleted daily (limits.ts).
 * Writes are rate limited per run / repo / client (limits.ts) and answer 429 with Retry-After.
 */

export const MAX_FILE_BYTES = 25 * 1024 * 1024;
const FILE_TOKEN_SECONDS = 15 * 60;
const STATES = ['default', 'loading', 'empty', 'error', 'longText'];

/** spec §6.4: the artifact runs in an opaque origin and cannot reach the network */
export const ARTIFACT_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  'img-src data: blob: https:',
  'font-src data:',
  "connect-src 'none'",
  "worker-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'self'",
  'sandbox allow-scripts',
].join('; ');

const CONTENT_TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  json: 'application/json; charset=utf-8',
  png: 'image/png',
  webp: 'image/webp',
  jpg: 'image/jpeg',
  md: 'text/markdown; charset=utf-8',
};
const contentType = (path: string) => CONTENT_TYPES[path.split('.').pop() ?? ''] ?? 'application/octet-stream';

const json = (data: unknown, status = 200, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra },
  });
const fail = (status: number, message: string) => json({ error: message }, status);
const tooMany = (retry: number) =>
  json(
    {
      error: `요청이 너무 많습니다. ${retry < 120 ? `${retry}초` : `${Math.ceil(retry / 60)}분`} 뒤에 다시 시도해 주세요`,
    },
    429,
    {
      'retry-after': String(retry),
    },
  );

const list = (v: string | undefined) =>
  (v ?? '')
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);

const randomId = (bytes = 16) => {
  const a = crypto.getRandomValues(new Uint8Array(bytes));
  return Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
};

/** Paths inside a run that may be uploaded or served: the per-component artifacts and screenshots. */
export function safeArtifactPath(p: string): string | null {
  let path: string;
  try {
    path = decodeURIComponent(p);
  } catch {
    return null;
  }
  if (!path.startsWith('components/') || path.includes('..') || path.includes('\\') || path.includes('\0')) return null;
  if (!/^[\w./~@%+-]+$/.test(path)) return null;
  return path;
}

type RunRow = {
  id: string;
  repo: string;
  pr: number;
  sha: string;
  status: string;
  created_at: number;
  expires_at: number;
  password_hash?: string | null;
  password_salt?: string | null;
  guest_comment_id?: number | null;
};

const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
const unhex = (s: string) => Uint8Array.from(s.match(/../g) ?? [], (h) => Number.parseInt(h, 16));

/** Salted PBKDF2 hash; the password itself is never stored or logged. */
async function passwordHash(password: string, salt: Uint8Array): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: salt as BufferSource, iterations: 100_000 },
    key,
    256,
  );
  return hex(new Uint8Array(bits));
}

export type Deps = { fetch?: typeof fetch; now?: () => number };

export function createHandler(deps: Deps = {}) {
  const now = deps.now ?? Date.now;
  const fetchImpl = deps.fetch ?? fetch;

  const ttlDays = (env: Env) => Math.min(Math.max(Number(env.LINK_TTL_DAYS ?? 30) || 30, 1), 90);
  const origin = (env: Env, req: Request) => env.PUBLIC_ORIGIN?.replace(/\/$/, '') ?? new URL(req.url).origin;

  /**
   * Upload auth is bound to a repo. UPLOAD_TOKENS ("owner/repo=token,…") gives each repo its own token, so a token
   * leaked from one repo's CI cannot upload (or make the bot comment) as another. The shared UPLOAD_TOKEN still works,
   * but only for repos listed in ALLOWED_REPOS — with neither configured, uploads are refused.
   */
  const uploader = (env: Env, req: Request, repo: string): Response | null => {
    const h = req.headers.get('authorization') ?? '';
    const given = h.startsWith('Bearer ') ? h.slice(7) : '';
    const perRepo = list(env.UPLOAD_TOKENS)
      .map((pair) => pair.split('='))
      .find(([r]) => r === repo)?.[1];
    if (perRepo) return given && safeEqual(given, perRepo) ? null : fail(401, '업로드 토큰이 올바르지 않습니다');
    if (!env.UPLOAD_TOKEN || !given || !safeEqual(given, env.UPLOAD_TOKEN))
      return fail(401, '업로드 토큰이 올바르지 않습니다');
    const allowed = list(env.ALLOWED_REPOS);
    if (!allowed.length) return fail(403, '업로드할 레포가 설정되지 않았습니다 (ALLOWED_REPOS 또는 UPLOAD_TOKENS)');
    return allowed.includes(repo) ? null : fail(403, '허용되지 않은 레포입니다');
  };

  const getRun = async (env: Env, id: string) => {
    if (!/^[0-9a-f]{32}$/.test(id)) return null;
    const run = await env.DB.prepare('SELECT * FROM runs WHERE id = ?').bind(id).first<RunRow>();
    if (!run || run.expires_at < now()) return null;
    return run;
  };

  /** token from ?t= (links) or the Authorization header (API calls from the viewer page) */
  const claimsFor = async (env: Env, req: Request, runId: string, allowed: Scope[]): Promise<TokenClaims | null> => {
    const url = new URL(req.url);
    const h = req.headers.get('authorization') ?? '';
    const token = url.searchParams.get('t') ?? (h.startsWith('Bearer ') ? h.slice(7) : null);
    const claims = await verifyToken(env.SIGNING_KEY, token, now());
    if (!claims || claims.r !== runId || !allowed.includes(claims.s)) return null;
    if (claims.s === 'guest') {
      // a guest link works only while its row exists and is not revoked
      if (!claims.g || !/^[0-9a-f]{16}$/.test(claims.g)) return null;
      const row = await env.DB.prepare('SELECT revoked_at, expires_at FROM guest_links WHERE id = ? AND run_id = ?')
        .bind(claims.g, runId)
        .first<{ revoked_at: number | null; expires_at: number }>();
      if (!row || row.revoked_at || row.expires_at < now()) return null;
    }
    return claims;
  };

  /** Counts a write; a Response (429) when over the limit. */
  const limited = async (env: Env, key: string, limit: Limit) => {
    const retry = await hit(env.DB, key, limit, now());
    return retry ? tooMany(retry) : null;
  };

  const memberLink = async (env: Env, req: Request, runId: string, expiresAtMs: number) => {
    const t = await signToken(env.SIGNING_KEY, { r: runId, s: 'member', e: Math.floor(expiresAtMs / 1000) });
    return `${origin(env, req)}/r/${runId}?t=${encodeURIComponent(t)}`;
  };

  /** True when the run is password-gated and this token has not unlocked it yet. */
  const locked = (run: RunRow, claims: TokenClaims) => Boolean(run.password_hash) && claims.u !== 1;

  /** A new revocable guest link (invite), or the run's shared link for PR comments (kind 'pr', reused). */
  const guestLink = async (
    env: Env,
    req: Request,
    runId: string,
    days: number,
    opts: { name?: string; kind?: 'invite' | 'pr' } = {},
  ) => {
    const kind = opts.kind ?? 'invite';
    let id: string | null = null;
    // a guest link never outlives its run
    const runRow = await env.DB.prepare('SELECT expires_at FROM runs WHERE id = ?')
      .bind(runId)
      .first<{ expires_at: number }>();
    let expiresAt = Math.min(now() + days * 86400_000, runRow?.expires_at ?? Number.POSITIVE_INFINITY);
    if (kind === 'pr') {
      const row = await env.DB.prepare(
        "SELECT id, expires_at FROM guest_links WHERE run_id = ? AND kind = 'pr' AND revoked_at IS NULL AND expires_at > ? ORDER BY created_at DESC LIMIT 1",
      )
        .bind(runId, now())
        .first<{ id: string; expires_at: number }>();
      if (row) ({ id, expires_at: expiresAt } = row);
    }
    if (!id) {
      id = randomId(8);
      await env.DB.prepare(
        'INSERT INTO guest_links (id, run_id, name, kind, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
        .bind(id, runId, kind === 'pr' ? '(PR 댓글)' : (opts.name ?? null), kind, now(), expiresAt)
        .run();
    }
    const t = await signToken(env.SIGNING_KEY, {
      r: runId,
      s: 'guest',
      e: Math.floor(expiresAt / 1000),
      g: id,
      ...(opts.name ? { n: opts.name } : {}),
    });
    return { id, url: `${origin(env, req)}/r/${runId}?t=${encodeURIComponent(t)}`, expiresAt };
  };

  return async function handle(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const parts = url.pathname.split('/').filter(Boolean);
    const method = req.method.toUpperCase();
    try {
      if (url.pathname === '/healthz') return new Response('ok');

      // ---- upload (GitHub Action) ----
      if (method === 'POST' && url.pathname === '/api/runs') {
        if (!(req.headers.get('authorization') ?? '').startsWith('Bearer '))
          return fail(401, '업로드 토큰이 올바르지 않습니다');
        const body = (await req.json().catch(() => null)) as {
          repo?: string;
          pr?: number;
          sha?: string;
          expiresInDays?: number;
          expiresInHours?: number;
          password?: string;
        } | null;
        if (!body?.repo || !/^[\w.-]+\/[\w.-]+$/.test(body.repo) || !Number.isInteger(body.pr) || !body.sha)
          return fail(400, 'repo(owner/name), pr(숫자), sha가 필요합니다');
        const denied = uploader(env, req, body.repo);
        if (denied) return denied;
        const over = await limited(env, `run:${body.repo}`, LIMITS.runHour);
        if (over) return over;
        const password = body.password ? String(body.password) : '';
        if (password && (password.length < 4 || password.length > 128))
          return fail(400, '비밀번호는 4~128자로 입력해 주세요');
        const hours = Number(body.expiresInHours);
        const days = Number(body.expiresInDays);
        const ttlMs =
          hours > 0
            ? Math.min(Math.max(Math.round(hours), 1), 90 * 24) * 3600_000
            : days > 0
              ? Math.min(Math.max(Math.round(days), 1), 90) * 86400_000
              : ttlDays(env) * 86400_000;
        const id = randomId();
        const t = now();
        const salt = password ? crypto.getRandomValues(new Uint8Array(16)) : null;
        await env.DB.prepare(
          'INSERT INTO runs (id, repo, pr, sha, status, created_at, expires_at, password_hash, password_salt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        )
          .bind(
            id,
            body.repo,
            body.pr,
            String(body.sha).slice(0, 40),
            'uploading',
            t,
            t + ttlMs,
            salt ? await passwordHash(password, salt) : null,
            salt ? hex(salt) : null,
          )
          .run();
        return json({ runId: id, expiresAt: t + ttlMs, passwordProtected: Boolean(password) }, 201);
      }

      if (parts[0] === 'api' && parts[1] === 'runs' && parts[2]) {
        const runId = parts[2];
        const rest = parts.slice(3);

        if (method === 'PUT' && rest[0] === 'files') {
          const run = await getRun(env, runId);
          if (!run || run.status !== 'uploading') return fail(404, '업로드 중인 실행이 아닙니다');
          const denied = uploader(env, req, run.repo);
          if (denied) return denied;
          const path = safeArtifactPath(rest.slice(1).join('/'));
          if (!path) return fail(400, 'components/ 아래 경로만 올릴 수 있습니다');
          const over = await limited(env, `files:${runId}`, LIMITS.filesPerRun);
          if (over) return fail(413, `한 실행에 올릴 수 있는 파일은 ${LIMITS.filesPerRun.max}개까지입니다`);
          const size = Number(req.headers.get('content-length') ?? 0);
          if (size > MAX_FILE_BYTES) return fail(413, '파일이 너무 큽니다 (25MB 제한)');
          const data = await req.arrayBuffer();
          if (data.byteLength > MAX_FILE_BYTES) return fail(413, '파일이 너무 큽니다 (25MB 제한)');
          await env.ARTIFACTS.put(`runs/${runId}/${path}`, data, { httpMetadata: { contentType: contentType(path) } });
          return json({ ok: true, bytes: data.byteLength });
        }

        if (method === 'POST' && rest[0] === 'complete') {
          const run = await getRun(env, runId);
          if (!run) return fail(404, '실행을 찾지 못했습니다');
          const denied = uploader(env, req, run.repo);
          if (denied) return denied;
          // a finished run is immutable: its manifest cannot be swapped after the PR comment links to it
          if (run.status !== 'uploading') return fail(409, '이미 완료된 실행입니다');
          const body = (await req.json().catch(() => null)) as { manifest?: { components?: unknown[] } } | null;
          if (!body?.manifest || !Array.isArray(body.manifest.components)) return fail(400, 'manifest가 필요합니다');
          // the viewer needs names, states, render results and checklist; props schemas stay in the artifact zip
          const slim = {
            ...body.manifest,
            components: body.manifest.components.map((c) => {
              const { props_schema: _drop, ...keep } = c as Record<string, unknown>;
              return keep;
            }),
          };
          await env.ARTIFACTS.put(`runs/${runId}/manifest.json`, JSON.stringify(slim), {
            httpMetadata: { contentType: CONTENT_TYPES.json },
          });
          await env.DB.prepare("UPDATE runs SET status = 'ready' WHERE id = ?").bind(runId).run();
          return json({ viewerUrl: await memberLink(env, req, runId, run.expires_at), expiresAt: run.expires_at });
        }

        // ---- viewer API ----
        const claims = await claimsFor(env, req, runId, ['member', 'guest']);
        if (!claims) return fail(401, '링크가 만료됐거나 올바르지 않습니다');
        const run = await getRun(env, runId);
        if (!run || run.status !== 'ready') return fail(404, '실행을 찾지 못했습니다');

        if (method === 'POST' && rest[0] === 'unlock' && rest.length === 1) {
          if (!run.password_hash) return json({ ok: true, token: null });
          const over = await limited(env, `unlock:${runId}:${clientOf(req)}`, LIMITS.unlockMinute);
          if (over) return over;
          const b = (await req.json().catch(() => null)) as { password?: string } | null;
          const given = String(b?.password ?? '');
          const hash = given ? await passwordHash(given, unhex(run.password_salt ?? '')) : '';
          if (!safeEqual(hash, run.password_hash)) return fail(401, '비밀번호가 올바르지 않습니다');
          const token = await signToken(env.SIGNING_KEY, {
            ...claims,
            u: 1,
            e: Math.min(claims.e, Math.floor(run.expires_at / 1000)),
          });
          return json({ ok: true, token });
        }
        if (locked(run, claims)) return json({ error: '비밀번호가 필요합니다', locked: true }, 401);

        if (method === 'GET' && rest.length === 0) {
          const obj = await env.ARTIFACTS.get(`runs/${runId}/manifest.json`);
          const manifest = obj ? JSON.parse(await new Response(obj.body as BodyInit).text()) : null;
          const fileToken = await signToken(env.SIGNING_KEY, {
            r: runId,
            s: 'file',
            e: inSeconds(FILE_TOKEN_SECONDS, now()),
          });
          return json({
            run: { id: run.id, repo: run.repo, pr: run.pr, sha: run.sha, expiresAt: run.expires_at },
            scope: claims.s,
            name: claims.n ?? null,
            manifest,
            fileToken,
          });
        }

        if (rest[0] === 'pins' && method === 'GET') {
          const { results } = await env.DB.prepare(
            'SELECT id, component_id, state, viewport, x, y, body, author, author_kind, created_at, sync_state FROM pins WHERE run_id = ? ORDER BY created_at',
          )
            .bind(runId)
            .all();
          return json({ pins: results });
        }

        if (rest[0] === 'pins' && method === 'POST') {
          const p = (await req.json().catch(() => null)) as Record<string, unknown> | null;
          const x = Number(p?.x);
          const y = Number(p?.y);
          const viewport = Number(p?.viewport);
          const body = String(p?.body ?? '').trim();
          const author = String(p?.author ?? claims.n ?? '').trim();
          const component = String(p?.componentId ?? '');
          const state = String(p?.state ?? '');
          if (
            !component ||
            !STATES.includes(state) ||
            !(x >= 0 && x <= 100) ||
            !(y >= 0 && y <= 100) ||
            !(viewport > 0 && viewport < 10000)
          )
            return fail(400, '핀 위치(0~100%), 상태, 뷰포트, 컴포넌트가 필요합니다');
          if (!body || body.length > 4000) return fail(400, '코멘트는 1~4000자로 입력해 주세요');
          if (!author || author.length > 60) return fail(400, '이름을 입력해 주세요 (60자 이내)');
          const over =
            (await limited(env, `pin:${runId}:${clientOf(req)}`, LIMITS.pinMinute)) ??
            (await limited(env, `pinday:${runId}`, LIMITS.pinDay));
          if (over) return over;
          const id = randomId(8);
          const kind = claims.s === 'member' ? 'member' : 'guest';
          await env.DB.prepare(
            'INSERT INTO pins (id, run_id, component_id, state, viewport, x, y, body, author, author_kind, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          )
            .bind(id, runId, component, state, viewport, x, y, body, author, kind, now())
            .run();
          let sync: 'local' | 'synced' | 'failed' = 'local';
          const postable =
            canComment(env) &&
            (kind === 'member' || !(await hit(env.DB, `guestpost:${runId}`, LIMITS.guestPinPostDay, now())));
          if (postable) {
            try {
              const token = (await commentToken(env, run.repo, fetchImpl, now()))!;
              const link = `${(await guestLink(env, req, runId, ttlDays(env), { kind: 'pr' })).url}#c=${encodeURIComponent(component)}&s=${state}&pin=${id}`;
              if (kind === 'member') {
                const commentId = await postPrComment(
                  token,
                  run.repo,
                  run.pr,
                  pinCommentBody({ component, state, viewport, x, y, body, author, authorKind: kind }, run.sha, link),
                  fetchImpl,
                );
                await env.DB.prepare("UPDATE pins SET sync_state = 'synced', github_comment_id = ? WHERE id = ?")
                  .bind(commentId, id)
                  .run();
              } else {
                // Guest pins edit one shared summary comment per run instead of posting a bot
                // comment each: the PR link is guest-scoped, so anyone who can see the PR could
                // otherwise flood it. Edits send no new notification.
                const { results: recent } = await env.DB.prepare(
                  "SELECT component_id, state, viewport, x, y, body, author FROM pins WHERE run_id = ? AND author_kind = 'guest' ORDER BY created_at DESC, rowid DESC LIMIT 10",
                )
                  .bind(runId)
                  .all<{
                    component_id: string;
                    state: string;
                    viewport: number;
                    x: number;
                    y: number;
                    body: string;
                    author: string;
                  }>();
                const total = await env.DB.prepare(
                  "SELECT COUNT(*) AS n FROM pins WHERE run_id = ? AND author_kind = 'guest'",
                )
                  .bind(runId)
                  .first<{ n: number }>();
                const summary = guestPinSummaryBody(
                  recent.map((r) => ({
                    component: r.component_id,
                    state: r.state,
                    viewport: r.viewport,
                    x: r.x,
                    y: r.y,
                    body: r.body,
                    author: r.author,
                    authorKind: 'guest' as const,
                  })),
                  Number(total?.n ?? recent.length),
                  run.sha,
                  link,
                );
                let commentId = run.guest_comment_id ?? null;
                if (commentId) {
                  try {
                    await updatePrComment(token, run.repo, commentId, summary, fetchImpl);
                  } catch (e) {
                    if (!(e instanceof GitHubApiError) || e.status !== 404) throw e;
                    commentId = null; // summary comment was deleted; recreate it below
                  }
                }
                if (!commentId) {
                  commentId = await postPrComment(token, run.repo, run.pr, summary, fetchImpl);
                  await env.DB.prepare('UPDATE runs SET guest_comment_id = ? WHERE id = ?')
                    .bind(commentId, runId)
                    .run();
                }
                // github_comment_id stays null on guest pins: the summary id lives on the run,
                // and pins.github_comment_id is UNIQUE.
                await env.DB.prepare("UPDATE pins SET sync_state = 'synced' WHERE id = ?").bind(id).run();
              }
              sync = 'synced';
            } catch {
              await env.DB.prepare("UPDATE pins SET sync_state = 'failed' WHERE id = ?").bind(id).run();
              sync = 'failed';
            }
          }
          return json(
            {
              pin: {
                id,
                component_id: component,
                state,
                viewport,
                x,
                y,
                body,
                author,
                author_kind: kind,
                sync_state: sync,
              },
            },
            201,
          );
        }

        if (rest[0] === 'guest-links') {
          if (claims.s !== 'member') return fail(403, '게스트는 초대 링크를 관리할 수 없습니다');
          if (method === 'GET' && rest.length === 1) {
            const { results } = await env.DB.prepare(
              'SELECT id, name, kind, created_at, expires_at, revoked_at FROM guest_links WHERE run_id = ? ORDER BY created_at DESC',
            )
              .bind(runId)
              .all();
            return json({ links: results });
          }
          if (method === 'POST' && rest.length === 1) {
            const over = await limited(env, `invite:${runId}`, LIMITS.inviteHour);
            if (over) return over;
            const b = (await req.json().catch(() => ({}))) as { days?: number; hours?: number; name?: string };
            const hours = Number(b.hours);
            const days =
              hours > 0
                ? Math.min(Math.max(Math.round(hours), 1), 30 * 24) / 24
                : Math.min(Math.max(Math.round(Number(b.days) || 7), 1), 30);
            const name = b.name ? String(b.name).trim().slice(0, 60) || undefined : undefined;
            const link = await guestLink(env, req, runId, days, { name });
            return json({ id: link.id, url: link.url, days, expiresAt: link.expiresAt }, 201);
          }
          if (method === 'DELETE' && rest.length === 2) {
            const res = await env.DB.prepare(
              'UPDATE guest_links SET revoked_at = ? WHERE id = ? AND run_id = ? AND revoked_at IS NULL RETURNING id',
            )
              .bind(now(), rest[1], runId)
              .first<{ id: string }>();
            if (!res) return fail(404, '취소할 링크를 찾지 못했습니다');
            return json({ ok: true });
          }
        }

        if (method === 'DELETE' && rest.length === 0) {
          if (claims.s !== 'member') return fail(403, '게스트는 실행을 지울 수 없습니다');
          const files = await deleteRun(env, runId);
          return json({ ok: true, files });
        }

        if (rest[0] === 'verdict' && method === 'POST') {
          // the PR-comment link is a guest link anyone who can see the PR may open: no verdicts through it
          if (claims.s !== 'member') return fail(403, '게스트는 승인·수정 요청을 남길 수 없습니다 (핀 코멘트는 가능)');
          const b = (await req.json().catch(() => null)) as { verdict?: string; author?: string; note?: string } | null;
          const verdict = b?.verdict === 'approve' || b?.verdict === 'changes' ? b.verdict : null;
          const author = String(b?.author ?? claims.n ?? '').trim();
          if (!verdict || !author) return fail(400, 'verdict(approve|changes)와 이름이 필요합니다');
          if (!canComment(env)) return fail(409, 'GitHub 연동이 설정되지 않았습니다 (GitHub App 또는 GITHUB_TOKEN)');
          const over = await limited(env, `verdict:${runId}`, LIMITS.verdictHour);
          if (over) return over;
          const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM pins WHERE run_id = ?')
            .bind(runId)
            .first<{ n: number }>();
          const link = (await guestLink(env, req, runId, ttlDays(env), { kind: 'pr' })).url;
          const kind = claims.s === 'member' ? 'member' : 'guest';
          await postPrComment(
            (await commentToken(env, run.repo, fetchImpl, now()))!,
            run.repo,
            run.pr,
            verdictCommentBody(
              { verdict, author, authorKind: kind, note: b?.note?.slice(0, 2000), pins: Number(count?.n ?? 0) },
              link,
            ),
            fetchImpl,
          );
          return json({ ok: true });
        }
        return fail(404, '없는 경로입니다');
      }

      // ---- viewer page ----
      if (method === 'GET' && parts[0] === 'r' && parts[1]) {
        const claims = await claimsFor(env, req, parts[1], ['member', 'guest']);
        const run = claims ? await getRun(env, parts[1]) : null;
        const html = viewerPage({
          runId: parts[1],
          ok: Boolean(claims && run && run.status === 'ready'),
          locked: Boolean(claims && run && locked(run, claims)),
        });
        return new Response(html, {
          status: claims && run ? 200 : 401,
          headers: {
            'content-type': 'text/html; charset=utf-8',
            'cache-control': 'no-store',
            'x-robots-tag': 'noindex',
            'referrer-policy': 'no-referrer',
            'x-content-type-options': 'nosniff',
            'content-security-policy':
              "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
          },
        });
      }

      // ---- artifacts (sandboxed) ----
      if (method === 'GET' && parts[0] === 'a' && parts[1]) {
        const runId = parts[1];
        const claims = await claimsFor(env, req, runId, ['file']);
        if (!claims) return new Response('링크가 만료됐습니다. 뷰어를 새로고침해 주세요.', { status: 401 });
        const path = safeArtifactPath(parts.slice(2).join('/'));
        if (!path) return new Response('not found', { status: 404 });
        const obj = await env.ARTIFACTS.get(`runs/${runId}/${path}`);
        if (!obj) return new Response('not found', { status: 404 });
        return new Response(obj.body as BodyInit, {
          headers: {
            'content-type': obj.httpMetadata?.contentType ?? contentType(path),
            'content-security-policy': ARTIFACT_CSP,
            'x-content-type-options': 'nosniff',
            'referrer-policy': 'no-referrer',
            'cross-origin-resource-policy': 'same-origin',
            'cache-control': 'private, max-age=300',
          },
        });
      }

      return fail(404, '없는 경로입니다');
    } catch (e) {
      return fail(500, `서버 오류: ${String((e as Error)?.message ?? e).slice(0, 200)}`);
    }
  };
}
