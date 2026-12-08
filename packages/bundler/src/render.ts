import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Browser } from 'playwright-core';

export type StateRenderStatus = 'ok' | 'error' | 'blank';
export type StateRender = {
  state: string;
  status: StateRenderStatus;
  /** render error message, or the first uncaught page error for an otherwise ok state */
  message?: string;
  ms: number;
  /** path of the screenshot relative to the artifact root, when taken */
  screenshot?: string;
  /** longText only: the page scrolls sideways at a 375px phone width */
  overflowMobile?: boolean;
};

export type RenderBrowser = { browser: Browser; label: string };

/**
 * Open a headless Chrome without downloading one: SCREENPROOF_CHROME (a path), then the installed
 * Chrome or Edge, then a Playwright-managed Chromium if one is already on disk.
 * GitHub's ubuntu-latest runners and most developer Macs already have Chrome.
 */
export async function openBrowser(): Promise<RenderBrowser | { error: string }> {
  let chromium: typeof import('playwright-core').chromium;
  try {
    ({ chromium } = await import('playwright-core'));
  } catch {
    return { error: 'playwright-core를 불러오지 못했습니다' };
  }
  const attempts: { label: string; opts: Parameters<typeof chromium.launch>[0] }[] = [];
  if (process.env.SCREENPROOF_CHROME)
    attempts.push({
      label: path.basename(process.env.SCREENPROOF_CHROME),
      opts: { executablePath: process.env.SCREENPROOF_CHROME },
    });
  attempts.push(
    { label: 'Chrome', opts: { channel: 'chrome' } },
    { label: 'Edge', opts: { channel: 'msedge' } },
    { label: 'Chromium', opts: {} },
  );
  const errors: string[] = [];
  for (const a of attempts) {
    try {
      const browser = await chromium.launch({ headless: true, ...a.opts });
      return { browser, label: `${a.label} ${browser.version()}` };
    } catch (e: any) {
      errors.push(`${a.label}: ${String(e?.message ?? e).split('\n')[0]}`);
    }
  }
  return {
    error: `헤드리스 브라우저를 찾지 못했습니다 (Chrome을 설치하거나 SCREENPROOF_CHROME에 경로를 지정하세요) — ${errors.join(' / ')}`,
  };
}

export type RenderOptions = {
  /** folder to write state screenshots into; omit to skip screenshots */
  screenshotDir?: string;
  /** artifact root, so screenshot paths in the manifest are relative */
  artifactRoot?: string;
  viewport?: { width: number; height: number };
  /** wait after each state switch for effects and pending promises */
  settleMs?: number;
};

/**
 * Open one bundle with the network blocked and step through every state through the harness API
 * (`__SP_SET_STATE__`, `__ARTIFACT__`), recording whether each state rendered, threw, or rendered nothing.
 */
export async function renderStates(
  rb: RenderBrowser,
  htmlPath: string,
  states: string[],
  opts: RenderOptions = {},
): Promise<StateRender[]> {
  const page = await rb.browser.newPage({ viewport: opts.viewport ?? { width: 1280, height: 800 } });
  const pageErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  // the CSP in production blocks the network; do the same here so a stray request can't hang or leak
  await page.route('**/*', (route) => {
    const url = route.request().url();
    return url.startsWith('file:') || url.startsWith('data:') || url.startsWith('blob:')
      ? route.continue()
      : route.abort();
  });
  const results: StateRender[] = [];
  try {
    await page.goto(`${pathToFileURL(htmlPath).href}?toolbar=0`, { waitUntil: 'load', timeout: 20_000 });
    await page
      .waitForFunction(() => (window as any).__ARTIFACT__?.status !== 'mounting', null, { timeout: 10_000 })
      .catch(() => {});
    // an exception while the bundle loads (a module that throws on import) happens before any state exists
    const loadError = pageErrors[0];
    for (const state of states) {
      const t0 = Date.now();
      pageErrors.length = 0;
      await page.evaluate((s) => (window as any).__SP_SET_STATE__?.(s), state);
      await page.waitForTimeout(opts.settleMs ?? 350);
      const probe = await page.evaluate(() => {
        const a = (window as any).__ARTIFACT__ ?? {};
        const root = document.getElementById('artifact-root');
        return {
          status: a.status as string,
          state: a.state as string,
          message: a.message as string | undefined,
          // portals (dialogs, popovers, tooltips) render outside the root, straight into <body>
          html:
            (root?.innerHTML.length ?? 0) +
            Array.from(document.body.children)
              .filter(
                (el) => el.id !== 'root' && el.tagName !== 'SCRIPT' && !el.hasAttribute('data-screenproof-toolbar'),
              )
              .reduce((n, el) => n + el.innerHTML.length, 0),
        };
      });
      const r: StateRender = { state, status: 'ok', ms: Date.now() - t0 };
      if (probe.status === 'error') {
        r.status = 'error';
        r.message = probe.message;
      } else if (probe.status !== 'mounted' && probe.status !== undefined) {
        r.status = 'error';
        r.message = pageErrors[0] ?? `마운트되지 않았습니다 (${probe.status})`;
      } else if (probe.html === 0 && probe.status === undefined && (loadError || pageErrors[0])) {
        // the harness never ran: report the real exception, not an empty screen
        r.status = 'error';
        r.message = loadError ?? pageErrors[0];
      } else if (probe.html === 0) {
        r.status = 'blank';
        r.message = pageErrors[0];
      } else if (pageErrors.length) {
        r.message = pageErrors[0];
      }
      if (state === 'longText' && r.status === 'ok') {
        // a long word or a fixed-width row breaking a phone layout is the classic long-text bug
        const vp = page.viewportSize();
        await page.setViewportSize({ width: 375, height: 800 });
        await page.waitForTimeout(120);
        r.overflowMobile = await page.evaluate(
          () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
        );
        if (vp) await page.setViewportSize(vp);
      }
      if (opts.screenshotDir) {
        fs.mkdirSync(opts.screenshotDir, { recursive: true });
        const file = path.join(opts.screenshotDir, `${state}.png`);
        await page.screenshot({ path: file });
        r.screenshot = opts.artifactRoot ? path.relative(opts.artifactRoot, file).split(path.sep).join('/') : file;
      }
      results.push(r);
    }
  } catch (e: any) {
    const message = String(e?.message ?? e).split('\n')[0];
    for (const state of states.slice(results.length)) results.push({ state, status: 'error', message, ms: 0 });
  } finally {
    await page.close();
  }
  return results;
}
