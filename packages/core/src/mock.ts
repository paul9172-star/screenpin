import type { ApiMockPattern } from './api-mock';
import { type FetchEndpoint, jsonSafe } from './fetchmock';
import type { JsonSchema } from './schema';

/** The five review states (spec FR-04). Order matters: it is the tab order and the 1–5 shortcuts. */
export const UI_STATES = ['default', 'loading', 'empty', 'error', 'longText'] as const;
export type UiState = (typeof UI_STATES)[number];

export const STATE_LABELS: Record<UiState, string> = {
  default: '기본',
  loading: '로딩',
  empty: '빈값',
  error: '에러',
  longText: '긴 글',
};

/** JSON can't hold functions; the harness swaps this marker for a no-op handler. */
export const FN_MARKER = { __sp_fn: true } as const;
/** Revived by the harness into a real element: `<button type="button">{text}</button>`. */
export const elementMarker = (text: string) => ({ __sp_el: 'button', text }) as const;

/** Fixed clock so screenshots and reviews reproduce (spec §5.3-a config `freezeTime`). */
export const FROZEN_TIME = '2026-12-07T10:00:00+09:00';

const PLACEHOLDER_IMAGE =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200" viewBox="0 0 320 200"><rect width="320" height="200" fill="#e5e7eb"/><path d="M110 140l40-50 30 36 20-24 40 38z" fill="#cbd5e1"/><circle cx="215" cy="70" r="14" fill="#cbd5e1"/></svg>',
  );

const ERROR_MESSAGE = '요청을 처리하지 못했어요. 잠시 후 다시 시도해 주세요.';

// props that decide whether something shows at all; forcing them on makes modals and drawers visible
const OPEN_KEY = /^(is)?(open|opened|visible|shown|show|expanded|active)$/i;
const LOADING_KEY = /^(is)?(loading|pending|fetching|submitting|busy)$/i;
const ERROR_FLAG_KEY = /^(is)?(error|errored|failed|invalid)$/i;
const ERROR_TEXT_KEY = /^(error|errorMessage|errorMsg|errorText)$/i;
const DISABLED_KEY = /^(is)?(disabled|readOnly|hidden)$/i;
const COUNT_KEY = /(count|total|length|size|qty|quantity)$/i;
// React 예약·충돌 속성: children과 동시 주입 시 React #61, void 요소에서 #137 유발하므로 항상 생략
// 요소를 갈아 끼우는 prop(Base UI `render`, `as`, `component`)에 문자열을 넣으면 React #130이 나므로 역시 생략
const SKIP_MOCK_KEY =
  /^(dangerouslySetInnerHTML|ref|key|suppressContentEditableWarning|suppressHydrationWarning|render|as|component)$/;

// timestamps that mark an item as finished; null in the normal states when the type allows it
const NEGATIVE_TIME_KEY =
  /^(expired|deleted|archived|cancell?ed|closed|revoked|banned|failed|removed|disabled|suspended)(At|_at|On|_on|Date|Time)$/i;
// dates that lie ahead (D-day, due, expiry): a fixed future date so "D-10" renders, not "D-NaN"
const FUTURE_DATE_KEY =
  /(deadline|due(At|Date)?$|^due$|expires?(At|_at|On)?$|expiry|until$|closes?(At|_at|On)$|endsAt$|ends_at$)/i;
const FUTURE_TIME = new Date(Date.parse(FROZEN_TIME) + 10 * 86400_000).toISOString();
// as text, a deadline is usually a DB date column ("2026-12-17"); date-only also parses everywhere ISO does
const FUTURE_DAY = FUTURE_TIME.slice(0, 10);

const allowsNull = (s: JsonSchema) =>
  s.type === 'null' ||
  (Array.isArray(s.type) && s.type.includes('null')) ||
  Boolean(s.anyOf?.some((x) => x.type === 'null'));

type Hint = { value: string | number; long?: string | number };

/** Sample sets so list items differ ("김민수, 이서연, 박준호" rather than the same name three times). */
const nth = (list: string[], i: number) => list[i % list.length]!;

/** Domain-shaped values by prop name, so mocks read like a Korean product instead of "string". */
// an object with a price is a product: its name is a product name, not a person
const PRODUCT_SIBLING = /^(price|amount|qty|quantity|stock|sku|unitPrice|salePrice)$/i;
let productContext = false;

