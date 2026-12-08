/**
 * PR comments for pins and verdicts, written by the bot token with the reviewer's name in the body
 * (spec §3.4: a bot never approves, and never hides that it wrote on someone's behalf).
 */

export const STATE_KO: Record<string, string> = {
  default: '기본',
  loading: '로딩',
  empty: '빈값',
  error: '에러',
  longText: '긴 글',
};

export type PinForComment = {
  component: string;
  state: string;
  viewport: number;
  x: number;
  y: number;
  body: string;
  author: string;
  authorKind: 'member' | 'guest';
};

const esc = (s: string) => s.replace(/[<>]/g, (c) => (c === '<' ? '&lt;' : '&gt;'));
const quote = (s: string) =>
  esc(s.trim())
    .split('\n')
    .map((l) => `> ${l}`)
    .join('\n');

export function pinCommentBody(pin: PinForComment, sha: string, link: string): string {
  return [
    `📍 **${esc(pin.author)}** (${pin.authorKind === 'guest' ? 'guest' : 'member'}, via Screenproof) · \`${esc(pin.component)}\` · ${STATE_KO[pin.state] ?? pin.state} · ${pin.viewport}px`,
    '',
    quote(pin.body),
    '',
    `<sub>pin ${pin.x.toFixed(1)}%, ${pin.y.toFixed(1)}% · state=${pin.state} · viewport=${pin.viewport} · sha=${sha.slice(0, 7)} · [뷰어에서 보기](${link})</sub>`,
  ].join('\n');
}

export function verdictCommentBody(
  v: { verdict: 'approve' | 'changes'; author: string; authorKind: 'member' | 'guest'; note?: string; pins: number },
  link: string,
): string {
  const head =
    v.verdict === 'approve'
      ? `✅ **${esc(v.author)}** 님이 화면 검수 결과 **승인 의사**를 남겼어요`
      : `✏️ **${esc(v.author)}** 님이 화면 **수정을 요청**했어요`;
  return [
    `${head} (${v.authorKind === 'guest' ? 'guest' : 'member'}, via Screenproof)`,
    '',
    ...(v.note?.trim() ? [quote(v.note), ''] : []),
    `<sub>핀 코멘트 ${v.pins}건 · [뷰어에서 보기](${link}) · 봇이 대신 남긴 의견이라 GitHub 승인(Approve)으로 집계되지 않아요</sub>`,
  ].join('\n');
}

/** POST an issue comment on the PR; returns the comment id. Throws on HTTP errors. */
export async function postPrComment(
  token: string,
  repo: string,
  pr: number,
  body: string,
  fetchImpl: typeof fetch = fetch,
): Promise<number> {
  const res = await fetchImpl(`https://api.github.com/repos/${repo}/issues/${pr}/comments`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      accept: 'application/vnd.github+json',
      'content-type': 'application/json',
      'user-agent': 'screenproof-viewer',
      'x-github-api-version': '2022-11-28',
    },
    body: JSON.stringify({ body }),
  });
  if (!res.ok) throw new Error(`GitHub ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return ((await res.json()) as { id: number }).id;
}
