import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import DashboardPreview from '../app/dashboard-preview/page';

describe('dashboard preview', () => {
  it('selects only a listed example and labels the data', async () => {
    const html = renderToStaticMarkup(
      await DashboardPreview({ searchParams: Promise.resolve({ tenant: 'north' }) }),
    );
    expect(html).toContain('Example data only');
    expect(html).toContain('Selected: North (example)');
    expect(html).toContain('aria-current="page"');
  });

  it.each(['unknown', ['north', 'south']])('does not select an invalid value', async (tenant) => {
    const html = renderToStaticMarkup(
      await DashboardPreview({ searchParams: Promise.resolve({ tenant }) }),
    );
    expect(html).toContain('Select an example tenant.');
    expect(html).not.toContain('aria-current');
  });
});