function hintFor(key: string, type: 'string' | 'number', schema: JsonSchema, i = 0): Hint | null {
  const k = key.toLowerCase();
  if (type === 'string') {
    if (FUTURE_DATE_KEY.test(key)) return { value: FUTURE_DAY, long: FUTURE_DAY };
    if (schema.format === 'date-time' || /^(date|time|datetime|timestamp)$/i.test(key) || /(At|Date|Time)$/.test(key))
      return { value: FROZEN_TIME };
    // Intl.NumberFormat 등이 형식이 틀리면 throw하므로 통화·로케일은 유효한 값을 쓴다
    if (/currency/.test(k)) return { value: 'USD', long: 'USD' };
    if (/locale/.test(k)) return { value: 'ko-KR', long: 'ko-KR' };
    // Intl options throw RangeError on free text ("Invalid numberingSystem")
    if (k === 'numberingsystem') return { value: 'latn', long: 'latn' };
    if (k === 'calendar') return { value: 'gregory', long: 'gregory' };
    if (k === 'timezone') return { value: 'Asia/Seoul', long: 'Asia/Seoul' };
    if (k === 'unit') return { value: 'percent', long: 'percent' };
    if (/email/.test(k))
      return {
        value: 'minsu.kim@example.com',
        long: 'minsu.kim.product.design.team.lead@very-long-company-domain.example.com',
      };
    if (/phone|tel|mobile/.test(k)) return { value: '010-1234-5678' };
    if (/(image|img|src|avatar|thumbnail|thumb|photo|logo|cover|banner)/.test(k)) return { value: PLACEHOLDER_IMAGE };
    if (/(url|href|link|website|homepage)/.test(k))
      return {
        value: 'https://example.com/path',
        long: 'https://example.com/very/long/path/that/keeps/going?with=query&params=true',
      };
    if (/(^id$|id$|key$|slug|uuid)/.test(k)) return { value: 'id_1' };
    if (/(^code$|coupon|promo)/.test(k))
      return {
        value: nth(['WINTER10', 'FREESHIP', 'WELCOME5'], i),
        long: `WINTER-SPECIAL-ONLY-FOR-MEMBERS-2026-${i + 1}`,
      };
    if (/(company|org|brand|store|shop)/.test(k))
      return {
        value: nth(['모눈랩스', '하늘커머스', '바다물산'], i),
        long: '모눈랩스 프로덕트 디자인 연구소 (서울 성수동 본사)',
      };
    if (productContext && /^(name|productName|itemName)$/i.test(key))
      return {
        value: nth(['무선 이어폰', '텀블러 500ml', '캔버스 토트백'], i),
        long: '노이즈 캔슬링 무선 이어폰 프로 (화이트, 충전 케이스 포함, 1년 무상 보증)',
      };
    if (/(name|nickname|author|owner|user)/.test(k))
      return {
        value: nth(['김민수', '이서연', '박준호'], i),
        long: '김민수 (프로덕트 디자인팀 시니어 매니저, 서울 본사 3층)',
      };
    if (/(title|heading|subject|label|headline)/.test(k))
      return {
        value: nth(['겨울 시즌 신상품 기획전', '주말 한정 타임세일', '신규 회원 웰컴 혜택'], i),
        long: '겨울 시즌 신상품 기획전: 인기 브랜드 최대 50% 할인과 무료 배송 혜택을 한 번에 만나 보세요',
      };
    if (/(desc|description|content|body|summary|brief|note|text|bio|comment|message|detail)/.test(k))
      return {
        value: '고객 리뷰가 많은 인기 상품을 모았어요. 지금 확인해 보세요.',
        long: '고객 리뷰가 많은 인기 상품을 모았어요. 지금 확인해 보세요. '.repeat(5).trim(),
      };
    if (/(status|state|stage|step)/.test(k)) return { value: '진행 중' };
    if (/(address|location|region|city)/.test(k))
      return {
        value: '서울시 성동구 성수이로 1',
        long: '서울특별시 성동구 성수이로 1길 23, 모눈빌딩 4층 401호 (성수동2가)',
      };
    return null;
  }
  if (/(price|amount|total|cost|salary|fee|balance|won|krw)/.test(k)) return { value: 12900, long: 987654321 };
  // bounded quantities: "long" means the edge of the range, not 9 digits
  if (/(rating|score|stars)/.test(k)) return { value: 4.5, long: 5 };
  if (/(percent|progress)/.test(k)) return { value: 40, long: 100 };
  if (/(rate|ratio)/.test(k)) return { value: 0.1, long: 0.99 };
  if (/year/.test(k)) return { value: 2026 };
  if (COUNT_KEY.test(k)) return { value: 3, long: 99999 };
  return null;
}

function arrayLength(state: UiState, depth: number): number {
  if (state === 'empty') return 0;
  if (state === 'longText') return depth <= 1 ? 30 : 5;
  return 3;
}

function firstType(schema: JsonSchema): string | undefined {
  if (Array.isArray(schema.type)) return schema.type.find((t) => t !== 'null');
  return schema.type;
}

/**
 * Build a value for one schema node in a given state. Deterministic: same schema + state → same value.
 * Returns `undefined` to omit a prop (the component's own default applies).
 */
