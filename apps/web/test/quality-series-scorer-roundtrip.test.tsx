import { JSDOM } from 'jsdom';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import fixture from '../../../fixtures/evaluation/quality-series-scorer-roundtrip-v1/fixture.json' with { type: 'json' };
import { AgentSeries } from '../app/dashboard-preview/quality/agent-series';

describe('quality series scorer roundtrip fixture', () => {
  it('renders the expected scorer points with their attribution and verdict counts', () => {
    const html = renderToStaticMarkup(<AgentSeries points={fixture.expectedPoints} />);
    const document = new JSDOM(html).window.document;
    const tables = [...document.querySelectorAll('table')];
    const revisionOne = tables.find((table) =>
      table.caption?.textContent?.includes('Revision rev-1'),
    );
    const revisionTwo = tables.find((table) =>
      table.caption?.textContent?.includes('Revision rev-2'),
    );
    const unknown = tables.find((table) =>
      table.caption?.textContent?.includes('Preset Unavailable'),
    );

    expect(tables).toHaveLength(3);
    expect(revisionOne?.caption?.textContent).toBe(
      'Agent dependency-reviewer, Preset Standard, Provider ExampleAI, Model ReviewModel, Revision rev-1',
    );
    expect(revisionTwo?.caption?.textContent).toContain('Revision rev-2');
    expect(unknown?.caption?.textContent).toBe(
      'Agent unknown-dimensions-agent, Preset Unavailable, Provider Unavailable, Model Unavailable, Revision Unavailable',
    );
    expect(
      [...(revisionOne?.querySelectorAll('tbody tr') ?? [])].map(
        (row) => row.querySelector('th')?.textContent,
      ),
    ).toEqual(['2026-10-01T13:00:00Z', '2026-10-03T00:00:00Z']);
    const rowCells = (table: HTMLTableElement | undefined) =>
      [...(table?.querySelectorAll('tbody tr') ?? [])].map((row) =>
        [...row.querySelectorAll('th, td')].map((cell) => cell.textContent),
      );
    expect(rowCells(revisionOne)).toEqual([
      ['2026-10-01T13:00:00Z', '1', '1', '1', '50.0%'],
      ['2026-10-03T00:00:00Z', '2', '0', '1', '100.0%'],
    ]);
    expect(rowCells(revisionTwo)).toEqual([
      ['2026-10-01T13:00:00Z', '0', '1', '0', '0.0%'],
      ['2026-10-03T00:00:00Z', '0', '1', '0', '0.0%'],
    ]);
    expect(rowCells(unknown)).toEqual([
      ['2026-10-01T13:00:00Z', '0', '0', '1', 'Unavailable'],
      ['2026-10-03T00:00:00Z', '0', '0', '1', 'Unavailable'],
    ]);
  });
});
