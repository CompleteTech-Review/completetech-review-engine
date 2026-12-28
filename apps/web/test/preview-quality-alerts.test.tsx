import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import QualityAlertsPage from '../app/dashboard-preview/quality-alerts/page';
import {
  QualityAlerts,
  qualityAlertsFixture,
} from '../app/dashboard-preview/quality-alerts/quality-alerts';

describe('quality alerts preview', () => {
  it('renders example candidates with observations and links to the right agents', () => {
    const html = renderToStaticMarkup(<QualityAlertsPage />);
    expect(html).toContain('Example data only');
    expect(html).toContain('href="/dashboard-preview"');
    expect(html).toContain('2026-01-01T00:00:00Z');
    expect(html).toContain('2026-02-01T00:00:00Z');
    expect(html).toContain('80.0%');
    expect(html).toContain('50.0%');
    expect(html).toContain('30.0 percentage points');
    expect(html).toContain('8 accepted, 2 rejected, 2 undetermined');
    expect(html).toContain('default');
    expect(html).toContain('example-model');
    for (const id of ['security', 'quality']) {
      expect(html).toContain(`href="#agent-${id}"`);
      expect(html).toContain(`id="agent-${id}"`);
    }
  });

  it('renders no alerts without suggesting incomplete data is healthy', () => {
    const html = renderToStaticMarkup(
      <QualityAlerts data={{ alerts: [], incomplete: qualityAlertsFixture.incomplete }} />,
    );
    expect(html).toContain('No example alerts');
    expect(html).toContain('Incomplete observation');
    expect(html).toContain('Unavailable');
    expect(html).not.toContain('percentage points');
  });

  it('shows missing dimensions and null precision as unavailable', () => {
    const html = renderToStaticMarkup(
      <QualityAlerts data={{ alerts: [], incomplete: qualityAlertsFixture.incomplete }} />,
    );
    expect(html).toContain('Preset: Unavailable');
    expect(html).toContain('Model: Unavailable');
    expect(html).toContain('Precision: Unavailable');
    expect(html).toContain('0 accepted, 0 rejected, 3 undetermined');
  });
});
