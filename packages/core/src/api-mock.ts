import type { SourceFile } from 'ts-morph';
import { type UiState, mockValue } from './mock';
import type { JsonSchema } from './schema';

/**
 * API 응답 Fixture 추론.
 *
 * Props 타입만으로는 데이터 훅을 쓰는 컴포넌트의 기본 상태가 로딩으로 보인다.
 * 응답 타입이 코드에 없어도, 호출 패턴(axios·tRPC·Supabase·fetch)과
 * 응답을 쓰는 방식(`data.items`, `data.map`, `.single()`)에서 형태를 추정해
 * 그럴듯한 가짜 응답을 만든다. 정확한 계약이 아니라 시각 검수용 추정이다.
 */
export type ApiMockKind = 'axios' | 'trpc' | 'supabase' | 'fetch';
export type ApiMockShape = 'list' | 'object' | 'paged';

export type ApiMockJoin = {
  /** 응답에 실리는 이름 (별칭이 있으면 별칭) */
  name: string;
  fields: string[];
  /** 이름이 복수형이면 배열(to-many), 단수형이면 객체(to-one)로 추정 */
  many: boolean;
  joins?: ApiMockJoin[];
};

export type ApiMockPattern = {
  kind: ApiMockKind;
  /** URL 경로 조각, tRPC 프로시저 경로, Supabase 테이블 이름 중 하나 */
  match: string;
  shape: ApiMockShape;
  /** 응답에서 실제로 읽는 필드 (사용처에서 추론). 비어 있으면 기본 필드 세트 */
  fields: string[];
  /** tRPC useInfiniteQuery: 한 페이지({items, nextCursor}) 형태로 답한다 */
  infinite?: boolean;
  /** Supabase 조인 select의 중첩 객체 */
  joins?: ApiMockJoin[];
};

const DEFAULT_FIELDS = ['id', 'title', 'name', 'description', 'price', 'status', 'image_url', 'created_at'];
const ARRAY_METHODS = new Set([
  'map',
  'filter',
  'forEach',
  'find',
  'some',
  'every',
  'reduce',
  'slice',
  'length',
  'flatMap',
  'sort',
  'join',
  'includes',
  'at',
]);
const PAGED_KEYS = new Set(['items', 'results', 'records', 'rows', 'list', 'data', 'content', 'edges', 'nodes']);

function resourceOf(url: string): string {
  const clean = url
    .split('?')[0]!
    .replace(/\$\{[^}]*\}/g, '')
    .replace(/\/+$/, '');
  const segments = clean.split('/').filter((s) => s && !/^(api|v\d+|rest|trpc)$/.test(s));
  return segments[segments.length - 1] ?? '';
}

function shapeOf(resource: string, hint = ''): ApiMockShape {
  const r = resource.toLowerCase();
  if (/(list|search|feed|timeline|all|many)$/.test(r) || /useInfiniteQuery/.test(hint)) return 'paged';
  if (/(detail|profile|me|current|summary|stats|dashboard|settings|config)$/.test(r)) return 'object';
  if (/s$/.test(r) && !/(ss|us|is)$/.test(r)) return 'list';
  return 'object';
}

/** `data.xxx` / `result.xxx` 같은 사용처에서 읽는 필드와 형태 신호를 모은다. */
function usageHints(source: string): { fields: string[]; paged: boolean; list: boolean } {
  const fields = new Set<string>();
  let paged = false;
  let list = false;
  for (const m of source.matchAll(/\b(?:data|result|rows|items|list|response|res)\??\.(\w+)/g)) {
    const key = m[1]!;
    if (ARRAY_METHODS.has(key)) {
      list = true;
      continue;
    }
    if (PAGED_KEYS.has(key)) paged = true;
    if (!PAGED_KEYS.has(key) && !['status', 'headers', 'error', 'count'].includes(key)) fields.add(key);
  }
  // 구조 분해: const { items, total } = data
  for (const m of source.matchAll(/const\s*\{([^}]+)\}\s*=\s*(?:await\s+)?(?:data|result|response|res)\b/g)) {
    for (const part of m[1]!.split(',')) {
      const key = part.split(/[:=]/)[0]!.trim();
      if (!/^\w+$/.test(key)) continue;
      if (PAGED_KEYS.has(key)) paged = true;
      else if (!['error', 'status', 'loading', 'isLoading'].includes(key)) fields.add(key);
    }
  }
  return { fields: [...fields].slice(0, 12), paged, list };
}

