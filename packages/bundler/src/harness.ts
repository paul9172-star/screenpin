import fs from 'node:fs';
import path from 'node:path';
import { type ComponentStates, STATE_LABELS, UI_STATES, generateStates } from '@screenproof/core';
import type { ProjectContext } from './project';
import { SHIM_FILES } from './shims';

export type HarnessTarget = {
  file: string;
  exportName: string;
  displayName: string;
  /**
   * render inside these, outermost first: the app's layout providers and/or the parent a compound piece needs
   * (PopoverTrigger inside Popover). `open` passes defaultOpen so a dialog or popover shows its content.
   */
  wrap?: { from: string; exportName: string; open?: boolean }[];
};

/** What the bundle embeds as `__states.json`. */
export type HarnessStatesFile = {
  component: string;
  order: string[];
  labels: Record<string, string>;
  fixtures: Record<string, { props: Record<string, unknown>; fetch: 'pending' | 'reject' | 'empty' }>;
  coverage: { state: string; effective: boolean; reason: string }[];
  /** the component's own GET requests answered from their declared response types (core fetchEndpoints) */
  fetchMocks?: { prefix: string; responses: Record<string, unknown> }[];
};

/**
 * Vite projects read `import.meta.env.VITE_*`, often all at once (`Object.entries(import.meta.env)`) and through
 * a validator. Collect the keys from env example files and the source, and give each a harmless placeholder.
 */
export function viteEnvKeys(root: string): string[] {
  const keys = new Set<string>();
  for (const name of [
    '.env.example',
    '.env.sample',
    '.env.local.example',
    '.env.template',
    '.env.development',
    '.env',
  ]) {
    const f = path.join(root, name);
    if (!fs.existsSync(f)) continue;
    for (const m of fs.readFileSync(f, 'utf8').matchAll(/^\s*(?:export\s+)?(VITE_[A-Z0-9_]+)\s*=/gm)) keys.add(m[1]!);
  }
  const src = path.join(root, 'src');
  if (fs.existsSync(src)) {
    let budget = 3000;
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (budget <= 0) return;
        const p = path.join(dir, e.name);
        if (e.isDirectory()) {
          if (e.name !== 'node_modules' && !e.name.startsWith('.')) walk(p);
        } else if (/\.[cm]?[jt]sx?$/.test(e.name)) {
          budget--;
          for (const m of fs.readFileSync(p, 'utf8').matchAll(/import\.meta\.env\.(VITE_[A-Z0-9_]+)/g)) keys.add(m[1]!);
        }
      }
    };
    walk(src);
  }
  return [...keys].sort();
}

export function placeholderEnv(key: string): string {
  if (/(ENABLE|DISABLE|MOCK|DEBUG|FLAG)/.test(key)) return 'false';
  if (/PORT$/.test(key)) return '8080';
  if (/(URL|URI|ORIGIN|HOST|ENDPOINT)$/.test(key)) return 'http://localhost:3000';
  if (/EMAIL/.test(key)) return 'user@example.com';
  return 'screenproof-placeholder';
}

export function statesFile(component: string, states: ComponentStates): HarnessStatesFile {
  return {
    component,
    order: [...UI_STATES],
    labels: { ...STATE_LABELS },
    fixtures: states.fixtures,
    coverage: states.coverage,
    ...(states.fetchMocks?.length ? { fetchMocks: states.fetchMocks } : {}),
  };
}

