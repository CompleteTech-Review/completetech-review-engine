import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import DashboardPreview from '../app/dashboard-preview/page';

async function render(tenant?: string) {
  return renderToStaticMarkup(
    await DashboardPreview({
      searchParams: Promise.resolve(tenant === undefined ? {} : { tenant }),
    }),
  );
}

describe('dashboard preview semantics', () => {
  it('exposes a main heading and named tenant navigation with native links', async () => {
    const html = await render();
    expect(html).toMatch(/<main\b[^>]*>.*<h1>Dashboard preview<\/h1>/);
    expect(html).toMatch(/<nav aria-label="Example tenants"><ul>/);
    expect(html).toContain('<a href="/dashboard-preview?tenant=north">North (example)</a>');
    expect(html).toContain('<a href="/dashboard-preview?tenant=south">South (example)</a>');
    expect(html).toContain('<a href="/">Return home</a>');
    expect(html).not.toContain('aria-current=');
  });

  it.each(['north', 'south'])('marks only the selected %s link current', async (tenant) => {
    const html = await render(tenant);
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    expect(html).toContain(`aria-current="page" href="/dashboard-preview?tenant=${tenant}"`);
  });
});
