import { type JsxOpeningElement, type JsxSelfClosingElement, Node, type SourceFile, SyntaxKind } from 'ts-morph';
import type { StateCoverage } from './mock';
import { parentFromError } from './parent';

export type Severity = 'high' | 'medium' | 'low';

export type Finding = {
  /** rule id, e.g. "empty-no-cta" (spec §5.3-b rule table) */
  id: string;
  severity: Severity;
  title: string;
  /** absolute path of the file */
  file: string;
  line: number;
  component: string;
  evidence?: string;
  suggestion: string;
  /** the review state this finding is about, when there is one */
  state?: string;
  source: 'rule' | 'render';
};

/** What a render check learned about one state (subset of bundler's StateRender). */
export type RenderSignal = {
  state: string;
  status: 'ok' | 'error' | 'blank';
  message?: string;
  overflowMobile?: boolean;
  /** layout anomalies seen in this state (subset of bundler's LayoutIssue) */
  layout?: {
    kind: 'overlap' | 'offscreen' | 'text-clipped' | 'zero-size';
    detail: string;
    count?: number;
    /** viewport widths where the issue was seen (e.g. [1280], [390], [1280, 390]); absent in old caches */
    widths?: number[];
  }[];
};

export type RuleContext = {
  sf: SourceFile;
  /** the component's function node; the whole file is used when absent (class components) */
  fn?: Node;
  component: string;
  providers?: string[];
  coverage?: StateCoverage[];
  render?: RenderSignal[];
};

type El = JsxOpeningElement | JsxSelfClosingElement;
const SEVERITY_ORDER: Record<Severity, number> = { high: 0, medium: 1, low: 2 };
const STATE_KO: Record<string, string> = {
  default: '기본',
  loading: '로딩',
  empty: '빈값',
  error: '에러',
  longText: '긴 글',
};

const EMPTY_COND =
  /(\.length\s*={2,3}\s*0\b|!\s*[\w$.?\]\[]+\.length\b|\.length\s*<\s*1\b|\bisEmpty\b|\.size\s*={2,3}\s*0\b)/;
const NONEMPTY_COND = /^[\w$.?!()\]\[]*\.length(\s*>\s*0|\s*>=\s*1|\s*!==?\s*0)?$/;
const ERROR_COND = /\b(isError|error|err|isFailed|failed|hasError)\b/;
const RECOVERY = /(refetch|retry|reset|reload|onRetry|다시|재시도|새로고침|고객센터)/;
const LOADING_TEXT = /(isLoading|isPending|isFetching|\bloading\b|\bpending\b|Skeleton|Spinner|불러오는|로딩)/i;
// `total` alone is usually a count (12900 results), so it needs a money word: totalPrice, totalAmount
const MONEY = /\b\w*(price|amount|cost|salary|fee|balance)\w*\b/i;
const FORMATTED = /(toLocaleString|format|Intl\.|toFixed|currency)/;
const DESTRUCTIVE = /(삭제|탈퇴|해지|Delete|Remove)/;
// a notice that says "wait" is progress, not a dead end: no next action is owed
const WAIT_TEXT = /(중입니다|중이에요|중\.\.\.|중…|잠시 후|잠시만|기다려|곧 |loading|please wait)/i;

const tagOf = (el: El) => el.getTagNameNode().getText();
const isAction = (tag: string) => /^(button|a)$/.test(tag) || /(Button|Link)$/.test(tag);
const attrNamed = (el: El, name: string) =>
  el.getAttributes().find((a) => Node.isJsxAttribute(a) && a.getNameNode().getText() === name);
const hasSpread = (el: El) => el.getAttributes().some((a) => Node.isJsxSpreadAttribute(a));

function jsxEls(node: Node): El[] {
  return [
    ...node.getDescendantsOfKind(SyntaxKind.JsxOpeningElement),
    ...node.getDescendantsOfKind(SyntaxKind.JsxSelfClosingElement),
  ];
}
function hasJsx(node: Node): boolean {
  return (
    Node.isJsxElement(node) ||
    Node.isJsxSelfClosingElement(node) ||
    Node.isJsxFragment(node) ||
    node.getDescendantsOfKind(SyntaxKind.JsxElement).length > 0 ||
    node.getDescendantsOfKind(SyntaxKind.JsxSelfClosingElement).length > 0
  );
}
function containsAction(node: Node): boolean {
  const own = Node.isJsxElement(node) ? [node.getOpeningElement()] : Node.isJsxSelfClosingElement(node) ? [node] : [];
  return [...own, ...jsxEls(node)].some((el) => isAction(tagOf(el)));
}
function firstText(node: Node): string | undefined {
  const t = node
    .getDescendantsOfKind(SyntaxKind.JsxText)
    .map((x) => x.getText().trim())
    .find(Boolean);
  return t ? t.slice(0, 40) : undefined;
}
const rendersNothing = (node: Node) => /^\s*(\{?\s*return\s+null;?\s*\}?|null)\s*$/.test(node.getText());

