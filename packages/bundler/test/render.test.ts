import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type RenderBrowser, openBrowser, renderStates } from '../src';

/**
 * A stand-in for a built bundle that speaks the harness protocol:
 * default renders, empty renders nothing, error throws, longText logs an uncaught error but renders.
 */
const FAKE_BUNDLE = `<!DOCTYPE html><html><body><div id="root"><div id="artifact-root"></div></div><script>
const root = document.getElementById('artifact-root');
function show(s) {
  if (s === 'error') { root.innerHTML = ''; window.__ARTIFACT__ = { status: 'error', state: s, message: 'Cannot read properties of undefined (reading items)' }; return; }
  root.innerHTML = s === 'empty' ? '' : '<p>' + s + '</p>';
  if (s === 'longText') setTimeout(() => { throw new Error('late failure'); });
  window.__ARTIFACT__ = { status: 'mounted', state: s };
}
window.__SP_SET_STATE__ = show;
fetch('https://example.com/should-be-blocked').catch(() => {});
show('default');
</script></body></html>`;

let rb: RenderBrowser | null = null;
let skip = '';

beforeAll(async () => {
  const r = await openBrowser();
  if ('error' in r) skip = r.error;
  else rb = r;
}, 30_000);

afterAll(async () => {
  await rb?.browser.close();
});

describe('renderStates', () => {
  it('reports ok, blank and error per state and takes screenshots', async (ctx) => {
    if (!rb) {
      console.warn(`render test skipped: ${skip}`);
      ctx.skip();
      return;
    }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-render-'));
    const html = path.join(dir, 'index.html');
    fs.writeFileSync(html, FAKE_BUNDLE);
    const res = await renderStates(rb, html, ['default', 'empty', 'error', 'longText'], {
      screenshotDir: path.join(dir, 'shots'),
      artifactRoot: dir,
      settleMs: 150,
    });
    expect(res.map((r) => [r.state, r.status])).toEqual([
      ['default', 'ok'],
      ['empty', 'blank'],
      ['error', 'error'],
      ['longText', 'ok'],
    ]);
    expect(res[2]!.message).toContain('Cannot read properties');
    expect(res[3]!.message).toContain('late failure');
    expect(res[0]!.screenshot).toBe('shots/default.png');
    expect(res[0]!.styleRules).toBe(0);
    expect(fs.existsSync(path.join(dir, 'shots/error.png'))).toBe(true);
  }, 60_000);

  it('reports an exception thrown while the bundle loads as an error with its message', async (ctx) => {
    if (!rb) {
      ctx.skip();
      return;
    }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-render-'));
    const html = path.join(dir, 'index.html');
    fs.writeFileSync(
      html,
      `<!DOCTYPE html><html><body><div id="root"><div id="artifact-root"></div></div><script>throw new Error('Invalid environment variables: NEXT_PUBLIC_APP_URL');</script></body></html>`,
    );
    const res = await renderStates(rb, html, ['default', 'empty'], { settleMs: 100 });
    expect(res.map((r) => r.status)).toEqual(['error', 'error']);
    expect(res[0]!.message).toContain('Invalid environment variables');
  });

  it('gives up on a page stuck in an endless loop instead of hanging the run', async (ctx) => {
    if (!rb) {
      ctx.skip();
      return;
    }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-render-'));
    const html = path.join(dir, 'index.html');
    fs.writeFileSync(
      html,
      `<!DOCTYPE html><html><body><div id="root"><div id="artifact-root"></div></div><script>
window.__ARTIFACT__ = { status: 'mounted', state: 'default' };
window.__SP_SET_STATE__ = () => { for (;;) {} };
</script></body></html>`,
    );
    const t0 = Date.now();
    const res = await renderStates(rb, html, ['default', 'empty'], { settleMs: 50, timeoutMs: 3000 });
    expect(Date.now() - t0).toBeLessThan(15_000);
    expect(res.map((r) => r.status)).toEqual(['error', 'error']);
    expect(res[0]!.message).toContain('시간 초과');
    // the next bundle still renders (the browser survived or was replaced)
    const ok = path.join(dir, 'ok.html');
    fs.writeFileSync(
      ok,
      `<!DOCTYPE html><html><body><div id="root"><div id="artifact-root"><p>hi</p></div></div><script>window.__ARTIFACT__ = { status: 'mounted', state: 'default' }; window.__SP_SET_STATE__ = () => {};</script></body></html>`,
    );
    const again = await renderStates(rb, ok, ['default'], { settleMs: 50 });
    expect(again[0]!.status).toBe('ok');
  }, 60_000);

  it('calls an empty box blank, but a styled box or text visible', async (ctx) => {
    if (!rb) {
      ctx.skip();
      return;
    }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-render-'));
    const page = (body: string) => {
      const f = path.join(dir, `${Math.random().toString(36).slice(2)}.html`);
      fs.writeFileSync(
        f,
        `<!DOCTYPE html><html><body><div id="root"><div id="artifact-root">${body}</div></div><script>window.__ARTIFACT__ = { status: 'mounted', state: 'default' }; window.__SP_SET_STATE__ = () => {};</script></body></html>`,
      );
      return f;
    };
    const status = async (body: string) =>
      (await renderStates(rb!, page(body), ['default'], { settleMs: 50 }))[0]!.status;
    expect(await status('<div class="card-title"></div>')).toBe('blank');
    expect(await status('<div style="width:40px;height:40px;background:#eee"></div>')).toBe('ok');
    expect(await status('<span>hi</span>')).toBe('ok');
  }, 60_000);
});
