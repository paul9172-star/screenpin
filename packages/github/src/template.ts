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
  /** headless render result; absent or checked=false when no browser ran */
  render?: {
    checked: boolean;
    failed: string[];
    blank: string[];
    needsParent?: string;
    wrappedBy?: string;
    unstyled?: boolean;
  };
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
  /** e.g. "Chrome 131.0" when render checks ran, or the reason they were skipped */
  renderNote?: { checked: boolean; text: string };
  /** hosted viewer link for the whole run */
  viewerUrl?: string;
  /** the project's screenproof.config file, when it has one */
  configFile?: string;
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

const esc = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');

function renderCell(r?: {
  checked: boolean;
  failed: string[];
  blank: string[];
  needsParent?: string;
  wrappedBy?: string;
  unstyled?: boolean;
}): string {
  if (!r?.checked) return '✅ 번들 생성 (렌더 미확인)';
  const ko = (list: string[]) => list.map((s) => STATE_KO[s] ?? s).join('·');
  if (r.needsParent === 'App Provider') return '🧩 단독 렌더 불가 (앱 Provider 필요)';
  if (r.needsParent) return `🧩 단독 렌더 불가 (부모 \`${esc(r.needsParent)}\` 필요)`;
  const via = (r.wrappedBy ? ` · \`${esc(r.wrappedBy)}\` 안에서` : '') + (r.unstyled ? ' · ⚠️ 스타일 미적용 의심' : '');
  if (r.failed.length) return `❌ 렌더 오류 (${ko(r.failed)})`;
  if (r.blank.length) return `✅ 렌더됨${via} (빈 화면: ${ko(r.blank)})`;
  return `✅ 렌더됨${via}`;
}

function stateCell(states?: { state: string; effective: boolean }[]): string {
  if (!states?.length) return '—';
  const ok = states.filter((s) => s.effective).length;
  const missing = states.filter((s) => !s.effective).map((s) => STATE_KO[s.state] ?? s.state);
  return ok === states.length ? `✅ ${ok}/${states.length}` : `⚠️ ${ok}/${states.length} (${missing.join('·')} 없음)`;
}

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
      x.status === 'ready' ? renderCell(x.render) : `🚫 격리 실패 → 폴백${x.reason ? ` (${esc(x.reason)})` : ''}`;
    const link = x.link ? `[${x.linkLabel ?? '검수하기'}](${x.link})` : x.status === 'ready' ? '`.pr-artifact/`' : '—';
    return `| ${i + 1} | \`${esc(x.name)}\` | ${esc(x.change)} | ${status} | ${stateCell(x.states)} | ${link} |`;
  });

  const parts = [
    marker(c.repo, c.pr),
    `## 🖼️ Screenproof · 화면 ${c.components.length}개 변경됨`,
    '',
    ref,
    '',
    '| # | 컴포넌트 | 변경 내용 | 렌더 | 상태 커버리지 | 미리보기 |',
    '|---|---|---|---|---|---|',
    ...rows,
  ];
  if (c.omitted) parts.push('', `> 변경량이 작은 컴포넌트 ${c.omitted}개는 생략했어요.`);
  // what auto-detection could not do, and the one place that fixes it
  const alone = c.components.filter((x) => x.render?.needsParent).length;
  const bare = c.components.filter((x) => x.render?.unstyled).length;
  if (alone || bare) {
    const what = [alone ? `단독 렌더 불가 ${alone}개` : '', bare ? `스타일 미적용 의심 ${bare}개` : '']
      .filter(Boolean)
      .join(', ');
    const how = [alone ? '`decorator`에 앱 Provider를 감싸는 컴포넌트를' : '', bare ? '`css`에 전역 스타일시트를' : '']
      .filter(Boolean)
      .join(', ');
    parts.push(
      '',
      c.configFile
        ? `> 🧩 ${what}: \`${esc(c.configFile)}\`의 설정으로도 해결되지 않았어요. ${how} 지정했는지 확인해 주세요.`
        : `> 🧩 ${what}: 프로젝트 루트에 \`screenproof.config.ts\`를 두고 ${how} 지정하면 함께 그릴 수 있어요.`,
    );
  }
  if (c.viewerUrl)
    parts.push(
      '',
      `> 🔗 **[뷰어에서 검수하기](${c.viewerUrl})** — 상태 5종·모바일을 바꿔 보고, 화면에 핀을 찍어 코멘트를 남기면 이 PR에 댓글로 달려요. 디자이너·기획자는 뷰어의 "게스트 초대"로 부르세요.`,
    );
  else if (c.artifactsUrl || ready)
    parts.push(
      '',
      `> 📦 HTML을 브라우저로 열면 아래쪽 툴바(키보드 1~5)로 기본·로딩·빈값·에러·긴 글 상태를 바꿔 볼 수 있어요.${c.artifactsUrl ? ` [워크플로 아티팩트](${c.artifactsUrl})에서 받으세요.` : ''}`,
    );

  if (c.checklist?.length) {
    const n = (sev: string) => c.checklist!.filter((x) => x.severity === sev).length;
    parts.push(
      '',
      `### 🤖 기획 관점 체크리스트 · ${c.checklist.length}건 (🔴 ${n('high')} · 🟡 ${n('medium')} · 🟢 ${n('low')})`,
      '',
      '| 심각도 | 항목 | 위치 | 제안 |',
      '|---|---|---|---|',
    );
    for (const it of c.checklist) {
      const loc = it.locationUrl ? `[\`${esc(it.location)}\`](${it.locationUrl})` : `\`${esc(it.location)}\``;
      parts.push(`| ${SEVERITY[it.severity]} | ${esc(it.title)} | ${loc} | ${esc(it.suggestion)} |`);
    }
  }

  const details = [
    `- 번들 ${ready}개 · 폴백 ${fallback}개`,
    '- 상태: `default` `loading` `empty` `error` `longText` (props 타입 기반 Mock, 고정 시각 2026-12-07T10:00+09:00)',
  ];
  if (c.renderNote?.checked)
    details.push(`- 렌더 확인: ${esc(c.renderNote.text)}에서 상태 5개를 차례로 열어 확인 (외부 네트워크 차단)`);
  else
    details.push(`- 렌더 확인 생략: ${esc(c.renderNote?.text ?? '브라우저 없음')} — "번들 생성"은 빌드 성공만 뜻해요`);
  for (const x of c.components.filter((y) => y.render?.failed.length))
    details.push(`- 렌더 오류: \`${esc(x.name)}\` — ${x.render!.failed.map((s) => STATE_KO[s] ?? s).join('·')} 상태`);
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
