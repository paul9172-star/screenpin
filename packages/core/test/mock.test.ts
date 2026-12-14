import { describe, expect, it } from 'vitest';
import { FN_MARKER, FROZEN_TIME, type JsonSchema, UI_STATES, generateStates, mockValue } from '../src';

const obj = (properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema => ({
  type: 'object',
  properties,
  required,
});

const JOB_CARD = obj(
  {
    job: obj({
      id: { type: 'string' },
      title: { type: 'string' },
      company: { type: 'string' },
      brief: { type: 'string' },
      salary: { type: 'number' },
      postedAt: { type: 'string' },
      tags: { type: 'array', items: { type: 'string' } },
      logoUrl: { type: 'string' },
    }),
    onSelect: { 'x-artifact': 'handler' },
    size: { enum: ['sm', 'md', 'large'] },
  },
  ['job'],
);

describe('mockValue', () => {
  it('fills domain-shaped Korean values from prop names', () => {
    const v = mockValue(JOB_CARD, 'default') as any;
    expect(v.job.title).toBe('겨울 시즌 신상품 기획전');
    expect(v.job.company).toBe('모눈랩스');
    expect(v.job.salary).toBe(12900);
    expect(v.job.postedAt).toBe(FROZEN_TIME);
    expect(v.job.tags).toHaveLength(3);
    expect(v.job.logoUrl.startsWith('data:image/svg+xml')).toBe(true);
    expect(v.onSelect).toEqual(FN_MARKER);
    expect(v.size).toBe('sm');
  });

  it('varies sample values across list items', () => {
    const v = mockValue(
      obj({
        coupons: { type: 'array', items: { type: 'string' } },
        users: { type: 'array', items: obj({ name: { type: 'string' } }) },
      }),
      'default',
    ) as any;
    expect(v.coupons).toEqual(['WINTER10', 'FREESHIP', 'WELCOME5']);
    expect(v.users.map((u: any) => u.name)).toEqual(['김민수', '이서연', '박준호']);
  });

  it('never invents Lorem ipsum or test strings', () => {
    const text = JSON.stringify(UI_STATES.map((s) => mockValue(JOB_CARD, s)));
    expect(text).not.toMatch(/lorem|ipsum|\btest\b|홍길동/i);
  });

  it('empties arrays and counts in the empty state', () => {
    const v = mockValue(
      obj({ items: { type: 'array', items: { type: 'string' } }, totalCount: { type: 'number' } }),
      'empty',
    ) as any;
    expect(v.items).toEqual([]);
    expect(v.totalCount).toBe(0);
  });

  it('stretches strings, lists and amounts in the longText state', () => {
    const d = mockValue(JOB_CARD, 'default') as any;
    const l = mockValue(JOB_CARD, 'longText') as any;
    expect(l.job.title.length).toBeGreaterThan(d.job.title.length * 2);
    expect(l.job.tags).toHaveLength(5); // nested arrays stay short to avoid blow-up
    expect(l.job.salary).toBe(987654321);
    expect(l.size).toBe('large');
    expect(
      (mockValue(obj({ rows: { type: 'array', items: { type: 'number' } } }), 'longText') as any).rows,
    ).toHaveLength(30);
  });

  it('forces open/visible flags on so modals render, and drives loading/error flags by state', () => {
    const s = obj({
      isOpen: { type: 'boolean' },
      loading: { type: 'boolean' },
      isError: { type: 'boolean' },
      disabled: { type: 'boolean' },
    });
    expect(mockValue(s, 'default')).toEqual({ isOpen: true, loading: false, isError: false, disabled: false });
    expect(mockValue(s, 'loading')).toMatchObject({ loading: true, isError: false });
    expect(mockValue(s, 'error')).toMatchObject({ loading: false, isError: true });
  });

  it('puts a readable message into error props only in the error state', () => {
    const s = obj({ error: { 'x-artifact': 'unknown' }, errorMessage: { type: 'string' } });
    expect(mockValue(s, 'default')).toEqual({});
    expect(mockValue(s, 'error')).toEqual({
      error: { message: '요청을 처리하지 못했어요. 잠시 후 다시 시도해 주세요.' },
      errorMessage: '요청을 처리하지 못했어요. 잠시 후 다시 시도해 주세요.',
    });
  });

  it('is deterministic', () => {
    expect(JSON.stringify(mockValue(JOB_CARD, 'longText'))).toBe(JSON.stringify(mockValue(JOB_CARD, 'longText')));
  });

  it('never injects React reserved or conflicting props like dangerouslySetInnerHTML, ref, or key', () => {
    const s = obj({
      children: { type: 'string', 'x-artifact': 'richtext' },
      dangerouslySetInnerHTML: obj({ __html: { type: 'string' } }),
      ref: { type: 'object' },
      key: { type: 'string' },
      suppressHydrationWarning: { type: 'boolean' },
      label: { type: 'string' },
    });
    expect(mockValue(s, 'default')).toEqual({
      children: '예시 콘텐츠',
      label: '겨울 시즌 신상품 기획전',
    });
  });
});

describe('generateStates', () => {
  it('builds five fixtures with a fetch mode per state', () => {
    const { fixtures } = generateStates(JOB_CARD);
    expect(Object.keys(fixtures)).toEqual([...UI_STATES]);
    expect(fixtures.default.fetch).toBe('data');
    expect(fixtures.loading.fetch).toBe('pending');
    expect(fixtures.error.fetch).toBe('reject');
    expect(fixtures.empty.fetch).toBe('empty');
  });

  it('marks states that cannot differ for a props-only component', () => {
    const { coverage } = generateStates(JOB_CARD);
    const byState = Object.fromEntries(coverage.map((c) => [c.state, c]));
    expect(byState.default!.effective).toBe(true);
    expect(byState.loading!.effective).toBe(false);
    expect(byState.error!.effective).toBe(false);
    expect(byState.longText!.effective).toBe(true);
  });

  it('credits data hooks with loading, empty and error', () => {
    const { coverage } = generateStates(obj({ coupon: obj({ code: { type: 'string' } }) }), ['query', 'router']);
    expect(coverage.filter((c) => c.effective).map((c) => c.state)).toEqual([
      'default',
      'loading',
      'empty',
      'error',
      'longText',
    ]);
    expect(coverage[0]!.reason).toContain('추정 API 응답 Fixture');
  });

  it('names the prop that drives a state', () => {
    const { coverage } = generateStates(
      obj({ items: { type: 'array', items: { type: 'string' } }, isLoading: { type: 'boolean' } }),
    );
    expect(coverage.find((c) => c.state === 'empty')!.reason).toBe('props.items=[]');
    expect(coverage.find((c) => c.state === 'loading')!.reason).toBe('props.isLoading=true');
  });
});

describe('format-sensitive strings', () => {
  it('uses valid currency and locale values', () => {
    expect(mockValue({ type: 'string' }, 'default', 'currencyCode')).toBe('USD');
    expect(mockValue({ type: 'string' }, 'longText', 'currencyCode')).toBe('USD');
    expect(mockValue({ type: 'string' }, 'default', 'locale')).toBe('ko-KR');
  });
});

describe('element-swapping props', () => {
  it('leaves render, as and component unset', () => {
    for (const key of ['render', 'as', 'component'])
      expect(mockValue({ type: 'string', 'x-artifact': 'richtext' }, 'default', key)).toBeUndefined();
  });
});

describe('element props', () => {
  it('mocks a single-element prop with an element marker, not text', () => {
    expect(mockValue({ 'x-artifact': 'element' }, 'default', 'triggerButton')).toEqual({
      __sp_el: 'button',
      text: '열기',
    });
  });
});

describe('Date props', () => {
  it('mock a real Date through a marker the harness revives', () => {
    expect(mockValue({ type: 'string', format: 'date-time', 'x-artifact': 'date' }, 'default', 'createdAt')).toEqual({
      __sp_date: FROZEN_TIME,
    });
  });
});

describe('Intl option strings', () => {
  it('get values Intl accepts', () => {
    const s: JsonSchema = { type: 'string' };
    expect(mockValue(s, 'default', 'numberingSystem')).toBe('latn');
    expect(mockValue(s, 'default', 'timeZone')).toBe('Asia/Seoul');
    expect(mockValue(s, 'longText', 'numberingSystem')).toBe('latn');
  });
});

describe('date-shaped keys', () => {
  const str: JsonSchema = { type: 'string' };
  const nullableStr: JsonSchema = { anyOf: [{ type: 'string' }, { type: 'null' }] };
  it('give deadlines a future date', () => {
    const v = mockValue(nullableStr, 'default', 'deadline') as string;
    expect(Date.parse(v)).toBeGreaterThan(Date.parse(FROZEN_TIME));
    expect(Date.parse(mockValue(str, 'default', 'dueDate') as string)).toBeGreaterThan(Date.parse(FROZEN_TIME));
  });
  it('leave "already ended" timestamps empty when nullable', () => {
    expect(mockValue(nullableStr, 'default', 'expiredAt')).toBeNull();
    expect(mockValue(nullableStr, 'longText', 'deletedAt')).toBeNull();
    // not nullable: keep a value
    expect(mockValue(str, 'default', 'expiredAt')).toBe(FROZEN_TIME);
  });
});

describe('generateStates with API endpoints', () => {
  it('answers default/empty/longText from the response schema and marks the data states effective', () => {
    const schema: JsonSchema = {
      type: 'object',
      properties: { jobs: { type: 'array', items: { type: 'object', properties: { title: { type: 'string' } } } } },
    };
    const s = generateStates(
      { type: 'object', properties: {} },
      [],
      [],
      [{ prefix: '/api/jobs', schema, typeName: 'P' }],
    );
    const m = s.fetchMocks![0]!;
    expect((m.responses.default as any).jobs.length).toBeGreaterThan(0);
    expect((m.responses.empty as any).jobs).toEqual([]);
    expect(m.responses.loading).toBeUndefined();
    expect(s.coverage.find((c) => c.state === 'loading')?.effective).toBe(true);
    expect(s.coverage.find((c) => c.state === 'empty')?.effective).toBe(true);
  });
});

describe('envValue', () => {
  it('reads SCREENPIN_ first and the pre-rename SCREENPROOF_ name as a fallback', async () => {
    const { envValue } = await import('../src');
    process.env.SCREENPIN_T = '';
    process.env.SCREENPROOF_T = 'old';
    expect(envValue('T')).toBe('old');
    process.env.SCREENPIN_T = 'new';
    expect(envValue('T')).toBe('new');
    process.env.SCREENPIN_T = '';
    process.env.SCREENPROOF_T = '';
  });
});

describe('product names', () => {
  it('names an item with a price like a product, and a person otherwise', () => {
    const item: JsonSchema = {
      type: 'object',
      properties: { name: { type: 'string' }, price: { type: 'number' } },
    };
    const user: JsonSchema = { type: 'object', properties: { name: { type: 'string' }, email: { type: 'string' } } };
    expect((mockValue(item, 'default') as any).name).toBe('무선 이어폰');
    expect((mockValue(user, 'default') as any).name).toBe('김민수');
  });
});

describe('bounded numbers in longText', () => {
  it('keeps rates and percentages in range instead of 9 digits', () => {
    const n: JsonSchema = { type: 'number' };
    expect(mockValue(n, 'longText', 'rate')).toBe(0.99);
    expect(mockValue(n, 'longText', 'progressPercent')).toBe(100);
    expect(mockValue(n, 'longText', 'price')).toBe(987654321);
  });
});
