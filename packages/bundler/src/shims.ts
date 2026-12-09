import { isServerActionFile } from '@screenproof/core';
/**
 * Stand-ins for Next.js modules that need the framework runtime.
 * Written into each harness folder (inside the user's project) so their `react` import
 * resolves to the project's React, never a second copy.
 */
export const SHIM_FILES: Record<string, string> = {
  'next-navigation.tsx': `const noop = () => {};
const router = { push: noop, replace: noop, back: noop, forward: noop, refresh: noop, prefetch: noop };
export const useRouter = () => router;
export const usePathname = () => '/';
export const useSearchParams = () => new URLSearchParams();
export const useParams = () => ({});
export const useSelectedLayoutSegment = () => null;
export const useSelectedLayoutSegments = () => [];
export const redirect = noop;
export const permanentRedirect = noop;
export const notFound = noop;
export const RedirectType = { push: 'push', replace: 'replace' };
`,
  'next-router.tsx': `const noop = () => {};
const router = { route: '/', pathname: '/', query: {}, asPath: '/', basePath: '', isReady: true, isFallback: false, isPreview: false, locale: 'ko',
  push: async () => true, replace: async () => true, back: noop, reload: noop, prefetch: async () => {}, beforePopState: noop,
  events: { on: noop, off: noop, emit: noop } };
export const useRouter = () => router;
export const withRouter = (C: any) => (p: any) => <C {...p} router={router} />;
export default router;
`,
  'next-link.tsx': `import React from 'react';
const Link = React.forwardRef(function Link({ href, children, prefetch, replace, scroll, shallow, passHref, legacyBehavior, locale, ...rest }: any, ref: any) {
  const url = typeof href === 'string' ? href : (href && (href.pathname || '/')) || '#';
  if (legacyBehavior && React.isValidElement(children)) return React.cloneElement(children as any, { href: url, ref });
  return <a ref={ref} href={url} onClick={(e) => e.preventDefault()} {...rest}>{children}</a>;
});
export default Link;
`,
  'next-image.tsx': `import React from 'react';
const Image = React.forwardRef(function Image({ src, alt = '', fill, priority, placeholder, blurDataURL, loader, quality, unoptimized, sizes, style, ...rest }: any, ref: any) {
  const s = typeof src === 'string' ? src : (src && (src.default?.src || src.src)) || '';
  const st = fill ? { position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover', ...style } : style;
  return <img ref={ref} src={s} alt={alt} style={st} {...rest} />;
});
export default Image;
`,
  'next-dynamic.tsx': `import React from 'react';
export default function dynamic(loader: any, opts: any = {}) {
  const Lazy = React.lazy(async () => { const m = await (typeof loader === 'function' ? loader() : loader); return { default: m.default ?? m }; });
  const Fallback = opts.loading || (() => null);
  return (p: any) => <React.Suspense fallback={<Fallback />}><Lazy {...p} /></React.Suspense>;
}
`,
  'next-null.tsx': `export default function Null() { return null; }
`,
  // Lingui macros are compiled away by a Babel plugin; at preview time they render their source text
  'lingui-macro.tsx': `import React from 'react';
const text = (d: any) => (typeof d === 'string' ? d : d && (d.message ?? d.id)) ?? '';
const tag = (s: any, ...v: any[]) =>
  Array.isArray(s) && 'raw' in s ? s.reduce((a: string, x: string, i: number) => a + x + (i < v.length ? String(v[i]) : ''), '') : text(s);
const pick = (value: number, o: any) => String((value === 0 && o['0'] !== undefined ? o['0'] : value === 1 && o.one !== undefined ? o.one : o.other) ?? '').replace('#', String(value));
export const t = tag;
export const msg = (s: any, ...v: any[]) => { const m = tag(s, ...v); return { id: m, message: m }; };
export const defineMessage = msg;
export const plural = (value: number, o: any) => pick(value, o);
export const selectOrdinal = plural;
export const select = (value: string, o: any) => String(o[value] ?? o.other ?? '');
export const Trans = ({ children, message, id, render }: any) => <>{children ?? message ?? id}</>;
export const Plural = ({ value, ...o }: any) => <>{pick(value, o)}</>;
export const SelectOrdinal = Plural;
export const Select = ({ value, ...o }: any) => <>{o['_' + value] ?? o[value] ?? o.other}</>;
const i18n = { _: (d: any, v?: any) => text(d), t: tag, locale: 'ko', locales: ['ko'], date: (d: any) => String(d), number: (n: any) => String(n) };
export const useLingui = () => ({ t: tag, _: i18n._, i18n });
`,
};