export function mockValue(schema: JsonSchema, state: UiState, key = '', depth = 0, index = 0): unknown {
  if (depth > 6 || SKIP_MOCK_KEY.test(key)) return undefined;
  if (schema['x-artifact'] === 'handler') return FN_MARKER;
  if (schema['x-artifact'] === 'component') return { __sp_comp: true };
  // revived into a Date by the harness (fixtures are JSON)
  if (schema['x-artifact'] === 'date') return { __sp_date: FUTURE_DATE_KEY.test(key) ? FUTURE_TIME : FROZEN_TIME };
  if (schema['x-artifact'] === 'element')
    return elementMarker(state === 'longText' ? '아주 긴 버튼 문구가 들어갑니다 '.repeat(3).trim() : '열기');
  if (schema['x-artifact'] === 'unknown') {
    if (state === 'error' && ERROR_TEXT_KEY.test(key)) return { message: ERROR_MESSAGE };
    return undefined;
  }
  // "this already ended" timestamps (expiredAt, deletedAt…): set, they turn every item into its finished state
  if (state !== 'error' && NEGATIVE_TIME_KEY.test(key) && allowsNull(schema)) return null;
  if (schema['x-artifact'] === 'richtext')
    return state === 'longText' ? '예시 콘텐츠가 길게 이어집니다. '.repeat(6).trim() : '예시 콘텐츠';
  if (schema.enum?.length) {
    if (state === 'longText') {
      const strings = schema.enum.filter((v): v is string => typeof v === 'string');
      if (strings.length) return strings.reduce((a, b) => (b.length > a.length ? b : a));
    }
    return schema.enum[0];
  }
  if (schema.anyOf?.length) {
    const pick = schema.anyOf.find((s) => s.type !== 'null') ?? schema.anyOf[0]!;
    return mockValue(pick, state, key, depth, index);
  }

  const type = firstType(schema);
  switch (type) {
    case 'boolean':
      if (OPEN_KEY.test(key)) return true;
      if (LOADING_KEY.test(key)) return state === 'loading';
      if (ERROR_FLAG_KEY.test(key)) return state === 'error';
      if (DISABLED_KEY.test(key)) return false;
      return false;
    case 'string': {
      if (ERROR_TEXT_KEY.test(key)) return state === 'error' ? ERROR_MESSAGE : undefined;
      const hint = hintFor(key, 'string', schema, index);
      const base = hint ? hint.value : '예시 텍스트';
      if (state === 'longText')
        return (
          hint?.long ??
          (hint ? `${String(base)} `.repeat(4).trim() : '아주 긴 예시 텍스트가 이어집니다. '.repeat(6).trim())
        );
      if (hint && /^id_/.test(String(base))) return `id_${index + 1}`;
      return base;
    }
    case 'number':
    case 'integer': {
      const hint = hintFor(key, 'number', schema);
      if (state === 'empty' && COUNT_KEY.test(key)) return 0;
      if (state === 'longText') return hint?.long ?? 987654321;
      return hint?.value ?? 12;
    }
    case 'array': {
      const n = arrayLength(state, depth);
      return Array.from({ length: n }, (_, i) => mockValue(schema.items ?? {}, state, key, depth + 1, i));
    }
    case 'object': {
      if (state === 'error' && ERROR_TEXT_KEY.test(key)) return { message: ERROR_MESSAGE };
      if (schema.properties) {
        const out: Record<string, unknown> = {};
        const outer = productContext;
        productContext = Object.keys(schema.properties).some((k) => PRODUCT_SIBLING.test(k));
        try {
          for (const [k, s] of Object.entries(schema.properties)) {
            const v = mockValue(s, state, k, depth + 1, index);
            if (v !== undefined) out[k] = v;
          }
        } finally {
          productContext = outer;
        }
        return out;
      }
      if (schema.additionalProperties && typeof schema.additionalProperties === 'object') {
        const n = state === 'empty' ? 0 : 2;
        const out: Record<string, unknown> = {};
        for (let i = 0; i < n; i++)
          out[`item${i + 1}`] = mockValue(schema.additionalProperties, state, key, depth + 1, i);
        return out;
      }
      return {};
    }
    case 'null':
      return null;
    default:
      return undefined;
  }
}

export type StateCoverage = { state: UiState; effective: boolean; reason: string };
export type StateFixture = {
  props: Record<string, unknown>;
  /** pending=로딩 유지, reject=요청 실패, empty=빈 응답, data=추정 API 응답 Fixture */
  fetch: 'pending' | 'reject' | 'empty' | 'data';
  /** 소스에서 추론한 API 호출 패턴 (axios·tRPC·Supabase·fetch) */
  api?: ApiMockPattern[];
};
/** Answers for the component's own GET requests whose response type it declares, per state (absent = the state's fetch mode decides). */
export type FetchMock = { prefix: string; responses: Partial<Record<UiState, unknown>> };
export type ComponentStates = {
  fixtures: Record<UiState, StateFixture>;
  coverage: StateCoverage[];
  fetchMocks?: FetchMock[];
};

