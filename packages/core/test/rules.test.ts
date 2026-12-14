import { Project, ts } from 'ts-morph';
import { describe, expect, it } from 'vitest';
import { findCandidates, generateStates, propsSchema, rankFindings, runRules } from '../src';

function check(src: string, extra: Partial<Parameters<typeof runRules>[0]> = {}) {
  const p = new Project({ useInMemoryFileSystem: true, compilerOptions: { jsx: ts.JsxEmit.Preserve, strict: true } });
  const sf = p.createSourceFile('/src/x/C.tsx', src);
  const [c] = findCandidates(sf, [{ start: 1, end: 999 }], { maxPerFile: 1 });
  const states = generateStates(propsSchema(c!.fn), extra.providers ?? []);
  return runRules({ sf, fn: c!.fn, component: c!.displayName, coverage: states.coverage, ...extra });
}
const ids = (src: string, extra?: Partial<Parameters<typeof runRules>[0]>) => check(src, extra).map((f) => f.id);

describe('empty states', () => {
  it('flags an empty branch without a button or link (early return form)', () => {
    const f = check(`export function EmptyCart({ items }: { items: string[] }) {
  if (items.length) return null;
  return <section><p>장바구니가 비었어요</p></section>;
}`);
    expect(f.map((x) => x.id)).toEqual(['empty-no-cta']);
    expect(f[0]!.line).toBe(3);
    expect(f[0]!.evidence).toBe('"장바구니가 비었어요" 다음에 버튼·링크가 없음');
  });

  it('accepts an empty branch that offers a next step', () => {
    expect(
      ids(`export function L({ items }: { items: string[] }) {
  return items.length === 0 ? <div><p>없어요</p><a href="/shop">보러 가기</a></div> : <ul>{items.map((i) => <li key={i}>{i}</li>)}</ul>;
}`),
    ).toEqual([]);
  });

  it('flags an empty branch that renders nothing', () => {
    expect(
      ids(`export function L({ items }: { items: string[] }) {
  if (!items.length) return null;
  return <ul>{items.map((i) => <li key={i}>{i}</li>)}</ul>;
}`),
    ).toEqual(['empty-renders-nothing']);
  });

  it('flags a rendered list with no empty handling at all', () => {
    const f = check(`export function L({ items }: { items: string[] }) {
  return <ul>{items.map((i) => <li key={i}>{i}</li>)}</ul>;
}`);
    expect(f.map((x) => x.id)).toEqual(['empty-state-missing']);
    expect(f[0]!.evidence).toContain('`items`');
  });
});

describe('errors and loading', () => {
  it('flags an error view without recovery', () => {
    expect(
      ids(
        `import { useQuery } from '@tanstack/react-query';
export function O() {
  const { data, isLoading, isError } = useQuery({ queryKey: ['o'], queryFn: () => fetch('/o') });
  if (isLoading) return <p>불러오는 중</p>;
  if (isError) return <p>문제가 생겼어요</p>;
  return <p>{String(data)}</p>;
}`,
        { providers: ['query'] },
      ),
    ).toEqual(['error-no-recovery']);
  });

  it('accepts an error view with retry', () => {
    expect(
      ids(`export function O({ error, onRetry }: { error?: string; onRetry: () => void }) {
  return error ? <div><p>실패</p><button onClick={onRetry}>다시 시도</button></div> : <p>ok</p>;
}`),
    ).toEqual([]);
  });

  it('flags a data hook with no loading view', () => {
    expect(
      ids(
        `import { useQuery } from '@tanstack/react-query';
export function O() {
  const { data } = useQuery({ queryKey: ['o'], queryFn: () => fetch('/o') });
  return <p>{String(data)}</p>;
}`,
        { providers: ['query'] },
      ),
    ).toEqual(['loading-missing']);
  });

  it('flags an action component that cannot show pending or failure', () => {
    const f = check(`export function CouponInput({ onApply }: { onApply: (code: string) => void }) {
  return <button type="button" onClick={() => onApply('x')}>적용</button>;
}`);
    expect(f.map((x) => x.id)).toEqual(['state-unrepresentable']);
    expect(f[0]!.title).toContain('로딩·에러');
  });
});

