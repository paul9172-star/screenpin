import type { BlobBucket, Env, SqlDatabase } from './env';

/**
 * Write limits. Reads are protected by signed links; writes can spam the PR (pins, verdicts) or fill storage
 * (uploads), so each is capped per window. Counters live in D1: no extra binding to configure.
 */
export const LIMITS = {
  /**
   * pins per run and client per minute, and per run per day. Member pins each become a PR comment;
   * guest pins only edit one shared summary comment, but the caps still bound storage and edit churn.
   */
  pinMinute: { max: 20, seconds: 60 },
  pinDay: { max: 300, seconds: 86400 },
  /**
   * guest pins posted to the PR per run per day. The PR-comment link is a guest link anyone who can see
   * the PR may open, so on a public repo it would let anyone post bot comments; past this, pins stay in the viewer.
   */
  guestPinPostDay: { max: 15, seconds: 86400 },
  /** approve / request-changes comments per run per hour */
  verdictHour: { max: 10, seconds: 3600 },
  /** guest invites per run per hour */
  inviteHour: { max: 20, seconds: 3600 },
  /** password unlock attempts per run and client per minute */
  unlockMinute: { max: 10, seconds: 60 },
  /** new runs per repo per hour (a busy PR pushes maybe a few times an hour) */
  runHour: { max: 60, seconds: 3600 },
  /** files per run (whole life): a PR rarely has more than ~50 components × a handful of files */
  filesPerRun: { max: 1500, seconds: 0 },
} as const;

export type Limit = { max: number; seconds: number };

/** Counts one hit; returns seconds to wait when over the limit, else 0. `seconds: 0` = one window forever. */
export async function hit(db: SqlDatabase, key: string, limit: Limit, nowMs: number): Promise<number> {
  const nowS = Math.floor(nowMs / 1000);
  const window = limit.seconds ? nowS - (nowS % limit.seconds) : 0;
  const row = await db
    .prepare(
      'INSERT INTO rate_limits (key, window, count) VALUES (?, ?, 1) ON CONFLICT (key, window) DO UPDATE SET count = count + 1 RETURNING count',
    )
    .bind(key, window)
    .first<{ count: number }>();
  if ((row?.count ?? 0) <= limit.max) return 0;
  return limit.seconds ? Math.max(1, window + limit.seconds - nowS) : 86400;
}

/** Client key for per-person limits: Cloudflare puts the visitor IP in CF-Connecting-IP. */
export const clientOf = (req: Request) => req.headers.get('cf-connecting-ip') ?? 'unknown';

async function deletePrefix(bucket: BlobBucket, prefix: string): Promise<number> {
  let deleted = 0;
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix, cursor, limit: 1000 });
    const keys = page.objects.map((o) => o.key);
    if (keys.length) await bucket.delete(keys);
    deleted += keys.length;
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return deleted;
}

/** Removes one run everywhere: its files in R2, then pins, guest links and the run row. */
export async function deleteRun(env: Env, runId: string): Promise<number> {
  const files = await deletePrefix(env.ARTIFACTS, `runs/${runId}/`);
  await env.DB.prepare('DELETE FROM pins WHERE run_id = ?').bind(runId).run();
  await env.DB.prepare('DELETE FROM guest_links WHERE run_id = ?').bind(runId).run();
  await env.DB.prepare('DELETE FROM rate_limits WHERE key LIKE ?').bind(`%:${runId}%`).run();
  await env.DB.prepare('DELETE FROM runs WHERE id = ?').bind(runId).run();
  return files;
}

/** Abandoned uploads (the Action died before /complete) are dropped after this long. */
export const STALE_UPLOAD_MS = 24 * 3600_000;

/**
 * Daily cron: delete expired runs and abandoned uploads with their files, and old rate-limit windows.
 * Works in batches so one invocation stays within Worker limits; leftovers go on the next day.
 */
export async function cleanup(env: Env, nowMs: number, batch = 50) {
  const { results } = await env.DB.prepare(
    "SELECT id FROM runs WHERE expires_at < ? OR (status = 'uploading' AND created_at < ?) ORDER BY expires_at LIMIT ?",
  )
    .bind(nowMs, nowMs - STALE_UPLOAD_MS, batch)
    .all<{ id: string }>();
  let files = 0;
  for (const r of results) files += await deleteRun(env, r.id);
  // windows older than two days are past every limit above (lifetime counters use window 0 and stay)
  await env.DB.prepare('DELETE FROM rate_limits WHERE window > 0 AND window < ?')
    .bind(Math.floor(nowMs / 1000) - 2 * 86400)
    .run();
  return { runs: results.length, files, more: results.length === batch };
}
