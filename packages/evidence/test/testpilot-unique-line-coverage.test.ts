import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  TestpilotBindingMismatchError,
  type TestCoverageReport,
} from '../src/testpilot-line-map.js';
import {
  buildTestpilotUniqueLineCoverage,
  TestpilotIncompleteInventoryError,
  type NoHitClassification,
} from '../src/testpilot-unique-line-coverage.js';

interface ExclusiveLabel {
  path: string;
  start: number;
  end: number;
  testId: string;
}
interface SharedLabel {
  path: string;
  start: number;
  end: number;
  testIds: string[];
}
interface NoHitLabel {
  path: string;
  start: number;
  end: number;
  classification: NoHitClassification;
  uncoveredBy: string[];
  notInstrumentedBy: string[];
  absentReportTestIds: string[];
}
interface CorpusReport {
  testId: string;
  head?: string;
  format: 'lcov' | 'cobertura-xml';
  content: string;
}
interface CorpusCase {
  id: string;
  kind: 'projection' | 'error';
  head: string;
  changedFiles: { path: string; lines: { start: number; end: number }[] }[];
  inventory: { complete: boolean; testIds: string[] };
  reports: CorpusReport[];
  expected?: {
    exclusive: ExclusiveLabel[];
    shared: SharedLabel[];
    noHit: NoHitLabel[];
  };
  expectedError?: string;
}
interface Corpus {
  version: number;
  description: string;
  cases: CorpusCase[];
}

const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/testpilot-unique-line-coverage-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as Corpus;

const repository = 'synthetic/test-pilot';
const provenance = { toolName: 'synthetic-coverage', toolVersion: '1', tier: 1 as const };

function makeReport(
  head: string,
  testId: string,
  content: string,
  format: 'lcov' | 'cobertura-xml' = 'lcov',
): TestCoverageReport {
  return {
    binding: { repository, head },
    testId,
    attribution: 'per-test',
    format,
    provenance,
    bytes: Buffer.from(content),
  };
}

function key(value: object): string {
  return JSON.stringify(value, Object.keys(value).sort());
}

function assertExactSet(expected: readonly object[], actual: readonly object[]): void {
  expect(actual.map(key).sort()).toEqual(expected.map(key).sort());
}

