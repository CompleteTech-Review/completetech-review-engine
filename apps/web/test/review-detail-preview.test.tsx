import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import DashboardPreview from '../app/dashboard-preview/page';
import ReviewPage from '../app/dashboard-preview/review/page';

function readDesignDoc(fileName: string) {
  return readFileSync(new URL(`../../../docs/design/${fileName}`, import.meta.url), 'utf8').replace(
    /\s+/g,
    ' ',
  );
}

async function dashboard(tenant?: string | string[]) {
  return renderToStaticMarkup(
    await DashboardPreview({
      searchParams: Promise.resolve(tenant === undefined ? {} : { tenant }),
    }),
  );
}

describe('review detail preview', () => {
  it.each(['north', 'south'])('links the selected %s example to the review', async (tenant) => {
    const html = await dashboard(tenant);
    expect(html).toContain('href="/dashboard-preview/review"');
    expect(html).toContain('View fictional review details');
  });

  it.each([undefined, 'unknown', ['north', 'south']])(
    'does not offer a review link for an absent or invalid selection',
    async (tenant) => {
      const html = await dashboard(tenant);
      expect(html).toContain('Select an example tenant.');
      expect(html).not.toContain('href="/dashboard-preview/review"');
    },
  );

  it('composes partial results for one stale fictional review', () => {
    const html = renderToStaticMarkup(<ReviewPage />);
    expect(html).toContain('Example data only');
    expect(html).toContain('Stale results');
    expect(html).toContain('previous head');
    expect(html).toContain('def5678');
    expect(html).toContain('Workflow stages');
    expect(html).toContain('Security (security)');
    expect(html).toContain('Quality (quality)');
    expect(html).toContain('Model steps');
    expect(html).toContain('Security model');
    expect(html).toContain('Quality model');
    expect(html).toContain('Review outcomes');
    expect(html.indexOf('Check an authorization boundary')).toBeLessThan(
      html.indexOf('Consider clearer naming'),
    );
    expect(html).toContain('42 review units');
    expect(html).toContain('USD 1.250000');
    expect(html).toContain('Unavailable');
    expect(html).toContain('Not available');
  });

  it('keeps component design docs aligned with the mounted preview route', () => {
    const outcomesDoc = readDesignDoc('review-outcomes-fixture.md');
    expect(outcomesDoc).not.toMatch(/does not yet mount/i);
    expect(outcomesDoc).toMatch(
      /`\/dashboard-preview\/review` mounts `ReviewOutcomes` with synthetic data \(`actualMicros: null`\)/,
    );
    expect(outcomesDoc).toMatch(
      /authorized live review view and obtaining real quote and cost data remain future work/i,
    );

    const agentDoc = readDesignDoc('review-agent-stages.md');
    expect(agentDoc).toMatch(
      /`\/dashboard-preview\/review` mounts `AgentStages` with synthetic data/,
    );
    expect(agentDoc).toMatch(/does not connect to live reviews or provide rerun controls/i);
  });
});
