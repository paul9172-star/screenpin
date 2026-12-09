import type { SourceFile } from 'ts-morph';

/**
 * "`PopoverTrigger` must be used within `Popover`", "useSidebar must be used within a SidebarProvider." …
 * Compound-component pieces (shadcn, Radix, ai-elements) throw this when rendered alone. Returns the parent name.
 */
export function parentFromError(message: string | undefined): string | null {
  if (!message) return null;
  const m =
    /(?:must|has to|have to|should|needs to) be (?:used|rendered|wrapped|called) (?:with)?in(?:side)? (?:an? |the |<)?`?<?([A-Z][\w.]*)/.exec(
      message,
    );
  if (m) return m[1]!.replace(/\.$/, '');
  // Base UI: "The popover parts must be used inside their root." — no name; the piece's own file says (parentByPrefix)
  if (
    /(?:must|has to|should) be (?:used|rendered|placed) (?:with)?in(?:side)? (?:their|its|a|the) root\b/i.test(message)
  )
    return UNNAMED_ROOT;
  return null;
}

/** parentFromError result when the message names no parent, only "their root". */
export const UNNAMED_ROOT = '(root)';

/** Where to import a parent from: an absolute file of the project or a package specifier. */
export type ParentRef = { name: string; exportName: string; from: string };

function variants(name: string): string[] {
  const base = name.replace(/(Provider|Root|Context)$/, '');
  return [...new Set([name, `${base}Provider`, base, `${base}Root`])];
}

/**
 * Find the parent a compound piece needs, looking where it most likely lives:
 * the component's own named imports, its own file, then local modules up to `depth` imports away.
 */
export function findParent(sf: SourceFile, name: string, depth = 2): ParentRef | null {
  // try the exact name everywhere before falling back to variants: a file importing `Sidebar` still needs `SidebarProvider`
  for (const want of variants(name)) {
    const hit = fromImports(sf, want) ?? fromGraph(sf, want, depth);
    if (hit) return { name, exportName: want, from: hit };
  }
  return null;
}

/**
 * When the error names an internal context (Radix says `Menu`, the file exports `DropdownMenu`), fall back to
 * the longest export of the piece's own file that prefixes its name: DropdownMenuContent → DropdownMenu.
 */
export function parentByPrefix(sf: SourceFile, component: string): ParentRef | null {
  const exported = [...sf.getExportedDeclarations().keys()].filter(
    (n) => n !== component && /^[A-Z]/.test(n) && component.startsWith(n) && component.length > n.length,
  );
  const best = exported.sort((a, b) => b.length - a.length)[0];
  return best ? { name: best, exportName: best, from: sf.getFilePath() } : null;
}

function fromImports(sf: SourceFile, want: string): string | null {
  for (const imp of sf.getImportDeclarations()) {
    if (imp.isTypeOnly()) continue;
    for (const ni of imp.getNamedImports()) {
      if (ni.isTypeOnly() || ni.getName() !== want) continue;
      const local = imp.getModuleSpecifierSourceFile();
      return local && !local.getFilePath().includes('/node_modules/')
        ? local.getFilePath()
        : imp.getModuleSpecifierValue();
    }
  }
  return null;
}

function fromGraph(sf: SourceFile, want: string, depth: number): string | null {
  const seen = new Set<string>();
  let frontier: SourceFile[] = [sf];
  for (let d = 0; d <= depth && frontier.length; d++) {
    const next: SourceFile[] = [];
    for (const f of frontier) {
      if (seen.has(f.getFilePath())) continue;
      seen.add(f.getFilePath());
      if (f.getExportedDeclarations().has(want)) return f.getFilePath();
      for (const imp of f.getImportDeclarations()) {
        const t = imp.getModuleSpecifierSourceFile();
        if (t && !t.isDeclarationFile() && !t.getFilePath().includes('/node_modules/')) next.push(t);
      }
    }
    frontier = next;
  }
  return null;
}
