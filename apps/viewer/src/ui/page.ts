import { APP_CSS, APP_JS } from './assets.generated';

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** The viewer shell; app.js reads the run id and the token from the page and renders everything. */
export function viewerPage(o: { runId: string; ok: boolean; locked?: boolean }): string {
  return `<!DOCTYPE html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<link rel="icon" href="data:,">
<title>Screenproof 뷰어</title>
<style>${APP_CSS}</style>
</head>
<body>
<div id="app" data-run="${escapeHtml(o.runId)}" data-ok="${o.ok ? 'true' : 'false'}" data-locked="${o.locked ? 'true' : 'false'}"><p style="padding:24px">불러오는 중…</p></div>
<script>${APP_JS.replace(/<\/script/gi, '<\\/script')}</script>
</body>
</html>`;
}