function pushPattern(out: ApiMockPattern[], seen: Set<string>, p: ApiMockPattern) {
  const key = `${p.kind}:${p.match}`;
  if (!p.match) return;
  if (seen.has(key)) {
    // 같은 호출을 다른 파일에서 또 봤으면 더 풍부한 정보(조인·infinite·필드)를 합친다
    const prev = out.find((x) => `${x.kind}:${x.match}` === key)!;
    prev.infinite ??= p.infinite;
    prev.joins ??= p.joins;
    if (p.fields.length > prev.fields.length) prev.fields = p.fields;
    return;
  }
  seen.add(key);
  out.push(p);
}

/** Supabase select 문자열을 최상위 쉼표로 나누고 조인(`author:profiles(id, name)`)을 중첩 구조로 읽는다. */
function parseSelect(select: string): { fields: string[]; joins: ApiMockJoin[] } {
  const fields: string[] = [];
  const joins: ApiMockJoin[] = [];
  const parts: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of select) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) {
      parts.push(cur);
      cur = '';
    } else cur += ch;
  }
  if (cur.trim()) parts.push(cur);
  for (const raw of parts) {
    const part = raw.trim();
    const join = part.match(/^(?:(\w+)\s*:\s*)?(\w+)(?:![\w]+)?\s*\(([\s\S]*)\)$/);
    if (join) {
      const name = join[1] ?? join[2]!;
      const inner = parseSelect(join[3]!);
      joins.push({
        name,
        fields: inner.fields,
        many: /s$/.test(name) && !/(ss|us|is)$/.test(name),
        ...(inner.joins.length ? { joins: inner.joins } : {}),
      });
      continue;
    }
    const col = part.split(/[\s:(]/)[0]!;
    if (/^\w+$/.test(col)) fields.push(col);
  }
  return { fields, joins };
}

