import path from 'node:path';
import type { SourceFile } from 'ts-morph';

export type IsolationKind = 'isolatable' | 'needs_mock' | 'needs_app_shell';
export type Classification = {
  kind: IsolationKind;
  /** provider kinds the harness must stub (needs_mock) */
  providers: string[];
  /** human-readable reason, e.g. "server-only import" or "간접: src/lib/sites.ts (Node API import)" */
  reason: string;
};

const SERVER_SIGNALS: [RegExp, string][] = [
  [/^\s*import\s+["']server-only["']/m, 'server-only import'],
  [/^\s*["']use server["']/m, '"use server"'],
  [/from\s+["']next\/headers["']/, 'next/headers'],
  [/from\s+["']next\/server["']/, 'next/server'],
  [/\b(cookies|headers|draftMode)\(\s*\)/, 'cookies()/headers()'],
  [/from\s+["'](node:)?(fs|fs\/promises|path|crypto|child_process|os)["']/, 'Node API import'],
  [/require\(\s*["'](node:)?(fs|path|crypto|child_process)["']\s*\)/, 'Node API require'],
  [/from\s+["'](@prisma\/client|drizzle-orm[^"']*|pg|mongoose|mysql2|@supabase\/ssr)["']/, 'DB/ORM import'],
];
const RSC_COMPONENT = [/export\s+default\s+async\s+function/, /export\s+async\s+function\s+[A-Z]/];

const PROVIDERS: [RegExp, string][] = [
  [/^(@tanstack\/react-query|react-query)$/, 'query'],
  [/^swr(\/.*)?$/, 'swr'],
  [/^react-redux$/, 'redux'],
  [/^zustand(\/.*)?$/, 'zustand'],
  [/^next-auth\/react$/, 'session'],
  [/^next\/(navigation|router)$/, 'router'],
  [/^(next-intl|react-i18next)$/, 'i18n'],
  [/^@apollo\/client$/, 'apollo'],
  [/^react-router(-dom)?$/, 'react-router'],
  [/^(jotai|recoil)$/, 'atoms'],
];

function serverSignal(text: string): string | null {
  for (const [re, why] of SERVER_SIGNALS) if (re.test(text)) return why;
  return null;
}

function localImports(sf: SourceFile): SourceFile[] {
  const out: SourceFile[] = [];
  for (const imp of sf.getImportDeclarations()) {
    if (imp.isTypeOnly()) continue;
    const target = imp.getModuleSpecifierSourceFile();
    if (target && !target.isDeclarationFile() && !target.getFilePath().includes('/node_modules/')) out.push(target);
  }
  return out;
}

/**
 * Decide whether a component can render without the app.
 * Server code often hides in a helper module rather than the component file itself
 * (spike §7.0: a lib file calling readFileSync), so local imports are followed to `depth`.
 */
export function classify(sf: SourceFile, opts: { depth?: number; root?: string } = {}): Classification {
  const depth = opts.depth ?? 2;
  const text = sf.getFullText();

  const direct = serverSignal(text);
  if (direct) return { kind: 'needs_app_shell', providers: [], reason: direct };
  if (RSC_COMPONENT.some((re) => re.test(text)))
    return { kind: 'needs_app_shell', providers: [], reason: 'async 컴포넌트(RSC)' };

  const seen = new Set([sf.getFilePath()]);
  let frontier = localImports(sf);
  for (let d = 1; d <= depth && frontier.length; d++) {
    const next: SourceFile[] = [];
    for (const dep of frontier) {
      if (seen.has(dep.getFilePath())) continue;
      seen.add(dep.getFilePath());
      const why = serverSignal(dep.getFullText());
      if (why) {
        const rel = opts.root ? path.relative(opts.root, dep.getFilePath()) : dep.getBaseName();
        return { kind: 'needs_app_shell', providers: [], reason: `간접: ${rel} (${why})` };
      }
      next.push(...localImports(dep));
    }
    frontier = next;
  }

  const providers = new Set<string>();
  for (const imp of sf.getImportDeclarations()) {
    const spec = imp.getModuleSpecifierValue();
    for (const [re, kind] of PROVIDERS) if (re.test(spec)) providers.add(kind);
  }
  if (/\buseContext\s*\(/.test(text)) providers.add('context');
  if (providers.size) return { kind: 'needs_mock', providers: [...providers], reason: [...providers].join(', ') };
  return { kind: 'isolatable', providers: [], reason: '외부 의존 없음' };
}
