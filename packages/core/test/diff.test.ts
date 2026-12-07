import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { changedFiles, changedRanges, mergeAdjacent, mergeBase, parseNameStatusZ, parseUnifiedDiff } from '../src';

const header = (file: string) => `diff --git a/${file} b/${file}\nindex 1..2 100644\n--- a/${file}\n+++ b/${file}\n`;

describe('parseUnifiedDiff', () => {
  it('maps a single added line', () => {
    const d = `${header('A.tsx')}@@ -10,0 +11 @@\n+  <p>hi</p>\n`;
    expect(parseUnifiedDiff(d).get('A.tsx')).toEqual([{ start: 11, end: 11 }]);
  });

  it('maps a modified block to its head lines', () => {
    const d = `${header('A.tsx')}@@ -5,2 +5,3 @@\n-old1\n-old2\n+new1\n+new2\n+new3\n`;
    expect(parseUnifiedDiff(d).get('A.tsx')).toEqual([{ start: 5, end: 7 }]);
  });

  it('merges hunks within the gap', () => {
    const d = `${header('A.tsx')}@@ -3 +3 @@\n-a\n+b\n@@ -6 +6 @@\n-c\n+d\n`;
    expect(parseUnifiedDiff(d, 3).get('A.tsx')).toEqual([{ start: 3, end: 6 }]);
  });

  it('keeps distant hunks apart', () => {
    const d = `${header('A.tsx')}@@ -3 +3 @@\n-a\n+b\n@@ -40 +40 @@\n-c\n+d\n`;
    expect(parseUnifiedDiff(d, 3).get('A.tsx')).toEqual([
      { start: 3, end: 3 },
      { start: 40, end: 40 },
    ]);
  });

  it('keeps the anchor line of a deletion-only hunk', () => {
    const d = `${header('A.tsx')}@@ -10,3 +9,0 @@\n-x\n-y\n-z\n`;
    expect(parseUnifiedDiff(d).get('A.tsx')).toEqual([{ start: 9, end: 9 }]);
  });

  it('clamps a deletion at the top of the file to line 1', () => {
    const d = `${header('A.tsx')}@@ -1,2 +0,0 @@\n-x\n-y\n`;
    expect(parseUnifiedDiff(d).get('A.tsx')).toEqual([{ start: 1, end: 1 }]);
  });

  it('handles a new file', () => {
    const d =
      'diff --git a/N.tsx b/N.tsx\nnew file mode 100644\n--- /dev/null\n+++ b/N.tsx\n@@ -0,0 +1,3 @@\n+a\n+b\n+c\n';
    expect(parseUnifiedDiff(d).get('N.tsx')).toEqual([{ start: 1, end: 3 }]);
  });

  it('ignores a deleted file', () => {
    const d =
      'diff --git a/D.tsx b/D.tsx\ndeleted file mode 100644\n--- a/D.tsx\n+++ /dev/null\n@@ -1,2 +0,0 @@\n-a\n-b\n';
    expect([...parseUnifiedDiff(d).keys()]).toEqual([]);
  });

  it('skips binary files', () => {
    const d = 'diff --git a/x.png b/x.png\nBinary files a/x.png and b/x.png differ\n';
    expect([...parseUnifiedDiff(d).keys()]).toEqual([]);
  });

  it('reads quoted paths with spaces and Korean characters', () => {
    const d =
      'diff --git "a/src/채용 공고/Card.tsx" "b/src/채용 공고/Card.tsx"\n--- "a/src/채용 공고/Card.tsx"\n+++ "b/src/채용 공고/Card.tsx"\n@@ -2 +2 @@\n-a\n+b\n';
    expect(parseUnifiedDiff(d).get('src/채용 공고/Card.tsx')).toEqual([{ start: 2, end: 2 }]);
  });

  it('counts context lines when the diff has them', () => {
    const d = `${header('A.tsx')}@@ -1,4 +1,4 @@\n ctx1\n ctx2\n-old\n+new\n ctx4\n`;
    expect(parseUnifiedDiff(d).get('A.tsx')).toEqual([{ start: 3, end: 3 }]);
  });

  it('ignores "no newline at end of file" markers', () => {
    const d = `${header('A.tsx')}@@ -3 +3 @@\n-a\n\\ No newline at end of file\n+b\n\\ No newline at end of file\n`;
    expect(parseUnifiedDiff(d).get('A.tsx')).toEqual([{ start: 3, end: 3 }]);
  });

  it('separates files in one diff', () => {
    const d = `${header('A.tsx')}@@ -1 +1 @@\n-a\n+b\n${header('B.tsx')}@@ -7 +7 @@\n-a\n+b\n`;
    const m = parseUnifiedDiff(d);
    expect(m.get('A.tsx')).toEqual([{ start: 1, end: 1 }]);
    expect(m.get('B.tsx')).toEqual([{ start: 7, end: 7 }]);
  });
});

