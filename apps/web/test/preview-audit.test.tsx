import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import AuditPage from '../app/dashboard-preview/audit/page';

async function render(params: Record<string, string | string[]> = {}) {
  return renderToStaticMarkup(await AuditPage({ searchParams: Promise.resolve(params) }));
}

describe('audit preview', () => {
  it('renders fictional events, scoped details, and a return link without raw fields or actions', async () => {
    const html = await render();
    expect(html).toContain('Example data only');
    expect(html).toContain('<h1>Audit and diagnostics preview</h1>');
    expect(html).toContain('href="/dashboard-preview"');
    expect(html).toContain('href="#delivery-app-orchard-delivery-example-101-original"');
    expect(html).toContain('id="delivery-app-orchard-delivery-example-101-original"');
    expect(html).toContain('href="#run-run-example-201"');
    expect(html).toContain('id="run-run-example-201"');
    expect(html).not.toContain('RAW_DETAILS_SENTINEL');
    expect(html).not.toContain('RAW_PAYLOAD_SENTINEL');
    expect(html).not.toMatch(/<button[^>]*>\s*(retry|export)/i);
  });

  it('combines actor, action, repository and time filters and scopes detail sections', async () => {
    const html = await render({
      actor: 'alex',
      action: 'delivery.failed',
      repository: 'orchard',
      from: '2026-01-02T10:00:00.000Z',
      to: '2026-01-02T11:00:00.000Z',
    });
    expect(html).toContain('delivery-example-101');
    expect(html).toContain('run-example-201');
    expect(html).not.toContain('app-harbor');
    expect(html).not.toContain('run-example-202');
  });

  it('uses inclusive start and exclusive end boundaries', async () => {
    expect(
      await render({ from: '2026-01-02T10:00:00.000Z', to: '2026-01-02T10:00:00.001Z' }),
    ).toContain('delivery-example-101');
    expect(await render({ to: '2026-01-02T10:00:00.000Z' })).not.toContain('delivery-example-101');
    expect(await render({ from: '2026-01-02T10:00:00.001Z' })).not.toContain(
      'event-example-1</td>',
    );
  });

  it('shows an empty result without unrelated detail sections', async () => {
    const html = await render({ action: 'review.failed', repository: 'harbor' });
    expect(html).toContain('No example events match');
    expect(html).not.toContain('id="delivery-app-orchard-delivery-example-101-original"');
    expect(html).not.toContain('id="run-run-example-203"');
  });

  it.each([
    { actor: ['alex', 'sam'] },
    { action: ['delivery.failed'] },
    { repository: 'unknown' },
    { from: 'not-a-date' },
    { to: '2026-02-30T10:00:00.000Z' },
    { from: '2026-01-02T11:00:00.000Z', to: '2026-01-02T10:00:00.000Z' },
  ])('rejects invalid or ambiguous filters %s', async (params) => {
    const html = await render(params);
    expect(html).toContain('Invalid filters');
    expect(html).not.toContain('id="delivery-app-orchard-delivery-example-101-original"');
    expect(html).not.toContain('id="run-run-example-203"');
  });
});