/** inline: `cond && <p/>` inside a larger view (a side notice, not the whole screen) */
type Branch = { node: Node; at: Node; inline?: boolean };

/** Branches that render when a list is empty: `if (!x.length) …`, `x.length ? A : B`, `!x.length && …`, early `if (x.length) return …`. */
function emptyBranches(scope: Node): Branch[] {
  const out: Branch[] = [];
  for (const s of scope.getDescendantsOfKind(SyntaxKind.IfStatement)) {
    const cond = s.getExpression().getText();
    if (EMPTY_COND.test(cond)) out.push({ node: s.getThenStatement(), at: s });
    else if (
      NONEMPTY_COND.test(cond.trim()) &&
      s.getThenStatement().getDescendantsOfKind(SyntaxKind.ReturnStatement).length +
        (Node.isReturnStatement(s.getThenStatement()) ? 1 : 0)
    ) {
      const next = s.getNextSiblings().find((n) => Node.isReturnStatement(n));
      if (next) out.push({ node: next, at: next });
    }
  }
  for (const c of scope.getDescendantsOfKind(SyntaxKind.ConditionalExpression)) {
    const cond = c.getCondition().getText().trim();
    if (EMPTY_COND.test(cond)) out.push({ node: c.getWhenTrue(), at: c });
    else if (NONEMPTY_COND.test(cond)) out.push({ node: c.getWhenFalse(), at: c.getWhenFalse() });
  }
  for (const b of scope.getDescendantsOfKind(SyntaxKind.BinaryExpression)) {
    if (b.getOperatorToken().getKind() !== SyntaxKind.AmpersandAmpersandToken) continue;
    if (EMPTY_COND.test(b.getLeft().getText())) out.push({ node: b.getRight(), at: b, inline: true });
  }
  return out;
}

function errorBranches(scope: Node): Branch[] {
  const out: Branch[] = [];
  for (const s of scope.getDescendantsOfKind(SyntaxKind.IfStatement))
    if (ERROR_COND.test(s.getExpression().getText())) out.push({ node: s.getThenStatement(), at: s });
  for (const c of scope.getDescendantsOfKind(SyntaxKind.ConditionalExpression))
    if (ERROR_COND.test(c.getCondition().getText())) out.push({ node: c.getWhenTrue(), at: c });
  for (const b of scope.getDescendantsOfKind(SyntaxKind.BinaryExpression))
    if (b.getOperatorToken().getKind() === SyntaxKind.AmpersandAmpersandToken && ERROR_COND.test(b.getLeft().getText()))
      out.push({ node: b.getRight(), at: b });
  return out.filter((x) => hasJsx(x.node));
}

/**
 * Run the keyless rule set on one component (spec FR-05). Rules favour precision over recall:
 * each one fires only on a pattern a reviewer would agree with, so the checklist stays trusted.
 */