describe('mergeAdjacent', () => {
  it('sorts before merging', () => {
    expect(
      mergeAdjacent(
        [
          { start: 20, end: 20 },
          { start: 1, end: 2 },
          { start: 4, end: 4 },
        ],
        1,
      ),
    ).toEqual([
      { start: 1, end: 2 },
      { start: 4, end: 4 },
      { start: 20, end: 20 },
    ]);
  });
});

describe('parseNameStatusZ', () => {
  it('reads add, modify, delete and rename with similarity', () => {
    const out = [
      'A',
      'src/New.tsx',
      'M',
      'src/채용 공고/Card.tsx',
      'D',
      'old.tsx',
      'R087',
      'src/old/Button.tsx',
      'src/ui/Button.tsx',
      '',
    ].join('\0');
    expect(parseNameStatusZ(out)).toEqual([
      { status: 'A', path: 'src/New.tsx' },
      { status: 'M', path: 'src/채용 공고/Card.tsx' },
      { status: 'D', path: 'old.tsx' },
      { status: 'R', path: 'src/ui/Button.tsx', oldPath: 'src/old/Button.tsx', similarity: 87 },
    ]);
  });
});

describe('git integration', () => {
  const sh = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8' });

  it('diffs against the merge base and detects rename + edit once', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-git-'));
    sh(dir, 'init', '-q', '-b', 'main');
    fs.mkdirSync(path.join(dir, 'src/old'), { recursive: true });
    const body = Array.from({ length: 20 }, (_, i) => `const line${i} = ${i};`).join('\n');
    fs.writeFileSync(
      path.join(dir, 'src/old/Button.tsx'),
      `${body}\nexport const Button = () => <button>OK</button>;\n`,
    );
    fs.writeFileSync(path.join(dir, 'Other.tsx'), 'export const Other = () => <p/>;\n');
    sh(dir, 'add', '-A');
    sh(dir, 'commit', '-qm', 'init');
    sh(dir, 'checkout', '-qb', 'feature');
    fs.mkdirSync(path.join(dir, 'src/ui'));
    fs.renameSync(path.join(dir, 'src/old/Button.tsx'), path.join(dir, 'src/ui/Button.tsx'));
    fs.appendFileSync(path.join(dir, 'src/ui/Button.tsx'), 'export const Extra = () => <span/>;\n');
    sh(dir, 'add', '-A');
    sh(dir, 'commit', '-qm', 'rename');
    // main moves on after the branch point: must not appear in the PR diff
    sh(dir, 'checkout', '-q', 'main');
    fs.appendFileSync(path.join(dir, 'Other.tsx'), 'export const Later = () => <i/>;\n');
    sh(dir, 'commit', '-qam', 'later');

    const mb = mergeBase('main', 'feature', dir);
    const files = changedFiles(mb, 'feature', dir);
    expect(files).toEqual([
      { status: 'R', path: 'src/ui/Button.tsx', oldPath: 'src/old/Button.tsx', similarity: expect.any(Number) },
    ]);
    const ranges = changedRanges(mb, 'feature', dir, files);
    expect(ranges.get('src/ui/Button.tsx')).toEqual([{ start: 22, end: 22 }]);
  });
});
