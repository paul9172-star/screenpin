import fs from 'node:fs';
import path from 'node:path';

/**
 * Return the path as the filesystem spells it.
 * macOS can store Korean names as NFD while the terminal passes NFC; Vite then sees two
 * spellings of one folder and computes paths like "../..". Every path we hand to tools goes
 * through here. (Found in the 2026-12-07 isolation spike, spec §7.0.)
 */
export function canonical(p: string): string {
  try {
    return fs.realpathSync.native(path.resolve(p));
  } catch {
    return path.resolve(p);
  }
}

export function isInside(child: string, parent: string): boolean {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export function toPosix(p: string): string {
  return p.split(path.sep).join('/');
}
