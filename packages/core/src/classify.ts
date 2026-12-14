import path from 'node:path';
import type { SourceFile } from 'ts-morph';

export type IsolationKind = 'isolatable' | 'needs_mock' | 'needs_app_shell';
export type Classification = {
  kind: IsolationKind;
  /** provider kinds the harness must stub (needs_mock) */
  providers: string[];
  /** 파일 전체가 "use server"인 모듈(서버 액션). 번들 단계에서 no-op 함수로 바꿔 끼운다 */
  serverActions?: string[];
  /** human-readable reason, e.g. "server-only import" or "간접: src/lib/sites.ts (Node API import)" */
  reason: string;
  /** 폴백 카드용 구체 사유: 어떤 서버 전용 API/패턴 때문인지와 다음 행동 (needs_app_shell일 때만) */
  detail?: string;
};

type ServerSignal = { reason: string; detail: string };

/** `import { a, b as c } from '<mod>'`에서 가져오는 이름들. 기본/네임스페이스 import면 그 이름 하나. */
function importedNames(text: string, mod: string): string[] {
  const m = text.match(new RegExp(`import\\s+([^;]*?)\\s+from\\s+["']${mod}["']`, 's'));
  if (!m) return [];
  const clause = m[1]!;
  const named = clause.match(/\{([^}]*)\}/);
  if (named)
    return named[1]!
      .split(',')
      .map((s) =>
        s
          .trim()
          .split(/\s+as\s+/)[0]!
          .trim(),
      )
      .filter(Boolean);
  const bare = clause.trim().replace(/^\*\s+as\s+/, '');
  return bare ? [bare] : [];
}

const fmtNames = (names: string[]) => names.map((n) => `\`${n}\``).join(', ');
const SPLIT_HINT =
  '표시 부분만 클라이언트 컴포넌트로 분리하면 그 부분은 격리 렌더할 수 있고, 전체 화면은 Preview에서 확인할 수 있습니다.';

const NODE_GLOSS: Record<string, string> = {
  fs: '파일 시스템 접근',
  'fs/promises': '파일 시스템 접근',
  path: '파일 경로 처리',
  crypto: 'Node 암호화 API',
  child_process: '프로세스 실행',
  os: '운영체제 정보 조회',
};

/**
 * 서버 전용 신호를 짧은 사유(reason)와 폴백 카드용 구체 사유(detail)로 돌려준다.
 * detail은 "어떤 API/패턴 때문인지 + 왜 브라우저에서 안 되는지 + 다음 행동" 순서다.
 */
