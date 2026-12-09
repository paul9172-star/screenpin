import messages from '@/locales/en.json';
import { NextIntlClientProvider } from 'next-intl';
import type { ReactNode } from 'react';

export default function Decorator({ children }: { children: ReactNode }) {
  return (
    <NextIntlClientProvider locale="en" messages={messages}>
      {children}
    </NextIntlClientProvider>
  );
}
