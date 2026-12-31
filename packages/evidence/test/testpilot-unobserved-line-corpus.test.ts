import { describe, expect, it } from 'vitest';
import {
  buildTestpilotLineMap,
  TestpilotBindingMismatchError,
  type LineMapBinding,
  type TestCoverageReport,
} from '../src/testpilot-line-map.js';
import type { ChangedFile, LineRange } from '../src/changed-lines.js';
import type { CoverageFormat } from '../src/coverage.js';

type LineStatus = 'covered' | 'uncovered' | 'not_instrumented' | 'unreported';

interface OracleReport {
  readonly testId: string;
  readonly format: CoverageFormat;
  /** File path -> recorded line hits. Omitted key means the file is absent from the report. */
  readonly files: Readonly<Record<string, Readonly<Record<number, number>>>>;
  readonly bytes: Uint8Array;
}

const BINDING: LineMapBinding = {
  repository: 'org/testpilot-corpus',
  head: 'a'.repeat(40),
};
const WRONG_HEAD = 'b'.repeat(40);
const PROVENANCE = {
  toolName: 'synthetic-coverage',
  toolVersion: '1.0.0',
  tier: 1 as const,
};

const CHANGED_FILES: readonly ChangedFile[] = [
  {
    path: 'src/mixed.ts',
    lines: [
      { start: 1, end: 3 },
      { start: 4, end: 6 }, // adjacent disjoint range next to 1..3
      { start: 7, end: 10 }, // adjacent disjoint range extending instrumented gap coverage
    ],
  },
  {
    path: 'src/omitted.ts',
    lines: [{ start: 1, end: 4 }],
  },
  {
    path: 'src/unreported-all.ts',
    lines: [
      { start: 2, end: 3 },
      { start: 6, end: 7 },
    ],
  },
  {
    path: 'src/empty-record.ts',
    lines: [{ start: 1, end: 3 }],
  },
];

function formatLcov(files: Readonly<Record<string, Readonly<Record<number, number>>>>): Uint8Array {
  const chunks: string[] = [];
  for (const [path, lines] of Object.entries(files)) {
    chunks.push(`SF:${path}`);
    const entries = Object.entries(lines)
      .map(([line, hits]) => [Number(line), hits] as const)
      .sort(([left], [right]) => left - right);
    for (const [line, hits] of entries) {
      chunks.push(`DA:${line},${hits}`);
    }
    const found = entries.length;
    const hit = entries.filter(([, hits]) => hits > 0).length;
    chunks.push(`LF:${found}`, `LH:${hit}`, 'end_of_record');
  }
  return Buffer.from(`${chunks.join('\n')}\n`, 'utf8');
}

function formatCobertura(
  files: Readonly<Record<string, Readonly<Record<number, number>>>>,
): Uint8Array {
  const classes = Object.entries(files).map(([path, lines]) => {
    const lineXml = Object.entries(lines)
      .map(([line, hits]) => [Number(line), hits] as const)
      .sort(([left], [right]) => left - right)
      .map(([line, hits]) => `<line number="${line}" hits="${hits}"/>`)
      .join('');
    return `<class filename="${path}"><lines>${lineXml}</lines></class>`;
  });
  return Buffer.from(
    `<coverage><packages><package><classes>${classes.join('')}</classes></package></packages></coverage>`,
    'utf8',
  );
}

const ORACLE_REPORTS: readonly OracleReport[] = [
  // LCOV: covers 1,2,4; explicit zero-hit 3,7; gaps (not instrumented) 5,6,8,9,10.
  // Omits src/omitted.ts and src/unreported-all.ts. Includes src/empty-record.ts with zero DA lines.
  (() => {
    const files = {
      'src/mixed.ts': { 1: 2, 2: 1, 3: 0, 4: 3, 7: 0 },
      'src/empty-record.ts': {},
    };
    return { testId: 'test-alpha', format: 'lcov', files, bytes: formatLcov(files) };
  })(),
  // Cobertura: covers 2,3,5,7,10; explicit zero-hit 1,6; gaps 4,8,9.
  // Reports src/omitted.ts with cover 1, zero-hit 2, gap 3, cover 4.
  // Omits src/unreported-all.ts and src/empty-record.ts.
  (() => {
    const files = {
      'src/mixed.ts': { 1: 0, 2: 4, 3: 1, 5: 1, 6: 0, 7: 2, 10: 5 },
      'src/omitted.ts': { 1: 1, 2: 0, 4: 3 },
    };
    return { testId: 'test-beta', format: 'cobertura-xml', files, bytes: formatCobertura(files) };
  })(),
  // LCOV: covers 4,7; explicit zero-hit 2,8; gaps 1,3,5,6,9,10.
  // Reports src/omitted.ts with only zero-hit lines 1,2,3 and gap 4.
  // Omits src/unreported-all.ts and src/empty-record.ts.
  (() => {
    const files = {
      'src/mixed.ts': { 2: 0, 4: 1, 7: 1, 8: 0 },
      'src/omitted.ts': { 1: 0, 2: 0, 3: 0 },
    };
    return { testId: 'test-gamma', format: 'lcov', files, bytes: formatLcov(files) };
  })(),
];