const ENV = `const g: any = globalThis;
// Env validators such as t3-env throw at import time when NEXT_PUBLIC_* values are missing, which would
// blank every component that reaches them. Public variables get a harmless placeholder, secrets stay unset.
const placeholder = (k: string) =>
  /(URL|URI|ORIGIN|HOST)$/i.test(k) ? 'http://localhost:3000' : /EMAIL/i.test(k) ? 'user@example.com' : 'screenproof-placeholder';
const baseEnv: Record<string, string> = { NODE_ENV: 'production', SKIP_ENV_VALIDATION: '1', ...__SP_CONFIG_ENV__ };
const env = new Proxy(baseEnv, {
  get: (t, k) =>
    typeof k === 'string' && !(k in t) && /^(NEXT_PUBLIC_|VITE_|PUBLIC_)/.test(k) ? placeholder(k) : (t as any)[k],
  has: (t, k) => k in t || (typeof k === 'string' && /^(NEXT_PUBLIC_|VITE_|PUBLIC_)/.test(k)),
});
g.__SP_ENV__ = env;
g.process = g.process || { env };
if (!g.process.env) g.process.env = env;
// libraries that touch Node's process at import time (dotenv/config reads process.argv, others cwd/versions)
const p = g.process;
p.argv ??= [];
p.cwd ??= () => '/';
p.platform ??= 'browser';
p.versions ??= {};
p.version ??= '';
p.browser ??= true;
p.nextTick ??= (fn: (...a: unknown[]) => void, ...args: unknown[]) => Promise.resolve().then(() => fn(...args));
g.global = g.global || g;
// An artifact never reaches the network (CSP connect-src 'none'). Each state decides how requests end:
// pending keeps data hooks loading, reject drives their error branch, empty answers with [].
g.__SP_FETCH__ = 'pending';
g.__SP_FETCH_MOCKS__ = [];
const spJson = (body: unknown) =>
  Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } }));
g.fetch = (input: any, init?: any) => {
  const mode = g.__SP_FETCH__;
  // endpoints whose response type the component declares: answer with that state's mock data
  let path = '';
  try {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : String(input?.url ?? '');
    const u = new URL(raw, 'http://sp.local');
    path = (u.host === 'sp.local' ? '' : u.origin) + u.pathname;
  } catch {}
  const method = String(init?.method ?? input?.method ?? 'GET').toUpperCase();
  // exact path first, then the longest prefix (/api/jobs/<id> was recorded as /api/jobs)
  const hit = path
    ? (g.__SP_FETCH_MOCKS__ as any[])
        .filter((m) => path === m.prefix || path.startsWith(m.prefix + '/'))
        .sort((a, b) => Number(path === b.prefix) - Number(path === a.prefix) || b.prefix.length - a.prefix.length)[0]
    : undefined;
  if (hit && method !== 'GET' && mode !== 'reject') return spJson({ ok: true });
  if (hit && mode !== 'reject' && hit.responses[g.__SP_STATE__] !== undefined) return spJson(hit.responses[g.__SP_STATE__]);
  if (mode === 'reject') return Promise.reject(new TypeError('Failed to fetch'));
  if (mode === 'empty') return Promise.resolve(new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } }));
  return new Promise(() => {});
};
`;

/**
 * Floating state switcher shown only when the bundle is opened on its own (not inside the viewer iframe),
 * so a downloaded artifact is reviewable before the hosted viewer exists. Lives in a shadow root so the
 * component's CSS and the toolbar's CSS never touch.
 */
const TOOLBAR = `type Item = { state: string; label: string; effective: boolean; reason: string };

export function mountToolbar(component: string, items: Item[], onPick: (s: string) => void) {
  const host = document.createElement('div');
  host.setAttribute('data-screenproof-toolbar', '');
  document.body.appendChild(host);
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = \`<style>
    :host{all:initial}
    .bar{position:fixed;left:50%;bottom:16px;transform:translateX(-50%);width:max-content;z-index:2147483647;display:flex;align-items:center;gap:4px;padding:6px;border-radius:12px;background:#111827;color:#f9fafb;font:500 13px/1.2 system-ui,-apple-system,"Apple SD Gothic Neo","Malgun Gothic",sans-serif;box-shadow:0 8px 24px rgba(0,0,0,.25);max-width:calc(100vw - 32px);flex-wrap:wrap}
    .name{padding:0 8px;color:#9ca3af;font-family:ui-monospace,Menlo,monospace;font-size:12px}
    button{all:unset;cursor:pointer;padding:6px 10px;border-radius:8px;color:#e5e7eb}
    button:hover{background:#1f2937}
    button:focus-visible{outline:2px solid #60a5fa;outline-offset:1px}
    button[aria-pressed="true"]{background:#f9fafb;color:#111827}
    button.dim{opacity:.55}
    kbd{font:11px ui-monospace,Menlo,monospace;opacity:.6;margin-right:4px}
  </style><div class="bar" role="toolbar" aria-label="화면 상태"></div>\`;
  const bar = root.querySelector('.bar')!;
  const name = document.createElement('span');
  name.className = 'name';
  name.textContent = component;
  bar.appendChild(name);
  const buttons = items.map((it, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.innerHTML = '<kbd>' + (i + 1) + '</kbd>' + it.label;
    b.title = (it.effective ? '' : '변화 없을 수 있음: ') + it.reason;
    if (!it.effective) b.className = 'dim';
    b.addEventListener('click', () => onPick(it.state));
    bar.appendChild(b);
    return b;
  });
  window.addEventListener('keydown', (e) => {
    const t = e.target as HTMLElement | null;
    if (e.metaKey || e.ctrlKey || e.altKey || (t && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) || t?.isContentEditable) return;
    const n = Number(e.key);
    if (n >= 1 && n <= items.length) onPick(items[n - 1]!.state);
  });
  return {
    update(state: string) {
      buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(items[i]!.state === state)));
    },
  };
}
`;