describe('markup rules', () => {
  it('flags img without alt, icon-only buttons, index keys, unguarded submit and delete', () => {
    const f = ids(`export function M({ rows, onDelete }: { rows: { name: string }[]; onDelete: () => void }) {
  return (
    <form>
      <img src="/a.png" />
      <button type="button"><svg /></button>
      {rows.length === 0 ? <p>없음 <a href="/">홈</a></p> : rows.map((r, i) => <p key={i}>{r.name}</p>)}
      <button type="submit">저장</button>
      <button type="button" onClick={onDelete}>삭제</button>
    </form>
  );
}`);
    expect(f.sort()).toEqual(
      [
        'aria-label-icon-only',
        'destructive-no-confirm',
        'double-submit',
        'img-no-alt',
        'list-key-index',
        'state-unrepresentable',
      ].sort(),
    );
  });

  it('accepts labelled, guarded, keyed markup', () => {
    expect(
      ids(`export function M({ rows, busy }: { rows: { id: string; name: string }[]; busy: boolean }) {
  return (
    <form>
      <img src="/a.png" alt="" />
      <button type="button" aria-label="닫기"><svg /></button>
      {rows.length === 0 ? <a href="/">홈</a> : rows.map((r) => <p key={r.id}>{r.name}</p>)}
      <button type="submit" disabled={busy}>저장</button>
      <button type="button" onClick={() => confirm('삭제할까요?')}>삭제</button>
    </form>
  );
}`),
    ).toEqual([]);
  });

  it('flags a raw money value but not a formatted one', () => {
    expect(ids('export function P({ price }: { price: number }) { return <p>{price}원</p>; }')).toEqual([
      'number-no-locale',
    ]);
    expect(
      ids(`export function P({ price }: { price: number }) { return <p>{price.toLocaleString('ko-KR')}원</p>; }`),
    ).toEqual([]);
  });
});

describe('render signals', () => {
  it('turns render errors, blank states and mobile overflow into findings', () => {
    const f = check('export function B({ title }: { title: string }) { return <h1>{title}</h1>; }', {
      render: [
        { state: 'default', status: 'ok' },
        { state: 'error', status: 'error', message: "Cannot read properties of undefined (reading 'x')" },
        { state: 'empty', status: 'blank' },
        { state: 'longText', status: 'ok', overflowMobile: true },
      ],
    });
    expect(f.map((x) => [x.id, x.state])).toEqual([
      ['render-error', 'error'],
      ['state-blank', 'empty'],
      ['longtext-overflow', 'longText'],
    ]);
  });

  it('turns layout anomalies into findings with evidence', () => {
    const f = check('export function B({ title }: { title: string }) { return <h1>{title}</h1>; }', {
      render: [
        {
          state: 'longText',
          status: 'ok',
          layout: [
            { kind: 'overlap', detail: 'p "제목…" ↔ span "가격"', count: 1, widths: [390] },
            { kind: 'text-clipped', detail: 'div "설명…" (내용 48px > 높이 24px)', count: 5, widths: [1280, 390] },
            { kind: 'zero-size', detail: 'button "결제하기" (0×0px)', count: 1, widths: [1280] },
          ],
        },
        { state: 'default', status: 'ok', layout: [{ kind: 'offscreen', detail: 'a "더보기" (왼쪽 32px 잘림)' }] },
        {
          state: 'default',
          status: 'ok',
          layout: [
            { kind: 'offscreen', detail: 'div "넓은 행" (오른쪽 120px 잘림)', count: 1, widths: [1280] },
            { kind: 'offscreen', detail: 'div "넓은 행" (오른쪽 1010px 잘림)', count: 1, widths: [390] },
          ],
        },
      ],
    });
    expect(f.map((x) => [x.id, x.severity, x.state])).toEqual([
      ['layout-overlap', 'medium', 'longText'],
      ['layout-text-clipped', 'medium', 'longText'],
      ['layout-zero-size', 'high', 'longText'],
      ['layout-offscreen', 'medium', 'default'],
      ['layout-offscreen', 'medium', 'default'],
      ['layout-offscreen', 'medium', 'default'],
    ]);
    expect(f[0]!.title).toContain('긴 글');
    // width distinction: mobile-only, both widths, desktop-only; old caches without widths stay plain
    expect(f[0]!.title).toContain('(모바일 390px)');
    expect(f[1]!.title).toContain('(데스크톱 1280px·모바일 390px)');
    expect(f[2]!.title).toContain('(데스크톱 1280px)');
    expect(f[3]!.title).not.toContain('px)');
    expect(f[4]!.title).toContain('(데스크톱 1280px)');
    expect(f[5]!.title).toContain('(모바일 390px)');
    expect(f[1]!.evidence).toContain('외 2건');
    expect(f.every((x) => x.source === 'render')).toBe(true);
  });
});

