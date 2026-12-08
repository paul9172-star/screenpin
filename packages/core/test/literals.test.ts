import { Project, ts } from 'ts-morph';
import { describe, expect, it } from 'vitest';
import { applyLiteralHints, findCandidates, literalHints, mockValue, propsSchema } from '../src';

const fnOf = (src: string) => {
  const p = new Project({ useInMemoryFileSystem: true, compilerOptions: { jsx: ts.JsxEmit.Preserve, strict: true } });
  const sf = p.createSourceFile('/src/C.tsx', src);
  return findCandidates(sf, [{ start: 1, end: 40 }])[0]!.fn;
};

describe('literalHints', () => {
  it('reads ===, switch, includes and object-key lookups against props', () => {
    const fn = fnOf(`const LABELS = { draft: '초안', sent: '발송' } as const;
export function Status({ status, kind: k, tone }: { status: string; kind: string; tone: string }) {
  if (status === 'pending') return <p>대기</p>;
  if ('paid' === status) return <p>완료</p>;
  switch (k) { case 'a': return null; case 'b': return null; }
  const warm = ['red', 'orange'].includes(tone);
  return <p>{LABELS[status as keyof typeof LABELS]}{String(warm)}</p>;
}`);
    expect(literalHints(fn)).toEqual({
      status: ['pending', 'paid', 'draft', 'sent'],
      kind: ['a', 'b'],
      tone: ['red', 'orange'],
    });
  });

  it('follows props.x access when props are not destructured', () => {
    const fn = fnOf("export function S(props: { status: string }) { return props.status === 'paid' ? <b/> : null }");
    expect(literalHints(fn)).toEqual({ status: ['paid'] });
  });

  it('turns hints into an enum for plain string props, so the mock matches a branch', () => {
    const fn = fnOf(`export function InvoiceStatus({ status, note }: { status: string; note: 'a' | 'b' }) {
  return <span>{status === 'pending' ? '대기' : null}{status === 'paid' ? '완료' : null}{note === 'b' ? 'x' : null}</span>;
}`);
    const schema = applyLiteralHints(propsSchema(fn), literalHints(fn)) as any;
    expect(schema.properties.status.enum).toEqual(['pending', 'paid']);
    expect(schema.properties.note.enum).toEqual(['a', 'b']); // its own union is kept
    expect(mockValue(schema.properties.status, 'default', 'status')).toBe('pending');
  });
});
