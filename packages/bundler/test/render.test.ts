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

  it('reports layout anomalies: overlap, clipped text, cut off, zero-size control', async (ctx) => {
    if (!rb) {
      ctx.skip();
      return;
    }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-layout-'));
    const layoutOf = async (body: string) => {
      const f = path.join(dir, `${Math.random().toString(36).slice(2)}.html`);
      fs.writeFileSync(
        f,
        `<!DOCTYPE html><html><body style="margin:0"><div id="root"><div id="artifact-root">${body}</div></div><script>window.__ARTIFACT__ = { status: 'mounted', state: 'default' }; window.__SP_SET_STATE__ = () => {};</script></body></html>`,
      );
      const res = await renderStates(rb!, f, ['default'], { settleMs: 50 });
      expect(res[0]!.status).toBe('ok');
      return res[0]!.layout ?? [];
    };
    const kinds = async (body: string) => (await layoutOf(body)).map((l) => l.kind);

    // text pulled over text by a negative margin; identical evidence at both widths merges into one
    const overlap = await layoutOf(
      '<p style="margin:0;height:40px">첫째 줄 텍스트입니다</p><p style="margin:-30px 0 0">둘째 줄 텍스트입니다</p>',
    );
    expect(overlap.map((l) => [l.kind, l.widths])).toEqual([['overlap', [1280, 390]]]);
    // fixed height cuts the second line off
    expect(
      await kinds(
        '<div style="height:20px;overflow:hidden;width:200px">아주 긴 설명 텍스트가 여러 줄에 걸쳐 이어집니다 계속 이어집니다</div>',
      ),
    ).toEqual(['text-clipped']);
    // nowrap + hidden without ellipsis
    expect(
      await kinds('<div style="width:80px;overflow:hidden;white-space:nowrap">잘리는 긴 제목 텍스트입니다</div>'),
    ).toEqual(['text-clipped']);
    // partially cut on the left: unreachable by scrolling
    expect(await kinds('<div style="margin-left:-60px;width:200px">왼쪽이 잘린 텍스트</div>')).toEqual(['offscreen']);
    // right cut counts when the page clips sideways; the cut amount differs by width,
    // so desktop and mobile stay separate entries carrying their own width
    const rightCut = await layoutOf(
      '<style>body{overflow-x:hidden}</style><div style="width:1400px">오른쪽이 잘리는 넓은 행</div>',
    );
    expect(rightCut.map((l) => [l.kind, l.widths])).toEqual([
      ['offscreen', [1280]],
      ['offscreen', [390]],
    ]);
    // a button with no box cannot be clicked
    const zero = await layoutOf(
      '<p>상품 설명</p><button style="width:0;height:0;padding:0;border:0;overflow:hidden">결제하기</button>',
    );
    expect(zero.map((l) => l.kind)).toEqual(['zero-size']);
    expect(zero[0]!.detail).toContain('결제하기');
  }, 60_000);

  it('reports layout anomalies that only exist at the mobile width (390px)', async (ctx) => {
    if (!rb) {
      ctx.skip();
      return;
    }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-layout-'));
    const layoutOf = async (body: string) => {
      const f = path.join(dir, `${Math.random().toString(36).slice(2)}.html`);
      fs.writeFileSync(
        f,
        `<!DOCTYPE html><html><body style="margin:0"><div id="root"><div id="artifact-root">${body}</div></div><script>window.__ARTIFACT__ = { status: 'mounted', state: 'default' }; window.__SP_SET_STATE__ = () => {};</script></body></html>`,
      );
      const res = await renderStates(rb!, f, ['default'], { settleMs: 50 });
      expect(res[0]!.status).toBe('ok');
      return res[0]!.layout ?? [];
    };
    const mobileOnly = '<style>@media (max-width:480px){.m{margin-top:-30px}}</style>';

    // overlap introduced only by the mobile media query
    const overlap = await layoutOf(
      `${mobileOnly}<p style="margin:0;height:40px">첫째 줄 텍스트입니다</p><p class="m">둘째 줄 텍스트입니다</p>`,
    );
    expect(overlap.map((l) => [l.kind, l.widths])).toEqual([['overlap', [390]]]);
    // text clipped only once the box narrows on mobile
    const clipped = await layoutOf(
      '<style>.box{width:300px}@media (max-width:480px){.box{width:90px}}</style>' +
        '<div class="box" style="height:24px;line-height:20px;overflow:hidden;white-space:nowrap">모바일에서만 잘리는 제목</div>',
    );
    expect(clipped.map((l) => [l.kind, l.widths])).toEqual([['text-clipped', [390]]]);
    // a control that collapses to zero size only on mobile
    const zero = await layoutOf(
      '<style>@media (max-width:480px){.pay{width:0;height:0;padding:0;border:0;overflow:hidden}}</style>' +
        '<p>상품 설명</p><button class="pay">결제하기</button>',
    );
    expect(zero.map((l) => [l.kind, l.widths])).toEqual([['zero-size', [390]]]);
    // right cut that fits the desktop but not the phone, page clips sideways
    const cut = await layoutOf(
      '<style>body{overflow-x:hidden}</style><div style="width:600px">모바일에서 오른쪽이 잘리는 행</div>',
    );
    expect(cut.map((l) => [l.kind, l.widths])).toEqual([['offscreen', [390]]]);
  }, 60_000);

  it('does not flag intentional layering, truncation, sr-only, carousels or drawers', async (ctx) => {
    if (!rb) {
      ctx.skip();
      return;
    }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-layout-'));
    const layoutOf = async (body: string) => {
      const f = path.join(dir, `${Math.random().toString(36).slice(2)}.html`);
      fs.writeFileSync(
        f,
        `<!DOCTYPE html><html><body style="margin:0"><div id="root"><div id="artifact-root">${body}</div></div><script>window.__ARTIFACT__ = { status: 'mounted', state: 'default' }; window.__SP_SET_STATE__ = () => {};</script></body></html>`,
      );
      const res = await renderStates(rb!, f, ['default'], { settleMs: 50 });
      return res[0]!.layout ?? [];
    };

    // clean card
    expect(await layoutOf('<div><h2>상품명</h2><p>24,000원</p><button>담기</button></div>')).toEqual([]);
    // absolute badge over a title is layering, not overlap
    expect(
      await layoutOf(
        '<div style="position:relative;width:300px"><p style="margin:0;height:40px">상품 제목 텍스트</p><span style="position:absolute;top:0;left:0">NEW</span></div>',
      ),
    ).toEqual([]);
    // ellipsis and line-clamp are deliberate truncation
    expect(
      await layoutOf(
        '<div style="width:80px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis">줄임 표시되는 긴 제목</div>',
      ),
    ).toEqual([]);
    expect(
      await layoutOf(
        '<div style="width:120px;display:-webkit-box;-webkit-line-clamp:1;-webkit-box-orient:vertical;overflow:hidden">한 줄로 줄이는 긴 설명 텍스트입니다</div>',
      ),
    ).toEqual([]);
    // sr-only text and aria-hidden decoration
    expect(
      await layoutOf(
        '<p>보이는 텍스트</p><span style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)">스크린리더 전용</span><div aria-hidden="true" style="margin-left:-80px;width:200px">장식</div>',
      ),
    ).toEqual([]);
    // carousel track clipped by its container, fully off-canvas drawer, closed details, hidden file input
    expect(
      await layoutOf(
        '<div style="width:300px;overflow:hidden"><div style="margin-left:-60px;width:200px">캐러셀 항목</div></div>' +
          '<nav style="position:fixed;left:-300px;top:0;width:280px">메뉴</nav>' +
          '<details><summary>자세히</summary><button>숨은 버튼</button></details>' +
          '<label>파일 선택<input type="file" style="width:0;height:0;position:absolute"></label>',
      ),
    ).toEqual([]);
    // a wide row the page can scroll to is not cut off
    expect(await layoutOf('<div style="width:1400px">스크롤하면 보이는 넓은 행</div>')).toEqual([]);
    // mobile: content hidden by a media query, deliberate ellipsis, a swipeable row and an
    // off-canvas drawer are responsive patterns, not anomalies at 390px either
    expect(
      await layoutOf(
        '<style>.title{width:600px}@media (max-width:480px){.desktop-nav{display:none}.title{width:90px}}</style>' +
          '<nav class="desktop-nav"><button>데스크톱 전용 메뉴</button></nav>' +
          '<div class="title" style="overflow:hidden;white-space:nowrap;text-overflow:ellipsis">모바일에서 줄임 표시되는 긴 제목</div>' +
          '<div style="display:flex;overflow-x:auto"><div style="flex:0 0 300px">카드 1</div><div style="flex:0 0 300px">카드 2</div></div>' +
          '<nav style="position:fixed;left:-300px;top:0;width:280px">모바일 메뉴</nav>' +
          '<p>본문 텍스트</p><button>담기</button>',
      ),
    ).toEqual([]);
  }, 60_000);
});
