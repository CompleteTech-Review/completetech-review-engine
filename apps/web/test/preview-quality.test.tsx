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

  it('links each observation to an existing example report', () => {
    for (const id of ['standard-v1-jan', 'standard-v1-feb', 'standard-v2-feb', 'focused-v1-feb']) {
      expect(html).toContain(`href="#report-${id}"`);
      expect(html).toContain(`id="report-${id}"`);
    }
  });
});
