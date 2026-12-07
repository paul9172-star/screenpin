import type { CommentsApi, IssueComment } from './upsert';

export class GitHubApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
  get code(): 'E_PERMISSION' | 'E_GITHUB' {
    return this.status === 403 || this.status === 401 ? 'E_PERMISSION' : 'E_GITHUB';
  }
}

export type ClientOptions = { token: string; repo: string; pr: number; apiUrl?: string; fetchImpl?: typeof fetch };

/** Minimal REST client for PR (issue) comments using fetch; no Octokit dependency in the core path. */
export function commentsApi(o: ClientOptions): CommentsApi {
  const base = (o.apiUrl ?? 'https://api.github.com').replace(/\/$/, '');
  const f = o.fetchImpl ?? fetch;
  const headers = {
    authorization: `Bearer ${o.token}`,
    accept: 'application/vnd.github+json',
    'x-github-api-version': '2022-11-28',
    'content-type': 'application/json',
    'user-agent': 'screenproof-cli',
  };
  async function call(url: string, init: RequestInit = {}) {
    const res = await f(url, { ...init, headers });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new GitHubApiError(res.status, `GitHub ${res.status}: ${text.slice(0, 200)}`);
    }
    return res;
  }
  const commentsUrl = `${base}/repos/${o.repo}/issues/${o.pr}/comments`;
  return {
    async list() {
      const all: IssueComment[] = [];
      let url: string | null = `${commentsUrl}?per_page=100`;
      for (let page = 0; url && page < 20; page++) {
        const res: Response = await call(url);
        all.push(...((await res.json()) as IssueComment[]));
        const next: RegExpExecArray | null = /<([^>]+)>;\s*rel="next"/.exec(res.headers.get('link') ?? '');
        url = next ? next[1]! : null;
      }
      return all;
    },
    async create(body) {
      return (await (await call(commentsUrl, { method: 'POST', body: JSON.stringify({ body }) })).json()) as {
        id: number;
      };
    },
    async update(id, body) {
      const url = `${base}/repos/${o.repo}/issues/comments/${id}`;
      return (await (await call(url, { method: 'PATCH', body: JSON.stringify({ body }) })).json()) as { id: number };
    },
  };
}