/**
 * Write the entry files that mount one component on its own, with all five states embedded.
 * The state comes from `?state=` (or `#state=`) on load and from `set-state` messages afterwards.
 * Messages are trusted only from the parent window and, when the page was given a nonce, only with it
 * (spec §5.3-c-1, §5.3-c-6: an opaque-origin iframe can't check `event.origin`).
 */
export function writeHarness(dir: string, target: HarnessTarget, ctx: ProjectContext, states?: ComponentStates): void {
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, body] of Object.entries(SHIM_FILES)) fs.writeFileSync(path.join(dir, name), body);
  const configEnv = ctx.config?.config.env ?? {};
  fs.writeFileSync(path.join(dir, '_env.ts'), ENV.replace('__SP_CONFIG_ENV__', JSON.stringify(configEnv)));
  // Vite reads .env from its root (this folder); secrets never come from the project, only placeholders
  const viteKeys = [
    ...new Set([...viteEnvKeys(ctx.root), ...Object.keys(configEnv).filter((k) => /^(VITE_|PUBLIC_)/.test(k))]),
  ];
  if (viteKeys.length)
    fs.writeFileSync(
      path.join(dir, '.env'),
      viteKeys.map((k) => `${k}=${configEnv[k] ?? placeholderEnv(k)}`).join('\n'),
    );
  fs.writeFileSync(path.join(dir, '_toolbar.ts'), TOOLBAR);
  fs.writeFileSync(
    path.join(dir, '__states.json'),
    JSON.stringify(statesFile(target.displayName, states ?? generateStates({ type: 'object', properties: {} }))),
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
  // Lingui: runtime components (useLingui, I18nProvider-scoped Trans) need an activated i18n instance
  if (ctx.installed('@lingui/react') && ctx.installed('@lingui/core')) {
    imports.push(`import { I18nProvider as SpI18nProvider } from '@lingui/react';`);
    imports.push(`import { i18n as spI18n } from '@lingui/core';`);
    providers.push(['SpI18nProvider', "i18n={(spI18n.loadAndActivate({ locale: 'ko', messages: {} }), spI18n)}"]);
  }
  // nuqs outside Next (Remix, React Router, Vite): query-state hooks need an adapter
  if (ctx.installed('nuqs') && !ctx.has('next') && ctx.resolve('nuqs/adapters/testing')) {
    imports.push(`import { NuqsTestingAdapter as SpNuqsAdapter } from 'nuqs/adapters/testing';`);
    providers.push(['SpNuqsAdapter', '']);
  }
  if (ctx.has('next-auth') && ctx.installed('next-auth')) {
    imports.push(`import { SessionProvider } from 'next-auth/react';`);
    providers.push(['SessionProvider', 'session={null}']);
  }
  // React Router: routes and links need a router. Skip when the component builds its own (a nested Router throws).
  const routerPkg = ['react-router-dom', 'react-router'].find((p) => ctx.has(p) && ctx.installed(p));
  if (routerPkg) {
    let own = '';
    try {
      own = fs.readFileSync(target.file, 'utf8');
    } catch {}
    if (
      !/\b(createBrowserRouter|createHashRouter|createMemoryRouter|BrowserRouter|HashRouter|MemoryRouter|RouterProvider)\b/.test(
        own,
      )
    ) {
      imports.push(`import { MemoryRouter } from '${routerPkg}';`);
      providers.push(['MemoryRouter', "initialEntries={['/']}"]);
    }
  }
  // TanStack Router: Link and useNavigate need a router. Render the component as the root route of a memory
  // router; the tree goes in through a context so state switches still re-render it. Errors are rethrown so the
  // harness boundary (not the router's own) records them.
  let tanstack = false;
  if (ctx.has('@tanstack/react-router') && ctx.installed('@tanstack/react-router')) {
    let own = '';
    try {
      own = fs.readFileSync(target.file, 'utf8');
    } catch {}
    if (!/\b(createRouter|RouterProvider)\b/.test(own)) {
      tanstack = true;
      imports.push(
        "import { createRootRoute as spRootRoute, createRouter as spCreateRouter, RouterProvider as SpRouterProvider, createMemoryHistory as spMemoryHistory } from '@tanstack/react-router';",
        'const SpInner = React.createContext<any>(null);',
        // the router catches render errors itself; report them to the harness after the boundary marks the state mounted
        'function SpRouteError({ error }: any) { React.useEffect(() => { const w: any = window; w.__ARTIFACT__ = { status: \'error\', state: w.__ARTIFACT__?.state, message: String(error?.message ?? error) }; }, [error]); return <pre id="artifact-error">{String(error?.message ?? error)}</pre>; }',
        // a fresh router per mount, so an error in one state does not stick to the next
        "function SpRouted({ children }: any) { const router = React.useMemo(() => spCreateRouter({ routeTree: spRootRoute({ component: () => React.useContext(SpInner), errorComponent: SpRouteError }), history: spMemoryHistory({ initialEntries: ['/'] }), defaultErrorComponent: SpRouteError }), []); return <SpInner.Provider value={children}><SpRouterProvider router={router} /></SpInner.Provider>; }",
      );
    }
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
${(ctx.config?.css.length ? ctx.config.css : ctx.globalCss ? [ctx.globalCss] : []).map((c) => `import ${JSON.stringify(c)};`).join('\n')}
${ctx.config?.decorator ? `import SpDecorator from ${JSON.stringify(ctx.config.decorator)};` : ''}
${imports.join('\n')}
import RAW from './__states.json';
import { mountToolbar } from './_toolbar';
import * as Mod from ${JSON.stringify(target.file)};
${(target.wrap ?? []).map((w, i) => `import { ${w.exportName} as SpWrap${i} } from ${JSON.stringify(w.from)};`).join('\n')}

const Comp: any = (Mod as any)[${JSON.stringify(target.exportName)}] ?? (Mod as any).default;
const w: any = window;
const noop = () => {};
// stand-in for a required component prop (an icon, a renderer): an empty inline box that keeps the props
const SpPlaceholder = (props: any) => React.createElement('span', { className: props?.className, 'data-sp-placeholder': '', style: { display: 'inline-block', minWidth: '1em', minHeight: '1em' } });
const revive = (v: any): any =>
  Array.isArray(v) ? v.map(revive) : v && typeof v === 'object' ? (v.__sp_fn ? noop : v.__sp_date ? new Date(v.__sp_date) : v.__sp_comp ? SpPlaceholder : v.__sp_el ? React.createElement(v.__sp_el, { type: 'button' }, v.text) : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, revive(x)]))) : v;
