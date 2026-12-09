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
  /** CSS rules in the page once loaded; a styled app has hundreds, an unstyled render a handful */
  styleRules?: number;
};

export type RenderBrowser = {
  browser: Browser;
  label: string;
  /** how this browser was launched, so a crashed one can be replaced */
  relaunch?: () => Promise<Browser>;
  /** in-flight relaunch shared by concurrent render checks */
  relaunching?: Promise<void>;
};

/**
 * A component stuck in an endless render can eat the renderer's memory until the system kills Chrome
 * (seen in the corpus: 2 GB, then the whole run hung). Cap each page's JS heap so only that page dies.
 */
const CHROME_ARGS = ['--js-flags=--max-old-space-size=512'];

/** Replace the browser if it crashed or was killed, so the next component still gets checked. */
export async function ensureBrowser(rb: RenderBrowser): Promise<void> {
  if (rb.browser.isConnected()) return;
  if (!rb.relaunch) throw new Error('브라우저가 종료되었습니다');
  rb.relaunching ??= rb
    .relaunch()
    .then((b) => {
      rb.browser = b;
    })
    .finally(() => {
      rb.relaunching = undefined;
    });
  await rb.relaunching;
}

/**
 * Open a headless Chrome without downloading one: SCREENPIN_CHROME (a path), then the installed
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
  const chrome = process.env.SCREENPIN_CHROME || process.env.SCREENPROOF_CHROME;
  if (chrome)
    attempts.push({
      label: path.basename(chrome),
      opts: { executablePath: chrome },
    });
  attempts.push(
    { label: 'Chrome', opts: { channel: 'chrome' } },
    { label: 'Edge', opts: { channel: 'msedge' } },
    { label: 'Chromium', opts: {} },
  );
  const errors: string[] = [];
  for (const a of attempts) {
    try {
      const launch = () => chromium.launch({ headless: true, args: CHROME_ARGS, ...a.opts });
      const browser = await launch();
      return { browser, label: `${a.label} ${browser.version()}`, relaunch: launch };
    } catch (e: any) {
      errors.push(`${a.label}: ${String(e?.message ?? e).split('\n')[0]}`);
    }
  }
  return {
    error: `헤드리스 브라우저를 찾지 못했습니다 (Chrome을 설치하거나 SCREENPIN_CHROME에 경로를 지정하세요) — ${errors.join(' / ')}`,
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
  /** give up on one bundle after this long (endless renders, heavy work); default 60s */
  timeoutMs?: number;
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
  await ensureBrowser(rb);
  const page = await rb.browser.newPage({ viewport: opts.viewport ?? { width: 1280, height: 800 } });
  const limitMs = opts.timeoutMs ?? 60_000;
  let timer: NodeJS.Timeout | undefined;
  // the checks race a deadline and a page crash, so one runaway component cannot hang the whole run
  const guard = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`렌더 확인 시간 초과 (${limitMs / 1000}초): 무한 렌더나 무거운 연산 의심`)),
      limitMs,
    );
    page.on('crash', () => reject(new Error('페이지가 멈췄습니다 (메모리 초과: 무한 렌더 의심)')));
  });
  guard.catch(() => {});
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
  const work = async () => {
    await page.goto(`${pathToFileURL(htmlPath).href}?toolbar=0`, { waitUntil: 'load', timeout: 20_000 });
    await page
      .waitForFunction(() => (window as any).__ARTIFACT__?.status !== 'mounting', null, { timeout: 5_000 })
      .catch(() => {});
    // an exception while the bundle loads (a module that throws on import) happens before any state exists
    const loadError = pageErrors[0];
    // count style rules inside @layer/@media/@supports too: Tailwind v4 puts everything in a few @layer blocks
    const styleRules = await page.evaluate(() => {
      // no inner functions here: tsx/esbuild would inject a __name helper that does not exist in the page
      let n = 0;
      const stack: CSSRuleList[] = [];
      for (const sheet of Array.from(document.styleSheets)) {
        try {
          stack.push(sheet.cssRules);
        } catch {}
      }
      while (stack.length) {
        for (const r of Array.from(stack.pop()!)) {
          // with CSS nesting a style rule has its own (usually empty) cssRules: count it and walk into it
          if (r.type === CSSRule.STYLE_RULE) n++;
          const inner = (r as CSSGroupingRule).cssRules;
          if (inner?.length) stack.push(inner);
        }
      }
      return n;
    });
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
          // "blank" means nothing visible, not "no HTML": an empty <div class="card-title"> renders nothing.
          // Visible = text, a media or form element, or a box with a background, border or shadow.
          // Portals (dialogs, popovers) render outside the root, straight into <body>.
          // (No inner functions here: test transforms inject a __name helper that the page does not have.)
          html: (() => {
            const roots: Element[] = [];
            if (root) roots.push(root);
            for (const el of Array.from(document.body.children))
              if (el.id !== 'root' && el.tagName !== 'SCRIPT' && !el.hasAttribute('data-screenpin-toolbar'))
                roots.push(el);
            for (const r of roots) {
              if ((r.textContent ?? '').trim().length) return 1;
              if (r.querySelector('img,svg,canvas,video,picture,input,select,textarea,button,iframe,[role="img"]'))
                return 1;
              const all = Array.from(r.querySelectorAll('*')).slice(0, 2000);
              for (const el of all) {
                const b = el.getBoundingClientRect();
                if (b.width * b.height < 16) continue;
                const cs = getComputedStyle(el);
                const bg = cs.backgroundColor;
                if (
                  (bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') ||
                  cs.backgroundImage !== 'none' ||
                  Number.parseFloat(cs.borderTopWidth) > 0 ||
                  Number.parseFloat(cs.borderBottomWidth) > 0 ||
                  cs.boxShadow !== 'none'
                )
                  return 1;
              }
            }
            return 0;
          })(),
        };
      });
      const r: StateRender = { state, status: 'ok', ms: Date.now() - t0, styleRules };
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
  };
  try {
    const running = work();
    running.catch(() => {});
    await Promise.race([running, guard]);
  } catch (e: any) {
    const message = String(e?.message ?? e).split('\n')[0];
    for (const state of states.slice(results.length)) results.push({ state, status: 'error', message, ms: 0 });
  } finally {
    clearTimeout(timer);
    // a crashed or frozen page may never answer close()
    await Promise.race([page.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))]);
  }
  return results;
}
