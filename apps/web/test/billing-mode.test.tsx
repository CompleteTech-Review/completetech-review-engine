import { ConfigError } from '@ctr/config';
import { readFileSync } from 'node:fs';
import { connection } from 'next/server';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import RootLayout from '../app/layout';
import HomePage from '../app/page';
import AgentsPage from '../app/docs/agents/page';
import DocsIndexPage from '../app/docs/page';
import ConfigurationPage from '../app/docs/configuration/page';
import InstallPage from '../app/docs/install/page';
import BillingPage from '../app/dashboard-preview/billing/page';
import TechWriterPage from '../app/docs/tech-writer/page';
import {
  billingModeBanner,
  readBillingMode,
  TestModeBanner,
} from '../app/_components/billing-mode-banner';

// `connection()` only works inside a Next.js request. The tests run outside
// one, so it is a spy that resolves by default. The env read itself is real.
vi.mock('next/server', () => ({ connection: vi.fn(async () => undefined) }));
// `server-only` throws when imported outside the server bundle; it is a no-op here.
vi.mock('server-only', () => ({}));

/** Visible text of a React element tree, read from the tree rather than parsed HTML. */
function textOf(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === 'boolean') {
    return '';
  }
  if (typeof node === 'string' || typeof node === 'number') {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map(textOf).join('');
  }
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return textOf(node.props.children);
  }
  return '';
}

const BANNER_LABEL = 'aria-label="Test mode"';
const ORIGINAL_MODE = process.env['BILLING_MODE'];
const connectionSpy = vi.mocked(connection);

function setMode(value: string | undefined): void {
  if (value === undefined) {
    delete process.env['BILLING_MODE'];
  } else {
    process.env['BILLING_MODE'] = value;
  }
}

async function renderLayout(page: ReactElement): Promise<string> {
  return renderToStaticMarkup(await RootLayout({ children: page }));
}

const ROUTES: Array<[string, () => ReactElement]> = [
  ['/', () => <HomePage />],
  ['/docs', () => <DocsIndexPage />],
  ['/docs/install', () => <InstallPage />],
  ['/docs/configuration', () => <ConfigurationPage />],
  ['/docs/agents', () => <AgentsPage />],
  ['/docs/tech-writer', () => <TechWriterPage />],
];

beforeEach(() => {
  setMode(undefined);
  connectionSpy.mockClear();
});

afterEach(() => {
  setMode(ORIGINAL_MODE);
  vi.unstubAllGlobals();
});

describe('TestModeBanner', () => {
  it('is a labelled landmark that states test mode and that no payment is needed', () => {
    const html = renderToStaticMarkup(<TestModeBanner />);
    expect(html).toContain('<aside class="test-mode-banner" aria-label="Test mode">');
    expect(html).toContain('Test mode');
    expect(html).toContain('Billing is disabled');
    expect(html).toContain('No payment or card details are needed');
  });

  it('keeps whitespace between the label and the sentence in the markup', () => {
    const html = renderToStaticMarkup(<TestModeBanner />);
    // Without this space, copy/paste, reader mode and CSS-off read "Test modeBilling".
    expect(html).toContain('</strong> <span>Billing is disabled.');
    expect(textOf(TestModeBanner())).toBe(
      'Test mode Billing is disabled. No payment or card details are needed to use this build.',
    );
  });
});

