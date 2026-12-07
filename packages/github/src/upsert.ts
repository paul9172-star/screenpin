import { parseMarker } from './marker';

export type IssueComment = { id: number; body?: string | null; user?: { login: string; type: string } | null };

export interface CommentsApi {
  list(): Promise<IssueComment[]>;
  create(body: string): Promise<{ id: number }>;
  update(id: number, body: string): Promise<{ id: number }>;
}

export type UpsertResult = { action: 'created' | 'updated'; id: number };

/**
 * Keep exactly one bot comment per PR (spec FR-08).
 * A comment counts as ours only if it carries the marker for this repo/PR AND was written by a bot
 * (or the configured bot login). A human comment that quotes the marker is never edited.
 */
export async function upsertComment(
  api: CommentsApi,
  opts: { repo: string; pr: number; body: string; botLogin?: string },
): Promise<UpsertResult> {
  const comments = await api.list();
  const ours = comments.find((c) => {
    const m = parseMarker(c.body);
    if (!m || m.repo !== opts.repo || m.pr !== opts.pr) return false;
    return c.user?.type === 'Bot' || (opts.botLogin !== undefined && c.user?.login === opts.botLogin);
  });
  if (ours) return { action: 'updated', id: (await api.update(ours.id, opts.body)).id };
  return { action: 'created', id: (await api.create(opts.body)).id };
}
