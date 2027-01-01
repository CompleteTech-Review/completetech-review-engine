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
  uniqueMatchingSeriesObservation,
  uniqueSeriesObservation,
} from '../app/dashboard-preview/quality/series-reference';

const formatPrecision = (value: number | null) =>
  value === null ? 'Unavailable' : `${(value * 100).toFixed(1)}%`;

function expectFindingAndAgentLinksReadable(doc: Document, agentId: string, findingId: string) {
  const agentHref = `#agent-${encodeURIComponent(agentId)}`;
  const agentLink = doc.querySelector(`a[href="${agentHref}"]`);
  expect(agentLink?.textContent).toContain(`${agentId} agent details`);
  expect(doc.getElementById(`agent-${encodeURIComponent(agentId)}`)).not.toBeNull();

  const findingLink = [...doc.querySelectorAll('a[href^="#finding-"]')].find((candidate) =>
    candidate.textContent?.includes(`Finding ${findingId}`),
  );
  const findingHref = findingLink?.getAttribute('href');
  expect(findingHref).toMatch(/^#finding-/);
  const findingArticle = findingHref ? doc.getElementById(findingHref.slice(1)) : null;
  expect(findingArticle?.textContent).toContain(`Finding ${findingId}:`);
}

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

  it('follows every built-in trend link to matching rendered observation values and preserves agent links', () => {
    const trendDocument = new JSDOM(renderToStaticMarkup(<QualityPage />)).window.document;
    const alertDocument = new JSDOM(renderToStaticMarkup(<QualityAlerts />)).window.document;
    const links = [...alertDocument.querySelectorAll('a[href^="/dashboard-preview/quality#"]')];

    expect(links).toHaveLength(qualityAlertsFixture.alerts.length);
    for (const alert of qualityAlertsFixture.alerts) {
      const id = agentObservationId(alert.current);
      const link = links.find((candidate) => candidate.getAttribute('href')?.endsWith(`#${id}`));
      expect(link).toBeDefined();

      const row = trendDocument.getElementById(id);
      expect([...(row?.querySelectorAll('th, td') ?? [])].map((cell) => cell.textContent)).toEqual([
        alert.current.asOf,
        String(alert.current.accepted),
        String(alert.current.rejected),
        String(alert.current.undetermined),
        formatPrecision(alert.current.precision),
      ]);

      const agentHref = `#agent-${encodeURIComponent(alert.current.agentId)}`;
      expect(alertDocument.querySelector(`a[href="${agentHref}"]`)).not.toBeNull();
      expect(
        alertDocument.getElementById(`agent-${encodeURIComponent(alert.current.agentId)}`),
      ).not.toBeNull();
    }
  });

  it('omits trend links for same rate with different denominators while keeping alert and finding details readable', () => {
    const base = qualityAlertsFixture.alerts[0]!;
    const data: PreviewData = {
      alerts: [
        {
          ...base,
          current: {
            ...base.current,
            findings: 22,
            accepted: 10,
            rejected: 10,
            undetermined: 2,
            precision: 0.5,
          },
        },
      ],
      incomplete: [],
      findings: qualityAlertsFixture.findings ?? [],
    };
    const doc = new JSDOM(renderToStaticMarkup(<QualityAlerts data={data} />)).window.document;
    expect(doc.querySelectorAll('a[href^="/dashboard-preview/quality#"]')).toHaveLength(0);
    expect(doc.body.textContent).toContain('22 findings: 10 accepted, 10 rejected, 2 undetermined');
    expectFindingAndAgentLinksReadable(doc, base.current.agentId, 'example-1');
  });

  it('omits trend links when undetermined counts differ even with matching precision', () => {
    const base = qualityAlertsFixture.alerts[0]!;
    const data: PreviewData = {
      alerts: [
        {
          ...base,
          current: {
            ...base.current,
            findings: 13,
            accepted: 5,
            rejected: 5,
            undetermined: 3,
            precision: 0.5,
          },
        },
        {
          ...base,
          current: {
            ...base.current,
            findings: 12,
            accepted: 5,
            rejected: 5,
            undetermined: 3,
            precision: 0.5,
          },
        },
      ],
      incomplete: [],
      findings: qualityAlertsFixture.findings ?? [],
    };
    const doc = new JSDOM(renderToStaticMarkup(<QualityAlerts data={data} />)).window.document;
    expect(doc.querySelectorAll('a[href^="/dashboard-preview/quality#"]')).toHaveLength(0);
    expect(doc.body.textContent).toContain('13 findings: 5 accepted, 5 rejected, 3 undetermined');
    expect(doc.body.textContent).toContain('12 findings: 5 accepted, 5 rejected, 3 undetermined');
    expectFindingAndAgentLinksReadable(doc, base.current.agentId, 'example-1');
  });

  it('distinguishes zero from null precision and rejects mismatched findings or verdict counts', () => {
    const base = seriesObservations[1]!;
    const zeroPrecision = {
      ...base,
      findings: 2,
      accepted: 0,
      rejected: 1,
      undetermined: 1,
      precision: 0,
    };
    const nullPrecision = { ...zeroPrecision, precision: null };

    expect(uniqueMatchingSeriesObservation([zeroPrecision], zeroPrecision)).toEqual(zeroPrecision);
    expect(uniqueMatchingSeriesObservation([zeroPrecision], nullPrecision)).toBeUndefined();
    expect(uniqueMatchingSeriesObservation([nullPrecision], zeroPrecision)).toBeUndefined();
    expect(uniqueMatchingSeriesObservation([nullPrecision], nullPrecision)).toEqual(nullPrecision);

    expect(
      uniqueMatchingSeriesObservation([base], { ...base, findings: base.findings + 1 }),
    ).toBeUndefined();
    expect(
      uniqueMatchingSeriesObservation([base], { ...base, accepted: base.accepted + 1 }),
    ).toBeUndefined();
    expect(
      uniqueMatchingSeriesObservation([base], { ...base, rejected: base.rejected + 1 }),
    ).toBeUndefined();
    expect(
      uniqueMatchingSeriesObservation([base], { ...base, undetermined: base.undetermined + 1 }),
    ).toBeUndefined();

    const alert = qualityAlertsFixture.alerts[0]!;
    const doc = new JSDOM(
      renderToStaticMarkup(
        <QualityAlerts
          data={{
            alerts: [{ ...alert, current: { ...alert.current, precision: null } }],
            incomplete: [],
            findings: qualityAlertsFixture.findings ?? [],
          }}
        />,
      ),
    ).window.document;
    expect(doc.querySelectorAll('a[href^="/dashboard-preview/quality#"]')).toHaveLength(0);
    expect(doc.body.textContent).toContain('Precision: Unavailable');
    expectFindingAndAgentLinksReadable(doc, alert.current.agentId, 'example-1');
  });

  it('rejects duplicate identities even when only one entry matches evidence', () => {
    const base = seriesObservations[1]!;
    const altered = { ...base, accepted: 4, rejected: 6 };
    expect(uniqueMatchingSeriesObservation([altered, base], base)).toBeUndefined();
    expect(uniqueMatchingSeriesObservation([base, altered], base)).toBeUndefined();
    expect(uniqueMatchingSeriesObservation([base, base], base)).toBeUndefined();
  });

  it('omits trend links for adjacent model revisions while preserving affected-agent links', () => {
    const securityAlert = qualityAlertsFixture.alerts[0]!;
    const qualityAlert = qualityAlertsFixture.alerts[2]!;
    const data: PreviewData = {
      alerts: [
        { ...securityAlert, current: { ...securityAlert.current, modelRevision: 'v2' } },
        { ...qualityAlert, current: { ...qualityAlert.current, modelRevision: 'v1' } },
      ],
      incomplete: [],
    };
    const doc = new JSDOM(renderToStaticMarkup(<QualityAlerts data={data} />)).window.document;
    expect(doc.querySelectorAll('a[href^="/dashboard-preview/quality#"]')).toHaveLength(0);
    expect(doc.querySelector('a[href="#agent-security"]')).not.toBeNull();
    expect(doc.querySelector('a[href="#agent-quality"]')).not.toBeNull();
    expect(doc.getElementById('agent-security')).not.toBeNull();
    expect(doc.getElementById('agent-quality')).not.toBeNull();
  });
});
