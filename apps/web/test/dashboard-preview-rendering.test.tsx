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

// String checks do not prove landmarks, roles, visibility, or nesting.
describe('dashboard preview rendering', () => {
  it.each([
    { tenant: undefined, current: '' },
    { tenant: 'north', current: 'north' },
    { tenant: 'south', current: 'south' },
  ])(
    'renders heading and link targets with current tenant $current',
    async ({ tenant, current }) => {
      const html = await render(tenant);
      expect(html).toContain('<h1>Dashboard preview</h1>');
      for (const [id, name] of [
        ['north', 'North (example)'],
        ['south', 'South (example)'],
      ]) {
        const attribute = id === current ? ' aria-current="page"' : '';
        expect(html).toContain(`<a${attribute} href="/dashboard-preview?tenant=${id}">${name}</a>`);
      }
      expect(html).toContain('<a href="/">Return home</a>');
      expect(html.match(/aria-current=/g) ?? []).toHaveLength(current ? 1 : 0);
    },
  );
});