describe('billingModeBanner', () => {
  it('shows the banner when BILLING_MODE is unset or blank', async () => {
    expect(await billingModeBanner()).not.toBeNull();
    setMode('');
    expect(await billingModeBanner()).not.toBeNull();
  });

  it('shows the banner when BILLING_MODE=disabled', async () => {
    setMode('disabled');
    const banner = await billingModeBanner();
    expect(banner).not.toBeNull();
    expect(renderToStaticMarkup(banner as ReactElement)).toContain(BANNER_LABEL);
  });

  it.each(['marketplace', 'stripe', 'invoice'])(
    'shows no banner for BILLING_MODE=%s',
    async (mode) => {
      setMode(mode);
      expect(await billingModeBanner()).toBeNull();
    },
  );

  it('rejects an unrecognized mode instead of rendering either state', async () => {
    setMode('stripe-live');
    await expect(billingModeBanner()).rejects.toThrow(ConfigError);
    await expect(readBillingMode()).rejects.toThrow('BILLING_MODE must be one of');
  });

  it('reads the environment on every call, so a changed value is honoured without a rebuild', async () => {
    setMode('disabled');
    expect(await readBillingMode()).toBe('disabled');
    setMode('marketplace');
    expect(await readBillingMode()).toBe('marketplace');
    expect(await billingModeBanner()).toBeNull();
    setMode('disabled');
    expect(await billingModeBanner()).not.toBeNull();
  });

  it('calls connection() on every request-time read', async () => {
    setMode('disabled');
    await billingModeBanner();
    await readBillingMode();
    expect(connectionSpy).toHaveBeenCalledTimes(2);
  });

  it('awaits connection() before it reads BILLING_MODE', async () => {
    // A value that would throw ConfigError if the env were read first. The
    // rejection from connection() must win, so the read cannot happen before it.
    setMode('bogus');
    connectionSpy.mockRejectedValueOnce(new Error('prerender-bailout'));
    await expect(readBillingMode()).rejects.toThrow('prerender-bailout');
    expect(connectionSpy).toHaveBeenCalledTimes(1);
  });

  it('exposes only the resolved mode, never other environment values', async () => {
    setMode('marketplace');
    process.env['STRIPE_SECRET_KEY'] = 'sk_test_should_not_leak';
    try {
      const html = await renderLayout(<HomePage />);
      expect(html).not.toContain('sk_test_should_not_leak');
      expect(html).not.toContain('marketplace');
    } finally {
      delete process.env['STRIPE_SECRET_KEY'];
    }
  });
});

describe('RootLayout', () => {
  it('documents and renders the shared billing banner around independent preview examples', async () => {
    const documentation = readFileSync(
      new URL('../../../docs/architecture/preview-billing.md', import.meta.url),
      'utf8',
    ).replace(/\s+/g, ' ');
    expect(documentation).toMatch(/shared root layout.*reads `BILLING_MODE`.*banner/i);

    const examples = renderToStaticMarkup(<BillingPage />);
    for (const mode of [undefined, 'stripe']) {
      setMode(mode);
      const html = await renderLayout(<BillingPage />);
      expect(html.includes(BANNER_LABEL)).toBe(mode === undefined);
      expect(html).toContain(examples);
    }
  });

  it('places the test-mode banner above the page content when billing is disabled', async () => {
    setMode('disabled');
    const html = await renderLayout(<HomePage />);
    const bannerAt = html.indexOf(BANNER_LABEL);
    const contentAt = html.indexOf('Reviews that show their evidence.');
    expect(bannerAt).toBeGreaterThan(-1);
    expect(contentAt).toBeGreaterThan(bannerAt);
  });

  it('renders no banner for each enabled billing mode and keeps the page content', async () => {
    for (const mode of ['marketplace', 'stripe', 'invoice']) {
      setMode(mode);
      const html = await renderLayout(<HomePage />);
      expect(html).not.toContain(BANNER_LABEL);
      expect(html).toContain('Reviews that show their evidence.');
    }
  });

  it('calls connection() before rendering, so every request reads the live mode', async () => {
    setMode('disabled');
    await renderLayout(<HomePage />);
    expect(connectionSpy).toHaveBeenCalledTimes(1);
  });
});

describe('no payment surface', () => {
  it.each(ROUTES)(
    '%s renders with no form, input, button or payment link in disabled mode',
    async (_path, page) => {
      setMode('disabled');
      const fetchSpy = vi.fn();
      vi.stubGlobal('fetch', fetchSpy);

      const html = await renderLayout(page());

      expect(html).toContain(BANNER_LABEL);
      expect(html).not.toMatch(/<form[\s>]/i);
      expect(html).not.toMatch(/<input[\s>]/i);
      expect(html).not.toMatch(/<button[\s>]/i);
      expect(html).not.toMatch(/href="[^"]*(checkout|billing|payment|stripe|subscribe)/i);
      expect(fetchSpy).not.toHaveBeenCalled();
    },
  );

  it.each(ROUTES)('%s makes no outbound request in any billing mode', async (_path, page) => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    for (const mode of [undefined, 'disabled', 'marketplace', 'stripe', 'invoice']) {
      setMode(mode);
      await renderLayout(page());
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
