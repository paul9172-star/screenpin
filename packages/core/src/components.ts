import path from 'node:path';
import { Node as N, type Node, type SourceFile, SyntaxKind } from 'ts-morph';
import { type LineRange, countLines, overlap } from './diff';

export type ComponentKind = 'function' | 'arrow' | 'memo' | 'forwardRef' | 'class';

export type Candidate = {
  /** stable id within the PR, e.g. "checkout/CheckoutSummary" */
  id: string;
  file: string;
  /** "default" or the named export */
  exportName: string;
  displayName: string;
  kind: ComponentKind;
  startLine: number;
  endLine: number;
  /** changed lines inside the component, or the file's changed lines for a file-level change */
  changedLines: number;
  /** true when the change sat outside every component (imports, helpers) */
  fileLevel: boolean;
  /** the function that receives props (unwrapped from memo/forwardRef); undefined for classes */
  fn?: Node;
};

const CAPITALISED = /^[A-Z][A-Za-z0-9_]*$/;
/** Folder names that say nothing about the feature; ids skip them ("components/Button" → "Button"). */
const GENERIC_DIRS = new Set([
  'components',
  'component',
  'ui',
  'src',
  'app',
  'pages',
  'common',
  'shared',
  'features',
  'lib',
]);
const WRAPPERS = /(^|\.)(memo|forwardRef|observer)$/;

/** Unwrap `memo(forwardRef((p, ref) => …))` down to the function that takes props. */
function unwrap(node: Node): { fn?: Node; kind: ComponentKind } | null {
  if (N.isFunctionDeclaration(node) || N.isFunctionExpression(node)) return { fn: node, kind: 'function' };
  if (N.isArrowFunction(node)) return { fn: node, kind: 'arrow' };
  if (N.isClassDeclaration(node) || N.isClassExpression(node)) {
    const ext = node.getExtends()?.getExpression().getText() ?? '';
    return /(Pure)?Component$/.test(ext) ? { kind: 'class' } : null;
  }
  if (N.isVariableDeclaration(node)) {
    const init = node.getInitializer();
    return init ? unwrap(init) : null;
  }
  if (N.isCallExpression(node)) {
    const callee = node.getExpression().getText();
    if (!WRAPPERS.test(callee)) return null;
    const arg = node.getArguments()[0];
    if (!arg) return null;
    const inner = N.isIdentifier(arg) ? arg.getSymbol()?.getDeclarations()[0] : arg;
    const res = inner ? unwrap(inner) : null;
    if (!res) return null;
    return {
      fn: res.fn,
      kind: /forwardRef$/.test(callee) ? 'forwardRef' : res.kind === 'forwardRef' ? 'forwardRef' : 'memo',
    };
  }
  if (N.isExportAssignment(node)) return unwrap(node.getExpression());
  if (N.isParenthesizedExpression(node) || N.isAsExpression(node)) return unwrap(node.getExpression());
  return null;
}

function returnsJsx(node: Node): boolean {
  return (
    node.getDescendantsOfKind(SyntaxKind.JsxElement).length > 0 ||
    node.getDescendantsOfKind(SyntaxKind.JsxSelfClosingElement).length > 0 ||
    node.getDescendantsOfKind(SyntaxKind.JsxFragment).length > 0 ||
    /\bReact\.createElement\(|\bjsxs?\(/.test(node.getText())
  );
}

/** The statement whose lines count as "the component" (includes `export const X = memo(…)`). */
function spanNode(decl: Node): Node {
  return decl.getFirstAncestorByKind(SyntaxKind.VariableStatement) ?? decl;
}

function declName(decl: Node): string | undefined {
  if (N.isFunctionDeclaration(decl) || N.isClassDeclaration(decl) || N.isVariableDeclaration(decl))
    return decl.getName();
  // export default memo(Row) → "Row"
  const call = N.isExportAssignment(decl) ? decl.getExpression() : decl;
  if (N.isCallExpression(call)) {
    const arg = call.getArguments()[0];
    if (arg && N.isIdentifier(arg)) return arg.getText();
    if (arg && (N.isFunctionExpression(arg) || N.isCallExpression(arg))) return declName(arg);
  }
  if (N.isFunctionExpression(decl)) return decl.getName();
  return undefined;
}

export type FindOptions = { maxPerFile?: number; projectRoot?: string };

/**
 * Find exported React components touched by the given changed ranges.
 * A change inside a component selects that component. A change outside every component
 * (imports, shared helpers, constants) selects all exported components in the file.
 */
export function findCandidates(sf: SourceFile, ranges: LineRange[], opts: FindOptions = {}): Candidate[] {
  const maxPerFile = opts.maxPerFile ?? 3;
  const base = sf.getBaseNameWithoutExtension();
  const dir = path.basename(path.dirname(sf.getFilePath()));
  const all: Candidate[] = [];
  const seen = new Set<number>();

  for (const [exportName, decls] of sf.getExportedDeclarations()) {
    for (const decl of decls) {
      if (decl.getSourceFile() !== sf) continue; // re-exports from other files are found in their own file
      const info = unwrap(decl);
      if (!info) continue;
      const body = info.fn ?? decl;
      if (!returnsJsx(body)) continue;
      const name = declName(decl) ?? (exportName === 'default' ? base : exportName);
      if (!CAPITALISED.test(exportName === 'default' ? name : exportName)) continue;
      const span = spanNode(decl);
      const startLine = span.getStartLineNumber();
      if (seen.has(startLine)) continue;
      seen.add(startLine);
      const endLine = span.getEndLineNumber();
      const touched = ranges.reduce((n, r) => n + overlap(r, { start: startLine, end: endLine }), 0);
      all.push({
        id: GENERIC_DIRS.has(dir)
          ? exportName === 'default'
            ? name
            : exportName
          : `${dir}/${exportName === 'default' ? name : exportName}`,
        file: sf.getFilePath(),
        exportName,
        displayName: name,
        kind: info.kind,
        startLine,
        endLine,
        changedLines: touched,
        fileLevel: false,
        fn: info.fn,
      });
    }
  }

  let picked = all.filter((c) => c.changedLines > 0);
  if (!picked.length && ranges.length) {
    const total = countLines(ranges);
    picked = all.map((c) => ({ ...c, changedLines: total, fileLevel: true }));
  }
  return picked.sort((a, b) => b.changedLines - a.changedLines || a.startLine - b.startLine).slice(0, maxPerFile);
}

/** Keep the `max` most-changed candidates across files; ids are made unique. */
export function rankCandidates(list: Candidate[], max: number): { kept: Candidate[]; omitted: Candidate[] } {
  const sorted = [...list].sort((a, b) => b.changedLines - a.changedLines);
  const kept = sorted.slice(0, max);
  const used = new Map<string, number>();
  for (const c of kept) {
    const n = used.get(c.id) ?? 0;
    used.set(c.id, n + 1);
    if (n) c.id = `${c.id}-${n + 1}`;
  }
  return { kept, omitted: sorted.slice(max) };
}
