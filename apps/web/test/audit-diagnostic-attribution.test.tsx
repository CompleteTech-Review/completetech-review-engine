import { JSDOM } from 'jsdom';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import AuditPage from '../app/dashboard-preview/audit/page';

async function render(params: Record<string, string | string[]> = {}) {
  return renderToStaticMarkup(await AuditPage({ searchParams: Promise.resolve(params) }));
}

function documentFor(html: string) {
  return new JSDOM(html).window.document;
}

describe('audit diagnostic attribution', () => {
  it('distinguishes delivery identity by app and links redelivery references to their detail', async () => {
    const doc = documentFor(await render());
    const deliveryLinks = [...doc.querySelectorAll('a[href^="#delivery-"]')];
    expect(deliveryLinks).toHaveLength(3);
    const ids = deliveryLinks.map((link) => link.getAttribute('href')!.slice(1));
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(doc.getElementById(id)).not.toBeNull();

    const sharedIdLinks = deliveryLinks.filter((link) =>
      link.textContent?.includes('delivery-example-101'),
    );
    expect(sharedIdLinks).toHaveLength(3);
    expect(new Set(sharedIdLinks.map((link) => link.getAttribute('href'))).size).toBe(3);
    expect(doc.body.textContent).toContain('Redelivery');
  });

  it('links run-only failures and renders unavailable attribution without a fragment link', async () => {
    const doc = documentFor(await render());
    const runOnly = [...doc.querySelectorAll('tr')].find((row) =>
      row.textContent?.includes('review.failed'),
    )!;
    expect(runOnly.querySelector('a[href^="#run-"]')).not.toBeNull();
    expect(runOnly.querySelector('a[href^="#delivery-"]')).toBeNull();

    const unattributed = [...doc.querySelectorAll('tr')].find((row) =>
      row.textContent?.includes('secret.access.attempted'),
    )!;
    expect(unattributed.textContent).toContain('Unavailable');
    expect(unattributed.querySelector('a[href^="#"]')).toBeNull();
  });

  it('renders details only for filtered events and keeps all fragment links resolvable', async () => {
    const doc = documentFor(await render({ actor: 'sam' }));
    for (const link of doc.querySelectorAll('a[href^="#"]')) {
      expect(doc.getElementById(link.getAttribute('href')!.slice(1))).not.toBeNull();
    }
    expect(doc.body.textContent).toContain('delivery-example-101');
    expect(doc.body.textContent).not.toContain('run-example-201');
    expect(doc.body.textContent).not.toContain('delivery-example-103');

    const empty = documentFor(await render({ action: 'review.failed', repository: 'harbor' }));
    expect(empty.body.textContent).toContain('No example events match');
    expect(empty.querySelector('a[href^="#"]')).toBeNull();
    expect(empty.querySelector('[id^="delivery-"]')).toBeNull();
    expect(empty.querySelector('[id^="run-"]')).toBeNull();
  });

  it('preserves the half-open time window and excludes raw or sensitive fixture fields', async () => {
    const start = await render({
      from: '2026-01-02T10:00:00.000Z',
      to: '2026-01-02T10:00:00.001Z',
    });
    expect(start).toContain('delivery-example-101');
    expect(await render({ to: '2026-01-02T10:00:00.000Z' })).not.toContain('event-example-1</td>');
    const html = await render();
    expect(html).not.toMatch(/RAW_(?:DETAILS|PAYLOAD|ACTOR_SECRET|EXCEPTION)_SENTINEL/);
    expect(html).toContain('Example data only');
    expect(html).toContain('read-only');
  });
});