function toCoverageReports(
  entries: readonly OracleReport[],
  binding: LineMapBinding = BINDING,
): TestCoverageReport[] {
  return entries.map((entry) => ({
    binding,
    testId: entry.testId,
    attribution: 'per-test',
    format: entry.format,
    provenance: PROVENANCE,
    bytes: entry.bytes,
  }));
}

function expandChangedLines(ranges: readonly LineRange[]): number[] {
  const lines = new Set<number>();
  for (const range of ranges) {
    for (let line = range.start; line <= range.end; line++) lines.add(line);
  }
  return [...lines].sort((left, right) => left - right);
}

function expandDisjointRanges(ranges: readonly LineRange[]): number[] {
  const seen: number[] = [];
  let previousEnd = 0;
  for (const range of ranges) {
    expect(range.start).toBeGreaterThanOrEqual(1);
    expect(range.end).toBeGreaterThanOrEqual(range.start);
    if (previousEnd > 0) expect(range.start).toBeGreaterThan(previousEnd + 1);
    for (let line = range.start; line <= range.end; line++) seen.push(line);
    previousEnd = range.end;
  }
  return seen;
}

function permutations<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) return [[...items]];
  const output: T[][] = [];
  for (let i = 0; i < items.length; i++) {
    const current = items[i]!;
    const rest = [...items.slice(0, i), ...items.slice(i + 1)];
    for (const tail of permutations(rest)) output.push([current, ...tail]);
  }
  return output;
}

