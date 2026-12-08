-- Screenproof viewer (D1). Apply: wrangler d1 migrations apply screenproof --remote

CREATE TABLE IF NOT EXISTS runs (
  id          TEXT PRIMARY KEY,           -- random, unguessable
  repo        TEXT NOT NULL,              -- owner/name
  pr          INTEGER NOT NULL,
  sha         TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'uploading',  -- uploading | ready
  manifest    TEXT,                       -- .pr-artifact/manifest.json (trimmed)
  created_at  INTEGER NOT NULL,           -- epoch ms
  expires_at  INTEGER NOT NULL            -- epoch ms; a cron or manual job deletes expired runs
);
CREATE INDEX IF NOT EXISTS runs_repo_pr ON runs (repo, pr, created_at);

CREATE TABLE IF NOT EXISTS pins (
  id                 TEXT PRIMARY KEY,
  run_id             TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  component_id       TEXT NOT NULL,
  state              TEXT NOT NULL,       -- default | loading | empty | error | longText
  viewport           INTEGER NOT NULL,    -- CSS px width the reviewer saw
  x                  REAL NOT NULL,       -- 0..100, percent of the frame width
  y                  REAL NOT NULL,       -- 0..100, percent of the frame height
  body               TEXT NOT NULL,
  author             TEXT NOT NULL,
  author_kind        TEXT NOT NULL,       -- member | guest
  created_at         INTEGER NOT NULL,
  sync_state         TEXT NOT NULL DEFAULT 'local',   -- local | synced | failed
  github_comment_id  INTEGER UNIQUE
);
CREATE INDEX IF NOT EXISTS pins_run ON pins (run_id, created_at);
