import { execFileSync } from 'node:child_process';
import { type FileChange, type LineRange, parseNameStatusZ, parseUnifiedDiff } from './diff';
import { canonical } from './paths';

export class GitError extends Error {
  readonly code = 'E_GIT';
}

export function git(args: string[], cwd: string): string {
  try {
    return execFileSync('git', ['-c', 'core.quotePath=false', ...args], {
      cwd,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (e: any) {
    const stderr = String(e?.stderr ?? e?.message ?? e).trim();
    throw new GitError(`git ${args.join(' ')} 실패: ${stderr.split('\n')[0]}`);
  }
}

export function topLevel(cwd: string): string {
  return canonical(git(['rev-parse', '--show-toplevel'], cwd).trim());
}

export function resolveRef(ref: string, cwd: string): string {
  return git(['rev-parse', '--verify', `${ref}^{commit}`], cwd).trim();
}

/** Diffs are taken against the merge base, so commits that landed on base after branching don't show up. */
export function mergeBase(base: string, head: string, cwd: string): string {
  return git(['merge-base', base, head], cwd).trim();
}

export function changedFiles(from: string, to: string, cwd: string): FileChange[] {
  return parseNameStatusZ(git(['diff', '--name-status', '-M', '-z', from, to], cwd));
}

/** Pass the FileChange list (not bare paths) so renames keep their old path and `-M` can pair them. */
export function changedRanges(from: string, to: string, cwd: string, files: FileChange[]): Map<string, LineRange[]> {
  if (!files.length) return new Map();
  const paths = [...new Set(files.flatMap((f) => (f.oldPath ? [f.oldPath, f.path] : [f.path])))];
  return parseUnifiedDiff(git(['diff', '-M', '-U0', '--no-color', from, to, '--', ...paths], cwd));
}
