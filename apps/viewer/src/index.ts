// Worker entry. Only the default export may live here: workerd treats every named export of the main
// module as an entrypoint and refuses to start on plain values (worker.ts exports helpers for tests).
import type { Env } from './env';
import { cleanup } from './limits';
import { createHandler } from './worker';

const handler = createHandler();
type Ctx = { waitUntil(p: Promise<unknown>): void };

export default {
  fetch: (req: Request, env: Env) => handler(req, env),
  /** daily cron (wrangler.toml [triggers]): expired runs, abandoned uploads, old rate-limit windows */
  scheduled: (_event: unknown, env: Env, ctx: Ctx) => {
    ctx.waitUntil(
      cleanup(env, Date.now()).then((r) =>
        console.log(`cleanup: ${r.runs} runs, ${r.files} files${r.more ? ' (more tomorrow)' : ''}`),
      ),
    );
  },
};