/** 컴포넌트 소스에서 API 호출 패턴을 찾는다. 타입이 없어도 호출 모양만으로 추정한다. */
export function inferApiMocks(source: string): ApiMockPattern[] {
  const out: ApiMockPattern[] = [];
  const seen = new Set<string>();
  const usage = usageHints(source);
  const shapeWithUsage = (base: ApiMockShape): ApiMockShape =>
    usage.paged ? 'paged' : usage.list && base === 'object' ? 'list' : base;

  // axios 계열: axios.get('/api/users'), api.post<T>('/orders'), client.request(...)
  for (const m of source.matchAll(
    /\b(axios|api|http|client|instance|request)\.(get|post|put|patch|delete|request)(?:<[^>]*>)?\(\s*(?:\{\s*url\s*:\s*)?['"`]([^'"`]+)['"`]/g,
  )) {
    const url = m[3]!;
    pushPattern(out, seen, {
      kind: 'axios',
      match: url.split('?')[0]!,
      shape: shapeWithUsage(shapeOf(resourceOf(url))),
      fields: usage.fields,
    });
  }
  // fetch('/api/...')
  for (const m of source.matchAll(/\bfetch\(\s*['"`]([^'"`]+)['"`]/g)) {
    const url = m[1]!;
    if (/^https?:\/\//.test(url) && !url.includes('/api')) continue;
    pushPattern(out, seen, {
      kind: 'fetch',
      match: url.split('?')[0]!,
      shape: shapeWithUsage(shapeOf(resourceOf(url))),
      fields: usage.fields,
    });
  }
  // tRPC: trpc.user.list.useQuery(), api.post.getById.useQuery(), trpc.x.y.query()
  for (const m of source.matchAll(
    /\b(?:trpc|api)\.([\w]+(?:\.[\w]+)+)\.(useQuery|useSuspenseQuery|useInfiniteQuery|useMutation|query|mutate)\b/g,
  )) {
    const procedure = m[1]!;
    const last = procedure.split('.').pop()!;
    pushPattern(out, seen, {
      kind: 'trpc',
      match: procedure,
      shape: shapeWithUsage(shapeOf(last, m[2])),
      fields: usage.fields,
      ...(m[2] === 'useInfiniteQuery' ? { infinite: true } : {}),
    });
  }
  // Supabase: supabase.from('posts').select('*').single()
  for (const m of source.matchAll(/\.from\(\s*['"](\w+)['"]\s*\)([\s\S]{0,240}?)(?:;|\n\s*\n|$)/g)) {
    const chain = m[2] ?? '';
    const single = /\.(single|maybeSingle)\s*\(/.test(chain);
    const selectCols = chain.match(/\.select\(\s*['"`]([^'"`]+)['"`]/)?.[1];
    const parsed = selectCols && selectCols.trim() !== '*' ? parseSelect(selectCols) : null;
    pushPattern(out, seen, {
      kind: 'supabase',
      match: m[1]!,
      shape: single ? 'object' : 'list',
      fields: parsed?.fields.length ? parsed.fields : usage.fields,
      ...(parsed?.joins.length ? { joins: parsed.joins } : {}),
    });
  }
  if (/\.auth\.(getUser|getSession)\s*\(/.test(source))
    pushPattern(out, seen, { kind: 'supabase', match: 'auth:user', shape: 'object', fields: ['id', 'email'] });

  return out.slice(0, 8);
}

function fieldSchema(field: string): JsonSchema {
  const k = field.toLowerCase();
  if (/^(is|has|can|should)_?\w*/.test(k) || /(active|visible|enabled|done|completed)$/.test(k))
    return { type: 'boolean' };
  if (
    /(count|total|quantity|qty|stock|views|likes|amount|price|cost|fee|balance|score|rating|age|year|rank|order|sort|page|size|limit|offset)$/.test(
      k,
    )
  )
    return { type: 'number' };
  if (/(items|results|records|rows|tags|images|options|children|list)$/.test(k))
    return { type: 'array', items: { type: 'string' } };
  if (/(user|author|owner|profile|meta|settings|config|address)$/.test(k))
    return {
      type: 'object',
      properties: { id: { type: 'string' }, name: { type: 'string' }, email: { type: 'string' } },
    };
  return { type: 'string' };
}

function row(fields: string[], state: UiState, index: number, joins: ApiMockJoin[] = []): Record<string, unknown> {
  const keys = [...new Set([...DEFAULT_FIELDS, ...fields])];
  const out: Record<string, unknown> = {};
  for (const key of keys) out[key] = mockValue(fieldSchema(key), state, key, 1, index);
  if (out.id !== undefined && typeof out.id === 'string') out.id = `id_${index + 1}`;
  for (const join of joins) {
    const one = (i: number) => row(join.fields, state, i, join.joins ?? []);
    out[join.name] = join.many ? [one(0), one(1)] : one(index);
  }
  return out;
}

/** 패턴 하나에 대한 가짜 응답 본문. 상태별로 빈값·긴 글도 반영한다. */
export function mockApiPayload(pattern: ApiMockPattern, state: UiState): unknown {
  if (pattern.match === 'auth:user')
    return state === 'empty'
      ? null
      : { id: 'id_1', email: 'minsu.kim@example.com', user_metadata: { name: '김민수' }, app_metadata: {} };
  const n = state === 'empty' ? 0 : state === 'longText' ? 10 : 3;
  const rows = Array.from({ length: n }, (_, i) => row(pattern.fields, state, i, pattern.joins ?? []));
  if (pattern.infinite)
    // useInfiniteQuery의 한 페이지. nextCursor가 null이라 다음 페이지를 더 부르지 않는다.
    return { items: rows, data: rows, results: rows, nextCursor: null, total: n, count: n, hasNext: false };
  if (pattern.shape === 'list') return rows;
  if (pattern.shape === 'paged')
    return { data: rows, items: rows, results: rows, total: n, count: n, page: 1, totalPages: 1, hasNext: false };
  return state === 'empty' ? {} : row(pattern.fields, state, 0, pattern.joins ?? []);
}

/**
 * 컴포넌트 파일만이 아니라 import한 로컬 모듈(훅·API 클라이언트 파일) 안의 호출까지 따라가며 추론한다.
 * `usePosts()` 같은 훅 뒤에 숨은 fetch/axios/tRPC/Supabase 호출이 여기서 잡힌다.
 * type-only import와 node_modules, 서버 액션('use server') 파일은 따라가지 않는다.
 */
export function inferApiMocksDeep(sf: SourceFile, depth = 3): ApiMockPattern[] {
  const out: ApiMockPattern[] = [];
  const seen = new Set<string>();
  const visited = new Set<string>();
  let frontier: SourceFile[] = [sf];
  for (let d = 0; d <= depth && frontier.length; d++) {
    const next: SourceFile[] = [];
    for (const file of frontier) {
      const key = file.getFilePath();
      if (visited.has(key)) continue;
      visited.add(key);
      const text = file.getFullText();
      if (d > 0 && /^\s*['"]use server['"]/.test(text)) continue;
      for (const p of inferApiMocks(text)) pushPattern(out, seen, p);
      if (d === depth) continue;
      for (const imp of file.getImportDeclarations()) {
        if (imp.isTypeOnly()) continue;
        const target = imp.getModuleSpecifierSourceFile();
        if (target && !target.isDeclarationFile() && !target.getFilePath().includes('/node_modules/'))
          next.push(target);
      }
      // 배럴 파일의 re-export도 따라간다: export { usePosts } from './use-posts'
      for (const exp of file.getExportDeclarations()) {
        const target = exp.getModuleSpecifierSourceFile();
        if (target && !target.isDeclarationFile() && !target.getFilePath().includes('/node_modules/'))
          next.push(target);
      }
    }
    frontier = next;
  }
  return out.slice(0, 8);
}
