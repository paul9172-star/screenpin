import { Project, ts } from 'ts-morph';
import { describe, expect, it } from 'vitest';
import { findClientChildren, isClientComponentFile } from '../src';

function project(files: Record<string, string>) {
  const p = new Project({
    useInMemoryFileSystem: true,
    compilerOptions: { jsx: ts.JsxEmit.Preserve, strict: true, baseUrl: '/', paths: { '@/*': ['src/*'] } },
  });
  for (const [name, text] of Object.entries(files)) p.createSourceFile(name, text);
  return p;
}

const COUNTER = `'use client';
import { useState } from 'react';
export function Counter({ label }: { label: string }) {
  const [n] = useState(0);
  return <button>{label} {n}</button>;
}
export default function Badge() { return <span>badge</span>; }
`;

describe('isClientComponentFile', () => {
  it('reads the directive as the first statement, past comments', () => {
    expect(isClientComponentFile("'use client';\nexport const x = 1;")).toBe(true);
    expect(isClientComponentFile('// hi\n"use client"\nexport const x = 1;')).toBe(true);
    expect(isClientComponentFile("import React from 'react';\n'use client';")).toBe(false);
    expect(isClientComponentFile("'use server';\nexport async function f() {}")).toBe(false);
  });
});

describe('findClientChildren', () => {
  it('finds use-client children a server component renders', () => {
    const p = project({
      '/src/Counter.tsx': COUNTER,
      '/src/page.tsx': `import { cookies } from 'next/headers';
import Badge, { Counter } from './Counter';
export default async function Page() {
  const theme = cookies().get('theme');
  return <main data-theme={theme?.value}><Counter label="좋아요" /><Badge /></main>;
}`,
    });
    const found = findClientChildren(p.getSourceFileOrThrow('/src/page.tsx'), { root: '/' });
    expect(found.map((c) => [c.name, c.exportName, c.relFile])).toEqual([
      ['Badge', 'default', 'src/Counter.tsx'],
      ['Counter', 'Counter', 'src/Counter.tsx'],
    ]);
    expect(found.find((c) => c.name === 'Counter')!.fn).toBeDefined();
  });

  it('supports aliased imports and path aliases', () => {
    const p = project({
      '/src/Counter.tsx': COUNTER,
      '/src/page.tsx': `import { Counter as LikeButton } from '@/Counter';
export default async function Page() { return <LikeButton label="x" />; }`,
    });
    const found = findClientChildren(p.getSourceFileOrThrow('/src/page.tsx'), { root: '/' });
    expect(found.map((c) => [c.name, c.exportName])).toEqual([['LikeButton', 'Counter']]);
  });

  it('skips non-client children, unused imports, and children that reach server code', () => {
    const p = project({
      '/src/Counter.tsx': COUNTER,
      '/src/ServerChild.tsx': `import { readFileSync } from 'fs';
export function ServerChild() { return <p>{readFileSync('x', 'utf8')}</p>; }`,
      '/src/Tainted.tsx': `'use client';
import { readFileSync } from 'fs';
export function Tainted() { return <p>{readFileSync('x', 'utf8')}</p>; }`,
      '/src/page.tsx': `import { Counter } from './Counter';
import { ServerChild } from './ServerChild';
import { Tainted } from './Tainted';
export default async function Page() { return <main><ServerChild /><Tainted /></main>; }`,
    });
    // Counter는 import만 하고 안 쓰고, ServerChild는 use client가 없고, Tainted는 서버 코드에 닿는다
    expect(findClientChildren(p.getSourceFileOrThrow('/src/page.tsx'), { root: '/' })).toEqual([]);
  });

  it('caps the number of partial children', () => {
    const kids: Record<string, string> = {};
    for (const i of [1, 2, 3, 4])
      kids[`/src/K${i}.tsx`] = `'use client';\nexport function K${i}() { return <p>${i}</p>; }`;
    const p = project({
      ...kids,
      '/src/page.tsx': `import { K1 } from './K1';
import { K2 } from './K2';
import { K3 } from './K3';
import { K4 } from './K4';
export default async function Page() { return <main><K1 /><K2 /><K3 /><K4 /></main>; }`,
    });
    expect(findClientChildren(p.getSourceFileOrThrow('/src/page.tsx')).map((c) => c.name)).toEqual(['K1', 'K2', 'K3']);
  });
});