const ORDER: string[] = (RAW as any).order;
const FIXTURES: Record<string, { props: any; fetch: string }> = Object.fromEntries(
  ORDER.map((s) => [s, { props: revive((RAW as any).fixtures[s].props), fetch: (RAW as any).fixtures[s].fetch }]),
);
const params = new URLSearchParams(location.search);
const hashParams = new URLSearchParams(location.hash.slice(1));
const NONCE = params.get('nonce') ?? '';
const asked = params.get('state') ?? hashParams.get('state') ?? 'default';
const INITIAL = ORDER.includes(asked) ? asked : 'default';
const embedded = window.parent !== window;
const send = (msg: any) => { try { if (embedded) window.parent.postMessage({ source: 'screenproof', nonce: NONCE, ...msg }, '*'); } catch {} };
w.__ARTIFACT__ = { status: 'mounting', state: INITIAL };

class Boundary extends React.Component<{ state: string; children: any }, { err: any }> {
  state = { err: null as any };
  static getDerivedStateFromError(err: any) { return { err }; }
  componentDidCatch(err: any) {
    w.__ARTIFACT__ = { status: 'error', state: this.props.state, message: String(err?.message ?? err) };
    send({ type: 'render-error', state: this.props.state, message: w.__ARTIFACT__.message });
  }
  componentDidMount() {
    if (!this.state.err) w.__ARTIFACT__ = { status: 'mounted', state: this.props.state };
  }
  render() {
    return this.state.err
      ? <pre id="artifact-error" style={{ padding: 16, color: '#b91c1c', whiteSpace: 'pre-wrap' }}>{this.props.state} 상태 렌더 오류: {String(this.state.err?.message ?? this.state.err)}</pre>
      : this.props.children;
  }
}

