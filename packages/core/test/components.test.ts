import { Project, ts } from 'ts-morph';
import { describe, expect, it } from 'vitest';
import { classify, findCandidates, propsSchema, rankCandidates } from '../src';

function project(files: Record<string, string>) {
  const p = new Project({
    useInMemoryFileSystem: true,
    compilerOptions: { jsx: ts.JsxEmit.Preserve, strict: true, baseUrl: '/', paths: { '@/*': ['src/*'] } },
  });
  for (const [name, text] of Object.entries(files)) p.createSourceFile(name, text);
  return p;
}

const CARD = `import { useState } from 'react';
type Item = { name: string; price: number };
type Props = { items: Item[]; title: string; onSelect?: (id: string) => void };

export function ProductList({ items, title }: Props) {
  const [open] = useState(false);
  return (
    <section>
      <h2>{title}</h2>
      {items.map((i) => <p key={i.name}>{i.name}</p>)}
    </section>
  );
}

export const formatPrice = (n: number) => n.toLocaleString();

export default function Badge({ count }: { count: number }) {
  return <span>{count}</span>;
}
`;

describe('findCandidates', () => {
  it('picks only the component that contains a one-line body change', () => {
    const sf = project({ '/src/cards/ProductList.tsx': CARD }).getSourceFileOrThrow('/src/cards/ProductList.tsx');
    const found = findCandidates(sf, [{ start: 10, end: 10 }]);
    expect(found.map((c) => c.displayName)).toEqual(['ProductList']);
    expect(found[0]!.id).toBe('cards/ProductList');
    expect(found[0]!.fileLevel).toBe(false);
  });

  it('treats an import-only change as a change to every exported component', () => {
    const sf = project({ '/src/cards/ProductList.tsx': CARD }).getSourceFileOrThrow('/src/cards/ProductList.tsx');
    const found = findCandidates(sf, [{ start: 1, end: 1 }]);
    expect(found.map((c) => c.displayName).sort()).toEqual(['Badge', 'ProductList']);
    expect(found.every((c) => c.fileLevel)).toBe(true);
  });

  it('ignores exported non-component functions', () => {
    const sf = project({ '/src/cards/ProductList.tsx': CARD }).getSourceFileOrThrow('/src/cards/ProductList.tsx');
    expect(
      findCandidates(sf, [{ start: 15, end: 15 }])
        .map((c) => c.displayName)
        .sort(),
    ).toEqual(['Badge', 'ProductList']);
  });

  it('unwraps memo and forwardRef', () => {
    const src = `import { memo, forwardRef } from 'react';
export const Input = forwardRef<HTMLInputElement, { label: string }>(function Input({ label }, ref) {
  return <label>{label}<input ref={ref} /></label>;
});
const Row = ({ title }: { title: string }) => <li>{title}</li>;
export default memo(Row);
`;
    const sf = project({ '/src/form/Input.tsx': src }).getSourceFileOrThrow('/src/form/Input.tsx');
    const found = findCandidates(sf, [{ start: 1, end: 6 }], { maxPerFile: 5 });
    const byName = Object.fromEntries(found.map((c) => [c.exportName, c]));
    expect(byName.Input!.kind).toBe('forwardRef');
    expect(byName.default!.kind).toBe('memo');
    expect(byName.default!.displayName).toBe('Row');
  });

  it('respects the per-file cap, most-changed first', () => {
    const src = ['A', 'B', 'C', 'D'].map((n) => `export function ${n}() {\n  return <div>${n}</div>;\n}`).join('\n');
    const sf = project({ '/src/x/Many.tsx': src }).getSourceFileOrThrow('/src/x/Many.tsx');
    const found = findCandidates(sf, [{ start: 1, end: 12 }], { maxPerFile: 3 });
    expect(found).toHaveLength(3);
  });

  it('ranks across files and keeps ids unique', () => {
    const p = project({
      '/src/a/Card.tsx': 'export function Card() {\n  return <div/>;\n}\n',
      '/src/b/Card.tsx': 'export function Card() {\n  return <div/>;\n}\n',
    });
    const a = findCandidates(p.getSourceFileOrThrow('/src/a/Card.tsx'), [{ start: 1, end: 3 }]);
    const b = findCandidates(p.getSourceFileOrThrow('/src/b/Card.tsx'), [{ start: 2, end: 2 }]);
    const { kept } = rankCandidates([...a, ...b], 12);
    expect(new Set(kept.map((c) => c.id)).size).toBe(2);
  });
});

