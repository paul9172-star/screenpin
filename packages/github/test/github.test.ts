import { describe, expect, it } from 'vitest';
import {
  COMMENT_LIMIT,
  type CommentsApi,
  GitHubApiError,
  type IssueComment,
  commentsApi,
  marker,
  parseMarker,
  renderComment,
  upsertComment,
} from '../src';

function fakeApi(initial: IssueComment[]) {
  const comments = [...initial];
  const calls: string[] = [];
  let next = 1000;
  const api: CommentsApi = {
    async list() {
      calls.push('list');
      return comments;
    },
    async create(body) {
      calls.push('create');
      const c = { id: next++, body, user: { login: 'github-actions[bot]', type: 'Bot' } };
      comments.push(c);
      return c;
    },
    async update(id, body) {
      calls.push(`update:${id}`);
      const c = comments.find((x) => x.id === id)!;
      c.body = body;
      return c;
    },
  };
  return { api, comments, calls };
}

const bot = { login: 'github-actions[bot]', type: 'Bot' };
const human = { login: 'yejong', type: 'User' };

describe('marker', () => {
  it('round-trips', () => {
    expect(parseMarker(`${marker('paul9172-star/monun', 42)}\nbody`)).toEqual({
      version: 'v1',
      repo: 'paul9172-star/monun',
      pr: 42,
    });
    expect(parseMarker('no marker')).toBeNull();
  });
});

describe('upsertComment', () => {
  const opts = { repo: 'o/r', pr: 7, body: `${marker('o/r', 7)}\nnew` };

  it('creates a comment when none exists', async () => {
    const f = fakeApi([{ id: 1, body: 'LGTM', user: human }]);
    expect(await upsertComment(f.api, opts)).toEqual({ action: 'created', id: 1000 });
  });

  it('updates its own comment instead of adding another', async () => {
    const f = fakeApi([{ id: 5, body: `${marker('o/r', 7)}\nold`, user: bot }]);
    expect(await upsertComment(f.api, opts)).toEqual({ action: 'updated', id: 5 });
    expect(f.comments).toHaveLength(1);
  });

  it('keeps one comment across ten pushes', async () => {
    const f = fakeApi([]);
    for (let i = 0; i < 10; i++) await upsertComment(f.api, { ...opts, body: `${marker('o/r', 7)}\npush ${i}` });
    expect(f.comments).toHaveLength(1);
    expect(f.comments[0]!.body).toContain('push 9');
  });

  it('never edits a human comment that quotes the marker', async () => {
    const f = fakeApi([{ id: 9, body: `copied: ${marker('o/r', 7)}`, user: human }]);
    expect((await upsertComment(f.api, opts)).action).toBe('created');
    expect(f.calls).not.toContain('update:9');
  });

  it('ignores markers for another PR', async () => {
    const f = fakeApi([{ id: 3, body: marker('o/r', 8), user: bot }]);
    expect((await upsertComment(f.api, opts)).action).toBe('created');
  });
});

