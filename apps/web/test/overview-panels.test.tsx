import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  ExampleOverviewPanels,
  UnavailableOverviewPanels,
} from '../app/dashboard-preview/overview-panels';

describe('organization overview panels', () => {
  it('labels the example and shows all spend and provider coverage values', () => {
    const html = renderToStaticMarkup(<ExampleOverviewPanels />);
    expect(html).toContain('Fictional example');
    expect(html).toContain('Committed');
    expect(html).toContain('$12.00');
    expect(html).toContain('Reserved');
    expect(html).toContain('$4.00');
    expect(html).toContain('Actual');
    expect(html).toContain('$9.00');
    expect(html).toContain('Provider health');
    expect(html).toContain('Degraded');
    expect(html).toContain('Model coverage');
    expect(html).toContain('Unavailable');
  });

  it('does not present example values as live organization data', () => {
    const html = renderToStaticMarkup(<UnavailableOverviewPanels />);
    expect(html).toContain('Spend data is unavailable');
    expect(html).toContain('Provider health and model coverage data is unavailable');
    expect(html).not.toContain('$12.00');
    expect(html).not.toContain('Degraded');
  });
});
