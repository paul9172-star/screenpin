import { AppDataProvider } from '@/components/data-provider';
import { ThemeProvider } from '@/components/theme-provider';
import { TooltipProvider } from '@/components/ui/tooltip';
import { THEME } from '@/config/theme';
import { CustomizerProvider } from '@/kit/customizer/customizer-provider';
import { QueryProvider } from '@/kit/data/query-provider';
import { NuqsAdapter } from 'nuqs/adapters/next/app';
import type { ReactNode } from 'react';

export default function Decorator({ children }: { children: ReactNode }) {
  return (
    <NuqsAdapter>
      <ThemeProvider defaultTheme="light">
        <QueryProvider>
          <AppDataProvider>
            <CustomizerProvider theme={THEME}>
              <TooltipProvider>{children}</TooltipProvider>
            </CustomizerProvider>
          </AppDataProvider>
        </QueryProvider>
      </ThemeProvider>
    </NuqsAdapter>
  );
}