describe('renderComment', () => {
  const base = {
    repo: 'o/r',
    pr: 42,
    headSha: '4f2c1ab9e',
    branch: 'feat/checkout',
    baseBranch: 'main',
    durationMs: 71_400,
    version: '0.1.0',
    components: [
      {
        name: 'CheckoutSummary',
        file: 'src/CheckoutSummary.tsx',
        change: '변경 12줄',
        status: 'ready' as const,
        states: [
          { state: 'default', effective: true },
          { state: 'loading', effective: false },
          { state: 'empty', effective: true },
          { state: 'error', effective: false },
          { state: 'longText', effective: true },
        ],
        render: { checked: true, failed: ['error'], blank: [] },
      },
      {
        name: 'EmptyCart',
        file: 'src/EmptyCart.tsx',
        change: '변경 3줄',
        status: 'fallback' as const,
        reason: '간접: src/app/actions.ts ("use server")',
      },
    ],
  };

  it('leads with the marker and the verdict', () => {
    const body = renderComment(base);
    const lines = body.split('\n');
    expect(lines[0]).toBe(marker('o/r', 42));
    expect(lines[1]).toBe('## 🖼️ Screenpin · 화면 2개 변경됨');
    expect(body).toContain('`feat/checkout` → `main` · `4f2c1ab` · 71초 만에 생성');
    expect(body).toContain('🚫 격리 실패 → 폴백');
    expect(body).toContain('❌ 렌더 오류 (에러)');
    expect(body).toContain('렌더 오류: `CheckoutSummary` — 에러 상태');
    expect(body).toContain('⚠️ 3/5 (로딩·에러 없음)');
    expect(body).not.toContain('렌더됨');
    expect(body).toContain('<details><summary>실행 정보</summary>');
  });

  it('says plainly when no browser ran', () => {
    const body = renderComment({
      ...base,
      components: [{ ...base.components[0]!, render: undefined }],
      renderNote: { checked: false, text: 'Chrome 없음' },
    });
    expect(body).toContain('✅ 번들 생성 (렌더 미확인)');
    expect(body).toContain('렌더 확인 생략: Chrome 없음');
  });

  it('links the hosted viewer when there is one', () => {
    const body = renderComment({ ...base, viewerUrl: 'https://v.test/r/x?t=1' });
    expect(body).toContain('[뷰어에서 검수하기](https://v.test/r/x?t=1)');
    expect(body).not.toContain('HTML을 브라우저로 열면');
  });

  it('marks a clean render', () => {
    const body = renderComment({
      ...base,
      components: [{ ...base.components[0]!, render: { checked: true, failed: [], blank: ['empty'] } }],
      renderNote: { checked: true, text: 'Chrome 143.0' },
    });
    expect(body).toContain('✅ 렌더됨 (빈 화면: 빈값)');
    expect(body).toContain('렌더 확인: Chrome 143.0에서');
  });

  it('labels compound pieces: rendered inside a parent, or needing one', () => {
    const wrapped = renderComment({
      ...base,
      components: [{ ...base.components[0]!, render: { checked: true, failed: [], blank: [], wrappedBy: 'Popover' } }],
    });
    expect(wrapped).toContain('✅ 렌더됨 · `Popover` 안에서');
    const bare = renderComment({
      ...base,
      components: [{ ...base.components[0]!, render: { checked: true, failed: [], blank: [], unstyled: true } }],
    });
    expect(bare).toContain('⚠️ 스타일 미적용 의심');
    const alone = renderComment({
      ...base,
      components: [
        {
          ...base.components[0]!,
          render: { checked: true, failed: ['default'], blank: [], needsParent: 'CartProvider' },
        },
      ],
    });
    expect(alone).toContain('🧩 단독 렌더 불가 (부모 `CartProvider` 필요)');
    expect(alone).not.toContain('❌');
    expect(alone).toContain('`screenpin.config.ts`를 두고 `decorator`에');
    const withConfig = renderComment({
      ...base,
      configFile: 'screenpin.config.ts',
      components: [
        {
          ...base.components[0]!,
          render: { checked: true, failed: ['default'], blank: [], needsParent: 'CartProvider' },
        },
      ],
    });
    expect(withConfig).toContain('설정으로도 해결되지 않았어요');
  });

  it('lists the checklist with severity counts and code links', () => {
    const body = renderComment({
      ...base,
      checklist: [
        {
          severity: 'high',
          title: '빈 상태에 다음 행동 유도(CTA)가 없습니다',
          location: 'EmptyCart.tsx:9',
          locationUrl: 'https://github.com/o/r/blob/abc/src/EmptyCart.tsx#L9',
          suggestion: '버튼 추가',
        },
        {
          severity: 'medium',
          title: '목록이 비었을 때의 화면이 없습니다',
          location: 'CouponInput.tsx:22',
          suggestion: '안내 추가',
        },
      ],
    });
    expect(body).toContain('### 🤖 기획 관점 체크리스트 · 2건 (🔴 1 · 🟡 1 · 🟢 0)');
    expect(body).toContain(
      '| 🔴 높음 | 빈 상태에 다음 행동 유도(CTA)가 없습니다 | [`EmptyCart.tsx:9`](https://github.com/o/r/blob/abc/src/EmptyCart.tsx#L9) | 버튼 추가 |',
    );
  });

  it('escapes table pipes in user text', () => {
    expect(renderComment({ ...base, components: [{ ...base.components[0]!, change: 'a | b' }] })).toContain('a \\| b');
  });

  it('stays under the GitHub size limit', () => {
    const checklist = Array.from({ length: 3000 }, () => ({
      severity: 'low' as const,
      title: 'x'.repeat(40),
      location: 'a.tsx:1',
      suggestion: 'y'.repeat(40),
    }));
    const body = renderComment({ ...base, checklist });
    expect(body.length).toBeLessThanOrEqual(COMMENT_LIMIT);
    expect(body).toContain('코멘트가 길어');
  });
});

describe('commentsApi', () => {
  it('follows pagination and maps 403 to E_PERMISSION', async () => {
    const pages: Record<string, Response> = {
      'https://api.github.com/repos/o/r/issues/1/comments?per_page=100': new Response(JSON.stringify([{ id: 1 }]), {
        headers: { link: '<https://api.github.com/p2>; rel="next"' },
      }),
      'https://api.github.com/p2': new Response(JSON.stringify([{ id: 2 }])),
    };
    const api = commentsApi({ token: 't', repo: 'o/r', pr: 1, fetchImpl: (async (u: string) => pages[u]!) as any });
    expect((await api.list()).map((c) => c.id)).toEqual([1, 2]);

    const denied = commentsApi({
      token: 't',
      repo: 'o/r',
      pr: 1,
      fetchImpl: (async () => new Response('no', { status: 403 })) as any,
    });
    await expect(denied.create('x')).rejects.toSatisfy(
      (e: unknown) => e instanceof GitHubApiError && e.code === 'E_PERMISSION',
    );
  });
});

describe('comments from before the rename', () => {
  it('are still recognised, so the same comment is updated instead of a second one', () => {
    expect(parseMarker('<!-- screenproof:bot v1 repo=a/b pr=2 -->\nold body')).toEqual({
      version: 'v1',
      repo: 'a/b',
      pr: 2,
    });
    expect(marker('a/b', 2)).toContain('screenpin:bot');
  });
});
