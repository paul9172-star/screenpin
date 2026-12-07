import './globals.css';
import type { ReactNode } from 'react';
import { Providers } from './providers';

export const metadata = { title: 'monun 스토어 데모' };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="ko">
      <body className="bg-slate-50 text-slate-900">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