function matchServerSignal(text: string): ServerSignal | null {
  if (/^\s*import\s+["']server-only["']/m.test(text))
    return {
      reason: 'server-only import',
      detail: `\`import 'server-only'\`가 있어 서버 전용 모듈로 표시된 파일입니다. 브라우저 번들에 넣으면 빌드가 막히도록 선언된 코드라 앱 없이 그릴 수 없습니다. ${SPLIT_HINT}`,
    };
  if (/^\s*["']use server["']/m.test(text))
    return {
      reason: '"use server"',
      detail: `파일 맨 위의 \`"use server"\` 지시문이 있어 서버 액션 모듈입니다. 서버에서 실행되는 함수들이라 브라우저만으로 재현할 수 없습니다. ${SPLIT_HINT}`,
    };
  if (/from\s+["']next\/headers["']/.test(text)) {
    const names = importedNames(text, 'next/headers');
    return {
      reason: 'next/headers',
      detail: `\`next/headers\`에서 ${names.length ? fmtNames(names) : '요청 정보 API'}를 가져옵니다. 쿠키·요청 헤더는 서버 요청이 있어야 읽을 수 있어 앱 없이 재현할 수 없습니다. 값을 props로 받는 표시 컴포넌트로 분리하면 격리 렌더할 수 있습니다.`,
    };
  }
  if (/from\s+["']next\/server["']/.test(text)) {
    const names = importedNames(text, 'next/server');
    return {
      reason: 'next/server',
      detail: `\`next/server\`에서 ${names.length ? fmtNames(names) : '서버 API'}를 가져옵니다. 요청·응답을 다루는 서버 전용 API라 브라우저 번들에서 실행할 수 없습니다. ${SPLIT_HINT}`,
    };
  }
  const call = text.match(/\b(cookies|headers|draftMode)\(\s*\)/);
  if (call)
    return {
      reason: 'cookies()/headers()',
      detail: `\`${call[1]}()\` 호출이 있습니다. 쿠키·요청 헤더·드래프트 모드는 서버 요청이 있어야 읽을 수 있어 앱 없이 재현할 수 없습니다. 값을 props로 받는 표시 컴포넌트로 분리하면 격리 렌더할 수 있습니다.`,
    };
  const nodeImport = text.match(/from\s+["'](node:)?(fs|fs\/promises|path|crypto|child_process|os)["']/);
  if (nodeImport) {
    const mod = nodeImport[2]!;
    const names = importedNames(text, `(?:node:)?${mod.replace('/', '\\/')}`);
    return {
      reason: 'Node API import',
      detail: `Node 전용 모듈 \`${mod}\`${names.length ? `에서 ${fmtNames(names)}를` : '를'} 가져옵니다. ${NODE_GLOSS[mod] ?? 'Node API'}은(는) 브라우저에서 실행할 수 없습니다. 데이터를 props나 API 응답으로 받는 형태로 분리해 주세요.`,
    };
  }
  const nodeRequire = text.match(/require\(\s*["'](node:)?(fs|path|crypto|child_process)["']\s*\)/);
  if (nodeRequire) {
    const mod = nodeRequire[2]!;
    return {
      reason: 'Node API require',
      detail: `\`require('${mod}')\`로 Node 전용 모듈을 불러옵니다. ${NODE_GLOSS[mod] ?? 'Node API'}은(는) 브라우저에서 실행할 수 없습니다. 데이터를 props나 API 응답으로 받는 형태로 분리해 주세요.`,
    };
  }
  const db = text.match(/from\s+["'](drizzle-orm[^"']*|pg|mongoose|mysql2)["']/);
  if (db)
    return {
      reason: 'DB/ORM import',
      detail: `\`${db[1]}\` DB/ORM import가 있습니다. 데이터베이스 연결과 쿼리는 서버에서만 가능합니다. 조회 결과를 props로 받는 표시 컴포넌트로 분리하면 격리 렌더할 수 있습니다.`,
    };
  // @prisma/client의 enum·타입은 브라우저 빌드(index-browser)로도 제공된다: 클라이언트를 만들 때만 서버 전용
  if (/\bnew\s+PrismaClient\b/.test(text))
    return {
      reason: 'Prisma 클라이언트',
      detail:
        '`new PrismaClient()`로 데이터베이스 클라이언트를 만듭니다. DB 연결은 서버에서만 가능해 브라우저 번들에 넣을 수 없습니다. 조회 결과를 props로 받는 표시 컴포넌트로 분리하면 격리 렌더할 수 있습니다.',
    };
  // @supabase/ssr는 브라우저 클라이언트(createBrowserClient)도 내보내므로 서버 클라이언트일 때만 서버 전용으로 본다
  if (/\bcreateServerClient\b/.test(text))
    return {
      reason: 'Supabase 서버 클라이언트',
      detail:
        'Supabase 서버 클라이언트(`createServerClient`)를 만듭니다. 쿠키 기반 서버 세션이 필요해 앱 없이 재현할 수 없습니다. 브라우저 클라이언트(`createBrowserClient`)를 쓰는 표시 컴포넌트라면 격리 렌더할 수 있습니다.',
    };
  return null;
}
/** 파일의 첫 문장이 "use server"인지 (앞의 주석은 건너뛴다). */
export function isServerActionFile(text: string): boolean {
  return /^(?:\s*(?:\/\/[^\n]*|\/\*[\s\S]*?\*\/))*\s*(["'])use server\1/.test(text);
}

/** async 서버 컴포넌트 패턴. 이름이 있으면 캡처해 폴백 사유에 적는다. */
const RSC_COMPONENT = [/export\s+default\s+async\s+function\s*([A-Z]\w*)?/, /export\s+async\s+function\s+([A-Z]\w*)/];

const PROVIDERS: [RegExp, string][] = [
  [/^(@tanstack\/react-query|react-query)$/, 'query'],
  [/^swr(\/.*)?$/, 'swr'],
  [/^react-redux$/, 'redux'],
  [/^zustand(\/.*)?$/, 'zustand'],
  [/^next-auth\/react$/, 'session'],
  [/^next\/(navigation|router)$/, 'router'],
  [/^(next-intl|react-i18next)$/, 'i18n'],
  [/^@apollo\/client$/, 'apollo'],
  [/^axios$/, 'axios'],
  [/^@trpc\//, 'trpc'],
  [/^@supabase\/(supabase-js|ssr)$/, 'supabase'],
  // 로컬 API 클라이언트 모듈 (@/lib/trpc, ~/utils/supabase/client 등)
  [/(^|\/)(trpc|supabase|axios)(\/|$)/, 'api-client'],
  [/^react-router(-dom)?$/, 'react-router'],
  [/^(jotai|recoil)$/, 'atoms'],
];

/** `import type …` and `export type … from` vanish at build time; they never pull server code into a bundle. */
const TYPE_ONLY = /^\s*(?:import|export)\s+type\s[^;]*?from\s+["'][^"']+["'];?/gm;

function serverSignal(raw: string): ServerSignal | null {
  return matchServerSignal(raw.replace(TYPE_ONLY, ''));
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

  const relOf = (f: SourceFile) => (opts.root ? path.relative(opts.root, f.getFilePath()) : f.getBaseName());

  const direct = serverSignal(text);
  if (direct) return { kind: 'needs_app_shell', providers: [], reason: direct.reason, detail: direct.detail };
  for (const re of RSC_COMPONENT) {
    const m = text.match(re);
    if (m) {
      const name = m[1] ? `\`${m[1]}\`` : '이 컴포넌트';
      return {
        kind: 'needs_app_shell',
        providers: [],
        reason: 'async 컴포넌트(RSC)',
        detail: `${name}는 async 서버 컴포넌트입니다. 서버에서 데이터 조회를 기다린 뒤 그리는 구조라 브라우저만으로 재현할 수 없습니다. ${SPLIT_HINT}`,
      };
    }
  }

  const actions: string[] = [];
  const seen = new Set([sf.getFilePath()]);
  // chain은 폴백 사유에 import 경로를 적기 위한 것: 컴포넌트 파일 → … → 서버 코드가 있는 파일
  let frontier = localImports(sf).map((dep) => ({ dep, chain: [relOf(sf), relOf(dep)] }));
  for (let d = 1; d <= depth && frontier.length; d++) {
    const next: typeof frontier = [];
    for (const { dep, chain } of frontier) {
      if (seen.has(dep.getFilePath())) continue;
      seen.add(dep.getFilePath());
      if (isServerActionFile(dep.getFullText())) {
        // 클라이언트 폼이 서버 액션을 부르는 흔한 구조. 액션은 no-op으로 대체하고 그 안쪽은 따라가지 않는다
        actions.push(relOf(dep));
        continue;
      }
      const hit = serverSignal(dep.getFullText());
      if (hit) {
        const rel = relOf(dep);
        return {
          kind: 'needs_app_shell',
          providers: [],
          reason: `간접: ${rel} (${hit.reason})`,
          detail: `이 컴포넌트가 import한 \`${rel}\`에 서버 전용 코드가 있습니다. ${hit.detail} import 경로: ${chain.join(' → ')}`,
        };
      }
      next.push(...localImports(dep).map((child) => ({ dep: child, chain: [...chain, relOf(child)] })));
    }
    frontier = next;
  }

  const providers = new Set<string>();
  for (const imp of sf.getImportDeclarations()) {
    const spec = imp.getModuleSpecifierValue();
    for (const [re, kind] of PROVIDERS) if (re.test(spec)) providers.add(kind);
  }
  if (/\buseContext\s*\(/.test(text)) providers.add('context');
  const serverActions = actions.length ? { serverActions: actions } : {};
  if (actions.length) providers.add('server-action');
  if (providers.size)
    return { kind: 'needs_mock', providers: [...providers], reason: [...providers].join(', '), ...serverActions };
  return { kind: 'isolatable', providers: [], reason: '외부 의존 없음' };
}
