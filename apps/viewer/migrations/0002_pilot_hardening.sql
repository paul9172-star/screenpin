-- Pilot hardening: revocable guest links, write rate limits, expired-run cleanup.
-- Apply: wrangler d1 migrations apply screenproof --remote

-- Every guest token names a row here (claim `g`); revoking the row turns the link off at once.
CREATE TABLE IF NOT EXISTS guest_links (
  id          TEXT PRIMARY KEY,
  run_id      TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  name        TEXT,                        -- who it was made for; '(PR 댓글)' for links posted to the PR
  kind        TEXT NOT NULL DEFAULT 'invite',  -- invite | pr
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL,
  revoked_at  INTEGER
);
CREATE INDEX IF NOT EXISTS guest_links_run ON guest_links (run_id, created_at);

-- Fixed-window counters for writes (pins, verdicts, invites, uploads). Old windows are dropped by the cron.
CREATE TABLE IF NOT EXISTS rate_limits (
  key     TEXT NOT NULL,
  window  INTEGER NOT NULL,                -- window start, epoch seconds
  count   INTEGER NOT NULL,
  PRIMARY KEY (key, window)
);

CREATE INDEX IF NOT EXISTS runs_expires ON runs (expires_at);