describe('buildTestpilotUniqueLineCoverage', () => {
  it('replays the synthetic corpus and scores exact path, range, and test labels', () => {
    expect(corpus.version).toBe(1);
    const expectedIds = [
      'clean-no-reports',
      'clean-shared-control',
      'head-mismatch',
      'overlapping-reports',
      'second-test-covers-former-exclusive',
      'split-interval',
      'unreported-file',
    ];
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual(expectedIds);

    let tp = 0;
    let fp = 0;
    let fn = 0;

    for (const testCase of corpus.cases) {
      const binding = { repository, head: testCase.head };
      const reports: TestCoverageReport[] = testCase.reports.map((report) =>
        makeReport(report.head ?? testCase.head, report.testId, report.content, report.format),
      );
      const input = {
        binding,
        changedFiles: testCase.changedFiles,
        inventory: {
          binding,
          complete: testCase.inventory.complete,
          testIds: testCase.inventory.testIds,
        },
        reports,
      };

      if (testCase.kind === 'error') {
        expect(() => buildTestpilotUniqueLineCoverage(input)).toThrow(
          testCase.expectedError === 'TestpilotBindingMismatchError'
            ? TestpilotBindingMismatchError
            : Error,
        );
        continue;
      }

      const result = buildTestpilotUniqueLineCoverage(input);
      expect(result.evidenceLevel).toBe('model_inferred');
      expect(result.executionClaimed).toBe(false);
      expect(result.exclusivityClaimed).toBe(true);
      expect(result.binding).toEqual(binding);

      const actualExclusive: ExclusiveLabel[] = [];
      const actualShared: SharedLabel[] = [];
      const actualNoHit: NoHitLabel[] = [];
      for (const file of result.files) {
        for (const r of file.exclusiveRanges)
          actualExclusive.push({ path: file.path, start: r.start, end: r.end, testId: r.testId });
        for (const r of file.sharedRanges)
          actualShared.push({
            path: file.path,
            start: r.start,
            end: r.end,
            testIds: [...r.testIds],
          });
        for (const r of file.noHitRanges)
          actualNoHit.push({
            path: file.path,
            start: r.start,
            end: r.end,
            classification: r.classification,
            uncoveredBy: [...r.uncoveredBy],
            notInstrumentedBy: [...r.notInstrumentedBy],
            absentReportTestIds: [...r.absentReportTestIds],
          });
      }

      assertExactSet(testCase.expected!.exclusive, actualExclusive);
      assertExactSet(testCase.expected!.shared, actualShared);
      assertExactSet(testCase.expected!.noHit, actualNoHit);

      const expectedKeys = new Set(testCase.expected!.exclusive.map(key));
      const observedKeys = new Set(actualExclusive.map(key));
      for (const label of observedKeys) {
        if (expectedKeys.has(label)) tp++;
        else fp++;
      }
      for (const label of expectedKeys) {
        if (!observedKeys.has(label)) fn++;
      }

      // Check summary conservation invariant: exclusive + shared + noHit === changedLines
      expect(
        result.summary.exclusiveLines + result.summary.sharedLines + result.summary.noHitLines,
      ).toBe(result.summary.changedLines);
      expect(result.summary.exclusiveLines + result.summary.sharedLines).toBe(
        result.summary.coveredLines,
      );
    }

    expect({
      precision: tp / (tp + fp),
      recall: tp / (tp + fn),
      falsePositives: fp,
      falseNegatives: fn,
    }).toEqual({ precision: 1, recall: 1, falsePositives: 0, falseNegatives: 0 });
  });

  it('produces identical output regardless of input report or inventory order', () => {
    const head = 'a'.repeat(40);
    const binding = { repository, head };
    const changedFiles = [{ path: 'src/a.ts', lines: [{ start: 1, end: 5 }] }];
    const r1 = makeReport(head, 'test-1', 'SF:src/a.ts\nDA:1,1\nDA:2,1\nDA:3,1\nend_of_record\n');
    const r2 = makeReport(head, 'test-2', 'SF:src/a.ts\nDA:2,1\nDA:4,0\nend_of_record\n');
    const first = buildTestpilotUniqueLineCoverage({
      binding,
      changedFiles,
      inventory: { binding, complete: true, testIds: ['test-2', 'test-1'] },
      reports: [r2, r1],
    });
    const second = buildTestpilotUniqueLineCoverage({
      binding,
      changedFiles,
      inventory: { binding, complete: true, testIds: ['test-1', 'test-2'] },
      reports: [r1, r2],
    });
    expect(first).toEqual(second);
    expect(first.byTest).toEqual([
      {
        testId: 'test-1',
        exclusiveFiles: [
          {
            path: 'src/a.ts',
            ranges: [
              { start: 1, end: 1 },
              { start: 3, end: 3 },
            ],
            lineCount: 2,
          },
        ],
        exclusiveLineCount: 2,
        sharedLineCount: 1,
        reportedFiles: 1,
        absentFiles: [],
      },
      {
        testId: 'test-2',
        exclusiveFiles: [],
        exclusiveLineCount: 0,
        sharedLineCount: 1,
        reportedFiles: 1,
        absentFiles: [],
      },
    ]);
  });

  it('refuses exclusivity claims when inventory is incomplete or mismatched', () => {
    const head = 'a'.repeat(40);
    const binding = { repository, head };
    const changedFiles = [{ path: 'src/a.ts', lines: [{ start: 1, end: 1 }] }];
    const r1 = makeReport(head, 'test-1', 'SF:src/a.ts\nDA:1,1\nend_of_record\n');
    const r2 = makeReport(head, 'test-2', 'SF:src/a.ts\nDA:1,1\nend_of_record\n');

    expect(() =>
      buildTestpilotUniqueLineCoverage({
        binding,
        changedFiles,
        inventory: { binding, complete: false, testIds: ['test-1'] },
        reports: [r1],
      }),
    ).toThrow(TestpilotIncompleteInventoryError);

    expect(() =>
      buildTestpilotUniqueLineCoverage({
        binding,
        changedFiles,
        inventory: { binding, complete: true, testIds: ['test-1', 'test-2'] },
        reports: [r1],
      }),
    ).toThrow(TestpilotIncompleteInventoryError);

    expect(() =>
      buildTestpilotUniqueLineCoverage({
        binding,
        changedFiles,
        inventory: { binding, complete: true, testIds: ['test-1'] },
        reports: [r1, r2],
      }),
    ).toThrow(TestpilotIncompleteInventoryError);
  });

  it('rejects inventory binding mismatches and malformed inputs', () => {
    const head = 'a'.repeat(40);
    const otherHead = 'b'.repeat(40);
    const binding = { repository, head };
    const changedFiles = [{ path: 'src/a.ts', lines: [{ start: 1, end: 1 }] }];
    const r1 = makeReport(head, 'test-1', 'SF:src/a.ts\nDA:1,1\nend_of_record\n');

    expect(() =>
      buildTestpilotUniqueLineCoverage({
        binding,
        changedFiles,
        inventory: {
          binding: { repository, head: otherHead },
          complete: true,
          testIds: ['test-1'],
        },
        reports: [r1],
      }),
    ).toThrow(TestpilotBindingMismatchError);

    expect(() =>
      buildTestpilotUniqueLineCoverage({
        binding,
        changedFiles,
        inventory: { binding, complete: true, testIds: ['test-1', 'test-1'] },
        reports: [r1],
      }),
    ).toThrow('invalid_input');

    expect(() =>
      buildTestpilotUniqueLineCoverage({
        binding,
        changedFiles,
        inventory: { binding, complete: true, testIds: Array(65).fill('t') },
        reports: [],
      }),
    ).toThrow('size_limit');
  });

  it('keeps absent reports and uninstrumented lines distinguishable in mixed intervals', () => {
    const head = 'a'.repeat(40);
    const binding = { repository, head };
    const changedFiles = [{ path: 'src/mix.ts', lines: [{ start: 1, end: 3 }] }];
    const r1 = makeReport(head, 't1', 'SF:src/mix.ts\nDA:1,0\nend_of_record\n');
    const r2 = makeReport(head, 't2', 'SF:src/other.ts\nDA:1,1\nend_of_record\n');

    const result = buildTestpilotUniqueLineCoverage({
      binding,
      changedFiles,
      inventory: { binding, complete: true, testIds: ['t1', 't2'] },
      reports: [r1, r2],
    });
    expect(result.files[0]?.noHitRanges).toEqual([
      {
        start: 1,
        end: 1,
        classification: 'mixed',
        uncoveredBy: ['t1'],
        notInstrumentedBy: [],
        absentReportTestIds: ['t2'],
      },
      {
        start: 2,
        end: 3,
        classification: 'mixed',
        uncoveredBy: [],
        notInstrumentedBy: ['t1'],
        absentReportTestIds: ['t2'],
      },
    ]);
    expect(result.byTest.find((t) => t.testId === 't2')?.absentFiles).toEqual(['src/mix.ts']);
    expect(result.byTest.find((t) => t.testId === 't1')?.absentFiles).toEqual([]);
  });

  it('reads getter-backed bindings and inventory entries only once', () => {
    const head = 'a'.repeat(40);
    const binding = { repository, head };
    let headReads = 0;
    const getterBinding = {
      repository,
      get head() {
        headReads++;
        return headReads === 1 ? head : 'b'.repeat(40);
      },
    };
    const r1 = makeReport(head, 'test-1', 'SF:src/a.ts\nDA:1,1\nend_of_record\n');
    const result = buildTestpilotUniqueLineCoverage({
      binding: getterBinding,
      changedFiles: [{ path: 'src/a.ts', lines: [{ start: 1, end: 1 }] }],
      inventory: { binding, complete: true, testIds: ['test-1'] },
      reports: [r1],
    });
    expect(headReads).toBe(1);
    expect(result.binding).toEqual(binding);
  });

  it('is deeply frozen and tracks range counts cleanly', () => {
    const head = 'a'.repeat(40);
    const binding = { repository, head };
    const r1 = makeReport(head, 'test-1', 'SF:src/a.ts\nDA:1,1\nend_of_record\n');
    const result = buildTestpilotUniqueLineCoverage({
      binding,
      changedFiles: [{ path: 'src/a.ts', lines: [{ start: 1, end: 1 }] }],
      inventory: { binding, complete: true, testIds: ['test-1'] },
      reports: [r1],
    });
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.files)).toBe(true);
    expect(Object.isFrozen(result.byTest)).toBe(true);
    expect(Object.isFrozen(result.summary)).toBe(true);
  });
});
