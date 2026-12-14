/**
 * The bindings this Worker needs, typed by hand (the subset of R2 and D1 it uses) so the package does not
 * depend on @cloudflare/workers-types, and tests can pass in-memory stand-ins.
 */

export interface BlobObject {
  body: ReadableStream | ArrayBuffer | string | null;
  httpMetadata?: { contentType?: string };
  size?: number;
}

export interface BlobBucket {
  put(
    key: string,
    value: ArrayBuffer | string | ReadableStream,
    opts?: { httpMetadata?: { contentType?: string } },
  ): Promise<unknown>;
  get(key: string): Promise<BlobObject | null>;
  delete(keys: string | string[]): Promise<void>;
  list(opts?: { prefix?: string; cursor?: string; limit?: number }): Promise<{
    objects: { key: string }[];
    truncated: boolean;
    cursor?: string;
  }>;
}

export interface SqlStatement {
  bind(...values: unknown[]): SqlStatement;
  run(): Promise<unknown>;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
}

export interface SqlDatabase {
  prepare(sql: string): SqlStatement;
}

export type Env = {
  /** R2: runs/<runId>/components/<id>/index.html, shots/*.png */
  ARTIFACTS: BlobBucket;
  /** D1: runs, pins (migrations/0001_init.sql) */
  DB: SqlDatabase;
  /** secret: HMAC key for viewer, guest and file links (32+ random bytes) */
  SIGNING_KEY: string;
  /** secret: shared bearer token for uploads; accepted only for repos in ALLOWED_REPOS */
  UPLOAD_TOKEN?: string;
  /** secret (preferred): per-repo upload tokens, "owner/repo=token,owner/other=token2" — a leaked token cannot act as another repo */
  UPLOAD_TOKENS?: string;
  /** secret, optional: token that may comment on the repos (bot account PAT or app installation token) */
  GITHUB_TOKEN?: string;
  /** secret, optional: GitHub App id; with GITHUB_APP_PRIVATE_KEY, comments come from the App ("<name>[bot]") */
  GITHUB_APP_ID?: string;
  /** secret, optional: the App's private key (.pem as downloaded, PKCS#1 or PKCS#8) */
  GITHUB_APP_PRIVATE_KEY?: string;
  /** secret: comma-separated owner/repo list the shared UPLOAD_TOKEN may upload for; empty = shared token refused. A secret, not a var, so private repo names never land in wrangler.toml */
  ALLOWED_REPOS?: string;
  /** optional: days a viewer link from the PR comment stays valid (default 30) */
  LINK_TTL_DAYS?: string;
  /** optional: public origin, e.g. https://screenpin.example.workers.dev (defaults to the request origin) */
  PUBLIC_ORIGIN?: string;
};