let toolbar: { update(s: string): void } | null = null;
let pick: (s: string) => void = noop;
if (!embedded && params.get('toolbar') !== '0') {
  const cov: any[] = (RAW as any).coverage;
  toolbar = mountToolbar((RAW as any).component, ORDER.map((s) => {
    const c = cov.find((x) => x.state === s) ?? { effective: true, reason: '' };
    return { state: s, label: (RAW as any).labels[s] ?? s, effective: c.effective, reason: c.reason };
  }), (s) => pick(s));
}

function Harness() {
  const [state, setState] = React.useState(INITIAL);
  w.__SP_FETCH__ = FIXTURES[state]!.fetch; // set before children render and start requests
  w.__SP_STATE__ = state;
  w.__SP_FETCH_MOCKS__ = (RAW as any).fetchMocks ?? [];
  pick = (s) => { if (ORDER.includes(s)) setState(s); };
  React.useEffect(() => {
    document.documentElement.dataset.spState = state;
    toolbar?.update(state);
    send({ type: 'state-applied', state });
  }, [state]);
  React.useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (!embedded || e.source !== window.parent) return;
      const d: any = e.data;
      if (!d || typeof d !== 'object' || (NONCE && d.nonce !== NONCE)) return;
      if (d.type === 'set-state' && ORDER.includes(d.state)) setState(d.state);
      if (d.type === 'ping') send({ type: 'pong' });
    };
    window.addEventListener('message', onMessage);
    w.__SP_SET_STATE__ = (s: string) => pick(s);
    send({ type: 'ready', states: ORDER, version: 1 });
    return () => window.removeEventListener('message', onMessage);
  }, []);
  // key={state}: each state starts from a clean tree (fresh QueryClient, cleared error boundary)
  return (
    <Boundary key={state} state={state}>
      ${open}<React.Suspense fallback={null}>${tanstack ? '<SpRouted>' : ''}<div id="artifact-root" data-state={state}>${ctx.config?.decorator ? '<SpDecorator state={state}>' : ''}${(target.wrap ?? []).map((w, i) => `<SpWrap${i}${w.open ? ' defaultOpen' : ''}>`).join('')}<Comp {...FIXTURES[state]!.props} />${(
        target.wrap ?? []
      )
        .map((_, i) => `</SpWrap${i}>`)
        .reverse()
        .join(
          '',
        )}${ctx.config?.decorator ? '</SpDecorator>' : ''}</div>${tanstack ? '</SpRouted>' : ''}</React.Suspense>${close}
    </Boundary>
  );
}

window.addEventListener('error', (e) => send({ type: 'render-error', message: String(e.message) }));
if (typeof Comp !== 'function' && typeof Comp !== 'object') {
  w.__ARTIFACT__ = { status: 'error', message: 'export를 찾지 못했습니다: ${target.exportName}' };
} else {
  mount(<Harness />);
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
