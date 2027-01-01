import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import FindingPage from '../app/dashboard-preview/finding/page';
import { ReviewOutcomes } from '../app/dashboard-preview/review/review-outcomes';

async function render(id?: string | string[]) {
  return renderToStaticMarkup(
    await FindingPage({ searchParams: Promise.resolve(id === undefined ? {} : { id }) }),
  );
}

describe('finding preview', () => {
  it('links each review finding to its exact fixture ID', () => {
    const html = renderToStaticMarkup(<ReviewOutcomes />);
    expect(html).toContain('href="/dashboard-preview/finding?id=example-1"');
    expect(html).toContain('href="/dashboard-preview/finding?id=example-2"');
  });

  it.each(['example-1', 'example-2'])(
    'shows the stale and partial review on direct entry to %s',
    async (id) => {
      const html = await render(id);
      expect(html).toContain('Current head: <code>abc1234</code>');
      expect(html).toContain('Reviewed head: <code>def5678</code>');
      expect(html).toContain('Stale results');
      expect(html).toContain('partial results for the reviewed head');
    },
  );

  it('renders the selected fictional finding and its evidence as escaped text', async () => {
    const html = await render('example-1');
    for (const text of [
      'Example data only',
      'Check an authorization boundary',
      'src/access.ts',
      '42',
      'Reviewed commit',
      'def5678000000000000000000000000000000000',
      'Evidence level',
      'Static tool (static_tool)',
      'Reproducibility',
      'Not reproduced (static tool output only)',
      'Reviewer assessments',
      'History',
      'Tool output',
      'Patch',
      'GitHub comment',
      'Return to review preview',
    ])
      expect(html).toContain(text);
    expect(html).toContain('&lt;script&gt;example&lt;/script&gt;');
    expect(html).not.toContain('<script>example</script>');
    expect(html).toContain('https://github.com/example/example/pull/1#discussion_r1');
  });

  it('shows unavailable evidence for the matching finding without borrowing details', async () => {
    const html = await render('example-2');
    expect(html).toContain('Consider clearer naming');
    expect(html).toContain('Evidence unavailable');
    expect(html).not.toContain('src/access.ts');
    expect(html).not.toContain('Check an authorization boundary');
  });

  it.each([undefined, '', 'example-1-extra', 'EXAMPLE-1', ['example-1', 'example-2']])(
    'rejects absent, unknown or ambiguous ID %s',
    async (id) => {
      const html = await render(id);
      expect(html).toContain('Requested example finding is unavailable');
      expect(html).not.toContain('Check an authorization boundary');
      expect(html).not.toContain('Consider clearer naming');
      expect(html).toContain('Return to review preview');
    },
  );
});