export function runRules(ctx: RuleContext): Finding[] {
  const scope: Node = ctx.fn ?? ctx.sf;
  const file = ctx.sf.getFilePath();
  const text = scope.getText();
  const found: Finding[] = [];
  const add = (f: Omit<Finding, 'file' | 'component' | 'source'> & { source?: Finding['source'] }) =>
    found.push({ file, component: ctx.component, source: 'rule', ...f });

  // empty states
  const empties = emptyBranches(scope);
  for (const b of empties) {
    if (rendersNothing(b.node)) {
      add({
        id: 'empty-renders-nothing',
        severity: 'medium',
        title: '빈 상태에서 아무것도 보여 주지 않습니다',
        line: b.at.getStartLineNumber(),
        state: 'empty',
        suggestion: '목록이 0건일 때 이유와 다음 행동을 알려 주는 문구를 보여 주세요.',
      });
    } else if (hasJsx(b.node) && !containsAction(b.node) && !b.inline && !WAIT_TEXT.test(b.node.getText())) {
      // only a whole empty screen owes a next step; a small inline notice inside a filled view does not
      const t = firstText(b.node);
      add({
        id: 'empty-no-cta',
        severity: 'high',
        title: '빈 상태에 다음 행동 유도(CTA)가 없습니다',
        line: b.at.getStartLineNumber(),
        state: 'empty',
        evidence: t ? `"${t}" 다음에 버튼·링크가 없음` : undefined,
        suggestion: '"새로 만들기", "필터 초기화"처럼 지금 할 수 있는 다음 행동을 버튼이나 링크로 보여 주세요.',
      });
    }
  }
  if (!empties.length && !/\.length\b|\bisEmpty\b/.test(text)) {
    const map = scope
      .getDescendantsOfKind(SyntaxKind.CallExpression)
      .find((c) => /\.map$/.test(c.getExpression().getText()) && c.getArguments().some((a) => hasJsx(a)));
    if (map) {
      const receiver = map
        .getExpression()
        .getText()
        .replace(/\.map$/, '');
      add({
        id: 'empty-state-missing',
        severity: 'medium',
        title: '목록이 비었을 때의 화면이 없습니다',
        line: map.getStartLineNumber(),
        state: 'empty',
        evidence: `\`${receiver.slice(0, 40)}\` 목록이 0건이면 빈 영역만 남음`,
        suggestion: '0건일 때 보여 줄 안내 문구와 다음 행동을 추가하세요.',
      });
    }
  }

  // error states
  for (const b of errorBranches(scope)) {
    if (!containsAction(b.node) && !RECOVERY.test(b.node.getText())) {
      const t = firstText(b.node);
      add({
        id: 'error-no-recovery',
        severity: 'high',
        title: '오류 화면에 복구 방법이 없습니다',
        line: b.at.getStartLineNumber(),
        state: 'error',
        evidence: t ? `"${t}"만 표시됨` : undefined,
        suggestion: '"다시 시도" 버튼이나 도움말 링크를 함께 보여 주세요.',
      });
    }
  }

  // loading
  const dataHook = scope
    .getDescendantsOfKind(SyntaxKind.CallExpression)
    .find((c) =>
      /^(useQuery|useSuspenseQuery|useInfiniteQuery|useSWR|useSWRInfinite)$/.test(c.getExpression().getText()),
    );
  if (dataHook && !LOADING_TEXT.test(text)) {
    add({
      id: 'loading-missing',
      severity: 'medium',
      title: '데이터를 불러오는 동안의 화면이 없습니다',
      line: dataHook.getStartLineNumber(),
      state: 'loading',
      suggestion: 'isLoading일 때 스켈레톤이나 진행 표시를 보여 주세요.',
    });
  }

  // states the component cannot express at all
  const missing = (ctx.coverage ?? []).filter((c) => !c.effective && (c.state === 'loading' || c.state === 'error'));
  // an action the user triggers (onApply, onSubmit…) or a mutation; an async server component is not one
  const hasAction = /\bon[A-Z]\w*\s*[?:(]/.test(text) || /\buseMutation\b/.test(text);
  // only when neither state can be shown: a component with an error prop but no loading prop is a design choice, not a gap
  if (missing.length === 2 && hasAction && !ctx.providers?.some((p) => p === 'query' || p === 'swr')) {
    const names = missing.map((m) => STATE_KO[m.state]).join('·');
    add({
      id: 'state-unrepresentable',
      severity: 'medium',
      title: `동작 중·실패(${names}) 화면을 표현할 방법이 없습니다`,
      line: scope.getStartLineNumber(),
      evidence: '동작 핸들러는 있지만 진행 중·오류 상태를 받는 props나 내부 상태가 없음',
      suggestion: 'isPending·error props를 받거나 컴포넌트 안에서 상태를 관리해 진행 중·실패 화면을 만드세요.',
    });
  }

  // markup
  for (const el of jsxEls(scope)) {
    const tag = tagOf(el);
    if ((tag === 'img' || tag === 'Image') && !attrNamed(el, 'alt') && !hasSpread(el)) {
      add({
        id: 'img-no-alt',
        severity: 'high',
        title: '이미지에 대체 텍스트(alt)가 없습니다',
        line: el.getStartLineNumber(),
        suggestion: '내용을 설명하는 alt를 넣고, 장식용이면 alt=""로 두세요.',
      });
    }
    if (
      tag === 'button' &&
      /^["']?submit["']?$/.test(attrNamed(el, 'type')?.getText().split('=')[1] ?? '') &&
      !attrNamed(el, 'disabled') &&
      !hasSpread(el)
    ) {
      add({
        id: 'double-submit',
        severity: 'medium',
        title: '제출 중 중복 클릭을 막지 않습니다',
        line: el.getStartLineNumber(),
        suggestion: 'disabled={isPending}처럼 제출 중에는 버튼을 비활성화하세요.',
      });
    }
  }
  for (const el of scope.getDescendantsOfKind(SyntaxKind.JsxElement)) {
    const open = el.getOpeningElement();
    const tag = tagOf(open);
    if (!(tag === 'button' || /Button$/.test(tag)) || hasSpread(open)) continue;
    const kids = el.getJsxChildren().filter((k) => !(Node.isJsxText(k) && !k.getText().trim()));
    // text anywhere inside counts (<span>{company}</span>, <span className="sr-only">닫기</span>);
    // expressions in attributes (className={…}) and ones that only hold JSX do not
    const textual = kids.some(
      (k) =>
        (Node.isJsxText(k) && k.getText().trim()) ||
        (Node.isJsxExpression(k) && !hasJsx(k)) ||
        k.getDescendantsOfKind(SyntaxKind.JsxText).some((t) => t.getText().trim()) ||
        k
          .getDescendantsOfKind(SyntaxKind.JsxExpression)
          .some((e) => !Node.isJsxAttribute(e.getParent()) && e.getExpression() && !hasJsx(e)),
    );
    if (
      kids.length &&
      !textual &&
      !attrNamed(open, 'aria-label') &&
      !attrNamed(open, 'aria-labelledby') &&
      !attrNamed(open, 'title')
    ) {
      add({
        id: 'aria-label-icon-only',
        severity: 'high',
        title: '글자 없는 아이콘 버튼에 aria-label이 없습니다',
        line: open.getStartLineNumber(),
        suggestion: '화면 낭독기가 읽을 수 있게 aria-label="메뉴 열기"처럼 버튼이 하는 일을 이름으로 붙이세요.',
      });
    }
    const label = el
      .getJsxChildren()
      .map((k) => k.getText())
      .join(' ');
    const onClick = attrNamed(open, 'onClick')?.getText() ?? '';
    if (DESTRUCTIVE.test(label) && onClick && !/(confirm|Dialog|Modal|확인|open)/i.test(onClick)) {
      add({
        id: 'destructive-no-confirm',
        severity: 'high',
        title: '삭제 버튼에 확인 단계가 없습니다',
        line: open.getStartLineNumber(),
        evidence: `"${firstText(el) ?? label.trim().slice(0, 20)}" 클릭 즉시 실행`,
        suggestion: '되돌릴 수 없는 동작은 확인 대화상자나 실행 취소를 두세요.',
      });
    }
  }
  for (const call of scope.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    if (!/\.map$/.test(call.getExpression().getText())) continue;
    const cb = call.getArguments()[0];
    if (!cb || !(Node.isArrowFunction(cb) || Node.isFunctionExpression(cb))) continue;
    const idx = cb.getParameters()[1]?.getName();
    if (!idx) continue;
    const re = new RegExp(`^\\{\\s*(${idx}|String\\(${idx}\\)|${idx}\\.toString\\(\\)|\`\\$\\{${idx}\\}\`)\\s*\\}$`);
    const keyAttr = cb
      .getDescendantsOfKind(SyntaxKind.JsxAttribute)
      .find((a) => a.getNameNode().getText() === 'key' && re.test(a.getInitializer()?.getText() ?? ''));
    if (keyAttr)
      add({
        id: 'list-key-index',
        severity: 'medium',
        title: '목록의 key로 배열 순서(index)를 쓰고 있습니다',
        line: keyAttr.getStartLineNumber(),
        suggestion: '항목이 바뀌면 화면이 엉킬 수 있어요. id처럼 항목마다 고정된 값을 key로 쓰세요.',
      });
  }
  const money = scope
    .getDescendantsOfKind(SyntaxKind.JsxExpression)
    .find(
      (e) =>
        Node.isJsxElement(e.getParent()) &&
        MONEY.test(e.getText()) &&
        !FORMATTED.test(e.getText()) &&
        !/=>|\.map\(/.test(e.getText()),
    );
  if (money)
    add({
      id: 'number-no-locale',
      severity: 'low',
      title: '금액에 천 단위 구분이 없습니다',
      line: money.getStartLineNumber(),
      evidence: money.getText().slice(0, 40),
      suggestion: "price.toLocaleString('ko-KR')처럼 구분 기호와 단위(원)를 붙이세요.",
    });

  // what the headless render saw
  for (const r of ctx.render ?? []) {
    // a compound piece rendered alone is a tool limit, not a bug in the product
    if (r.status === 'error' && !parentFromError(r.message))
      add({
        id: 'render-error',
        severity: 'high',
        source: 'render',
        title: `${STATE_KO[r.state] ?? r.state} 상태에서 화면이 깨집니다`,
        line: scope.getStartLineNumber(),
        state: r.state,
        evidence: r.message?.slice(0, 120),
        suggestion: '데이터가 비었거나 없을 때도 그려지도록 기본값과 옵셔널 체이닝(?.)을 확인하세요.',
      });
    if (r.status === 'blank' && r.state !== 'default' && !found.some((f) => f.state === r.state))
      add({
        id: 'state-blank',
        severity: 'medium',
        source: 'render',
        title: `${STATE_KO[r.state] ?? r.state} 상태에서 아무것도 보이지 않습니다`,
        line: scope.getStartLineNumber(),
        state: r.state,
        suggestion: '이 상태에서도 사용자가 상황을 알 수 있는 안내를 보여 주세요.',
      });
    if (r.overflowMobile)
      add({
        id: 'longtext-overflow',
        severity: 'medium',
        source: 'render',
        title: '긴 글에서 모바일(390px) 가로 스크롤이 생깁니다',
        line: scope.getStartLineNumber(),
        state: r.state,
        suggestion: 'truncate·line-clamp·break-words나 min-w-0으로 넘침을 처리하세요.',
      });
    for (const issue of r.layout ?? []) {
      const stateKo = STATE_KO[r.state] ?? r.state;
      // say which width(s) broke: mobile-only, desktop-only, or both (old caches have no widths)
      const widths = issue.widths ?? [];
      const widthKo = widths.length
        ? ` (${widths.map((w) => `${w <= 480 ? '모바일' : '데스크톱'} ${w}px`).join('·')})`
        : '';
      const evidence = issue.count && issue.count > 3 ? `${issue.detail} 외 ${issue.count - 3}건` : issue.detail;
      const base = {
        source: 'render' as const,
        line: scope.getStartLineNumber(),
        state: r.state,
        evidence: evidence.slice(0, 160),
      };
      if (issue.kind === 'overlap')
        add({
          ...base,
          id: 'layout-overlap',
          severity: 'medium',
          title: `${stateKo} 상태${widthKo}에서 글자가 서로 겹칩니다`,
          suggestion:
            '음수 마진·고정 높이·transform으로 겹친 곳이 없는지 확인하세요. 의도한 겹침이면 absolute 배치로 명시하세요.',
        });
      else if (issue.kind === 'offscreen')
        add({
          ...base,
          id: 'layout-offscreen',
          severity: 'medium',
          title: `${stateKo} 상태${widthKo}에서 화면 밖으로 잘린 요소가 있습니다`,
          suggestion: '잘린 부분은 스크롤로도 볼 수 없습니다. 너비·위치·overflow-x 설정을 확인하세요.',
        });
      else if (issue.kind === 'text-clipped')
        add({
          ...base,
          id: 'layout-text-clipped',
          severity: 'medium',
          title: `${stateKo} 상태${widthKo}에서 글자가 잘려 보입니다`,
          suggestion: '고정 높이를 풀거나, 의도한 줄임이면 말줄임(…)·line-clamp로 표시하세요.',
        });
      else if (issue.kind === 'zero-size')
        add({
          ...base,
          id: 'layout-zero-size',
          severity: 'high',
          title: `${stateKo} 상태${widthKo}에서 누를 수 없는 버튼·링크가 있습니다 (크기 0)`,
          suggestion: '너비·높이가 0이라 클릭할 수 없습니다. 내용이나 크기 지정이 빠졌는지 확인하세요.',
        });
    }
  }

  // one finding per rule and line; render findings also key on state+title so the same layout
  // kind at desktop and mobile widths (or in two states) is not collapsed into one
  const seen = new Set<string>();
  return found.filter((f) => {
    const k = f.source === 'render' ? `${f.id}:${f.line}:${f.state ?? ''}:${f.title}` : `${f.id}:${f.line}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** Most severe first, then by file and line; capped (spec: checklist.maxItems, default 10). */
export function rankFindings(list: Finding[], max = 10): Finding[] {
  return [...list]
    .sort(
      (a, b) =>
        SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || a.file.localeCompare(b.file) || a.line - b.line,
    )
    .slice(0, max);
}
