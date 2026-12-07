import { marker } from './marker';

export const COMMENT_LIMIT = 65_536;

export type CommentComponent = {
  name: string;
  file: string;
  change: string;
  status: 'ready' | 'fallback';
  /** short reason for a fallback, e.g. "server-only import" */
  reason?: string;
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
    const status = x.status === 'ready' ? '✅ 렌더됨' : `🚫 격리 실패 → 폴백${x.reason ? ` (${esc(x.reason)})` : ''}`;
    const link = x.link ? `[${x.linkLabel ?? '검수하기'}](${x.link})` : x.status === 'ready' ? '아티팩트 zip' : '—';
    return `| ${i + 1} | \`${esc(x.name)}\` | ${esc(x.change)} | ${status} | ${link} |`;
  });

  const parts = [
    marker(c.repo, c.pr),
    `## 🖼️ Screenproof · 화면 ${c.components.length}개 변경됨`,
    '',
    ref,
    '',
    '| # | 컴포넌트 | 변경 내용 | 렌더 | 미리보기 |',
    '|---|---|---|---|---|',
    ...rows,
  ];
  if (c.omitted) parts.push('', `> 변경량이 작은 컴포넌트 ${c.omitted}개는 생략했어요.`);
  if (c.artifactsUrl)
    parts.push(
      '',
      `> 📦 렌더된 HTML은 [워크플로 아티팩트](${c.artifactsUrl})에서 받아 브라우저로 열 수 있어요. (호스팅 뷰어는 3주차)`,
    );

  if (c.checklist?.length) {
    parts.push('', '### 🤖 기획 관점 체크리스트', '', '| 심각도 | 항목 | 위치 | 제안 |', '|---|---|---|---|');
    for (const it of c.checklist) {
      const loc = it.locationUrl ? `[\`${esc(it.location)}\`](${it.locationUrl})` : `\`${esc(it.location)}\``;
      parts.push(`| ${SEVERITY[it.severity]} | ${esc(it.title)} | ${loc} | ${esc(it.suggestion)} |`);
    }
  }

  const details = [`- 렌더 ${ready}개 · 폴백 ${fallback}개`, '- 상태: `default` (상태 5종과 Mock은 2주차)'];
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
