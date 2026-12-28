import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import BillingPage from '../app/dashboard-preview/billing/page';
import { BillingExample, examples } from '../app/dashboard-preview/billing/examples';

describe('billing preview', () => {
  it('renders fictional plan, entitlements, usage, changes and dated ledger', () => {
    const html = renderToStaticMarkup(<BillingPage />);
    expect(html).toContain('<h1>Billing and usage preview</h1>');
    expect(html).toContain('Example data only');
    expect(html).toContain('Example team');
    expect(html).toContain('Current entitlements');
    expect(html).toContain('Reserved units');
    expect(html).toContain('Used units');
    expect(html).toContain('Remaining capacity');
    expect(html).toContain('Scheduled changes');
    expect(html).toContain('2027-02-01');
    expect(html).toContain('2027-01-15');
    expect(html).toContain('Usage ledger');
    expect(html).toContain('href="/dashboard-preview"');
    expect(html).not.toMatch(/<form|<button|payment succeeded/i);
  });

  it('shows exhausted capacity and a future downgrade without applying it early', () => {
    const html = renderToStaticMarkup(<BillingExample example={examples[1]!} />);
    expect(html).toContain('0 units remaining');
    expect(html).toContain('Example team');
    expect(html).toContain('Downgrade to Example starter on 2027-02-01');
  });

  it('does not turn missing usage into zero or calculate a balance', () => {
    const html = renderToStaticMarkup(<BillingExample example={examples[2]!} />);
    expect(html).toContain('Usage unavailable');
    expect(html).toContain('Remaining capacity unavailable');
    expect(html).not.toContain('units remaining');
  });

  it.each([
    [0, 'Billing disabled', 'No billing management destination'],
    [1, 'Hosted checkout', 'Hosted billing portal'],
    [2, 'GitHub Marketplace', 'GitHub Marketplace subscription settings'],
    [3, 'Enterprise invoice', 'Contact the enterprise billing team'],
  ])(
    'displays mode-specific inert management guidance for example %i',
    (index, mode, destination) => {
      const html = renderToStaticMarkup(<BillingExample example={examples[index]!} />);
      expect(html).toContain(mode);
      expect(html).toContain(destination);
      expect(html).not.toMatch(/<a\s|<form|<button/i);
    },
  );
});
