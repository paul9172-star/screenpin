import type { Env } from './env';
import { pinCommentBody, postPrComment, verdictCommentBody } from './github';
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
 *   POST /api/runs/:id/pins?t=           member|guest   → also posted to the PR when GITHUB_TOKEN is set
 *   POST /api/runs/:id/guest-links?t=    member         { days?, name? } → { url }
 *   POST /api/runs/:id/verdict?t=        member|guest   { verdict, author, note? } → PR comment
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
};

export type Deps = { fetch?: typeof fetch; now?: () => number };

export function createHandler(deps: Deps = {}) {
  const now = deps.now ?? Date.now;
  const fetchImpl = deps.fetch ?? fetch;

  const ttlDays = (env: Env) => Math.min(Math.max(Number(env.LINK_TTL_DAYS ?? 30) || 30, 1), 90);
  const origin = (env: Env, req: Request) => env.PUBLIC_ORIGIN?.replace(/\/$/, '') ?? new URL(req.url).origin;

  const uploader = (env: Env, req: Request) => {
    const h = req.headers.get('authorization') ?? '';
    const given = h.startsWith('Bearer ') ? h.slice(7) : '';
    return Boolean(env.UPLOAD_TOKEN) && safeEqual(given, env.UPLOAD_TOKEN);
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
    return claims;
  };

  const viewLink = async (
    env: Env,
    req: Request,
    runId: string,
    scope: 'member' | 'guest',
    days: number,
    name?: string,
  ) => {
    const t = await signToken(env.SIGNING_KEY, {
      r: runId,
      s: scope,
      e: inSeconds(days * 86400, now()),
      ...(name ? { n: name } : {}),
    });
    return `${origin(env, req)}/r/${runId}?t=${encodeURIComponent(t)}`;
  };

  return async function handle(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const parts = url.pathname.split('/').filter(Boolean);
    const method = req.method.toUpperCase();
    try {
      if (url.pathname === '/healthz') return new Response('ok');

      // ---- upload (GitHub Action) ----
      if (method === 'POST' && url.pathname === '/api/runs') {
        if (!uploader(env, req)) return fail(401, '업로드 토큰이 올바르지 않습니다');
        const body = (await req.json().catch(() => null)) as { repo?: string; pr?: number; sha?: string } | null;
        if (!body?.repo || !/^[\w.-]+\/[\w.-]+$/.test(body.repo) || !Number.isInteger(body.pr) || !body.sha)
          return fail(400, 'repo(owner/name), pr(숫자), sha가 필요합니다');
        const allowed = (env.ALLOWED_REPOS ?? '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        if (allowed.length && !allowed.includes(body.repo)) return fail(403, '허용되지 않은 레포입니다');
        const id = randomId();
        const t = now();
        await env.DB.prepare(
          'INSERT INTO runs (id, repo, pr, sha, status, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        )
          .bind(id, body.repo, body.pr, String(body.sha).slice(0, 40), 'uploading', t, t + ttlDays(env) * 86400_000)
          .run();
        return json({ runId: id }, 201);
      }

      if (parts[0] === 'api' && parts[1] === 'runs' && parts[2]) {
        const runId = parts[2];
        const rest = parts.slice(3);

        if (method === 'PUT' && rest[0] === 'files') {
          if (!uploader(env, req)) return fail(401, '업로드 토큰이 올바르지 않습니다');
          const run = await getRun(env, runId);
          if (!run || run.status !== 'uploading') return fail(404, '업로드 중인 실행이 아닙니다');
          const path = safeArtifactPath(rest.slice(1).join('/'));
          if (!path) return fail(400, 'components/ 아래 경로만 올릴 수 있습니다');
          const size = Number(req.headers.get('content-length') ?? 0);
          if (size > MAX_FILE_BYTES) return fail(413, '파일이 너무 큽니다 (25MB 제한)');
          const data = await req.arrayBuffer();
          if (data.byteLength > MAX_FILE_BYTES) return fail(413, '파일이 너무 큽니다 (25MB 제한)');
          await env.ARTIFACTS.put(`runs/${runId}/${path}`, data, { httpMetadata: { contentType: contentType(path) } });
          return json({ ok: true, bytes: data.byteLength });
        }

        if (method === 'POST' && rest[0] === 'complete') {
          if (!uploader(env, req)) return fail(401, '업로드 토큰이 올바르지 않습니다');
          const run = await getRun(env, runId);
          if (!run) return fail(404, '실행을 찾지 못했습니다');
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
          return json({ viewerUrl: await viewLink(env, req, runId, 'member', ttlDays(env)) });
        }

        // ---- viewer API ----
        const claims = await claimsFor(env, req, runId, ['member', 'guest']);
        if (!claims) return fail(401, '링크가 만료됐거나 올바르지 않습니다');
        const run = await getRun(env, runId);
        if (!run || run.status !== 'ready') return fail(404, '실행을 찾지 못했습니다');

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
          const id = randomId(8);
          const kind = claims.s === 'member' ? 'member' : 'guest';
          await env.DB.prepare(
            'INSERT INTO pins (id, run_id, component_id, state, viewport, x, y, body, author, author_kind, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          )
            .bind(id, runId, component, state, viewport, x, y, body, author, kind, now())
            .run();
          let sync: 'local' | 'synced' | 'failed' = 'local';
          if (env.GITHUB_TOKEN) {
            try {
              const link = `${await viewLink(env, req, runId, 'guest', ttlDays(env))}#c=${encodeURIComponent(component)}&s=${state}&pin=${id}`;
              const commentId = await postPrComment(
                env.GITHUB_TOKEN,
                run.repo,
                run.pr,
                pinCommentBody({ component, state, viewport, x, y, body, author, authorKind: kind }, run.sha, link),
                fetchImpl,
              );
              await env.DB.prepare("UPDATE pins SET sync_state = 'synced', github_comment_id = ? WHERE id = ?")
                .bind(commentId, id)
                .run();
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

        if (rest[0] === 'guest-links' && method === 'POST') {
          if (claims.s !== 'member') return fail(403, '게스트는 초대 링크를 만들 수 없습니다');
          const b = (await req.json().catch(() => ({}))) as { days?: number; name?: string };
          const days = Math.min(Math.max(Math.round(Number(b.days) || 7), 1), 30);
          const name = b.name ? String(b.name).trim().slice(0, 60) : undefined;
          return json({ url: await viewLink(env, req, runId, 'guest', days, name), days });
        }

        if (rest[0] === 'verdict' && method === 'POST') {
          const b = (await req.json().catch(() => null)) as { verdict?: string; author?: string; note?: string } | null;
          const verdict = b?.verdict === 'approve' || b?.verdict === 'changes' ? b.verdict : null;
          const author = String(b?.author ?? claims.n ?? '').trim();
          if (!verdict || !author) return fail(400, 'verdict(approve|changes)와 이름이 필요합니다');
          if (!env.GITHUB_TOKEN) return fail(409, 'GitHub 연동이 설정되지 않았습니다 (GITHUB_TOKEN)');
          const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM pins WHERE run_id = ?')
            .bind(runId)
            .first<{ n: number }>();
          const link = await viewLink(env, req, runId, 'guest', ttlDays(env));
          const kind = claims.s === 'member' ? 'member' : 'guest';
          await postPrComment(
            env.GITHUB_TOKEN,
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
        const html = viewerPage({ runId: parts[1], ok: Boolean(claims && run && run.status === 'ready') });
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

const handler = createHandler();
export default { fetch: (req: Request, env: Env) => handler(req, env) };
