import { describe, expect, it } from 'vitest';
import {
  buildCostPerPullRequestReport,
  isoWeekOf,
  renderCostPerPullRequestReport,
  sanitizePublishedText,
  type CostPerPullRequestEntryInput,
} from '../src/index.js';

const escapeExpectedCell = (value: string): string =>
  sanitizePublishedText(value, { singleLine: true })
    .replace(/[\r\n\u2028\u2029]+/g, ' ')
    .trim();

const splitTableRow = (line: string): string[] => {
  expect(line.startsWith('| ')).toBe(true);
  expect(line.endsWith(' |')).toBe(true);
  const inner = line.slice(2, -2);
  const cells: string[] = [];
  let current = '';
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i]!;
    if (ch === '\\' && i + 1 < inner.length) {
      current += ch + inner[i + 1]!;
      i += 1;
      continue;
    }
    if (ch === '|') {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
};

const extractSectionRows = (markdown: string, heading: string): string[] => {
  const lines = markdown.trimEnd().split('\n');
  const headingIndex = lines.indexOf(heading);
  expect(headingIndex).toBeGreaterThanOrEqual(0);
  // heading, blank line, header row, separator row, data rows...
  const rows: string[] = [];
  for (let i = headingIndex + 4; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (!line.startsWith('|')) {
      break;
    }
    rows.push(line);
  }
  return rows;
};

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

  it('orders distinct preset names deterministically independent of input order and locale ties', () => {
    const presets = [
      'standard',
      'deep',
      'cafe\u0301', // NFD
      'caf\u00e9', // NFC (often tied with NFD by localeCompare)
      'st\u0430ndard', // Cyrillic 'а' (U+0430)
      'Standard',
      'fast|turbo',
      'esc\\|ape\\\\name',
      'line\nbreak\r\nsep\u2028para\u2029end',
      '*bold* _em_ `code` ~strike~ > quote #123 $10 [link](https://example.com)',
    ];

    const forwardEntries: CostPerPullRequestEntryInput[] = [];
    let runCounter = 0;
    for (const preset of presets) {
      forwardEntries.push(
        entry({
          reviewRunId: `ord-w1-a-${(runCounter += 1)}`,
          repository: 'Org/Repo',
          pullRequestNumber: 1,
          preset,
          completedAt: '2026-01-04T23:00:00Z', // 2026-W01
          committedMicros: 100,
          reservedMicros: 20,
          actualMicros: preset === 'deep' ? 0 : 10,
        }),
        entry({
          reviewRunId: `ord-w1-b-${(runCounter += 1)}`,
          repository: 'org/repo',
          pullRequestNumber: 1,
          preset,
          completedAt: '2026-01-04T23:30:00Z', // same PR, same UTC week
          committedMicros: 50,
          reservedMicros: 10,
          actualMicros: preset === 'deep' ? 0 : 20,
        }),
        entry({
          reviewRunId: `ord-w2-c-${(runCounter += 1)}`,
          repository: 'ORG/REPO',
          pullRequestNumber: 1,
          preset,
          completedAt: '2026-01-04T23:30:00-05:00', // 2026-01-05T04:30:00Z -> 2026-W02
          committedMicros: 0,
          reservedMicros: 0,
          actualMicros: preset === 'deep' ? 0 : 40,
        }),
        entry({
          reviewRunId: `ord-w2-d-${(runCounter += 1)}`,
          repository: 'Org/Other',
          pullRequestNumber: 2,
          preset,
          completedAt: '2026-01-05T12:00:00Z', // 2026-W02
          actualMicros: preset === 'deep' ? 0 : 1,
        }),
        entry({
          reviewRunId: `ord-w2-e-${(runCounter += 1)}`,
          repository: 'org/other',
          pullRequestNumber: 3,
          preset,
          completedAt: '2026-01-06T12:00:00Z', // 2026-W02 (3 PRs total -> fractional avg 71/3 = 23.67)
          actualMicros: preset === 'deep' ? 0 : 0,
        }),
      );
    }

    const reversedEntries = [...forwardEntries].reverse();
    // Deterministic permutation (rotate and interleave halves) without duplicating entries.
    const half = Math.floor(forwardEntries.length / 2);
    const shuffledEntries: CostPerPullRequestEntryInput[] = [];
    for (let i = 0; i < half; i += 1) {
      shuffledEntries.push(forwardEntries[half + i]!, forwardEntries[i]!);
    }
    if (forwardEntries.length % 2 === 1) {
      shuffledEntries.push(forwardEntries[forwardEntries.length - 1]!);
    }

    const forwardReport = buildCostPerPullRequestReport(forwardEntries);
    const reversedReport = buildCostPerPullRequestReport(reversedEntries);
    const shuffledReport = buildCostPerPullRequestReport(shuffledEntries);

    expect(reversedReport).toEqual(forwardReport);
    expect(shuffledReport).toEqual(forwardReport);

    // Every distinct exact preset identity is preserved in accounting.
    const expectedOrder = [...presets].sort((left, right) =>
      left < right ? -1 : left > right ? 1 : 0,
    );
    expect(forwardReport.byPreset.map((row) => row.preset)).toEqual(expectedOrder);
    expect(forwardReport.byPreset).toHaveLength(presets.length);
    expect(forwardReport.weekly).toHaveLength(presets.length * 2);

    const deepSummary = forwardReport.byPreset.find((row) => row.preset === 'deep')!;
    expect(deepSummary.averageActualMicros).toBe(0);
    const standardSummary = forwardReport.byPreset.find((row) => row.preset === 'standard')!;
    expect(standardSummary.pullRequests).toBe(3);
    expect(standardSummary.runs).toBe(5);
    expect(standardSummary.totalActualMicros).toBe(71);
    expect(standardSummary.averageActualMicros).toBeCloseTo(71 / 3, 10);

    // NFC and NFD remain distinct buckets with independent accounting.
    expect(forwardReport.byPreset.find((row) => row.preset === 'caf\u00e9')?.runs).toBe(5);
    expect(forwardReport.byPreset.find((row) => row.preset === 'cafe\u0301')?.runs).toBe(5);

    const forwardMarkdown = renderCostPerPullRequestReport(forwardReport);
    const reversedMarkdown = renderCostPerPullRequestReport(reversedReport);
    const shuffledMarkdown = renderCostPerPullRequestReport(shuffledReport);
    expect(reversedMarkdown).toBe(forwardMarkdown);
    expect(shuffledMarkdown).toBe(forwardMarkdown);

    // Existing units remain intact.
    expect(forwardMarkdown).toContain('1,000,000 micros = 1 unit of the ledger currency');

    // Preset table: exact row count, single-line rows, exact 9 columns, matches structured output.
    const presetRows = extractSectionRows(forwardMarkdown, '## By preset');
    expect(presetRows).toHaveLength(forwardReport.byPreset.length);
    presetRows.forEach((rowLine, index) => {
      const summary = forwardReport.byPreset[index]!;
      expect(rowLine).not.toMatch(/[\r\n\u2028\u2029]/);
      const cells = splitTableRow(rowLine);
      expect(cells).toHaveLength(9);
      const formatExpected = (n: number): string =>
        Number.isInteger(n) ? String(n) : n.toFixed(2);
      expect(cells).toEqual([
        escapeExpectedCell(summary.preset),
        String(summary.pullRequests),
        String(summary.runs),
        formatExpected(summary.totalCommittedMicros),
        formatExpected(summary.totalReservedMicros),
        formatExpected(summary.totalActualMicros),
        formatExpected(summary.averageActualMicros),
        formatExpected(summary.medianActualMicros),
        formatExpected(summary.p95ActualMicros),
      ]);
    });

    // Weekly table: exact row count, single-line rows, exact 8 columns, matches structured output.
    const weeklyRows = extractSectionRows(forwardMarkdown, '## Weekly');
    expect(weeklyRows).toHaveLength(forwardReport.weekly.length);
    weeklyRows.forEach((rowLine, index) => {
      const week = forwardReport.weekly[index]!;
      expect(rowLine).not.toMatch(/[\r\n\u2028\u2029]/);
      const cells = splitTableRow(rowLine);
      expect(cells).toHaveLength(8);
      const formatExpected = (n: number): string =>
        Number.isInteger(n) ? String(n) : n.toFixed(2);
      expect(cells).toEqual([
        week.week,
        escapeExpectedCell(week.preset),
        String(week.pullRequests),
        String(week.runs),
        formatExpected(week.totalCommittedMicros),
        formatExpected(week.totalReservedMicros),
        formatExpected(week.totalActualMicros),
        formatExpected(week.averageActualMicros),
      ]);
    });

    // Zero and fractional averages appear in the rendered table cells.
    expect(forwardMarkdown).toContain('| deep | 3 | 5 | 150 | 30 | 0 | 0 | 0 | 0 |');
    expect(forwardMarkdown).toContain('| standard | 3 | 5 | 150 | 30 | 71 | 23.67 | 1 | 70 |');

    // Unsorted pre-built report renders identically without mutating input.
    const unsortedReport = {
      byPreset: [...forwardReport.byPreset].reverse(),
      weekly: [...forwardReport.weekly].reverse(),
    };
    const unsortedBefore = structuredClone(unsortedReport);
    expect(renderCostPerPullRequestReport(unsortedReport)).toBe(forwardMarkdown);
    expect(unsortedReport).toEqual(unsortedBefore);
  });

  it('keeps duplicate run rejection when preset names differ only in formatting or Unicode', () => {
    expect(() =>
      buildCostPerPullRequestReport([
        entry({ reviewRunId: 'dup-unicode', preset: 'caf\u00e9' }),
        entry({ reviewRunId: 'dup-unicode', preset: 'cafe\u0301' }),
      ]),
    ).toThrow('duplicate reviewRunId dup-unicode');
  });
});
