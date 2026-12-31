import { JSDOM } from 'jsdom';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import QualityPage from '../app/dashboard-preview/quality/page';
import {
  QualityAlerts,
  qualityAlertsFixture,
  type PreviewData,
} from '../app/dashboard-preview/quality-alerts/quality-alerts';
import {
  agentObservationId,
  seriesObservations,
  uniqueSeriesObservation,
} from '../app/dashboard-preview/quality/series-reference';

describe('quality alert links to per-agent trend observations', () => {
  it('renders matching destination IDs and accessible links for the complete identity', () => {
    const trendDocument = new JSDOM(renderToStaticMarkup(<QualityPage />)).window.document;
    const alertDocument = new JSDOM(renderToStaticMarkup(<QualityAlerts />)).window.document;
    const alert = qualityAlertsFixture.alerts[0]!;
    const id = agentObservationId(alert.current);
    const link = [...alertDocument.querySelectorAll('a[href^="/dashboard-preview/quality#"]')].find(
      (candidate) => candidate.getAttribute('href')?.endsWith(`#${id}`),
    );

    expect(trendDocument.getElementById(id)?.textContent).toContain(alert.current.asOf);
    expect(link?.textContent).toContain(
      'security default example-provider example-model revision v1',
    );
    expect(link?.textContent).toContain(alert.current.asOf);
  });

  it('distinguishes a second model sharing the same agent', () => {
    const doc = new JSDOM(renderToStaticMarkup(<QualityAlerts />)).window.document;
    const links = [...doc.querySelectorAll('a[href^="/dashboard-preview/quality#"]')];
    const securityLinks = links.filter((link) => link.textContent?.includes('security'));
    expect(securityLinks).toHaveLength(2);
    expect(securityLinks[0]?.getAttribute('href')).not.toBe(securityLinks[1]?.getAttribute('href'));
    expect(securityLinks.map((link) => link.textContent)).toEqual(
      expect.arrayContaining([
        expect.stringContaining('example-model revision v1'),
        expect.stringContaining('example-model-plus revision v1'),
      ]),
    );
  });

  it('omits links for missing dimensions and unavailable observation times', () => {
    const alert = qualityAlertsFixture.alerts[0]!;
    const data: PreviewData = {
      alerts: [
        { ...alert, current: { ...alert.current, preset: null } },
        {
          ...alert,
          current: { ...alert.current, asOf: '2026-04-01T00:00:00Z' },
        },
      ],
      incomplete: [],
    };
    const doc = new JSDOM(renderToStaticMarkup(<QualityAlerts data={data} />)).window.document;
    expect(doc.querySelectorAll('a[href^="/dashboard-preview/quality#"]')).toHaveLength(0);
  });

  it('rejects ambiguous matches and preserves zero verdict counts', () => {
    const point = seriesObservations[1]!;
    expect(uniqueSeriesObservation([point, point], point)).toBeUndefined();
    const html = renderToStaticMarkup(<QualityPage />);
    const doc = new JSDOM(html).window.document;
    const zeroVerdicts = doc.getElementById(
      agentObservationId({
        agentId: 'security-reviewer',
        preset: 'Standard',
        provider: 'Northstar',
        model: 'Atlas',
        modelRevision: '1',
        asOf: '2026-02-01T00:00:00Z',
      }),
    );
    expect(
      [...(zeroVerdicts?.querySelectorAll('th, td') ?? [])].map((cell) => cell.textContent),
    ).toEqual(['2026-02-01T00:00:00Z', '0', '0', '2', 'Unavailable']);
  });
});
