import path from 'node:path';
import { Node as N, type Node, type SourceFile, SyntaxKind } from 'ts-morph';
import { classify } from './classify';

/**
 * A `'use client'` component a server component renders. The server parent cannot
 * render without the app, but this child can: it is the client boundary, so the
 * fallback card can show it in isolation next to the reason the parent failed.
 */
export type ClientChild = {
  /** local name used in the parent's JSX */
  name: string;
  /** export name in the child file ("default" or named) */
  exportName: string;
  /** absolute path of the child file */
  file: string;
  /** child file relative to the project root, when a root was given */
  relFile: string;
  sf: SourceFile;
  /** the function that receives props (unwrapped from memo/forwardRef); undefined for classes */
  fn?: Node;
  /** provider kinds the harness must stub for this child */
  providers: string[];
};

/** 파일의 첫 문장이 "use client"인지 (앞의 주석은 건너뛴다). */
export function isClientComponentFile(text: string): boolean {
  return /^(?:\s*(?:\/\/[^\n]*|\/\*[\s\S]*?\*\/))*\s*(["'])use client\1/.test(text);
}

const CAPITALISED = /^[A-Z][A-Za-z0-9_]*$/;

/** Unwrap `memo(forwardRef((p, ref) => …))` down to the function that takes props. */
function unwrapFn(node: Node): Node | undefined {
  if (N.isFunctionDeclaration(node) || N.isFunctionExpression(node) || N.isArrowFunction(node)) return node;
  if (N.isVariableDeclaration(node)) {
    const init = node.getInitializer();
    return init ? unwrapFn(init) : undefined;
  }
  if (N.isCallExpression(node)) {
    const arg = node.getArguments()[0];
    if (!arg) return undefined;
    const inner = N.isIdentifier(arg) ? arg.getSymbol()?.getDeclarations()[0] : arg;
    return inner ? unwrapFn(inner) : undefined;
  }
  if (N.isExportAssignment(node)) return unwrapFn(node.getExpression());
  if (N.isParenthesizedExpression(node) || N.isAsExpression(node)) return unwrapFn(node.getExpression());
  return undefined;
}

/** JSX tag names used in the file (`<Counter/>` → "Counter"; member tags keep the root name). */
function jsxTagRoots(sf: SourceFile): Set<string> {
  const tags = new Set<string>();
  const els = [
    ...sf.getDescendantsOfKind(SyntaxKind.JsxOpeningElement),
    ...sf.getDescendantsOfKind(SyntaxKind.JsxSelfClosingElement),
  ];
  for (const el of els) {
    const root = el.getTagNameNode().getText().split('.')[0]!;
    if (CAPITALISED.test(root)) tags.add(root);
  }
  return tags;
}

/**
 * Find the `'use client'` children a server component renders, so they can be
 * shown in isolation beside the fallback card (partial reproduction).
 *
 * Only direct imports count: the child file itself must open with `'use client'`
 * (that directive is the boundary — everything under it is client code), the
 * imported binding must actually appear as a JSX tag, and the child must itself
 * be isolatable. A child that reaches server code, or a structure we cannot
 * resolve (namespace imports, re-export barrels without the directive), is
 * skipped and the plain fallback card stays.
 */
export function findClientChildren(sf: SourceFile, opts: { root?: string; max?: number } = {}): ClientChild[] {
  const max = opts.max ?? 3;
  const used = jsxTagRoots(sf);
  if (!used.size) return [];
  const out: ClientChild[] = [];
  const seen = new Set<string>();

  for (const imp of sf.getImportDeclarations()) {
    if (imp.isTypeOnly()) continue;
    const target = imp.getModuleSpecifierSourceFile();
    if (!target || target.isDeclarationFile() || target.getFilePath().includes('/node_modules/')) continue;
    if (!isClientComponentFile(target.getFullText())) continue;

    const bindings: { local: string; exportName: string }[] = [];
    const def = imp.getDefaultImport();
    if (def) bindings.push({ local: def.getText(), exportName: 'default' });
    for (const ni of imp.getNamedImports()) {
      if (ni.isTypeOnly()) continue;
      bindings.push({ local: ni.getAliasNode()?.getText() ?? ni.getName(), exportName: ni.getName() });
    }

    for (const { local, exportName } of bindings) {
      if (!CAPITALISED.test(local) || !used.has(local)) continue;
      const key = `${target.getFilePath()}#${exportName}`;
      if (seen.has(key)) continue;
      const decls = target.getExportedDeclarations().get(exportName) ?? [];
      const decl = decls.find((d) => d.getSourceFile() === target);
      if (!decl) continue;
      // the boundary is only renderable when the child itself stays client-side
      const cls = classify(target, { root: opts.root });
      if (cls.kind === 'needs_app_shell') continue;
      seen.add(key);
      out.push({
        name: local,
        exportName,
        file: target.getFilePath(),
        relFile: opts.root ? path.relative(opts.root, target.getFilePath()) : target.getBaseName(),
        sf: target,
        fn: unwrapFn(decl),
        providers: cls.providers,
      });
      if (out.length >= max) return out;
    }
  }
  return out;
}