function compareLex(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Independent line-by-line oracle classification for one changed line and one test report. */
function oracleStatus(report: OracleReport, path: string, line: number): LineStatus {
  const fileHits = report.files[path];
  if (!fileHits) return 'unreported';
  const hits = fileHits[line];
  if (hits === undefined) return 'not_instrumented';
  return hits > 0 ? 'covered' : 'uncovered';
}

function assertMatchesOracle(
  result: ReturnType<typeof buildTestpilotLineMap>,
  oracleReports: readonly OracleReport[],
): void {
  const sortedChangedFiles = [...CHANGED_FILES].sort((left, right) =>
    compareLex(left.path, right.path),
  );
  const sortedOracleReports = [...oracleReports].sort((left, right) =>
    compareLex(left.testId, right.testId),
  );

  expect(result.binding).toEqual(BINDING);
  expect(result.files.map((file) => file.path)).toEqual(
    sortedChangedFiles.map((file) => file.path),
  );

  let expectedChangedLines = 0;
  let expectedCoveredLines = 0;

  for (let fileIndex = 0; fileIndex < sortedChangedFiles.length; fileIndex++) {
    const changedFile = sortedChangedFiles[fileIndex]!;
    const actualFile = result.files[fileIndex]!;
    const changedLineNumbers = expandChangedLines(changedFile.lines);
    const changedLineSet = new Set(changedLineNumbers);
    expectedChangedLines += changedLineNumbers.length;

    // Expand compressed covered ranges and verify maximal sorted partitioning with no overlaps.
    const actualCoveredByLine = new Map<number, string[]>();
    let previousEnd = 0;
    let previousIds = '';
    for (const range of actualFile.covered) {
      expect(range.start).toBeGreaterThanOrEqual(1);
      expect(range.end).toBeGreaterThanOrEqual(range.start);
      expect(range.start).toBeGreaterThan(previousEnd);
      const sortedIds = [...range.testIds].sort(compareLex);
      expect(range.testIds).toEqual(sortedIds);
      expect(range.testIds.length).toBeGreaterThan(0);
      const serializedIds = sortedIds.join(',');
      if (range.start === previousEnd + 1) {
        expect(serializedIds).not.toBe(previousIds);
      }
      for (let line = range.start; line <= range.end; line++) {
        expect(changedLineSet.has(line)).toBe(true);
        expect(actualCoveredByLine.has(line)).toBe(false);
        actualCoveredByLine.set(line, [...range.testIds]);
      }
      previousEnd = range.end;
      previousIds = serializedIds;
    }

    // Compare line-by-line covered attribution against the independent oracle.
    for (const line of changedLineNumbers) {
      const expectedTestIds = sortedOracleReports
        .filter((report) => oracleStatus(report, changedFile.path, line) === 'covered')
        .map((report) => report.testId);
      const actualTestIds = actualCoveredByLine.get(line) ?? [];
      expect(actualTestIds).toEqual(expectedTestIds);
      if (expectedTestIds.length > 0) expectedCoveredLines++;
    }

    // Verify per-test report presence, compressed range parity and exact line partitioning.
    expect(actualFile.reports.map((report) => report.testId)).toEqual(
      sortedOracleReports.map((report) => report.testId),
    );
    for (let reportIndex = 0; reportIndex < sortedOracleReports.length; reportIndex++) {
      const oracleReport = sortedOracleReports[reportIndex]!;
      const actualReport = actualFile.reports[reportIndex]!;
      const expectedReported = oracleReport.files[changedFile.path] !== undefined;

      expect(actualReport.reported).toBe(expectedReported);

      const uncoveredLines = expandDisjointRanges(actualReport.uncovered);
      const notInstrumentedLines = expandDisjointRanges(actualReport.notInstrumented);
      const coveredLines = changedLineNumbers.filter(
        (line) => actualCoveredByLine.get(line)?.includes(oracleReport.testId) ?? false,
      );

      if (!expectedReported) {
        expect(actualReport.uncovered).toEqual([]);
        expect(actualReport.notInstrumented).toEqual([]);
        expect(coveredLines).toEqual([]);
        for (const line of changedLineNumbers) {
          expect(oracleStatus(oracleReport, changedFile.path, line)).toBe('unreported');
        }
        continue;
      }

      const expectedUncovered: number[] = [];
      const expectedNotInstrumented: number[] = [];
      const expectedCovered: number[] = [];
      for (const line of changedLineNumbers) {
        const status = oracleStatus(oracleReport, changedFile.path, line);
        if (status === 'covered') expectedCovered.push(line);
        else if (status === 'uncovered') expectedUncovered.push(line);
        else if (status === 'not_instrumented') expectedNotInstrumented.push(line);
        else throw new Error(`unexpected status ${status} for reported file ${changedFile.path}`);
      }

      expect(coveredLines).toEqual(expectedCovered);
      expect(uncoveredLines).toEqual(expectedUncovered);
      expect(notInstrumentedLines).toEqual(expectedNotInstrumented);

      // Exact partition check: pairwise disjoint and union equals all changed lines.
      const partition = new Map<number, LineStatus>();
      for (const line of coveredLines) {
        expect(partition.has(line)).toBe(false);
        partition.set(line, 'covered');
      }
      for (const line of uncoveredLines) {
        expect(partition.has(line)).toBe(false);
        partition.set(line, 'uncovered');
      }
      for (const line of notInstrumentedLines) {
        expect(partition.has(line)).toBe(false);
        partition.set(line, 'not_instrumented');
      }
      expect([...partition.keys()].sort((left, right) => left - right)).toEqual(changedLineNumbers);
    }
  }

  expect(result.summary).toEqual({
    changedLines: expectedChangedLines,
    coveredLines: expectedCoveredLines,
  });
}

describe('TestPilot unobserved-line golden matrix', () => {
  it('distinguishes uncovered, not-instrumented and unreported changed lines across LCOV and Cobertura', () => {
    const result = buildTestpilotLineMap(BINDING, CHANGED_FILES, toCoverageReports(ORACLE_REPORTS));
    assertMatchesOracle(result, ORACLE_REPORTS);

    const mixed = result.files.find((file) => file.path === 'src/mixed.ts')!;
    // Adjacent disjoint changed ranges 1..3, 4..6, 7..10 merge into 1..10; line 9 stays uncovered by all.
    expect(mixed.covered).toEqual([
      { start: 1, end: 1, testIds: ['test-alpha'] },
      { start: 2, end: 2, testIds: ['test-alpha', 'test-beta'] },
      { start: 3, end: 3, testIds: ['test-beta'] },
      { start: 4, end: 4, testIds: ['test-alpha', 'test-gamma'] },
      { start: 5, end: 5, testIds: ['test-beta'] },
      { start: 7, end: 7, testIds: ['test-beta', 'test-gamma'] },
      { start: 10, end: 10, testIds: ['test-beta'] },
    ]);
    // Gap line 8 is zero-hit in gamma and uninstrumented in alpha/beta; gap line 9 is uninstrumented in all.
    expect(mixed.reports.map((report) => [report.testId, report.notInstrumented])).toEqual([
      [
        'test-alpha',
        [
          { start: 5, end: 6 },
          { start: 8, end: 10 },
        ],
      ],
      [
        'test-beta',
        [
          { start: 4, end: 4 },
          { start: 8, end: 9 },
        ],
      ],
      [
        'test-gamma',
        [
          { start: 1, end: 1 },
          { start: 3, end: 3 },
          { start: 5, end: 6 },
          { start: 9, end: 10 },
        ],
      ],
    ]);

    const omitted = result.files.find((file) => file.path === 'src/omitted.ts')!;
    expect(omitted.covered).toEqual([
      { start: 1, end: 1, testIds: ['test-beta'] },
      { start: 4, end: 4, testIds: ['test-beta'] },
    ]);
    expect(omitted.reports.find((report) => report.testId === 'test-alpha')).toEqual({
      testId: 'test-alpha',
      reported: false,
      uncovered: [],
      notInstrumented: [],
    });
    expect(omitted.reports.find((report) => report.testId === 'test-beta')).toEqual({
      testId: 'test-beta',
      reported: true,
      uncovered: [{ start: 2, end: 2 }],
      notInstrumented: [{ start: 3, end: 3 }],
    });
    expect(omitted.reports.find((report) => report.testId === 'test-gamma')).toEqual({
      testId: 'test-gamma',
      reported: true,
      uncovered: [{ start: 1, end: 3 }],
      notInstrumented: [{ start: 4, end: 4 }],
    });

    // Present with zero DA lines is distinct from omitted (reported: false).
    const emptyRecord = result.files.find((file) => file.path === 'src/empty-record.ts')!;
    expect(emptyRecord.covered).toEqual([]);
    expect(emptyRecord.reports).toEqual([
      {
        testId: 'test-alpha',
        reported: true,
        uncovered: [],
        notInstrumented: [{ start: 1, end: 3 }],
      },
      { testId: 'test-beta', reported: false, uncovered: [], notInstrumented: [] },
      { testId: 'test-gamma', reported: false, uncovered: [], notInstrumented: [] },
    ]);

    // Omitted by every test.
    const unreportedAll = result.files.find((file) => file.path === 'src/unreported-all.ts')!;
    expect(unreportedAll.covered).toEqual([]);
    expect(unreportedAll.reports.every((report) => !report.reported)).toBe(true);
  });

  it('produces identical partitioning and attribution across every report permutation', () => {
    const baseline = buildTestpilotLineMap(
      BINDING,
      CHANGED_FILES,
      toCoverageReports(ORACLE_REPORTS),
    );
    const allOrders = permutations(ORACLE_REPORTS);
    expect(allOrders).toHaveLength(6);
    for (const ordered of allOrders) {
      const candidate = buildTestpilotLineMap(BINDING, CHANGED_FILES, toCoverageReports(ordered));
      expect(candidate).toEqual(baseline);
      assertMatchesOracle(candidate, ordered);
    }
  });

  it('rejects a report bound to a different head as TestpilotBindingMismatchError', () => {
    const mismatched = toCoverageReports(ORACLE_REPORTS).map((report, index) =>
      index === 1 ? { ...report, binding: { ...BINDING, head: WRONG_HEAD } } : report,
    );
    expect(() => buildTestpilotLineMap(BINDING, CHANGED_FILES, mismatched)).toThrow(
      TestpilotBindingMismatchError,
    );

    const malformedHead = toCoverageReports(ORACLE_REPORTS).map((report, index) =>
      index === 0 ? { ...report, binding: { ...BINDING, head: 'not-a-sha' } } : report,
    );
    try {
      buildTestpilotLineMap(BINDING, CHANGED_FILES, malformedHead);
      throw new Error('expected malformed head to be rejected');
    } catch (error) {
      expect(error).not.toBeInstanceOf(TestpilotBindingMismatchError);
      expect(error).toMatchObject({ reason: 'invalid_input' });
    }
  });

  it('handles an empty report list without fabricating zero-coverage file records', () => {
    const result = buildTestpilotLineMap(BINDING, CHANGED_FILES, []);
    expect(result.binding).toEqual(BINDING);
    expect(result.summary).toEqual({ changedLines: 21, coveredLines: 0 });
    expect(result.files.map((file) => file.path)).toEqual([
      'src/empty-record.ts',
      'src/mixed.ts',
      'src/omitted.ts',
      'src/unreported-all.ts',
    ]);
    for (const file of result.files) {
      expect(file.covered).toEqual([]);
      expect(file.reports).toEqual([]);
    }
  });
});