describe('propsSchema', () => {
  it('serialises arrays, strings, optional handlers and nested objects', () => {
    const sf = project({ '/src/cards/ProductList.tsx': CARD }).getSourceFileOrThrow('/src/cards/ProductList.tsx');
    const [c] = findCandidates(sf, [{ start: 10, end: 10 }]);
    expect(propsSchema(c!.fn)).toEqual({
      type: 'object',
      additionalProperties: false,
      properties: {
        items: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: { name: { type: 'string' }, price: { type: 'number' } },
            required: ['name', 'price'],
          },
        },
        title: { type: 'string' },
        onSelect: { 'x-artifact': 'handler' },
      },
      required: ['items', 'title'],
    });
  });

  it('handles enums, nullable strings, booleans, dates, records and ReactNode', () => {
    const src = `type ReactNode = string | number | null;
type Props = {
  size: 'sm' | 'md';
  note: string | null;
  open?: boolean;
  at: Date;
  meta: Record<string, number>;
  children: ReactNode;
  data: any;
};
export function Box(p: Props) { return <div /> }
`;
    const sf = project({ '/src/x/Box.tsx': src }).getSourceFileOrThrow('/src/x/Box.tsx');
    const [c] = findCandidates(sf, [{ start: 11, end: 11 }]);
    const s = propsSchema(c!.fn);
    expect(s.properties).toEqual({
      size: { enum: ['sm', 'md'] },
      note: { type: ['string', 'null'] },
      open: { type: 'boolean' },
      at: { type: 'string', format: 'date-time', 'x-artifact': 'date' },
      meta: { type: 'object', additionalProperties: { type: 'number' } },
      children: { type: 'string', 'x-artifact': 'richtext' },
      data: { 'x-artifact': 'unknown' },
    });
    expect(s.required).toEqual(['size', 'note', 'at', 'meta', 'children', 'data']);
  });

  it('returns an empty object schema for a component without props', () => {
    const sf = project({ '/src/x/E.tsx': 'export function E() { return <hr/> }' }).getSourceFileOrThrow('/src/x/E.tsx');
    const [c] = findCandidates(sf, [{ start: 1, end: 1 }]);
    expect(propsSchema(c!.fn)).toEqual({ type: 'object', properties: {} });
  });

  it('drops inherited React DOM *Attributes props while keeping user-defined and redeclared props', () => {
    const reactDts = `
export type ReactNode = string | number | null;
export type PropsWithChildren<P = unknown> = P & { children?: ReactNode };
export interface CSSProperties { color?: string; display?: string; }
export interface DOMAttributes<T> {
  children?: ReactNode;
  dangerouslySetInnerHTML?: { __html: string };
}
export interface HTMLAttributes<T> extends DOMAttributes<T> {
  className?: string;
  style?: CSSProperties;
}
export interface ButtonHTMLAttributes<T> extends HTMLAttributes<T> {
  disabled?: boolean;
  type?: 'button' | 'submit';
}
export interface InputHTMLAttributes<T> extends HTMLAttributes<T> {
  placeholder?: string;
}
`;
    const uiSrc = `import type { ButtonHTMLAttributes, CSSProperties, InputHTMLAttributes, PropsWithChildren, ReactNode } from '../types/react';
export function Button({ variant = 'secondary', ...props }: ButtonHTMLAttributes<unknown> & { variant?: 'primary' | 'secondary' }) {
  return <button {...props}>{variant}</button>;
}
export function Field(props: InputHTMLAttributes<unknown>) {
  return <input {...props} />;
}
export function CustomButton({ children, style, ...props }: ButtonHTMLAttributes<unknown> & { children: ReactNode; style?: CSSProperties }) {
  return <button style={style} {...props}>{children}</button>;
}
export function Card({ title, children }: PropsWithChildren<{ title: string }>) {
  return <section><h2>{title}</h2>{children}</section>;
}
`;
    const p = project({
      '/types/react.d.ts': reactDts,
      '/src/ui.tsx': uiSrc,
    });
    const sf = p.getSourceFileOrThrow('/src/ui.tsx');
    const found = findCandidates(sf, [{ start: 1, end: 15 }], { maxPerFile: 10 });
    const byName = Object.fromEntries(found.map((c) => [c.displayName, propsSchema(c.fn)]));

    // Button: 커스텀 variant만 남고 DOM 속성(dangerouslySetInnerHTML, children, className, style)은 제외
    expect(Object.keys(byName.Button!.properties ?? {})).toEqual(['children', 'variant']);
    // Field: 순수 InputHTMLAttributes만 상속하면 빈 properties (void element에 children 주입 방지)
    expect(Object.keys(byName.Field!.properties ?? {})).toEqual([]);
    // CustomButton: 사용자가 직접 선언한 children·style은 유지하되 CSSProperties는 unknown으로 축약
    expect(Object.keys(byName.CustomButton!.properties ?? {}).sort()).toEqual(['children', 'style']);
    expect(byName.CustomButton!.properties!.style).toEqual({ 'x-artifact': 'unknown' });
    // Card: PropsWithChildren의 children은 정상 유지
    expect(Object.keys(byName.Card!.properties ?? {}).sort()).toEqual(['children', 'title']);
  });
});

