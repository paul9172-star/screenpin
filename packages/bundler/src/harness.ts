import fs from 'node:fs';
import path from 'node:path';
import type { ProjectContext } from './project';
import { SHIM_FILES } from './shims';

export type HarnessTarget = { file: string; exportName: string; displayName: string };

/**
 * Write the entry files that mount one component on its own.
 * W1 renders the default state with empty props; W2 adds the five state fixtures and the
 * postMessage state switch (spec §5.3-c-1).
 */
export function writeHarness(dir: string, target: HarnessTarget, ctx: ProjectContext): void {
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, body] of Object.entries(SHIM_FILES)) fs.writeFileSync(path.join(dir, name), body);

  fs.writeFileSync(
    path.join(dir, '_env.ts'),
    `const g: any = globalThis;
g.process = g.process || { env: { NODE_ENV: 'production' } };
g.global = g.global || g;
// An artifact never reaches the network (CSP connect-src 'none'); pending requests keep data hooks in loading.
g.fetch = () => new Promise(() => {});
`,
  );

  const imports: string[] = [];
  const providers: [string, string][] = [];
  if (ctx.has('@tanstack/react-query') && ctx.installed('@tanstack/react-query')) {
    imports.push(`import { QueryClient, QueryClientProvider } from '@tanstack/react-query';`);
    providers.push([
      'QueryClientProvider',
      'client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}',
    ]);
  }
  if (ctx.has('react-redux') && ctx.installed('react-redux')) {
    imports.push(`import { Provider as ReduxProvider } from 'react-redux';`);
    providers.push([
      'ReduxProvider',
      'store={{ getState: () => ({}), subscribe: () => () => {}, dispatch: (a: any) => a, replaceReducer: () => {} } as any}',
    ]);
  }
  if (ctx.has('next-intl') && ctx.installed('next-intl')) {
    imports.push(`import { NextIntlClientProvider } from 'next-intl';`);
    providers.push([
      'NextIntlClientProvider',
      'locale="ko" messages={{}} onError={() => {}} getMessageFallback={({ key }: any) => key}',
    ]);
  }
  if (ctx.has('next-auth') && ctx.installed('next-auth')) {
    imports.push(`import { SessionProvider } from 'next-auth/react';`);
    providers.push(['SessionProvider', 'session={null}']);
  }
  const open = providers.map(([n, p]) => `<${n} ${p}>`).join('');
  const close = providers
    .map(([n]) => `</${n}>`)
    .reverse()
    .join('');
  const mount =
    ctx.reactMajor >= 18
      ? `import { createRoot } from 'react-dom/client';\nconst mount = (el: any) => createRoot(document.getElementById('root')!).render(el);`
      : `import ReactDOM from 'react-dom';\nconst mount = (el: any) => (ReactDOM as any).render(el, document.getElementById('root'));`;

  fs.writeFileSync(
    path.join(dir, 'main.tsx'),
    `import './_env';
import React from 'react';
${mount}
${ctx.globalCss ? `import ${JSON.stringify(ctx.globalCss)};` : ''}
${imports.join('\n')}
import * as Mod from ${JSON.stringify(target.file)};

const Comp: any = (Mod as any)[${JSON.stringify(target.exportName)}] ?? (Mod as any).default;
const w: any = window;
const send = (msg: any) => { try { parent !== window && parent.postMessage({ source: 'screenproof', ...msg }, '*'); } catch {} };
w.__ARTIFACT__ = { status: 'mounting' };

class Boundary extends React.Component<any, { err: any }> {
  state = { err: null as any };
  static getDerivedStateFromError(err: any) { return { err }; }
  componentDidCatch(err: any) {
    w.__ARTIFACT__ = { status: 'error', message: String(err?.message ?? err) };
    send({ type: 'render-error', message: w.__ARTIFACT__.message });
  }
  componentDidMount() {
    if (w.__ARTIFACT__.status === 'mounting') { w.__ARTIFACT__ = { status: 'mounted' }; send({ type: 'ready', height: document.body.scrollHeight }); }
  }
  render() { return this.state.err ? <pre id="artifact-error">{String(this.state.err?.message ?? this.state.err)}</pre> : this.props.children; }
}

window.addEventListener('error', (e) => send({ type: 'render-error', message: String(e.message) }));
if (typeof Comp !== 'function' && typeof Comp !== 'object') {
  w.__ARTIFACT__ = { status: 'error', message: 'export를 찾지 못했습니다: ${target.exportName}' };
} else {
  mount(<Boundary>${open}<React.Suspense fallback={null}><div id="artifact-root"><Comp /></div></React.Suspense>${close}</Boundary>);
}
`,
  );

  fs.writeFileSync(
    path.join(dir, 'index.html'),
    `<!DOCTYPE html>
<html lang="ko">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(target.displayName)} · Screenproof</title></head>
<body><div id="root"></div><script type="module" src="./main.tsx"></script></body>
</html>
`,
  );
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}
