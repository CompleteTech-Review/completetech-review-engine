import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';

export const metadata: Metadata = {
  title: 'Documentation — CompleteTech Review',
  description: 'Install, configure and operate CompleteTech Review.',
};

const links = [
  { href: '/docs', label: 'Overview' },
  { href: '/docs/install', label: 'Install' },
  { href: '/docs/configuration', label: 'Configuration' },
  { href: '/docs/agents', label: 'Agent catalog' },
  { href: '/docs/tech-writer', label: 'Tech Writer' },
] as const;

export default function DocsLayout({ children }: { children: ReactNode }) {
  return (
    <div className="docs-shell">
      <header className="docs-header">
        <Link className="docs-brand" href="/">
          CompleteTech Review
        </Link>
        <nav className="docs-nav" aria-label="Documentation">
          {links.map((link) => (
            <Link key={link.href} href={link.href}>
              {link.label}
            </Link>
          ))}
        </nav>
      </header>
      <main className="docs-content">{children}</main>
      <footer className="docs-footer">
        <span>Customer documentation for CompleteTech Review.</span>
        <Link href="/">Back to the product</Link>
      </footer>
    </div>
  );
}