describe('classify', () => {
  it('marks server-only imports as needs_app_shell', () => {
    const sf = project({
      '/src/p.tsx': "import 'server-only';\nexport function P() { return <p/> }",
    }).getSourceFileOrThrow('/src/p.tsx');
    expect(classify(sf)).toMatchObject({ kind: 'needs_app_shell', reason: 'server-only import' });
  });

  it('marks async components as needs_app_shell', () => {
    const sf = project({ '/src/p.tsx': 'export default async function Page() { return <p/> }' }).getSourceFileOrThrow(
      '/src/p.tsx',
    );
    expect(classify(sf).kind).toBe('needs_app_shell');
  });

  it('follows local imports to find indirect server code', () => {
    const p = project({
      '/src/lib/sites.ts': "import { readFileSync } from 'fs';\nexport const sites = () => readFileSync('x', 'utf8');",
      '/src/lib/index.ts':
        "export { sites } from './sites';\nimport { sites } from './sites';\nexport const all = sites;",
      '/src/SitesPage.tsx':
        "import { all } from '@/lib/index';\nexport function SitesPage() { return <p>{String(all)}</p> }",
    });
    expect(classify(p.getSourceFileOrThrow('/src/SitesPage.tsx'), { root: '/' })).toMatchObject({
      kind: 'needs_app_shell',
      reason: '간접: src/lib/sites.ts (Node API import)',
    });
  });

  it('lists the providers a component needs', () => {
    const src = `import { useQuery } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useCartStore } from '@/stores/cart';
export function C() { useQuery({ queryKey: ['x'] }); useRouter(); return <p/> }`;
    const p = project({ '/src/stores/cart.ts': 'export const useCartStore = () => 1;', '/src/C.tsx': src });
    expect(classify(p.getSourceFileOrThrow('/src/C.tsx'))).toMatchObject({
      kind: 'needs_mock',
      providers: ['query', 'router'],
    });
  });

  it('lets a client form import a "use server" action and reports it for stubbing', () => {
    const p = project({
      '/src/actions.ts': "'use server';\nimport 'server-only';\nexport async function save() {}",
      '/src/Form.tsx':
        "import { save } from './actions';\nexport function Form() { return <form action={save}><button/></form> }",
    });
    expect(classify(p.getSourceFileOrThrow('/src/Form.tsx'), { root: '/' })).toMatchObject({
      kind: 'needs_mock',
      providers: ['server-action'],
      serverActions: ['src/actions.ts'],
    });
  });

  it('still blocks a component that has "use server" or server code of its own', () => {
    const sf = project({
      '/src/s.tsx': "import { cookies } from 'next/headers';\nexport function S() { return <p/> }",
    }).getSourceFileOrThrow('/src/s.tsx');
    expect(classify(sf).kind).toBe('needs_app_shell');
  });

  it('treats the browser Supabase client as client code but the server client as server code', () => {
    const p = project({
      '/src/browser.ts':
        "import { createBrowserClient } from '@supabase/ssr';\nexport const c = () => createBrowserClient('a', 'b');",
      '/src/server.ts':
        "import { createServerClient } from '@supabase/ssr';\nexport const c = () => createServerClient('a', 'b', {} as any);",
      '/src/A.tsx': "import { c } from './browser';\nexport function A() { return <p>{String(c)}</p> }",
      '/src/B.tsx': "import { c } from './server';\nexport function B() { return <p>{String(c)}</p> }",
    });
    expect(classify(p.getSourceFileOrThrow('/src/A.tsx')).kind).toBe('isolatable');
    expect(classify(p.getSourceFileOrThrow('/src/B.tsx')).kind).toBe('needs_app_shell');
  });

  it('explains which server-only API blocks rendering, not just a label', () => {
    const headers = project({
      '/src/p.tsx': "import { cookies, headers } from 'next/headers';\nexport function P() { return <p/> }",
    }).getSourceFileOrThrow('/src/p.tsx');
    const cls = classify(headers);
    expect(cls.reason).toBe('next/headers');
    expect(cls.detail).toContain('`cookies`');
    expect(cls.detail).toContain('`headers`');
    expect(cls.detail).toContain('props로 받는 표시 컴포넌트');

    const node = project({
      '/src/p.tsx': "import { readFileSync } from 'node:fs';\nexport function P() { return <p/> }",
    }).getSourceFileOrThrow('/src/p.tsx');
    expect(classify(node).detail).toContain('`fs`에서 `readFileSync`');
    expect(classify(node).detail).toContain('파일 시스템 접근');

    const rsc = project({ '/src/p.tsx': 'export default async function Page() { return <p/> }' }).getSourceFileOrThrow(
      '/src/p.tsx',
    );
    expect(classify(rsc).detail).toContain('`Page`는 async 서버 컴포넌트');

    const prisma = project({
      '/src/p.tsx':
        "import { PrismaClient } from '@prisma/client';\nconst db = new PrismaClient();\nexport function P() { return <p/> }",
    }).getSourceFileOrThrow('/src/p.tsx');
    expect(classify(prisma).detail).toContain('new PrismaClient()');
  });

  it('traces the import chain in the indirect fallback detail', () => {
    const p = project({
      '/src/lib/sites.ts': "import { readFileSync } from 'fs';\nexport const sites = () => readFileSync('x', 'utf8');",
      '/src/lib/index.ts': "import { sites } from './sites';\nexport const all = sites;",
      '/src/SitesPage.tsx':
        "import { all } from '@/lib/index';\nexport function SitesPage() { return <p>{String(all)}</p> }",
    });
    const cls = classify(p.getSourceFileOrThrow('/src/SitesPage.tsx'), { root: '/' });
    expect(cls.kind).toBe('needs_app_shell');
    expect(cls.detail).toContain('src/lib/sites.ts');
    expect(cls.detail).toContain('`readFileSync`');
    expect(cls.detail).toContain('import 경로: src/SitesPage.tsx → src/lib/index.ts → src/lib/sites.ts');
  });

  it('calls a plain component isolatable', () => {
    const sf = project({ '/src/B.tsx': 'export function B() { return <b/> }' }).getSourceFileOrThrow('/src/B.tsx');
    expect(classify(sf).kind).toBe('isolatable');
  });
});