export const SHIM_ALIAS: Record<string, string> = {
  'next/navigation': 'next-navigation.tsx',
  'next/router': 'next-router.tsx',
  'next/link': 'next-link.tsx',
  'next/image': 'next-image.tsx',
  'next/legacy/image': 'next-image.tsx',
  'next/dynamic': 'next-dynamic.tsx',
  'next/head': 'next-null.tsx',
  'next/script': 'next-null.tsx',
  '@lingui/core/macro': 'lingui-macro.tsx',
  '@lingui/react/macro': 'lingui-macro.tsx',
  '@lingui/macro': 'lingui-macro.tsx',
};

const FONT_STUB = '(() => ({ className: "", variable: "", style: { fontFamily: "inherit" } }))';

/** next/font/* exports one function per font family, so imports are rewritten in place. */
export function rewriteNextFont(code: string): string | null {
  if (!code.includes('next/font')) return null;
  let out = code.replace(/import\s*\{([^}]+)\}\s*from\s*["']next\/font\/(?:google|local)["'];?/g, (_, names: string) =>
    names
      .split(',')
      .map((n) => n.trim())
      .filter(Boolean)
      .map((n) => {
        const [orig, local] = n.split(/\s+as\s+/).map((s) => s.trim());
        return `const ${local || orig} = ${FONT_STUB};`;
      })
      .join('\n'),
  );
  out = out.replace(
    /import\s+(\w+)\s+from\s*["']next\/font\/(?:google|local)["'];?/g,
    (_, n: string) => `const ${n} = ${FONT_STUB};`,
  );
  return out === code ? null : out;
}

/**
 * Replace a `"use server"` module with no-op async functions of the same export names, so a client form
 * that imports its action still renders. Returns null when the module is not a server-action file.
 */
export function serverActionStub(code: string): string | null {
  if (!isServerActionFile(code)) return null;
  const names = new Set<string>();
  for (const m of code.matchAll(/export\s+(?:async\s+)?function\*?\s+([A-Za-z_$][\w$]*)/g)) names.add(m[1]!);
  for (const m of code.matchAll(/export\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)/g)) names.add(m[1]!);
  for (const m of code.matchAll(/export\s*\{([^}]*)\}/g))
    for (const part of m[1]!.split(',')) {
      const spec = part.trim();
      if (!spec || /^type\s/.test(spec)) continue;
      const name = spec
        .split(/\s+as\s+/)
        .pop()!
        .trim();
      if (name && name !== 'default') names.add(name);
    }
  const lines = ['const __noop = async () => undefined;'];
  for (const n of names) lines.push(`export const ${n} = __noop;`);
  if (/export\s+default\b/.test(code) || /\bas\s+default\b/.test(code)) lines.push('export default __noop;');
  return lines.join('\n');
}

/**
 * Move top-level `@import` rules that appear after other rules to the top, keeping their order.
 * Next's Tailwind v4 pipeline accepts a mid-file `@import './theme.css'`; Vite's CSS import step skips it,
 * so theme tokens vanish and `@apply border-border` fails. Returns null when nothing moves.
 */
export function hoistCssImports(css: string): string | null {
  const imports: string[] = [];
  let out = '';
  let depth = 0;
  let seenRule = false;
  let moved = false;
  let i = 0;
  while (i < css.length) {
    if (css.startsWith('/*', i)) {
      const end = css.indexOf('*/', i + 2);
      const stop = end === -1 ? css.length : end + 2;
      out += css.slice(i, stop);
      i = stop;
      continue;
    }
    const ch = css[i]!;
    if (ch === '"' || ch === "'") {
      let j = i + 1;
      while (j < css.length && css[j] !== ch) j += css[j] === '\\' ? 2 : 1;
      out += css.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    if (depth === 0 && css.startsWith('@import', i)) {
      const end = css.indexOf(';', i);
      const stop = end === -1 ? css.length : end + 1;
      const rule = css.slice(i, stop);
      if (seenRule) {
        imports.push(rule);
        moved = true;
      } else out += rule;
      i = stop;
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}') depth = Math.max(0, depth - 1);
    else if (depth === 0 && ch === '@' && !css.startsWith('@charset', i) && !css.startsWith('@layer', i))
      seenRule = true;
    else if (depth === 0 && /[^\s;]/.test(ch)) seenRule = true;
    out += ch;
    i++;
  }
  if (!moved) return null;
  // put the moved imports right after the leading import block
  const lead = /^(?:\s|\/\*[\s\S]*?\*\/|@charset[^;]*;|@import[^;]*;)*/.exec(out)![0];
  return `${lead}${imports.join('\n')}\n${out.slice(lead.length)}`;
}
