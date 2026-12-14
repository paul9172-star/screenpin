import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Browser } from 'playwright-core';

export type StateRenderStatus = 'ok' | 'error' | 'blank';

/** A layout anomaly the headless render could see without judging the design. */
export type LayoutIssueKind = 'overlap' | 'offscreen' | 'text-clipped' | 'zero-size';
export type LayoutIssue = {
  kind: LayoutIssueKind;
  /** human-readable evidence, e.g. `p "긴 제목…" ↔ span "가격"` */
  detail: string;
  /** how many elements/pairs of this kind were found (detail shows the first few) */
  count: number;
  /** viewport widths where this exact issue was seen, widest first (e.g. [1280, 390]) */
  widths: number[];
};

export type StateRender = {
  state: string;
  status: StateRenderStatus;
  /** render error message, or the first uncaught page error for an otherwise ok state */
  message?: string;
  ms: number;
  /** path of the screenshot relative to the artifact root, when taken */
  screenshot?: string;
  /** longText only: the page scrolls sideways at a 390px phone width */
  overflowMobile?: boolean;
  /** CSS rules in the page once loaded; a styled app has hundreds, an unstyled render a handful */
  styleRules?: number;
  /** layout anomalies at desktop/mobile widths; omitted when clean */
  layout?: LayoutIssue[];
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

/** Phone width for the second layout pass; the first pass uses the render viewport (1280px by default). */
export const MOBILE_LAYOUT_WIDTH = 390;

type RawLayoutIssue = Omit<LayoutIssue, 'widths'>;

/**
 * Merge the per-width probe results. The same evidence at both widths is one issue carrying both
 * widths; evidence whose numbers differ by width (e.g. how much is cut off) stays separate so the
 * report can say which width each measurement came from.
 */
export function mergeLayoutIssues(passes: { width: number; issues: RawLayoutIssue[] }[]): LayoutIssue[] {
  const merged = new Map<string, LayoutIssue>();
  for (const pass of passes) {
    for (const issue of pass.issues) {
      const key = `${issue.kind}|${issue.detail}`;
      const prev = merged.get(key);
      if (prev) {
        if (!prev.widths.includes(pass.width)) prev.widths.push(pass.width);
        prev.count = Math.max(prev.count, issue.count);
      } else {
        merged.set(key, { ...issue, widths: [pass.width] });
      }
    }
  }
  return [...merged.values()];
}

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
 * Layout probe, run in the page as a string so test transforms cannot inject helpers into it.
 * Precision over recall, like the rule set: only anomalies a reviewer would agree are broken.
 * Intentional layering (absolute/fixed), truncation (ellipsis, line-clamp), sr-only text,
 * aria-hidden decoration, carousels (scroll/clip ancestors), running animations, closed
 * <details> and fully off-canvas drawers are all left alone.
 */
const LAYOUT_PROBE = `(() => {
  var MAX_PER_KIND = 3;
  var found = { overlap: [], offscreen: [], 'text-clipped': [], 'zero-size': [] };
  var counts = { overlap: 0, offscreen: 0, 'text-clipped': 0, 'zero-size': 0 };
  function add(kind, detail) {
    counts[kind]++;
    if (found[kind].length < MAX_PER_KIND) found[kind].push(detail);
  }
  function label(el) {
    var text = '';
    for (var i = 0; i < el.childNodes.length; i++) {
      var n = el.childNodes[i];
      if (n.nodeType === 3) text += n.textContent;
    }
    text = text.replace(/\\s+/g, ' ').trim();
    if (!text) text = (el.getAttribute('aria-label') || '').trim();
    var name = el.tagName.toLowerCase();
    if (text) return name + ' "' + (text.length > 24 ? text.slice(0, 24) + '…' : text) + '"';
    var cls = (typeof el.className === 'string' ? el.className : '').trim().split(/\\s+/)[0];
    return cls ? name + '.' + cls.slice(0, 24) : name;
  }
  function directText(el) {
    for (var i = 0; i < el.childNodes.length; i++) {
      var n = el.childNodes[i];
      if (n.nodeType === 3 && n.textContent.trim()) return true;
    }
    return false;
  }
  function ancestorClips(el, axis) {
    // a scrollable or clipping ancestor means the cut is contained (carousel, marquee, card)
    var p = el.parentElement;
    while (p && p !== document.body) {
      var cs = getComputedStyle(p);
      var v = axis === 'x' ? cs.overflowX : cs.overflowY;
      if (v === 'auto' || v === 'scroll' || v === 'hidden' || v === 'clip') return true;
      p = p.parentElement;
    }
    return false;
  }
  function inClosedDetails(el) {
    // closed <details> content is not painted, but Chrome still gives it a layout box
    var p = el.parentElement;
    var inSummary = el.tagName === 'SUMMARY';
    while (p) {
      if (p.tagName === 'SUMMARY') inSummary = true;
      if (p.tagName === 'DETAILS' && !p.open && !inSummary) return true;
      if (p.tagName === 'DETAILS') inSummary = false;
      p = p.parentElement;
    }
    return false;
  }
  function hiddenAncestor(el) {
    var p = el.parentElement;
    while (p) {
      if (p.hasAttribute && p.hasAttribute('hidden')) return true;
      if (p.tagName === 'DETAILS' && !p.open && el.tagName !== 'SUMMARY') return true;
      var cs = getComputedStyle(p);
      if (cs.display === 'none' || cs.contentVisibility === 'hidden') return true;
      p = p.parentElement;
    }
    return false;
  }
  var root = document.getElementById('artifact-root');
  var roots = [];
  if (root) roots.push(root);
  for (var bi = 0; bi < document.body.children.length; bi++) {
    var bc = document.body.children[bi];
    if (bc.id !== 'root' && bc.tagName !== 'SCRIPT' && !bc.hasAttribute('data-screenproof-toolbar')) roots.push(bc);
  }
  var els = [];
  for (var ri = 0; ri < roots.length; ri++) {
    if (ri > 0) els.push(roots[ri]);
    var desc = roots[ri].querySelectorAll('*');
    for (var di = 0; di < desc.length && els.length < 3000; di++) els.push(desc[di]);
  }
  var vw = document.documentElement.clientWidth;
  var pageClipsX = ['hidden', 'clip'].indexOf(getComputedStyle(document.documentElement).overflowX) >= 0 ||
    ['hidden', 'clip'].indexOf(getComputedStyle(document.body).overflowX) >= 0;
  var textLeaves = [];
  for (var i = 0; i < els.length; i++) {
    var el = els[i];
    var tag = el.tagName;
    if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'LINK' || tag === 'BR' || tag === 'WBR') continue;
    if (el.closest('[aria-hidden="true"]')) continue;
    if (inClosedDetails(el)) continue;
    var cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse') continue;
    if (Number.parseFloat(cs.opacity) === 0) continue;
    var r = el.getBoundingClientRect();
    // sr-only pattern: 1px box, clipped away on purpose
    if (r.width <= 1 && r.height <= 1 && (cs.clip !== 'auto' || cs.clipPath !== 'none' || cs.position === 'absolute')) continue;
    var interactive = tag === 'BUTTON' || tag === 'SELECT' || tag === 'TEXTAREA' ||
      (tag === 'A' && el.hasAttribute('href')) || el.getAttribute('role') === 'button';
    var hasText = directText(el);
    if (interactive && (r.width < 1 || r.height < 1)) {
      // a control with no box cannot be clicked; inputs are excluded (visually-hidden file inputs are idiomatic)
      if (!hiddenAncestor(el)) add('zero-size', label(el) + ' (' + Math.round(r.width) + '×' + Math.round(r.height) + 'px)');
      continue;
    }
    if (r.width < 1 || r.height < 1) continue;
    if (!hasText && !interactive) continue;
    var animated = cs.animationName !== 'none';
    if (hasText) {
      var clamp = cs.webkitLineClamp;
      var clamped = clamp && clamp !== 'none' && clamp !== '0';
      if (!clamped && el.clientHeight >= 8 &&
          (cs.overflowY === 'hidden' || cs.overflowY === 'clip') &&
          el.scrollHeight > el.clientHeight + 3) {
        add('text-clipped', label(el) + ' (내용 ' + el.scrollHeight + 'px > 높이 ' + el.clientHeight + 'px)');
      } else if (!clamped && cs.textOverflow !== 'ellipsis' && el.clientWidth >= 8 &&
          (cs.overflowX === 'hidden' || cs.overflowX === 'clip') &&
          el.scrollWidth > el.clientWidth + 3) {
        add('text-clipped', label(el) + ' (내용 ' + el.scrollWidth + 'px > 너비 ' + el.clientWidth + 'px)');
      }
    }
    if (!animated) {
      // partially cut on the left/top can never be scrolled into view; fully off-canvas is a drawer pattern
      if (r.left < -8 && r.right > 0 && !ancestorClips(el, 'x'))
        add('offscreen', label(el) + ' (왼쪽 ' + Math.round(-r.left) + 'px 잘림)');
      else if (r.top < -8 && r.bottom > 0 && cs.position !== 'static' && !ancestorClips(el, 'y'))
        add('offscreen', label(el) + ' (위쪽 ' + Math.round(-r.top) + 'px 잘림)');
      // right cut only counts when the page itself clips sideways, so the rest is unreachable;
      // a wide table the page can scroll to is a design choice, not a defect
      else if (pageClipsX && r.right > vw + 8 && r.left < vw && !ancestorClips(el, 'x'))
        add('offscreen', label(el) + ' (오른쪽 ' + Math.round(r.right - vw) + 'px 잘림)');
    }
    if (hasText && !animated && cs.transform === 'none' &&
        (cs.position === 'static' || cs.position === 'relative' || cs.position === 'sticky') &&
        textLeaves.length < 400) {
      textLeaves.push({ el: el, r: r });
    }
  }
  // text overlapping text in normal flow: negative margins, transforms and fixed heights gone wrong.
  // Absolute/fixed layering (badges, labels on images) never reaches this list.
  for (var a = 0; a < textLeaves.length; a++) {
    for (var b = a + 1; b < textLeaves.length; b++) {
      var A = textLeaves[a], B = textLeaves[b];
      if (B.r.top >= A.r.bottom) continue;
      var ow = Math.min(A.r.right, B.r.right) - Math.max(A.r.left, B.r.left);
      var oh = Math.min(A.r.bottom, B.r.bottom) - Math.max(A.r.top, B.r.top);
      if (ow <= 8 || oh <= 8) continue;
      var smaller = Math.min(A.r.width * A.r.height, B.r.width * B.r.height);
      if (ow * oh <= smaller * 0.35) continue;
      if (A.el.contains(B.el) || B.el.contains(A.el)) continue;
      add('overlap', label(A.el) + ' ↔ ' + label(B.el));
    }
  }
  var out = [];
  for (var kind in found) {
    if (counts[kind]) out.push({ kind: kind, detail: found[kind].join(', '), count: counts[kind] });
  }
  return out;
})()`;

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
      if (r.status === 'ok') {
        // Layout anomalies are only meaningful on a state that actually drew something, and a
        // probe failure must not fail the render check itself. Run the same probe at the render
        // viewport (desktop, 1280px by default) and at a phone width: responsive breakage —
        // text pulled over text, cut off, clipped, zero-size controls — often only exists on
        // one of the two. The probe's own guards (intentional layering, ellipsis/line-clamp,
        // sr-only, carousels, drawers, display:none) apply unchanged at the phone width, so
        // mobile-hidden or deliberately truncated content is not flagged.
        const desktop = page.viewportSize() ?? opts.viewport ?? { width: 1280, height: 800 };
        const passes: { width: number; issues: RawLayoutIssue[] }[] = [];
        const probeAt = async (width: number) => {
          const layout = await page.evaluate(LAYOUT_PROBE).catch(() => undefined);
          if (Array.isArray(layout)) passes.push({ width, issues: layout as RawLayoutIssue[] });
        };
        await probeAt(desktop.width);
        if (desktop.width !== MOBILE_LAYOUT_WIDTH) {
          await page.setViewportSize({ width: MOBILE_LAYOUT_WIDTH, height: desktop.height });
          // let media queries and responsive layout settle before measuring
          await page.waitForTimeout(120);
          await probeAt(MOBILE_LAYOUT_WIDTH);
          if (state === 'longText') {
            // a long word or a fixed-width row breaking a phone layout is the classic long-text bug
            r.overflowMobile = await page
              .evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1)
              .catch(() => undefined);
          }
          await page.setViewportSize(desktop);
          await page.waitForTimeout(50);
        } else if (state === 'longText') {
          r.overflowMobile = await page
            .evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1)
            .catch(() => undefined);
        }
        const layout = mergeLayoutIssues(passes);
        if (layout.length) r.layout = layout;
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
