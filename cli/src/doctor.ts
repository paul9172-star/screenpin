import fs from 'node:fs';
import path from 'node:path';
import { loadProject } from '@screenproof/bundler';
import { canonical, git, topLevel } from '@screenproof/core';

/** Environment check (spec §8.2 `doctor`). Exit code 1 only when a run would certainly fail. */
export function doctor(rootArg?: string): number {
  const root = canonical(rootArg ?? process.cwd());
  let fatal = false;
  const ok = (m: string) => console.log(`✔ ${m}`);
  const warn = (m: string) => console.log(`✖ ${m}`);
  const fail = (m: string) => {
    fatal = true;
    console.log(`✖ ${m}`);
  };

  const major = Number(process.versions.node.split('.')[0]);
  major >= 20 ? ok(`node ${process.versions.node}`) : fail(`node ${process.versions.node} — 20 이상이 필요합니다`);
  try {
    ok(`git ${git(['--version'], root).trim().replace('git version ', '')} · repo ${topLevel(root)}`);
  } catch (e: any) {
    fail(`git 저장소가 아닙니다: ${e.message}`);
  }
  if (!fs.existsSync(path.join(root, 'package.json'))) {
    fail(`package.json이 없습니다: ${root} (--root로 앱 폴더를 지정하세요)`);
    return 1;
  }
  const ctx = loadProject(root);
  if (!fs.existsSync(path.join(root, 'node_modules'))) fail('node_modules가 없습니다. 먼저 의존성을 설치해 주세요');
  ctx.reactVersion ? ok(`react ${ctx.reactVersion}`) : fail('react를 찾지 못했습니다 (v1은 React·Next.js만 지원)');
  const next = ctx.installed('next');
  if (next) ok(`next ${next}`);
  const tw = ctx.installed('tailwindcss');
  if (tw) ok(`tailwind ${tw}`);
  ok(`tsconfig paths ${ctx.aliases.length}개`);
  ctx.globalCss
    ? ok(`전역 CSS ${path.relative(root, ctx.globalCss)}`)
    : warn('전역 CSS를 찾지 못했습니다 — 스타일 없이 렌더될 수 있습니다');
  process.env.GITHUB_TOKEN ? ok('GITHUB_TOKEN 설정됨') : warn('GITHUB_TOKEN 없음 — PR 코멘트는 생략됩니다');
  warn('LLM 키는 2주차부터 사용합니다 — 지금은 타입·규칙 기반으로만 동작합니다');
  return fatal ? 1 : 0;
}