describe('component-type props', () => {
  it('leaves ComponentType props unset so the default element is used', () => {
    const p = project({
      '/src/B.tsx': `type ComponentType<P = {}> = ((props: P) => unknown) | (new (props: P) => unknown);
export function B({ Component = 'button', label }: { Component?: ComponentType<any>; label: string }) { return <p>{label}</p> }`,
    });
    const [c] = findCandidates(p.getSourceFileOrThrow('/src/B.tsx'), [{ start: 1, end: 3 }]);
    const s = propsSchema(c!.fn) as any;
    expect(s.properties.Component).toEqual({ 'x-artifact': 'unknown' });
    expect(s.properties.label.type).toBe('string');
  });

  it('gives a required component prop (an icon) a stand-in component', () => {
    const p = project({
      '/src/C.tsx': `type ElementType = ((props: any) => unknown) | string;
export function BentoCard({ Icon, name }: { Icon: ElementType; name: string }) { return <p>{name}</p> }`,
    });
    const [c] = findCandidates(p.getSourceFileOrThrow('/src/C.tsx'), [{ start: 1, end: 3 }]);
    const s = propsSchema(c!.fn) as any;
    expect(s.properties.Icon).toEqual({ 'x-artifact': 'component' });
    expect(s.properties.name.type).toBe('string');
  });
});

