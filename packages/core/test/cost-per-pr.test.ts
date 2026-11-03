import { describe, expect, it } from 'vitest';
import {
  buildCostPerPullRequestReport,
  isoWeekOf,
  renderCostPerPullRequestReport,
  type CostPerPullRequestEntryInput,
} from '../src/index.js';

const entry = (
  overrides: Partial<CostPerPullRequestEntryInput> = {},
): CostPerPullRequestEntryInput => ({
  reviewRunId: 'run-1',
  repository: 'CompleteTech-Review/sandbox',
  pullRequestNumber: 1,
  preset: 'standard',
  completedAt: '2026-01-01T12:00:00Z',
  committedMicros: 0,
  reservedMicros: 0,
  actualMicros: 100,
  ...overrides,
});

describe('ISO week reporting', () => {
  it('uses the ISO week-year across year boundaries and UTC offsets', () => {
    expect(isoWeekOf('2026-01-01T00:00:00Z')).toBe('2026-W01');
    expect(isoWeekOf('2025-12-29T00:00:00Z')).toBe('2026-W01');
    expect(isoWeekOf('2021-01-01T00:00:00Z')).toBe('2020-W53');
    expect(isoWeekOf('2024-12-30T00:00:00Z')).toBe('2025-W01');
    expect(isoWeekOf('2026-01-04T23:30:00-05:00')).toBe('2026-W02');
  });

  it('rejects an invalid timestamp', () => {
    expect(() => isoWeekOf('not-a-date')).toThrow('invalid timestamp');
  });
});

describe('cost-per-PR report', () => {
  const entries: CostPerPullRequestEntryInput[] = [
    entry({
      reviewRunId: 'run-a1',
      repository: 'Org/Repo',
      pullRequestNumber: 1,
      committedMicros: 200,
      reservedMicros: 50,
      actualMicros: 100,
    }),
    entry({
      reviewRunId: 'run-a2',
      repository: 'org/repo',
      pullRequestNumber: 1,
      committedMicros: 200,
      reservedMicros: 50,
      actualMicros: 300,
    }),
    entry({
      reviewRunId: 'run-b',
      pullRequestNumber: 2,
      preset: 'deep',
      completedAt: '2026-01-03T12:00:00Z',
      actualMicros: 600,
    }),
    entry({
      reviewRunId: 'run-c',
      pullRequestNumber: 3,
      completedAt: '2026-01-05T12:00:00Z',
      committedMicros: 100,
      actualMicros: 500,
    }),
  ];

  it('groups by preset and unique pull request, with totals, averages, median and p95', () => {
    const report = buildCostPerPullRequestReport(entries);

    expect(report.byPreset).toEqual([
      {
        preset: 'deep',
        pullRequests: 1,
        runs: 1,
        totalCommittedMicros: 0,
        totalReservedMicros: 0,
        totalActualMicros: 600,
        averageActualMicros: 600,
        medianActualMicros: 600,
        p95ActualMicros: 600,
      },
      {
        preset: 'standard',
        pullRequests: 2,
        runs: 3,
        totalCommittedMicros: 500,
        totalReservedMicros: 100,
        totalActualMicros: 900,
        averageActualMicros: 450,
        medianActualMicros: 450,
        p95ActualMicros: 500,
      },
    ]);
  });

  it('reports weekly buckets with unique PR counts and run totals', () => {
    const report = buildCostPerPullRequestReport(entries);

    expect(report.weekly).toEqual([
      {
        week: '2026-W01',
        preset: 'deep',
        pullRequests: 1,
        runs: 1,
        totalCommittedMicros: 0,
        totalReservedMicros: 0,
        totalActualMicros: 600,
        averageActualMicros: 600,
      },
      {
        week: '2026-W01',
        preset: 'standard',
        pullRequests: 1,
        runs: 2,
        totalCommittedMicros: 400,
        totalReservedMicros: 100,
        totalActualMicros: 400,
        averageActualMicros: 400,
      },
      {
        week: '2026-W02',
        preset: 'standard',
        pullRequests: 1,
        runs: 1,
        totalCommittedMicros: 100,
        totalReservedMicros: 0,
        totalActualMicros: 500,
        averageActualMicros: 500,
      },
    ]);
  });

  it('computes median and nearest-rank p95 over four pull requests', () => {
    const report = buildCostPerPullRequestReport([
      entry({ reviewRunId: 'edge-1', pullRequestNumber: 10, preset: 'edge', actualMicros: 100 }),
      entry({ reviewRunId: 'edge-2', pullRequestNumber: 11, preset: 'edge', actualMicros: 200 }),
      entry({ reviewRunId: 'edge-3', pullRequestNumber: 12, preset: 'edge', actualMicros: 300 }),
      entry({ reviewRunId: 'edge-4', pullRequestNumber: 13, preset: 'edge', actualMicros: 400 }),
    ]);

    expect(report.byPreset[0]).toMatchObject({
      preset: 'edge',
      pullRequests: 4,
      runs: 4,
      totalActualMicros: 1000,
      averageActualMicros: 250,
      medianActualMicros: 250,
      p95ActualMicros: 400,
    });
  });

  it('returns an empty report and renders a no-data table', () => {
    const report = buildCostPerPullRequestReport([]);
    expect(report).toEqual({ byPreset: [], weekly: [] });
    const rendered = renderCostPerPullRequestReport(report);
    expect(rendered).toContain('| _none_ | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |');
    expect(rendered).toContain('| _none_ | _none_ | 0 | 0 | 0 | 0 | 0 | 0 |');
  });

  it('renders preset and weekly pricing tables in ledger micros', () => {
    const rendered = renderCostPerPullRequestReport(buildCostPerPullRequestReport(entries));

    expect(rendered).toContain('# Cost per pull request by preset');
    expect(rendered).toContain('1,000,000 micros = 1 unit of the ledger currency');
    expect(rendered).toContain('| deep | 1 | 1 | 0 | 0 | 600 | 600 | 600 | 600 |');
    expect(rendered).toContain('| standard | 2 | 3 | 500 | 100 | 900 | 450 | 450 | 500 |');
    expect(rendered).toContain('| 2026-W01 | standard | 1 | 2 | 400 | 100 | 400 | 400 |');
    expect(rendered).toContain('| 2026-W02 | standard | 1 | 1 | 100 | 0 | 500 | 500 |');
  });

  it('rejects duplicate review runs instead of double-counting a retry', () => {
    expect(() =>
      buildCostPerPullRequestReport([
        entry({ reviewRunId: 'same-run' }),
        entry({ reviewRunId: 'same-run', pullRequestNumber: 2 }),
      ]),
    ).toThrow('duplicate reviewRunId');
  });

  it('validates costs, presets, timestamps and pull request numbers', () => {
    expect(() => buildCostPerPullRequestReport([entry({ actualMicros: -1 })])).toThrow();
    expect(() => buildCostPerPullRequestReport([entry({ actualMicros: 1.5 })])).toThrow();
    expect(() => buildCostPerPullRequestReport([entry({ preset: '' })])).toThrow();
    expect(() => buildCostPerPullRequestReport([entry({ pullRequestNumber: 0 })])).toThrow();
    expect(() => buildCostPerPullRequestReport([entry({ completedAt: 'not-a-date' })])).toThrow();
  });
});
