import fs from 'node:fs';
import path from 'node:path';
import { envValue } from '@screenpin/core';
import {
  type CommentInput,
  GitHubApiError,
  commentsApi,
  renderComment,
  renderNoUiComment,
  upsertComment,
} from '@screenpin/github';
import { uploadRun } from './upload';

/**
 * Split run: `run --dry-run` (no secrets, runs the PR's own code: config, bundles) writes publish.json next to
 * manifest.json; `publish` (secrets, runs no project code) uploads and comments from those files only.
 * repo / pr / sha always come from the publish options (workflow context), never from the files:
 * the files were written by a job that executed PR code.
 */
export type PublishDraft = {
  schema: 1;
  version: string;
  noUi?: boolean;
  /** comment without viewer links; component order matches `ids` */
  input?: CommentInput;
  ids?: string[];
};

export const DRAFT_FILE = 'publish.json';

/** Point every component (and the run) at the hosted viewer. */
export function withViewer(input: CommentInput, ids: string[], viewerUrl: string | undefined): CommentInput {
  if (!viewerUrl) return input;
  return {
    ...input,
    viewerUrl,
    components: input.components.map((c, i) => ({
      ...c,
      // route groups put parentheses in ids, which would end a markdown link early
      link: `${viewerUrl}#c=${encodeURIComponent(ids[i] ?? '')
        .replace(/\(/g, '%28')
        .replace(/\)/g, '%29')}`,
      linkLabel: '뷰어에서 보기',
    })),
  };
}

export async function postComment(
  o: { pr: number; dryRun?: boolean },
  repo: string,
  body: string,
  log: (...a: unknown[]) => void,
) {
  const token = process.env.GITHUB_TOKEN;
  if (!token) {
    log('▸ 코멘트 생략: GITHUB_TOKEN이 없습니다');
    return;
  }
  try {
    const res = await upsertComment(commentsApi({ token, repo, pr: o.pr, apiUrl: process.env.GITHUB_API_URL }), {
      repo,
      pr: o.pr,
      body,
    });
    log(`▸ PR comment ${res.action} (id ${res.id})`);
  } catch (e) {
    if (e instanceof GitHubApiError && e.code === 'E_PERMISSION') {
      // fork PRs get a read-only token; the artifacts are still produced, so don't fail the check
      log(
        "▸ E_PERMISSION: PR에 코멘트를 달 권한이 없어요. 워크플로의 'pull-requests: write'를 확인해 주세요. 포크 PR이면 아티팩트만 생성됩니다.",
      );
      log(`  ${e.message}`);
      return;
    }
    throw e;
  }
}

/** Upload to the hosted viewer when configured; a failed upload never fails the run. */
export async function uploadIfConfigured(
  o: {
    upload?: string;
    repo: string;
    pr: number;
    sha: string;
    outRoot: string;
    manifest: { components: unknown[] };
    linkDays?: number;
    linkHours?: number;
  },
  log: (...a: unknown[]) => void,
): Promise<string | undefined> {
  const token = envValue('UPLOAD_TOKEN');
  if (!o.upload) return undefined;
  if (!token) {
    log('⚠ --upload에는 SCREENPIN_UPLOAD_TOKEN 환경변수가 필요합니다');
    return undefined;
  }
  if (!o.manifest.components.length) return undefined;
  try {
    const up = await uploadRun({
      api: o.upload,
      token,
      repo: o.repo,
      pr: o.pr,
      sha: o.sha,
      outRoot: o.outRoot,
      manifest: o.manifest,
      linkDays: o.linkDays,
      linkHours: o.linkHours,
      linkPassword: envValue('LINK_PASSWORD'),
    });
    log(
      `▸ viewer: ${up.files}개 파일 (${(up.bytes / 1024 / 1024).toFixed(1)}MB) 업로드 → ${up.viewerUrl.split('?')[0]}`,
    );
    return up.viewerUrl;
  } catch (e) {
    log(`⚠ 뷰어 업로드를 건너뜁니다: ${String((e as Error)?.message ?? e).slice(0, 200)}`);
    return undefined;
  }
}

export type PublishOptions = {
  out: string;
  repo: string;
  pr: number;
  sha: string;
  comment: boolean;
  upload?: string;
  linkDays?: number;
  linkHours?: number;
};

export async function publish(o: PublishOptions): Promise<number> {
  const log = (...a: unknown[]) => console.error(...a);
  if (!/^[\w.-]+\/[\w.-]+$/.test(o.repo) || !Number.isInteger(o.pr) || o.pr <= 0 || !/^[0-9a-f]{7,40}$/i.test(o.sha))
    throw new Error('publish에는 --repo owner/name, --pr 번호, --sha 커밋이 필요합니다');
  const outRoot = path.resolve(o.out);
  const draft = JSON.parse(fs.readFileSync(path.join(outRoot, DRAFT_FILE), 'utf8')) as PublishDraft;
  if (draft.schema !== 1) throw new Error(`${DRAFT_FILE} 형식을 모릅니다`);

  if (draft.noUi) {
    if (o.comment) await postComment(o, o.repo, renderNoUiComment(o.repo, o.pr, o.sha, draft.version), log);
    return 0;
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(outRoot, 'manifest.json'), 'utf8')) as { components?: unknown };
  if (!draft.input || !Array.isArray(draft.ids) || !Array.isArray(manifest.components))
    throw new Error(`${DRAFT_FILE} 또는 manifest.json이 올바르지 않습니다`);
  const viewerUrl = await uploadIfConfigured(
    {
      upload: o.upload,
      repo: o.repo,
      pr: o.pr,
      sha: o.sha,
      outRoot,
      manifest: { ...manifest, components: manifest.components },
      linkDays: o.linkDays,
      linkHours: o.linkHours,
    },
    log,
  );
  const input = withViewer({ ...draft.input, repo: o.repo, pr: o.pr, headSha: o.sha }, draft.ids, viewerUrl);
  const body = renderComment(input);
  fs.writeFileSync(path.join(outRoot, 'comment.md'), body);
  if (o.comment) await postComment(o, o.repo, body, log);
  return 0;
}
