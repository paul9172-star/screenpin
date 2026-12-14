import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CommentInput } from '@screenpin/github';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { publish, withViewer } from '../src/publish';

const input: CommentInput = {
  repo: 'evil/other',
  pr: 999,
  headSha: 'deadbeef',
  durationMs: 1,
  components: [
    {
      name: 'A',
      file: 'src/A.tsx',
      change: '**신규**',
      status: 'ready',
      link: 'https://run',
      linkLabel: '아티팩트 받기',
    },
  ],
  version: '0.1.0',
};

afterEach(() => vi.unstubAllEnvs());

describe('publish', () => {
  it('withViewer points every component at the viewer', () => {
    const out = withViewer(input, ['app/(shop)/A'], 'https://v.test/r/1?t=x');
    expect(out.viewerUrl).toBe('https://v.test/r/1?t=x');
    expect(out.components[0]!.link).toBe('https://v.test/r/1?t=x#c=app%2F%28shop%29%2FA');
    expect(withViewer(input, [], undefined)).toBe(input);
  });

  it('takes repo, pr and sha from options, not from the PR-built files', async () => {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-pub-'));
    fs.writeFileSync(
      path.join(out, 'publish.json'),
      JSON.stringify({ schema: 1, version: '0.1.0', input, ids: ['A'] }),
    );
    fs.writeFileSync(path.join(out, 'manifest.json'), JSON.stringify({ components: [] }));
    vi.stubEnv('GITHUB_TOKEN', '');
    expect(await publish({ out, repo: 'acme/web', pr: 7, sha: 'abc1234', comment: false })).toBe(0);
    const body = fs.readFileSync(path.join(out, 'comment.md'), 'utf8');
    expect(body).toContain('acme/web');
    expect(body).not.toContain('evil/other');
  });

  it('refuses a malformed target', async () => {
    await expect(publish({ out: '.', repo: 'nope', pr: 1, sha: 'abc1234', comment: false })).rejects.toThrow();
  });
});
