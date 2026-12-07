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