describe('schema size', () => {
  it('does not expand DOM lib types or ref props', () => {
    const p = project({
      '/src/I.tsx':
        'export function Input({ el, label, ref }: { el: HTMLInputElement; label: string; ref?: unknown }) { return <p>{label}</p> }',
    });
    const [c] = findCandidates(p.getSourceFileOrThrow('/src/I.tsx'), [{ start: 1, end: 1 }]);
    const s = propsSchema(c!.fn) as any;
    // plain fields only, no methods or nested elements
    expect(s.properties.el.properties.value).toEqual({ type: 'string' });
    expect(s.properties.el.properties.focus).toBeUndefined();
    expect(Object.keys(s.properties.el.properties).length).toBeLessThanOrEqual(40);
    expect(s.properties.ref).toBeUndefined();
    expect(JSON.stringify(s).length).toBeLessThan(4000);
  });

  it('keeps the plain fields of a DOM data type such as File', () => {
    const p = project({
      '/src/F.tsx': 'export function Files({ value }: { value: File[] }) { return <p>{value[0]?.name}</p> }',
    });
    const [c] = findCandidates(p.getSourceFileOrThrow('/src/F.tsx'), [{ start: 1, end: 1 }]);
    const items = (propsSchema(c!.fn) as any).properties.value.items;
    expect(items.properties.name).toEqual({ type: 'string' });
    expect(items.properties.size).toEqual({ type: 'number' });
  });

  it('still expands small lib types such as Error, which components read', () => {
    const p = project({
      '/src/E.tsx': 'export function Err({ error }: { error: Error }) { return <p>{error.message}</p> }',
    });
    const [c] = findCandidates(p.getSourceFileOrThrow('/src/E.tsx'), [{ start: 1, end: 1 }]);
    expect((propsSchema(c!.fn) as any).properties.error.properties.message).toEqual({ type: 'string' });
  });
});

describe('fetchEndpoints', () => {
  it('reads the response type of GET requests and skips mutations and untyped calls', async () => {
    const { Project } = await import('ts-morph');
    const { fetchEndpoints } = await import('../src');
    const p = new Project({ useInMemoryFileSystem: true, compilerOptions: { strict: true, jsx: 4 } });
    const sf = p.createSourceFile(
      'Dash.tsx',
      `type Job = { id: string; title: string };
type Payload = { jobs: Job[]; total: number };
export function Dash() {
  async function load(q: string) {
    const res = await fetch(\`/api/jobs?\${q}\`);
    const json = (await res.json()) as Payload & { error?: string };
    return json;
  }
  async function save() {
    await fetch('/api/jobs/state', { method: 'POST', body: '{}' });
  }
  async function other() {
    const r = await fetch('/api/untyped');
    return r.json();
  }
  async function typedVar() {
    const r = await fetch('/api/me');
    const me: { name: string } = await r.json();
    return me;
  }
  return null;
}`,
    );
    const eps = fetchEndpoints(sf);
    expect(eps.map((e) => e.prefix)).toEqual(['/api/jobs', '/api/me']);
    expect(eps[0]!.schema.properties?.jobs?.type).toBe('array');
  });
});

describe('fetchEndpoints across modules', () => {
  it('follows hooks and fetchers into project files, by call or by reference', async () => {
    const { Project } = await import('ts-morph');
    const { fetchEndpoints } = await import('../src');
    const p = new Project({ useInMemoryFileSystem: true, compilerOptions: { strict: true, jsx: 4 } });
    p.createSourceFile(
      '/src/api.ts',
      `export type Job = { id: string; title: string };
export async function getJobs(): Promise<Job[]> {
  const r = await fetch('/api/jobs');
  return r.json();
}
export async function getMe() {
  const r = await fetch('/api/me');
  return (await r.json()) as { name: string };
}`,
    );
    p.createSourceFile(
      '/src/hooks.ts',
      `import { getJobs } from './api';
declare function useQuery<T>(o: { queryKey: string[]; queryFn: () => Promise<T> }): { data?: T };
export function useJobs() { return useQuery({ queryKey: ['jobs'], queryFn: getJobs }); }`,
    );
    const sf = p.createSourceFile(
      '/src/List.tsx',
      `import { useJobs } from './hooks';
import { getMe } from './api';
declare function useSWR<T>(key: string, f: (u: string) => Promise<T>): { data?: T };
declare function useQuery<T>(o: { queryKey: unknown[]; queryFn: () => Promise<T> }): { data?: T };
type Stats = { open: number; closed: number };
type Item = { id: string; price: number };
export function List() {
  const { data } = useJobs();
  const me = getMe();
  const s = useSWR<Stats>('/api/stats', (u) => fetch(u).then((r) => r.json()));
  const cartId = 'c1';
  const cart = useQuery<Item[]>({ queryKey: ['cart'], queryFn: () => fetch(\`/api/cart/\${cartId}\`).then((r) => r.json()) });
  return null;
}`,
    );
    const eps = fetchEndpoints(sf);
    expect(eps.map((e) => e.prefix).sort()).toEqual(['/api/cart', '/api/jobs', '/api/me', '/api/stats']);
    expect(eps.find((e) => e.prefix === '/api/jobs')!.schema.type).toBe('array');
  });
});
