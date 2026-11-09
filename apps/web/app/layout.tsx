import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { billingModeBanner } from './_components/billing-mode-banner';
import './globals.css';

export const metadata: Metadata = {
  title: 'CompleteTech Review',
  description: 'Multi-agent code review for GitHub pull requests',
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  const billingBanner = await billingModeBanner();
  return (
    <html lang="en">
      <body>
        {billingBanner}
        {children}
      </body>
    </html>
  );
}
