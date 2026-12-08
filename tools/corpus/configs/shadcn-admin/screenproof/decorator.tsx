import { SidebarProvider } from '@/components/ui/sidebar';
import { LayoutProvider } from '@/context/layout-provider';
import { SearchProvider } from '@/context/search-provider';
import type { ReactNode } from 'react';

export default function Decorator({ children }: { children: ReactNode }) {
  return (
    <LayoutProvider>
      <SearchProvider>
        <SidebarProvider>{children}</SidebarProvider>
      </SearchProvider>
    </LayoutProvider>
  );
}
