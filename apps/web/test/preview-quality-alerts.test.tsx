import { JSDOM } from 'jsdom';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import QualityAlertsPage from '../app/dashboard-preview/quality-alerts/page';
import {
  QualityAlerts,
  qualityAlertsFixture,
  type Candidate,
  type FindingDetail,
  type PreviewData,
} from '../app/dashboard-preview/quality-alerts/quality-alerts';

function parseHtml(html: string) {
  return new JSDOM(html).window.document;
}

function assertUniqueIdsAndResolvableLinks(doc: Document) {
  const ids = [...doc.querySelectorAll('[id]')].map((el) => el.id);
  expect(new Set(ids).size).toBe(ids.length);

  const links = [...doc.querySelectorAll('a[href^="#"]')];
  expect(links.length).toBeGreaterThan(0);
  for (const link of links) {
    const href = link.getAttribute('href');
    expect(href).toMatch(/^#.+/);
    const targetId = href!.slice(1);
    expect(doc.getElementById(targetId)).not.toBeNull();
  }
}

describe('quality alerts preview', () => {
  it('renders example candidates with observations and links to the right agents and findings', () => {
    const html = renderToStaticMarkup(<QualityAlertsPage />);
    expect(html).toContain('Example data only');
    expect(html).toContain('href="/dashboard-preview"');
    expect(html).toContain('2026-01-01T00:00:00Z');
    expect(html).toContain('2026-02-01T00:00:00Z');
    expect(html).toContain('80.0%');
    expect(html).toContain('50.0%');
    expect(html).toContain('30.0 percentage points');
    expect(html).toContain('88.9%');
    expect(html).toContain('75.0%');
    expect(html).toContain('13.9 percentage points');
    expect(html).toContain('8 accepted, 2 rejected, 2 undetermined');
    expect(html).toContain('default');
    expect(html).toContain('example-model');
    for (const id of ['security', 'quality']) {
      expect(html).toContain(`href="#agent-${id}"`);
      expect(html).toContain(`id="agent-${id}"`);
    }

    const doc = parseHtml(html);
    assertUniqueIdsAndResolvableLinks(doc);

    const findingLinks = [...doc.querySelectorAll('a[href^="#finding-"]')];
    expect(findingLinks.length).toBeGreaterThanOrEqual(2);
    for (const findingId of ['example-1', 'example-2']) {
      const matchingLinks = findingLinks.filter((el) => el.textContent?.includes(findingId));
      expect(matchingLinks.length).toBeGreaterThanOrEqual(1);
      const targetId = matchingLinks[0]!.getAttribute('href')!.slice(1);
      const target = doc.getElementById(targetId);
      expect(target).not.toBeNull();
      expect(target!.textContent).toContain(findingId);
    }

    const example1Link = findingLinks.find((el) => el.textContent?.includes('example-1'))!;
    const example1Target = doc.getElementById(example1Link.getAttribute('href')!.slice(1))!;
    expect(example1Target.textContent).toContain('security');
    expect(example1Target.textContent).toContain('Revision: v1');
    expect(example1Target.textContent).toContain('2026-02-01T00:00:00Z');

    const example2Link = findingLinks.find((el) => el.textContent?.includes('example-2'))!;
    const example2Target = doc.getElementById(example2Link.getAttribute('href')!.slice(1))!;
    expect(example2Target.textContent).toContain('quality');
    expect(example2Target.textContent).toContain('Revision: v2');
    expect(example2Target.textContent).toContain('2026-02-01T00:00:00Z');
  });

  it('links the same finding ID separately under different model revisions', () => {
    const base = {
      agentId: 'security',
      preset: 'default',
      provider: 'example-provider',
      model: 'example-model',
    };
    const alerts: Candidate[] = [
      {
        previous: {
          ...base,
          modelRevision: 'v1',
          asOf: '2026-01-01T00:00:00Z',
          findings: 10,
          accepted: 8,
          rejected: 2,
          undetermined: 0,
          precision: 0.8,
        },
        current: {
          ...base,
          modelRevision: 'v1',
          asOf: '2026-02-01T00:00:00Z',
          findings: 10,
          accepted: 5,
          rejected: 5,
          undetermined: 0,
          precision: 0.5,
        },
        drop: 0.3,
        findingIds: ['shared-1'],
      },
      {
        previous: {
          ...base,
          modelRevision: 'v2',
          asOf: '2026-01-01T00:00:00Z',
          findings: 10,
          accepted: 9,
          rejected: 1,
          undetermined: 0,
          precision: 0.9,
        },
        current: {
          ...base,
          modelRevision: 'v2',
          asOf: '2026-02-01T00:00:00Z',
          findings: 10,
          accepted: 6,
          rejected: 4,
          undetermined: 0,
          precision: 0.6,
        },
        drop: 0.3,
        findingIds: ['shared-1'],
      },
    ];
    const findings: FindingDetail[] = [
      {
        ...base,
        modelRevision: 'v1',
        asOf: '2026-02-01T00:00:00Z',
        findingId: 'shared-1',
        title: 'Example v1 record',
        outcome: 'rejected',
        summary: 'Fictional finding captured on revision v1.',
      },
      {
        ...base,
        modelRevision: 'v2',
        asOf: '2026-02-01T00:00:00Z',
        findingId: 'shared-1',
        title: 'Example v2 record',
        outcome: 'rejected',
        summary: 'Fictional finding captured on revision v2.',
      },
    ];

    const html = renderToStaticMarkup(
      <QualityAlerts data={{ alerts, incomplete: [], findings }} />,
    );
    const doc = parseHtml(html);
    assertUniqueIdsAndResolvableLinks(doc);

    const alertItems = [
      ...doc.querySelectorAll('section[aria-labelledby="alerts-heading"] > ul > li'),
    ];
    expect(alertItems).toHaveLength(2);

    const v1Href = alertItems[0]!.querySelector('a[href^="#finding-"]')!.getAttribute('href')!;
    const v2Href = alertItems[1]!.querySelector('a[href^="#finding-"]')!.getAttribute('href')!;
    expect(v1Href).not.toBe(v2Href);

    expect(doc.getElementById(v1Href.slice(1))!.textContent).toContain('Example v1 record');
    expect(doc.getElementById(v2Href.slice(1))!.textContent).toContain('Example v2 record');
  });

  it('keeps fragments unique across multiple alerts for one agent', () => {
    const base = {
      agentId: 'security',
      preset: 'default',
      provider: 'example-provider',
      model: 'example-model',
      modelRevision: 'v1',
    };
    const alerts: Candidate[] = [
      {
        previous: {
          ...base,
          asOf: '2026-01-01T00:00:00Z',
          findings: 10,
          accepted: 8,
          rejected: 2,
          undetermined: 0,
          precision: 0.8,
        },
        current: {
          ...base,
          asOf: '2026-02-01T00:00:00Z',
          findings: 10,
          accepted: 5,
          rejected: 5,
          undetermined: 0,
          precision: 0.5,
        },
        drop: 0.3,
        findingIds: ['obs-a'],
      },
      {
        previous: {
          ...base,
          asOf: '2026-02-01T00:00:00Z',
          findings: 10,
          accepted: 8,
          rejected: 2,
          undetermined: 0,
          precision: 0.8,
        },
        current: {
          ...base,
          asOf: '2026-03-01T00:00:00Z',
          findings: 10,
          accepted: 4,
          rejected: 6,
          undetermined: 0,
          precision: 0.4,
        },
        drop: 0.4,
        findingIds: ['obs-a'],
      },
    ];
    const findings: FindingDetail[] = [
      {
        ...base,
        asOf: '2026-02-01T00:00:00Z',
        findingId: 'obs-a',
        title: 'February observation finding',
        outcome: 'rejected',
        summary: 'Fictional finding from February snapshot.',
      },
      {
        ...base,
        asOf: '2026-03-01T00:00:00Z',
        findingId: 'obs-a',
        title: 'March observation finding',
        outcome: 'rejected',
        summary: 'Fictional finding from March snapshot.',
      },
    ];

    const html = renderToStaticMarkup(
      <QualityAlerts data={{ alerts, incomplete: [], findings }} />,
    );
    const doc = parseHtml(html);
    assertUniqueIdsAndResolvableLinks(doc);

    const agentSection = doc.getElementById('agent-security');
    expect(agentSection).not.toBeNull();
    const findingLinks = [...agentSection!.querySelectorAll('a[href^="#finding-"]')];
    expect(findingLinks).toHaveLength(2);
    const hrefs = findingLinks.map((el) => el.getAttribute('href')!);
    expect(new Set(hrefs).size).toBe(2);
    expect(doc.getElementById(hrefs[0]!.slice(1))!.textContent).toContain(
      'February observation finding',
    );
    expect(doc.getElementById(hrefs[1]!.slice(1))!.textContent).toContain(
      'March observation finding',
    );
  });

  it('shows unavailable text without a link for unmatched, ambiguous, or incomplete series IDs', () => {
    const alert = qualityAlertsFixture.alerts[0]!;
    const duplicateFinding: FindingDetail = {
      agentId: alert.current.agentId,
      asOf: alert.current.asOf,
      preset: alert.current.preset,
      provider: alert.current.provider,
      model: alert.current.model,
      modelRevision: alert.current.modelRevision,
      findingId: 'dup-1',
      title: 'Duplicate finding entry',
      outcome: 'rejected',
      summary: 'Two candidate entries share the exact same key.',
    };
    const data: PreviewData = {
      alerts: [
        {
          ...alert,
          findingIds: ['missing-1', 'dup-1'],
        },
        {
          ...alert,
          current: {
            ...alert.current,
            preset: null,
          },
          findingIds: ['incomplete-1'],
        },
      ],
      incomplete: qualityAlertsFixture.incomplete,
      findings: [
        duplicateFinding,
        { ...duplicateFinding, title: 'Conflicting duplicate entry' },
        {
          agentId: alert.current.agentId,
          asOf: alert.current.asOf,
          preset: null,
          provider: alert.current.provider,
          model: alert.current.model,
          modelRevision: alert.current.modelRevision,
          findingId: 'incomplete-1',
          title: 'Should not link without complete series',
          outcome: 'rejected',
          summary: 'Missing preset prevents unambiguous attribution.',
        },
      ],
    };

    const html = renderToStaticMarkup(<QualityAlerts data={data} />);
    const doc = parseHtml(html);

    expect(doc.querySelectorAll('a[href^="#finding-"]')).toHaveLength(0);
    expect(html).toContain('missing-1 (details unavailable)');
    expect(html).toContain('dup-1 (details unavailable)');
    expect(html).toContain('incomplete-1 (details unavailable)');
    expect(html).not.toContain('Should not link without complete series');
    expect(html).not.toContain('Conflicting duplicate entry');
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