describe('rankFindings', () => {
  it('orders by severity and caps the list', () => {
    const f = check(`export function M({ rows }: { rows: { name: string }[] }) {
  return <div><img src="/a.png" />{rows.map((r, i) => <p key={i}>{r.name}</p>)}<p>{rows.length}</p></div>;
}`);
    const ranked = rankFindings(f, 1);
    expect(ranked).toHaveLength(1);
    expect(ranked[0]!.severity).toBe('high');
  });
});

describe('pilot false positives (pm-job-dashboard)', () => {
  it('counts nested text as a button label', () => {
    expect(
      ids(`export function Row({ company, onToggle }: { company: string; onToggle: () => void }) {
  return <button type="button" onClick={onToggle}><svg /><span className="truncate">{company}</span></button>;
}`),
    ).not.toContain('aria-label-icon-only');
    expect(
      ids(`export function X({ onClose }: { onClose: () => void }) {
  return <button type="button" onClick={onClose}><svg /><span className="sr-only">닫기</span></button>;
}`),
    ).not.toContain('aria-label-icon-only');
    // an icon wrapped in a span is still icon-only
    expect(
      ids(`export function Y({ onClose }: { onClose: () => void }) {
  return <button type="button" onClick={onClose}><span className={"i"}><svg /></span></button>;
}`),
    ).toContain('aria-label-icon-only');
  });

  it('does not ask for a CTA on an inline notice or a "please wait" message', () => {
    expect(
      ids(`export function Detail({ duties, reading }: { duties: string[]; reading: boolean }) {
  return <div><ul>{duties.map((d) => <li key={d}>{d}</li>)}</ul>{!reading && !duties.length && <p>요강이 아직 없어요</p>}</div>;
}`),
    ).not.toContain('empty-no-cta');
    expect(
      ids(`export function W({ items }: { items: string[] }) {
  if (items.length) return null;
  return <p>목록을 불러오는 중입니다. 잠시 후 다시 열어 보세요.</p>;
}`),
    ).not.toContain('empty-no-cta');
  });

  it('treats a bare total as a count, not money', () => {
    expect(ids('export function T({ total }: { total: number }) { return <p>{total}개</p>; }')).not.toContain(
      'number-no-locale',
    );
    expect(
      ids('export function T({ totalPrice }: { totalPrice: number }) { return <p>{totalPrice}원</p>; }'),
    ).toContain('number-no-locale');
  });

  it('suggests without shopping-mall examples', () => {
    const all = check(`export function E({ items }: { items: string[] }) {
  if (items.length) return null;
  return <section><button type="button"><svg /></button><p>비었어요</p></section>;
}`);
    for (const f of all) expect(f.suggestion).not.toMatch(/장바구니|상품/);
  });
});
