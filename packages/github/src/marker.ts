/**
 * Hidden marker that identifies the one bot comment per PR (spec §3.4).
 * `v1` lets a later template version find and migrate old comments.
 * Comments written before the rename carry `screenproof:bot`; they are still found and updated in place.
 */
export const MARKER_PREFIX = 'screenpin:bot';
export const MARKER_VERSION = 'v1';

export function marker(repo: string, pr: number): string {
  return `<!-- ${MARKER_PREFIX} ${MARKER_VERSION} repo=${repo} pr=${pr} -->`;
}

export type ParsedMarker = { version: string; repo: string; pr: number };

export function parseMarker(body: string | null | undefined): ParsedMarker | null {
  if (!body) return null;
  const m = /<!--\s*(?:screenpin|screenproof):bot\s+(v\d+)\s+repo=(\S+)\s+pr=(\d+)\s*-->/.exec(body);
  return m ? { version: m[1]!, repo: m[2]!, pr: Number(m[3]) } : null;
}
