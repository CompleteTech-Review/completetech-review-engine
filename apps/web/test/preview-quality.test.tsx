import { JSDOM } from 'jsdom';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import QualityPage from '../app/dashboard-preview/quality/page';

describe('quality preview', () => {
  const html = renderToStaticMarkup(<QualityPage />);

  it('identifies example data and provides accessible navigation', () => {
    expect(html).toContain('<h1>Review quality preview</h1>');
    expect(html).toContain('Example data only');
    expect(html).toContain('href="/dashboard-preview"');
    expect(html).toContain('Return to dashboard preview');
  });

  it('shows chronological observations separately for model revisions and presets', () => {
    expect(html).toContain('Standard · Atlas · revision 1');
    expect(html).toContain('Standard · Atlas · revision 2');
    expect(html).toContain('Focused · Atlas · revision 1');
    const first = html.indexOf('2026-01-01');
    const second = html.indexOf('2026-02-01');
    expect(first).toBeGreaterThan(-1);
    expect(second).toBeGreaterThan(first);
    expect(html).toContain('Security');
    expect(html).toContain('Precision');
    expect(html).toContain('Acceptance');
    expect(html).toContain('Comments per pull request');
    expect(html).toContain('False-block rate');
    expect(html).toContain('80.0% (8 / 10 findings)');
    expect(html).toContain('1.5 (3 / 2 pull requests)');
  });

  it('labels zero denominators unavailable with their sample sizes', () => {
    expect(html).toContain('Unavailable (0 / 0 findings)');
    expect(html).toContain('Unavailable (0 / 0 pull requests)');
    expect(html).toContain('Unavailable (0 / 0 clean cases)');
    expect(html).not.toContain('NaN');
    expect(html).not.toContain('Infinity');
  });

  it('shows accessible per-agent series with separate attribution and ordered observations', () => {
    const document = new JSDOM(html).window.document;
    const tables = [...document.querySelectorAll('table')];
    const securityV1 = tables.find((table) =>
      table.caption?.textContent?.includes(
        'Agent security-reviewer, Preset Standard, Provider Northstar, Model Atlas, Revision 1',
      ),
    );
    const qualityV1 = tables.find((table) =>
      table.caption?.textContent?.includes(
        'Agent quality-reviewer, Preset Standard, Provider Northstar, Model Atlas, Revision 1',
      ),
    );
    const incomplete = tables.find((table) =>
      table.caption?.textContent?.includes('Preset Unavailable, Provider Unavailable'),
    );

    expect(document.querySelector('#agent-series')?.textContent).toBe('Per-agent precision series');
    expect(securityV1).toBeDefined();
    expect(qualityV1).toBeDefined();
    expect(tables.some((table) => table.caption?.textContent?.includes('Revision 2'))).toBe(true);
    expect(incomplete?.caption?.textContent).toContain('Model Atlas, Revision Unavailable');
    expect(
      [...(securityV1?.querySelectorAll('tbody tr') ?? [])].map(
        (row) => row.querySelector('th')?.textContent,
      ),
    ).toEqual(['2026-02-01T00:00:00Z']);
    expect(qualityV1?.textContent).toContain('2026-01-01T00:00:00Z');
    expect(qualityV1?.textContent).toContain('2026-02-01T00:00:00Z');
    expect(qualityV1?.textContent?.indexOf('2026-01-01')).toBeLessThan(
      qualityV1?.textContent?.indexOf('2026-02-01') ?? -1,
    );
    expect(qualityV1?.querySelector('thead')?.textContent).toContain('Accepted');
    expect(qualityV1?.querySelector('thead')?.textContent).toContain('Rejected');
    expect(qualityV1?.querySelector('thead')?.textContent).toContain('Undetermined');
    expect(
      [
        ...((securityV1?.querySelectorAll('tbody tr') ?? [])[0]?.querySelectorAll('th, td') ?? []),
      ].map((cell) => cell.textContent),
    ).toEqual(['2026-02-01T00:00:00Z', '0', '0', '2', 'Unavailable']);
  });

  it('links each observation to its matching fictional results', () => {
    const document = new JSDOM(html).window.document;
    const reports: Record<string, string[]> = {
      'standard-v1-jan': [
        'Standard · Atlas · revision 1 · 2026-01-01',
        'Security: Precision 80.0% (8 / 10 findings); Acceptance 75.0% (6 / 8 findings)',
        'Quality: Precision 80.0% (4 / 5 findings); Acceptance 75.0% (3 / 4 findings)',
        'Comments per pull request: 1.5 (3 / 2 pull requests)',
        'False-block rate: 20.0% (1 / 5 clean cases)',
      ],
      'standard-v1-feb': [
        'Standard · Atlas · revision 1 · 2026-02-01',
        'Security: Precision 81.8% (9 / 11 findings); Acceptance 70.0% (7 / 10 findings)',
        'Comments per pull request: 1.3 (4 / 3 pull requests)',
        'False-block rate: 12.5% (1 / 8 clean cases)',
      ],
      'standard-v2-feb': [
        'Standard · Atlas · revision 2 · 2026-02-01',
        'Security: Precision Unavailable (0 / 0 findings); Acceptance Unavailable (0 / 0 findings)',
        'Comments per pull request: Unavailable (0 / 0 pull requests)',
        'False-block rate: Unavailable (0 / 0 clean cases)',
        'Metrics with an empty sample are unavailable because their denominator is zero.',
      ],
      'focused-v1-feb': [
        'Focused · Atlas · revision 1 · 2026-02-01',
        'Quality: Precision 83.3% (5 / 6 findings); Acceptance 80.0% (4 / 5 findings)',
        'Comments per pull request: 0.7 (2 / 3 pull requests)',
        'False-block rate: 0.0% (0 / 4 clean cases)',
      ],
    };
    const links = [...document.querySelectorAll<HTMLAnchorElement>('a[href^="#report-"]')];
    expect(links).toHaveLength(Object.keys(reports).length);
    for (const [id, expected] of Object.entries(reports)) {
      expect(links.filter((link) => link.hash === `#report-${id}`)).toHaveLength(1);
      const article = document.getElementById(`report-${id}`);
      expect(article?.tagName).toBe('ARTICLE');
      for (const result of expected) expect(article?.textContent).toContain(result);
    }
  });
});
