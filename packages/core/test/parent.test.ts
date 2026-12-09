import { Project, ts } from 'ts-morph';
import { describe, expect, it } from 'vitest';
import { UNNAMED_ROOT, findParent, parentFromError } from '../src';

describe('parentFromError', () => {
  it.each([
    ['`PopoverTrigger` must be used within `Popover`', 'Popover'],
    ['useSidebar must be used within a SidebarProvider.', 'SidebarProvider'],
    ['use-stick-to-bottom component context must be used within a StickToBottom component', 'StickToBottom'],
    ['usePromptInputAttachments must be used within a PromptInput or PromptInputProvider', 'PromptInput'],
    ['`Toast` must be used within `ToastProvider`', 'ToastProvider'],
    ['useSearch has to be used within SearchProvider', 'SearchProvider'],
  ])('%s → %s', (msg, parent) => expect(parentFromError(msg)).toBe(parent));

  it('ignores ordinary errors', () => {
    expect(parentFromError("Cannot read properties of undefined (reading 'split')")).toBeNull();
    expect(parentFromError(undefined)).toBeNull();
  });
});

describe('findParent', () => {
  const project = (files: Record<string, string>) => {
    const p = new Project({ useInMemoryFileSystem: true, compilerOptions: { jsx: ts.JsxEmit.Preserve } });
    for (const [n, t] of Object.entries(files)) p.createSourceFile(n, t);
    p.resolveSourceFileDependencies();
    return p;
  };

  it('finds the parent in a local module the piece imports from', () => {
    const p = project({
      '/ui/popover.tsx':
        'export function Popover(p: any) { return p.children }\nexport function PopoverTrigger() { return null }',
      '/Picker.tsx':
        "import { PopoverTrigger } from './ui/popover';\nexport function PickerTrigger() { return <PopoverTrigger/> }",
    });
    expect(findParent(p.getSourceFileOrThrow('/Picker.tsx'), 'Popover')).toEqual({
      name: 'Popover',
      exportName: 'Popover',
      from: '/ui/popover.tsx',
    });
  });

  it('accepts the Provider variant and package imports', () => {
    const p = project({
      '/ui/sidebar.tsx': 'export function SidebarProvider(p: any) { return p.children }',
      '/App.tsx':
        "import { SidebarProvider } from './ui/sidebar';\nimport { StickToBottom } from 'use-stick-to-bottom';\nexport function AppSidebar() { return null }",
    });
    const sf = p.getSourceFileOrThrow('/App.tsx');
    expect(findParent(sf, 'Sidebar')?.exportName).toBe('SidebarProvider');
    expect(findParent(sf, 'StickToBottom')).toMatchObject({ from: 'use-stick-to-bottom' });
    expect(findParent(sf, 'Nowhere')).toBeNull();
  });

  it('prefers the exact provider over a sibling the file happens to import', () => {
    const p = project({
      '/ui/sidebar.tsx':
        'export function Sidebar() { return null }\nexport function SidebarProvider(p: any) { return p.children }',
      '/AppSidebar.tsx': "import { Sidebar } from './ui/sidebar';\nexport function AppSidebar() { return <Sidebar/> }",
    });
    expect(findParent(p.getSourceFileOrThrow('/AppSidebar.tsx'), 'SidebarProvider')?.exportName).toBe(
      'SidebarProvider',
    );
  });
});

describe('parentFromError without a name', () => {
  it('flags Base UI "inside their root" for the prefix lookup', () => {
    expect(parentFromError('The popover parts must be used inside their root.')).toBe(UNNAMED_ROOT);
    expect(parentFromError('The tooltip content part must be used inside its root.')).toBe(UNNAMED_ROOT);
  });
});
