import fs from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import type { BlobBucket, BlobObject, Env, SqlDatabase, SqlStatement } from '../src/env';

// node:sqlite stands in for D1 so the real migration and queries run in tests
// (loaded through require: Vite does not resolve the node:sqlite builtin yet)
// node:sqlite exists from Node 22.5; on Node 20 the D1-backed tests are skipped (CI runs both)
let sqlite: typeof import('node:sqlite') | null = null;
try {
  sqlite = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
} catch {}
export const hasSqlite = sqlite !== null;
type DatabaseSync = InstanceType<typeof import('node:sqlite').DatabaseSync>;

export class MemoryBucket implements BlobBucket {
  store = new Map<string, { data: ArrayBuffer; type?: string }>();
  async put(
    key: string,
    value: ArrayBuffer | string | ReadableStream,
    opts?: { httpMetadata?: { contentType?: string } },
  ) {
    const data =
      typeof value === 'string'
        ? new TextEncoder().encode(value).buffer
        : value instanceof ArrayBuffer
          ? value
          : await new Response(value).arrayBuffer();
    this.store.set(key, { data: data as ArrayBuffer, type: opts?.httpMetadata?.contentType });
  }
  async get(key: string): Promise<BlobObject | null> {
    const v = this.store.get(key);
    return v ? { body: v.data, httpMetadata: { contentType: v.type }, size: v.data.byteLength } : null;
  }
  async delete(keys: string | string[]) {
    for (const k of Array.isArray(keys) ? keys : [keys]) this.store.delete(k);
  }
  async list(opts?: { prefix?: string }) {
    return {
      objects: [...this.store.keys()].filter((k) => k.startsWith(opts?.prefix ?? '')).map((key) => ({ key })),
      truncated: false,
    };
  }
}

class Stmt implements SqlStatement {
  constructor(
    private db: DatabaseSync,
    private sql: string,
    private params: unknown[] = [],
  ) {}
  bind(...values: unknown[]) {
    return new Stmt(this.db, this.sql, values);
  }
  async run() {
    return this.db.prepare(this.sql).run(...(this.params as never[]));
  }
  async first<T>() {
    return ((this.db.prepare(this.sql).get(...(this.params as never[])) as T) ?? null) as T | null;
  }
  async all<T>() {
    return { results: this.db.prepare(this.sql).all(...(this.params as never[])) as T[] };
  }
}

export function sqliteD1(): SqlDatabase {
  if (!sqlite) throw new Error('node:sqlite is not available (Node 22.5+)');
  const db = new sqlite.DatabaseSync(':memory:');
  const dir = fileURLToPath(new URL('../migrations/', import.meta.url));
  for (const f of fs
    .readdirSync(dir)
    .filter((n) => n.endsWith('.sql'))
    .sort())
    db.exec(fs.readFileSync(`${dir}/${f}`, 'utf8'));
  return { prepare: (sql: string) => new Stmt(db, sql) };
}

export function testEnv(extra: Partial<Env> = {}): Env {
  return {
    ARTIFACTS: new MemoryBucket(),
    DB: sqliteD1(),
    SIGNING_KEY: 'test-signing-key-0123456789abcdef',
    UPLOAD_TOKEN: 'upload-secret',
    ALLOWED_REPOS: 'acme/shop',
    ...extra,
  };
}
