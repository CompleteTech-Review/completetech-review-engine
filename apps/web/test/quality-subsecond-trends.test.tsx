import { JSDOM } from 'jsdom';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import fixture from '../../../fixtures/evaluation/quality-subsecond-trends-v1/fixture.json' with { type: 'json' };
import { AgentSeries } from '../app/dashboard-preview/quality/agent-series';
import { agentObservationId } from '../app/dashboard-preview/quality/series-reference';

describe('quality subsecond trends ordering', () => {
  it('orders whole seconds, common-prefix fractions, and sub-millisecond observations chronologically without mutating input', () => {
    const scrambled = [
      fixture.expectedPoints[7]!, // rev-2 .12Z
      fixture.expectedPoints[4]!, // rev-1 .12345Z
      fixture.expectedPoints[9]!, // rev-2 .12345Z
      fixture.expectedPoints[2]!, // rev-1 .12Z
      fixture.expectedPoints[5]!, // rev-2 Z
      fixture.expectedPoints[3]!, // rev-1 .1234Z
      fixture.expectedPoints[8]!, // rev-2 .1234Z
      fixture.expectedPoints[0]!, // rev-1 Z
      fixture.expectedPoints[6]!, // rev-2 .1Z
      fixture.expectedPoints[1]!, // rev-1 .1Z
    ];
    const snapshot = structuredClone(scrambled);

    const html = renderToStaticMarkup(<AgentSeries points={scrambled} />);
    expect(scrambled).toEqual(snapshot);

    const document = new JSDOM(html).window.document;
    const tables = [...document.querySelectorAll('table')];
    expect(tables).toHaveLength(2);

    const revisionOne = tables.find((table) =>
      table.caption?.textContent?.includes('Revision rev-1'),
    );
    const revisionTwo = tables.find((table) =>
      table.caption?.textContent?.includes('Revision rev-2'),
    );

    const rowCells = (table: HTMLTableElement | undefined) =>
      [...(table?.querySelectorAll('tbody tr') ?? [])].map((row) =>
        [...row.querySelectorAll('th, td')].map((cell) => cell.textContent),
      );

    expect(rowCells(revisionOne)).toEqual([
      ['2026-10-01T12:00:00Z', '0', '0', '2', 'Unavailable'],
      ['2026-10-01T12:00:00.1Z', '1', '0', '1', '100.0%'],
      ['2026-10-01T12:00:00.12Z', '1', '0', '1', '100.0%'],
      ['2026-10-01T12:00:00.1234Z', '1', '1', '0', '50.0%'],
      ['2026-10-01T12:00:00.12345Z', '2', '0', '0', '100.0%'],
    ]);
    expect(rowCells(revisionTwo)).toEqual([
      ['2026-10-01T12:00:00Z', '0', '0', '1', 'Unavailable'],
      ['2026-10-01T12:00:00.1Z', '0', '0', '1', 'Unavailable'],
      ['2026-10-01T12:00:00.12Z', '0', '0', '1', 'Unavailable'],
      ['2026-10-01T12:00:00.1234Z', '0', '1', '0', '0.0%'],
      ['2026-10-01T12:00:00.12345Z', '0', '1', '0', '0.0%'],
    ]);

    for (const point of fixture.expectedPoints) {
      const row = document.getElementById(agentObservationId(point));
      expect(row).not.toBeNull();
      const time = row?.querySelector('time');
      expect(time?.getAttribute('dateTime')).toBe(point.asOf);
      expect(time?.textContent).toBe(point.asOf);
      expect(row?.querySelectorAll('td')[0]?.textContent).toBe(String(point.accepted));
      expect(row?.querySelectorAll('td')[1]?.textContent).toBe(String(point.rejected));
      expect(row?.querySelectorAll('td')[2]?.textContent).toBe(String(point.undetermined));
    }
  });

  it('rejects malformed asOf timestamps instead of silently misordering them', () => {
    const invalidPoint = {
      ...fixture.expectedPoints[0]!,
      asOf: 'not-a-timestamp',
    };
    const secondPoint = {
      ...fixture.expectedPoints[1]!,
    };

    expect(() =>
      renderToStaticMarkup(<AgentSeries points={[invalidPoint, secondPoint]} />),
    ).toThrow(/Invalid RFC 3339 timestamp/);
  });
});