/** Whether a longText fixture can change anything: a string, list or rich text anywhere in the props. */
function hasText(s: JsonSchema, depth: number): boolean {
  if (depth > 6) return false;
  const t = firstType(s);
  if (t === 'string' || t === 'array' || s['x-artifact'] === 'richtext') return true;
  if (s.anyOf?.some((x) => hasText(x, depth + 1))) return true;
  return Object.values(s.properties ?? {}).some((x) => hasText(x, depth + 1));
}

function propKeys(schema: JsonSchema): [string, JsonSchema][] {
  return Object.entries(schema.properties ?? {});
}

/**
 * Generate all five state fixtures from the props schema, plus an honest note per state on whether it
 * actually shows something different. `providers` comes from classification (e.g. "query", "swr").
 */
export function generateStates(
  schema: JsonSchema,
  providers: string[] = [],
  /** inferred from call patterns (untyped requests); answered when no typed endpoint matches */
  apiMocks: ApiMockPattern[] = [],
  /** endpoints with a declared response type: answered first, exactly */
  endpoints: FetchEndpoint[] = [],
): ComponentStates {
  const props = propKeys(schema);
  const fetchMocks: FetchMock[] = endpoints.map((e) => ({
    prefix: e.prefix,
    responses: {
      default: jsonSafe(mockValue(e.schema, 'default')),
      empty: jsonSafe(mockValue(e.schema, 'empty')),
      longText: jsonSafe(mockValue(e.schema, 'longText')),
    },
  }));
  const api = fetchMocks.length ? fetchMocks.map((f) => f.prefix).join(', ') : '';
  const dataHook =
    Boolean(api) ||
    apiMocks.length > 0 ||
    providers.some((p) => ['query', 'swr', 'apollo', 'axios', 'trpc', 'supabase', 'fetch', 'api-client'].includes(p));
  const fixtures = {} as Record<UiState, StateFixture>;
  for (const state of UI_STATES) {
    const value = mockValue({ type: 'object', properties: schema.properties ?? {} }, state) as Record<string, unknown>;
    fixtures[state] = {
      props: value ?? {},
      fetch: state === 'error' ? 'reject' : state === 'empty' ? 'empty' : state === 'loading' ? 'pending' : 'data',
      ...(apiMocks.length ? { api: apiMocks } : {}),
    };
  }

  const loadingProp = props.find(([k, s]) => LOADING_KEY.test(k) && firstType(s) === 'boolean');
  const errorProp = props.find(([k]) => ERROR_FLAG_KEY.test(k) || ERROR_TEXT_KEY.test(k));
  const arrayProp = props.find(([, s]) => firstType(s) === 'array');
  const textual = props.some(([, s]) => hasText(s, 0));

  const coverage: StateCoverage[] = [
    {
      state: 'default',
      effective: true,
      reason: api
        ? `props 타입 기반 Mock + API 응답 타입 기반 Mock (${api})`
        : apiMocks.length
          ? `props 타입 Mock + API 응답 Fixture (${[...new Set(apiMocks.map((a) => a.kind))].join('·')} 패턴 추론)`
          : dataHook
            ? 'props 타입 Mock + 추정 API 응답 Fixture'
            : 'props 타입 기반 Mock',
    },
    loadingProp
      ? { state: 'loading', effective: true, reason: `props.${loadingProp[0]}=true` }
      : dataHook
        ? { state: 'loading', effective: true, reason: '데이터 요청을 응답 없이 대기' }
        : { state: 'loading', effective: false, reason: '로딩을 표현할 props나 데이터 훅이 없음' },
    arrayProp
      ? { state: 'empty', effective: true, reason: `props.${arrayProp[0]}=[]` }
      : dataHook
        ? { state: 'empty', effective: true, reason: '데이터 요청이 빈 배열로 응답' }
        : { state: 'empty', effective: false, reason: '목록 props나 데이터 훅이 없음' },
    errorProp
      ? { state: 'error', effective: true, reason: `props.${errorProp[0]}에 오류 주입` }
      : dataHook
        ? { state: 'error', effective: true, reason: '데이터 요청 실패' }
        : { state: 'error', effective: false, reason: '오류를 표현할 props나 데이터 훅이 없음' },
    textual
      ? { state: 'longText', effective: true, reason: '문자열 4~5배, 목록 30건, 금액 9자리' }
      : api
        ? { state: 'longText', effective: true, reason: 'API 응답의 문자열 4~5배, 목록 30건' }
        : { state: 'longText', effective: false, reason: '문자열·목록 props가 없음' },
  ];
  return fetchMocks.length ? { fixtures, coverage, fetchMocks } : { fixtures, coverage };
}
