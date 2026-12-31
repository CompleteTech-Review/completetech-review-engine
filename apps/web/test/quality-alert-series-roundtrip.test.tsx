import { JSDOM } from 'jsdom';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import fixture from '../../../fixtures/evaluation/quality-alert-series-roundtrip-v1/fixture.json' with { type: 'json' };
import { AgentSeries } from '../app/dashboard-preview/quality/agent-series';
import {
  QualityAlerts,
  type FindingDetail,
  type Observation,
  type PreviewData,
} from '../app/dashboard-preview/quality-alerts/quality-alerts';

const data: PreviewData = {
  alerts: fixture.expectedCandidates,
  incomplete: [],
  findings: fixture.findingDetails as FindingDetail[],
};
const { expectedPoints: points } = fixture;
const { previous, current, findingIds } = fixture.expectedCandidates[0]!;
const trendSelector = 'a[href^="/dashboard-preview/quality#"]';

function renderAlerts(series: readonly Observation[]) {
  return new JSDOM(renderToStaticMarkup(<QualityAlerts data={data} series={series} />), {
    url: 'https://example.org/dashboard-preview/quality-alerts',
  }).window.document;
}

function uniqueTarget(document: Document, link: HTMLAnchorElement) {
  const fragment = link.hash.slice(1);
  expect(fragment).not.toBe('');
  const targets = [...document.querySelectorAll('[id]')].filter((node) => node.id === fragment);
  expect(targets).toHaveLength(1);
  return targets[0]!;
}

describe('quality alert and series roundtrip', () => {
  it('links the drop to exactly the current row of the affected revision', () => {
    const alerts = renderAlerts(points);
    const trends = new JSDOM(renderToStaticMarkup(<AgentSeries points={points} />)).window.document;
    const item = alerts.querySelector('li')!;
    expect(item.textContent).toContain('Drop: 50.0 percentage points');
    expect([...item.querySelectorAll('time')].map((time) => time.dateTime)).toEqual([
      previous.asOf,
      current.asOf,
    ]);
    const links = item.querySelectorAll<HTMLAnchorElement>(trendSelector);
    expect(links).toHaveLength(1);
    const row = uniqueTarget(trends, links[0]!);
    expect(row.matches('tbody tr')).toBe(true);
    expect(row.closest('table')?.caption?.textContent).toBe(
      'Agent dependency-reviewer, Preset Standard, Provider ExampleAI, Model ReviewModel, Revision rev-2',
    );
    expect([...row.querySelectorAll('th, td')].map((cell) => cell.textContent)).toEqual([
      current.asOf,
      '1',
      '1',
      '1',
      '50.0%',
    ]);
  });

  it('links only the affected findings from both the alert and its agent section', () => {
    const alerts = renderAlerts(points);
    const item = alerts.querySelector('li')!;
    const agent = uniqueTarget(
      alerts,
      item.querySelector<HTMLAnchorElement>('a[href^="#agent-"]')!,
    );
    expect(agent.querySelector('h3')?.textContent).toBe(`${current.agentId} agent`);
    for (const section of [item, agent]) {
      const links = [...section.querySelectorAll<HTMLAnchorElement>('a[href^="#finding-"]')];
      expect(links.map((link) => link.textContent)).toEqual(
        findingIds.map((id) => `Finding ${id}`),
      );
      for (const [index, link] of links.entries()) {
        const detail = uniqueTarget(alerts, link);
        expect(detail.tagName).toBe('ARTICLE');
        expect(detail.querySelector('h3')?.textContent).toContain(`Finding ${findingIds[index]}:`);
        expect(detail.textContent).toContain(`Agent: ${current.agentId}`);
        expect(detail.textContent).toContain(`Revision: ${current.modelRevision}`);
        expect(detail.textContent).toContain(`Outcome: ${fixture.findingDetails[index]!.outcome}`);
        expect(detail.querySelector('time')?.dateTime).toBe(current.asOf);
      }
    }
  });

  it('omits the trend when only other times, revisions or models match', () => {
    const missing = points.filter(
      (point) => point.modelRevision !== current.modelRevision || point.asOf !== current.asOf,
    );
    const similarModel = { ...current, model: 'ReviewModelPlus' };
    const alerts = renderAlerts([...missing, similarModel]);
    expect(alerts.querySelector(trendSelector)).toBeNull();
    expect(alerts.querySelectorAll('li a[href^="#finding-"]')).toHaveLength(findingIds.length);
  });

  it('omits the trend when two rows match the same current identity', () => {
    expect(renderAlerts([...points, current]).querySelector(trendSelector)).toBeNull();
  });

  it('does not fall back to the default observations for an explicitly empty series', () => {
    const html = renderToStaticMarkup(<QualityAlerts series={[]} />);
    expect(new JSDOM(html).window.document.querySelector(trendSelector)).toBeNull();
  });
});
