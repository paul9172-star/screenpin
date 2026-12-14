import fs from 'node:fs';
import path from 'node:path';
import { escapeHtml } from './harness';

export type FallbackPartial = {
  /** client child component name, e.g. "Counter" */
  name: string;
  /** child file, project-relative */
  file: string;
  /** the child's single-file bundle, inlined via srcdoc so the card stays one file */
  html: string;
};

export type FallbackInput = {
  componentName: string;
  file: string;
  code: string;
  reason: string;
  /** 어떤 서버 전용 API/패턴 때문인지와 다음 행동. 있으면 사유 아래에 구체적으로 적는다. */
  detail?: string;
  previewUrl?: string;
  /**
   * `'use client'` children that could be bundled on their own. Shown under the
   * card as a partial reproduction: the parent still needs the app, but the
   * client boundary inside it is reviewable.
   */
  partials?: FallbackPartial[];
};

/** srcdoc attribute value: only `&` and `"` need escaping inside a double-quoted attribute. */
const escapeSrcdoc = (html: string) => html.replace(/&/g, '&amp;').replace(/"/g, '&quot;');

/**
 * The card shown when a component cannot render in isolation (spec FR-14, §3.3).
 * Failure is stated plainly with the reason and an alternative, never hidden.
 * When the server component renders `'use client'` children, those are bundled
 * separately and shown under the card (partial reproduction).
 */
export function fallbackHtml(f: FallbackInput): string {
  const preview = f.previewUrl
    ? `<a class="btn" href="${escapeHtml(f.previewUrl)}" target="_blank" rel="noopener">Preview에서 이 화면 열기 ↗</a>`
    : '<p class="muted">preview.baseUrl을 설정하면 Preview 링크로 대신 보여 드립니다.</p>';
  const partials = (f.partials ?? [])
    .map(
      (p) => `<section class="partial">
<h2>${escapeHtml(p.name)} <span class="badge ok">클라이언트 경계 부분 렌더</span></h2>
<p><code>${escapeHtml(p.file)}</code> · 서버 부모 없이 이 부분만 격리 렌더한 화면입니다. 부모가 넘기는 실제 props 대신 상태별 예시 값을 씁니다.</p>
<iframe title="${escapeHtml(p.name)} 부분 렌더" sandbox="allow-scripts" srcdoc="${escapeSrcdoc(p.html)}"></iframe>
</section>`,
    )
    .join('\n');
  return `<!DOCTYPE html>
<html lang="ko">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(f.componentName)} · 격리 렌더 실패</title>
<style>
:root{color-scheme:light dark;--bg:#f5f6f8;--card:#fff;--ink:#16191d;--muted:#5d6670;--line:#dde1e6;--warn:#c2410c;--ok:#15803d}
@media (prefers-color-scheme:dark){:root{--bg:#111316;--card:#1a1d21;--ink:#e8ebee;--muted:#9aa3ad;--line:#2c3137;--warn:#fb923c;--ok:#4ade80}}
body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--ink);font:14px/1.55 system-ui,-apple-system,"Apple SD Gothic Neo","Malgun Gothic",sans-serif;padding:24px;box-sizing:border-box}
.wrap{max-width:460px;width:100%;display:grid;gap:16px}
.wrap:has(.partial){max-width:960px}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:22px}
h1{font-size:16px;margin:0 0 4px;display:flex;gap:8px;align-items:center;flex-wrap:wrap}
h2{font-size:14px;margin:0 0 4px;display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.badge{font-size:11px;font-weight:700;color:var(--warn);border:1px solid currentColor;border-radius:999px;padding:0 8px}
.badge.ok{color:var(--ok)}
code{font:12px ui-monospace,Menlo,monospace;background:var(--bg);padding:1px 5px;border-radius:4px}
p{margin:8px 0;color:var(--muted)}
.detail{color:var(--ink);background:var(--bg);border:1px solid var(--line);border-radius:8px;padding:10px 12px}
.btn{display:inline-block;margin-top:8px;padding:9px 14px;border-radius:8px;background:var(--ink);color:var(--card);text-decoration:none;font-weight:600}
.muted{font-size:13px}
.partial{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:22px}
.partial iframe{display:block;width:100%;height:480px;border:1px solid var(--line);border-radius:8px;background:#fff}
</style></head>
<body><main class="wrap">
<section class="card" role="alert">
<h1>${escapeHtml(f.componentName)} <span class="badge">격리 렌더 실패</span></h1>
<p><code>${escapeHtml(f.file)}</code> · <code>${escapeHtml(f.code)}</code></p>
<p>사유: ${escapeHtml(f.reason)}</p>
${f.detail ? `<p class="detail">${escapeHtml(f.detail)}</p>` : ''}
${preview}
<p class="muted">이 컴포넌트의 체크리스트는 PR 코멘트에 그대로 제공됩니다.</p>
</section>
${partials}
</main></body></html>
`;
}

export function writeFallback(outDir: string, f: FallbackInput): string {
  fs.mkdirSync(outDir, { recursive: true });
  const file = path.join(outDir, 'index.html');
  fs.writeFileSync(file, fallbackHtml(f));
  return file;
}
