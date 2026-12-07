import { marker } from './marker';

export const COMMENT_LIMIT = 65_536;

export type CommentComponent = {
  name: string;
  file: string;
  change: string;
  status: 'ready' | 'fallback';
  /** short reason for a fallback, e.g. "server-only import" */
  reason?: string;
  /** per-state coverage for rendered components (absent for fallbacks) */
  states?: { state: string; effective: boolean }[];
  /** viewer or preview link; absent in OSS mode */
  link?: string;
  linkLabel?: string;
};

export type ChecklistItem = {
  severity: 'high' | 'medium' | 'low';
  title: string;
  location: string;
  locationUrl?: string;
  suggestion: string;
};

export type CommentInput = {
  repo: string;
  pr: number;
  headSha: string;
  branch?: string;
  baseBranch?: string;
  durationMs: number;
  components: CommentComponent[];
  omitted?: number;
  checklist?: ChecklistItem[];
  /** where to get the artifacts when there is no hosted viewer, e.g. the workflow run page */
  artifactsUrl?: string;
  history?: string[];
  version: string;
  issuesUrl?: string;
};

const SEVERITY = { high: '🔴 높음', medium: '🟡 중간', low: '🟢 낮음' } as const;
const STATE_KO: Record<string, string> = {
  default: '기본',
  loading: '로딩',
  empty: '빈값',
  error: '에러',
  longText: '긴 글',
};

function stateCell(states?: { state: string; effective: boolean }[]): string {
  if (!states?.length) return '—';
  const ok = states.filter((s) => s.effective).length;
  const missing = states.filter((s) => !s.effective).map((s) => STATE_KO[s.state] ?? s.state);
  return ok === states.length ? `✅ ${ok}/${states.length}` : `⚠️ ${ok}/${states.length} (${missing.join('·')} 없음)`;
}
const esc = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');

export function renderNoUiComment(repo: string, pr: number, headSha: string, version: string): string {
  return `${marker(repo, pr)}
## 🖼️ Screenproof · 화면 변경 없음

\`${headSha.slice(0, 7)}\` 기준으로 이 PR에는 화면 코드(.tsx/.jsx) 변경이 없어요.

<sub>@screenproof/cli ${version} · MIT</sub>
`;
}

/** PR comment following spec §4.3: verdict first, details folded, failures shown not hidden. */
export function renderComment(c: CommentInput): string {
  const ready = c.components.filter((x) => x.status === 'ready').length;
  const fallback = c.components.length - ready;
  const ref = [
    c.branch && c.baseBranch ? `\`${c.branch}\` → \`${c.baseBranch}\`` : null,
    `\`${c.headSha.slice(0, 7)}\``,
    `${Math.round(c.durationMs / 1000)}초 만에 생성`,
  ]
    .filter(Boolean)
    .join(' · ');

  const rows = c.components.map((x, i) => {
    const status =
      x.status === 'ready' ? '✅ 번들 생성' : `🚫 격리 실패 → 폴백${x.reason ? ` (${esc(x.reason)})` : ''}`;
    const link = x.link ? `[${x.linkLabel ?? '검수하기'}](${x.link})` : x.status === 'ready' ? '`.pr-artifact/`' : '—';
    return `| ${i + 1} | \`${esc(x.name)}\` | ${esc(x.change)} | ${status} | ${stateCell(x.states)} | ${link} |`;
  });

  const parts = [
    marker(c.repo, c.pr),
    `## 🖼️ Screenproof · 화면 ${c.components.length}개 변경됨`,
    '',
    ref,
    '',
    '| # | 컴포넌트 | 변경 내용 | 번들 | 상태 커버리지 | 미리보기 |',
    '|---|---|---|---|---|---|',
    ...rows,
  ];
  if (c.omitted) parts.push('', `> 변경량이 작은 컴포넌트 ${c.omitted}개는 생략했어요.`);
  if (c.artifactsUrl || ready)
    parts.push(
      '',
      `> 📦 HTML을 브라우저로 열면 아래쪽 툴바(키보드 1~5)로 기본·로딩·빈값·에러·긴 글 상태를 바꿔 볼 수 있어요.${c.artifactsUrl ? ` [워크플로 아티팩트](${c.artifactsUrl})에서 받으세요.` : ''} (호스팅 뷰어는 3주차)`,
    );

  if (c.checklist?.length) {
    parts.push('', '### 🤖 기획 관점 체크리스트', '', '| 심각도 | 항목 | 위치 | 제안 |', '|---|---|---|---|');
    for (const it of c.checklist) {
      const loc = it.locationUrl ? `[\`${esc(it.location)}\`](${it.locationUrl})` : `\`${esc(it.location)}\``;
      parts.push(`| ${SEVERITY[it.severity]} | ${esc(it.title)} | ${loc} | ${esc(it.suggestion)} |`);
    }
  }

  const details = [
    `- 번들 ${ready}개 · 폴백 ${fallback}개`,
    '- 상태: `default` `loading` `empty` `error` `longText` (props 타입 기반 Mock, 고정 시각 2026-12-07T10:00+09:00)',
    '- "번들 생성"은 빌드 성공을 뜻해요. 브라우저 렌더 확인은 다음 단계에서 추가됩니다.',
  ];
  if (c.history?.length)
    details.push(
      `- 커밋 이력: ${c.history.map((s, i) => `\`${s.slice(0, 7)}\`${i === 0 ? '(현재)' : ''}`).join(' · ')}`,
    );
  for (const x of c.components.filter((y) => y.status === 'fallback'))
    details.push(`- 격리 실패: \`${esc(x.name)}\` — ${esc(x.reason ?? '')}`);
  parts.push('', '<details><summary>실행 정보</summary>', '', ...details, '', '</details>');
  parts.push(
    '',
    `<sub>@screenproof/cli ${c.version} · MIT${c.issuesUrl ? ` · [문제 신고](${c.issuesUrl})` : ''}</sub>`,
    '',
  );

  let body = parts.join('\n');
  if (body.length > COMMENT_LIMIT) {
    const head = parts.slice(0, 8 + rows.length).join('\n');
    body = `${head}\n\n> 코멘트가 길어 체크리스트와 상세를 생략했어요.\n`;
  }
  return body;
}
