/** 1-based line range in the head version of a file. */
export type LineRange = { start: number; end: number };

export type ChangeStatus = 'A' | 'M' | 'D' | 'R' | 'C' | 'T';
export type FileChange = { status: ChangeStatus; path: string; oldPath?: string; similarity?: number };

/**
 * Parse `git diff --name-status -M -z` output.
 * -z keeps paths with spaces, tabs or Korean characters intact.
 */
export function parseNameStatusZ(out: string): FileChange[] {
  const parts = out.split('\0').filter((p) => p !== '');
  const changes: FileChange[] = [];
  for (let i = 0; i < parts.length; ) {
    const code = parts[i++]!;
    const status = code[0] as ChangeStatus;
    if (status === 'R' || status === 'C') {
      const oldPath = parts[i++]!;
      const newPath = parts[i++]!;
      changes.push({ status, path: newPath, oldPath, similarity: Number(code.slice(1)) || undefined });
    } else {
      changes.push({ status, path: parts[i++]! });
    }
  }
  return changes;
}

function stripDiffPath(raw: string): string | null {
  let p = raw.trim();
  if (p === '/dev/null') return null;
  if (p.startsWith('"') && p.endsWith('"')) p = p.slice(1, -1);
  return p.replace(/^b\//, '');
}

/**
 * Parse unified diff output (ideally `-U0`) into the added/changed line ranges per file,
 * measured in the head version. Ranges within `gap` lines are merged so scattered edits
 * inside one function count as one change.
 *
 * A deletion-only hunk (`@@ -10,3 +9,0 @@`) has no added lines; we keep its anchor line so
 * "delete only" PRs still map to the component around the deletion.
 */
export function parseUnifiedDiff(diff: string, gap = 3): Map<string, LineRange[]> {
  const out = new Map<string, LineRange[]>();
  let file: string | null = null;
  let newLine = 0;

  for (const raw of diff.split('\n')) {
    if (raw.startsWith('+++ ')) {
      file = stripDiffPath(raw.slice(4));
      if (file && !out.has(file)) out.set(file, []);
      continue;
    }
    if (raw.startsWith('--- ') || raw.startsWith('diff --git') || raw.startsWith('index ')) continue;
    if (raw.startsWith('Binary files')) continue;
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(raw);
    if (hunk) {
      newLine = Number(hunk[1]);
      const count = hunk[2] === undefined ? 1 : Number(hunk[2]);
      if (count === 0 && file) {
        const anchor = Math.max(1, newLine);
        out.get(file)!.push({ start: anchor, end: anchor });
      }
      continue;
    }
    if (!file) continue;
    if (raw.startsWith('+')) {
      out.get(file)!.push({ start: newLine, end: newLine });
      newLine++;
    } else if (raw.startsWith('-')) {
      // removed line: not present in head
    } else if (raw.startsWith(' ')) {
      newLine++;
    }
  }
  for (const [f, list] of out) out.set(f, mergeAdjacent(list, gap));
  return out;
}

export function mergeAdjacent(list: LineRange[], gap: number): LineRange[] {
  const sorted = [...list].sort((a, b) => a.start - b.start);
  const merged: LineRange[] = [];
  for (const r of sorted) {
    const last = merged[merged.length - 1];
    if (last && r.start - last.end <= gap) last.end = Math.max(last.end, r.end);
    else merged.push({ ...r });
  }
  return merged;
}

export function countLines(ranges: LineRange[]): number {
  return ranges.reduce((n, r) => n + (r.end - r.start + 1), 0);
}

export function overlap(a: LineRange, b: LineRange): number {
  return Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start) + 1);
}
