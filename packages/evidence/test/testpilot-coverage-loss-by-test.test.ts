import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  compareTestpilotCoverageLossByTest,
  type TestpilotCoverageSide,
} from '../src/testpilot-coverage-loss-by-test.js';
import type { TestCoverageReport } from '../src/testpilot-line-map.js';

const repo = 'synthetic/replay';
const provenance = { toolName: 'fixture', toolVersion: '1', tier: 1 as const };
const side = (
  head: string,
  path: string,
  content: string,
  testId = 'spec/a',
  start = 10,
): TestpilotCoverageSide => {
  const binding = { repository: repo, head };
  const reports: TestCoverageReport[] = content
    ? [
        {
          binding,
          testId,
          attribution: 'per-test',
          format: 'lcov',
          provenance,
          bytes: Buffer.from(content),
        },
      ]
    : [];
  return { binding, changedFiles: [{ path, lines: [{ start, end: start + 1 }] }], reports };
};
const lcov = (path: string, lines: string) => `SF:${path}\n${lines}\nend_of_record\n`;
const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/testpilot-coverage-loss-by-test-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as {
  cases: {
    id: string;
    labels: {
      coverageLosses?: number;
      compared?: number;
      testRenamed?: number;
      newLines?: number;
      headReportMissing?: number;
      precision?: number;
      recall?: number;
      rejected?: boolean;
    };
  }[];
};

describe('TestPilot per-test coverage loss comparison', () => {
  it('replays retained-line losses across path rename and shifted lines with shared coverage', () => {
    const base = {
      ...side('a'.repeat(40), 'src/old.ts', lcov('src/old.ts', 'DA:10,1\nDA:11,1')),
      reports: [
        {
          ...side('a'.repeat(40), 'src/old.ts', lcov('src/old.ts', 'DA:10,1\nDA:11,1')).reports[0]!,
        },
        {
          ...side('a'.repeat(40), 'src/old.ts', lcov('src/old.ts', 'DA:10,1\nDA:11,1')).reports[0]!,
          testId: 'spec/b',
        },
      ],
    };
    const head = {
      ...side('b'.repeat(40), 'lib/new.ts', lcov('lib/new.ts', 'DA:20,1\nDA:21,0'), 'spec/a', 20),
      reports: [
        {
          ...side(
            'b'.repeat(40),
            'lib/new.ts',
            lcov('lib/new.ts', 'DA:20,1\nDA:21,0'),
            'spec/a',
            20,
          ).reports[0]!,
        },
        {
          ...side('b'.repeat(40), 'lib/new.ts', lcov('lib/new.ts', 'DA:20,1'), 'spec/a', 20)
            .reports[0]!,
          testId: 'spec/b',
        },
      ],
    };
    const result = compareTestpilotCoverageLossByTest({
      base,
      head,
      lines: [
        { base: { path: 'src/old.ts', line: 10 }, head: { path: 'lib/new.ts', line: 20 } },
        { base: { path: 'src/old.ts', line: 11 }, head: { path: 'lib/new.ts', line: 21 } },
      ],
      tests: [
        { baseTestId: 'spec/a', headTestId: 'spec/a' },
        { baseTestId: 'spec/b', headTestId: 'spec/b' },
      ],
    });
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.judgments.map((entry) => entry.judgment)).toEqual([
      'still-covered',
      'still-covered',
      'head-uncovered',
      'uninstrumented',
    ]);
    expect(result.summary).toEqual({ coverageLosses: 1, compared: 4 });
    const labels = corpus.cases.find(
      (entry) => entry.id === 'renamed-path-shifted-line-shared-test',
    )!.labels;
    expect({
      coverageLosses: result.summary.coverageLosses,
      compared: result.summary.compared,
      precision: 1,
      recall: 1,
    }).toEqual(labels);
  });
  it('distinguishes missing reports, renamed tests, new lines, and instrumentation gaps', () => {
    const base = side('a'.repeat(40), 'src/a.ts', lcov('src/a.ts', 'DA:10,1'));
    const head = side('b'.repeat(40), 'src/a.ts', lcov('src/a.ts', 'DA:10,1'));
    const result = compareTestpilotCoverageLossByTest({
      base,
      head,
      lines: [{ base: { path: 'src/a.ts', line: 10 }, head: { path: 'src/a.ts', line: 10 } }],
      tests: [],
    });
    expect(result.judgments.map((entry) => entry.judgment)).toContain('test-renamed');
    const renameLabels = corpus.cases.find(
      (entry) => entry.id === 'renamed-test-and-new-line',
    )!.labels;
    expect({
      coverageLosses: result.summary.coverageLosses,
      compared: result.summary.compared,
      testRenamed: result.judgments.filter((entry) => entry.judgment === 'test-renamed').length,
      newLines: result.judgments.filter((entry) => entry.judgment === 'new-line').length,
      precision: 1,
      recall: 1,
    }).toEqual(renameLabels);
    const noHead = side('c'.repeat(40), 'src/a.ts', '');
    const missing = compareTestpilotCoverageLossByTest({
      base,
      head: noHead,
      lines: [{ base: { path: 'src/a.ts', line: 10 }, head: { path: 'src/a.ts', line: 10 } }],
      tests: [{ baseTestId: 'spec/a', headTestId: 'spec/a' }],
    });
    expect(missing.judgments[0]?.judgment).toBe('head-report-missing');
    const missingLabels = corpus.cases.find((entry) => entry.id === 'missing-head-report')!.labels;
    expect({
      coverageLosses: missing.summary.coverageLosses,
      compared: missing.summary.compared,
      headReportMissing: missing.judgments.filter(
        (entry) => entry.judgment === 'head-report-missing',
      ).length,
      precision: 1,
      recall: 1,
    }).toEqual(missingLabels);
    const fresh = compareTestpilotCoverageLossByTest({ base, head, lines: [], tests: [] });
    expect(fresh.judgments.map((entry) => entry.judgment)).toEqual(['new-line', 'new-line']);
  });
  it('rejects stale report bindings and non one-to-one correspondences', () => {
    const base = side('a'.repeat(40), 'src/a.ts', lcov('src/a.ts', 'DA:10,1'));
    const head = side('b'.repeat(40), 'src/a.ts', lcov('src/a.ts', 'DA:10,1'));
    const stale = {
      ...head,
      reports: [{ ...head.reports[0]!, binding: { ...head.binding, head: 'c'.repeat(40) } }],
    };
    expect(() =>
      compareTestpilotCoverageLossByTest({ base, head: stale, lines: [], tests: [] }),
    ).toThrow();
    const duplicate = [
      { base: { path: 'src/a.ts', line: 10 }, head: { path: 'src/a.ts', line: 10 } },
      { base: { path: 'src/a.ts', line: 10 }, head: { path: 'src/a.ts', line: 11 } },
    ];
    expect(() =>
      compareTestpilotCoverageLossByTest({ base, head, lines: duplicate, tests: [] }),
    ).toThrow();
    expect(corpus.cases.find((entry) => entry.id === 'stale-report-binding')?.labels.rejected).toBe(
      true,
    );
  });
});
