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

export type ApiMockPattern = {
  kind: ApiMockKind;
  /** URL 경로 조각, tRPC 프로시저 경로, Supabase 테이블 이름 중 하나 */
  match: string;
  shape: ApiMockShape;
  /** 응답에서 실제로 읽는 필드 (사용처에서 추론). 비어 있으면 기본 필드 세트 */
  fields: string[];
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
  if (!p.match || seen.has(key)) return;
  seen.add(key);
  out.push(p);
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
    });
  }
  // Supabase: supabase.from('posts').select('*').single()
  for (const m of source.matchAll(/\.from\(\s*['"](\w+)['"]\s*\)([\s\S]{0,240}?)(?:;|\n\s*\n|$)/g)) {
    const chain = m[2] ?? '';
    const single = /\.(single|maybeSingle)\s*\(/.test(chain);
    const selectCols = chain.match(/\.select\(\s*['"]([^'"]+)['"]/)?.[1];
    const fields =
      selectCols && selectCols.trim() !== '*'
        ? selectCols
            .split(',')
            .map((c) => c.trim().split(/[\s:(]/)[0]!)
            .filter((c) => /^\w+$/.test(c))
        : usage.fields;
    pushPattern(out, seen, {
      kind: 'supabase',
      match: m[1]!,
      shape: single ? 'object' : 'list',
      fields,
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

function row(fields: string[], state: UiState, index: number): Record<string, unknown> {
  const keys = [...new Set([...DEFAULT_FIELDS, ...fields])];
  const out: Record<string, unknown> = {};
  for (const key of keys) out[key] = mockValue(fieldSchema(key), state, key, 1, index);
  if (out.id !== undefined && typeof out.id === 'string') out.id = `id_${index + 1}`;
  return out;
}

/** 패턴 하나에 대한 가짜 응답 본문. 상태별로 빈값·긴 글도 반영한다. */
export function mockApiPayload(pattern: ApiMockPattern, state: UiState): unknown {
  if (pattern.match === 'auth:user')
    return state === 'empty'
      ? null
      : { id: 'id_1', email: 'minsu.kim@example.com', user_metadata: { name: '김민수' }, app_metadata: {} };
  const n = state === 'empty' ? 0 : state === 'longText' ? 10 : 3;
  const rows = Array.from({ length: n }, (_, i) => row(pattern.fields, state, i));
  if (pattern.shape === 'list') return rows;
  if (pattern.shape === 'paged')
    return { data: rows, items: rows, results: rows, total: n, count: n, page: 1, totalPages: 1, hasNext: false };
  return state === 'empty' ? {} : row(pattern.fields, state, 0);
}
