import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import BillingPage from '../app/dashboard-preview/billing/page';

function section(html: string, id: string): string {
  const match = html.match(
    new RegExp(`<section[^>]*aria-labelledby="mode-${id}"[^>]*>([\\s\\S]*?)</section>`),
  );
  expect(match).not.toBeNull();
  return match?.[1] ?? '';
}

describe('fictional Marketplace billing guidance', () => {
  it('distinguishes missing payment for a first purchase from a subscription change', () => {
    const html = renderToStaticMarkup(createElement(BillingPage));
    const purchase = section(html, 'marketplace-first-purchase-payment-missing');
    const change = section(html, 'marketplace-change-payment-missing');

    expect(purchase).toContain('First Marketplace purchase');
    expect(purchase).toContain('Payment details are missing');
    expect(purchase).toContain('Add payment details on GitHub to complete this purchase.');
    expect(change).toContain('Marketplace subscription change');
    expect(change).toContain('Add payment details on GitHub to complete this plan change.');
    expect(html).not.toMatch(/href="[^"]*(marketplace|purchase|subscribe|payment)/i);
  });

  it('shows the current allowance, scheduled target, and UTC date before a downgrade', () => {
    const html = renderToStaticMarkup(createElement(BillingPage));
    const before = section(html, 'marketplace-downgrade-before');
    const at = section(html, 'marketplace-downgrade-at');

    expect(before).toContain('Before scheduled downgrade');
    expect(before).toContain('Current allowance: 100 review units');
    expect(before).toContain('Scheduled target: Example starter, 50 review units');
    expect(before).toContain('2027-02-01 00:00 UTC');
    expect(at).toContain('At scheduled downgrade');
    expect(at).toContain('Effective plan: Example starter');
    expect(at).toContain('Current allowance: 50 review units');
  });

  it('removes a cancelled scheduled change and keeps the current allowance', () => {
    const html = renderToStaticMarkup(createElement(BillingPage));
    const cancelled = section(html, 'marketplace-downgrade-cancelled');

    expect(cancelled).toContain('Cancelled scheduled downgrade');
    expect(cancelled).toContain('No scheduled changes');
    expect(cancelled).toContain('Current allowance remains 100 review units.');
  });

  it('marks conflicting snapshot information unavailable', () => {
    const html = renderToStaticMarkup(createElement(BillingPage));
    const conflict = section(html, 'marketplace-conflicting-snapshots');

    expect(conflict).toContain('Marketplace snapshots conflict');
    expect(conflict).toContain('Scheduled change information unavailable');
  });

  it('keeps missing usage unavailable and all Marketplace examples inert', () => {
    const html = renderToStaticMarkup(createElement(BillingPage));

    expect(html).toContain('Usage unavailable');
    expect(html).toContain('Remaining capacity unavailable');
    expect(html).not.toMatch(/<form|<input|<button/i);
    expect(html).not.toMatch(/href="[^"]*(marketplace|purchase|subscribe|payment)/i);
    expect(html).not.toMatch(/fetch\(|payment succeeded/i);
  });
});
