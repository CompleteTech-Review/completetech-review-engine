import { JSDOM } from 'jsdom';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import fixture from '../../../fixtures/evaluation/publication-series-dashboard-replay-v1/fixture.json' with { type: 'json' };
import { AgentSeries } from '../app/dashboard-preview/quality/agent-series';

describe('publication series dashboard replay fixture', () => {
  it('renders changing publication cohorts with headings, times, verdict counts and percentages', () => {
    const html = renderToStaticMarkup(<AgentSeries points={fixture.expectedPoints} />);
    const document = new JSDOM(html).window.document;
    const heading = document.querySelector('section h2');
    const tables = [...document.querySelectorAll('table')];

    expect(heading?.textContent).toBe('Per-agent precision series');
    expect(tables).toHaveLength(3);

    const revisionOne = tables.find(
      (table) =>
        table.caption?.textContent?.includes('Revision rev-1') &&
        table.caption?.textContent?.includes('Agent dependency-reviewer'),
    );
    const revisionTwo = tables.find(
      (table) =>
        table.caption?.textContent?.includes('Revision rev-2') &&
        table.caption?.textContent?.includes('Agent dependency-reviewer'),
    );
    const lateAgent = tables.find((table) =>
      table.caption?.textContent?.includes('Agent style-reviewer'),
    );

    expect(revisionOne?.caption?.textContent).toBe(
      'Agent dependency-reviewer, Preset Standard, Provider ExampleAI, Model ReviewModel, Revision rev-1',
    );
    expect(revisionTwo?.caption?.textContent).toBe(
      'Agent dependency-reviewer, Preset Standard, Provider ExampleAI, Model ReviewModel, Revision rev-2',
    );
    expect(lateAgent?.caption?.textContent).toBe(
      'Agent style-reviewer, Preset Thorough, Provider ExampleAI, Model StyleModel, Revision rev-1',
    );

    const columnHeadings = (table: HTMLTableElement | undefined) =>
      [...(table?.querySelectorAll('thead th') ?? [])].map((cell) => cell.textContent);
    const rowTimes = (table: HTMLTableElement | undefined) =>
      [...(table?.querySelectorAll('tbody tr th time') ?? [])].map((time) => ({
        dateTime: time.getAttribute('dateTime'),
        text: time.textContent,
      }));
    const rowCells = (table: HTMLTableElement | undefined) =>
      [...(table?.querySelectorAll('tbody tr') ?? [])].map((row) =>
        [...row.querySelectorAll('th, td')].map((cell) => cell.textContent),
      );

    for (const table of tables) {
      expect(columnHeadings(table)).toEqual([
        'Observation date',
        'Accepted',
        'Rejected',
        'Undetermined',
        'Precision',
      ]);
    }

    expect(rowTimes(revisionOne)).toEqual([
      { dateTime: '2026-11-01T10:00:00Z', text: '2026-11-01T10:00:00Z' },
      { dateTime: '2026-11-01T12:00:00Z', text: '2026-11-01T12:00:00Z' },
      { dateTime: '2026-11-01T14:00:00Z', text: '2026-11-01T14:00:00Z' },
    ]);
    expect(rowCells(revisionOne)).toEqual([
      ['2026-11-01T10:00:00Z', '1', '0', '1', '100.0%'],
      ['2026-11-01T12:00:00Z', '1', '1', '1', '50.0%'],
      ['2026-11-01T14:00:00Z', '1', '1', '1', '50.0%'],
    ]);

    expect(rowTimes(revisionTwo)).toEqual([
      { dateTime: '2026-11-01T10:00:00Z', text: '2026-11-01T10:00:00Z' },
      { dateTime: '2026-11-01T12:00:00Z', text: '2026-11-01T12:00:00Z' },
      { dateTime: '2026-11-01T14:00:00Z', text: '2026-11-01T14:00:00Z' },
    ]);
    expect(rowCells(revisionTwo)).toEqual([
      ['2026-11-01T10:00:00Z', '1', '0', '0', '100.0%'],
      ['2026-11-01T12:00:00Z', '0', '1', '0', '0.0%'],
      ['2026-11-01T14:00:00Z', '0', '1', '0', '0.0%'],
    ]);

    expect(rowTimes(lateAgent)).toEqual([
      { dateTime: '2026-11-01T12:00:00Z', text: '2026-11-01T12:00:00Z' },
      { dateTime: '2026-11-01T14:00:00Z', text: '2026-11-01T14:00:00Z' },
    ]);
    expect(rowCells(lateAgent)).toEqual([
      ['2026-11-01T12:00:00Z', '0', '0', '1', 'Unavailable'],
      ['2026-11-01T14:00:00Z', '0', '0', '1', 'Unavailable'],
    ]);
  });
});
