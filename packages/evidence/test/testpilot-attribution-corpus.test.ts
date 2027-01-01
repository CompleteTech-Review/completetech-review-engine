import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  buildTestpilotLineMap,
  TestpilotBindingMismatchError,
  type TestCoverageReport,
} from '../src/testpilot-line-map.js';

interface Membership {
  path: string;
  line: number;
  testId: string;
}
interface Unknown extends Membership {
  reason: 'not-instrumented' | 'file-absent';
}
interface Labels {
  coveredLines: number;
  memberships: Membership[];
  uncovered: Membership[];
  unknown: Unknown[];
}
interface CorpusCase {
  id: string;
  head: string;
  changedFiles: { path: string; lines: { start: number; end: number }[] }[];
  reports: { testId: string; format: 'lcov' | 'cobertura-xml'; content: string }[];
  expected: Labels;
}
interface Corpus {
  version: number;
  cases: CorpusCase[];
}

const corpus = JSON.parse(
  readFileSync(
    new URL('./fixtures/evaluation/testpilot-attribution-corpus-v1/corpus.json', import.meta.url),
    'utf8',
  ),
) as Corpus;
const repository = 'synthetic/test-pilot';
const provenance = { toolName: 'synthetic-coverage', toolVersion: '1', tier: 1 as const };

function expand(path: string, ranges: readonly { start: number; end: number }[], testId: string) {
  return ranges.flatMap(({ start, end }) =>
    Array.from({ length: end - start + 1 }, (_, offset) => ({
      path,
      line: start + offset,
      testId,
    })),
  );
}

function key(value: object): string {
  return JSON.stringify(value);
}

function assertOneToOne(expected: readonly object[], actual: readonly object[]): void {
  expect(actual.map(key).sort()).toEqual(expected.map(key).sort());
}

function evaluate(testCase: CorpusCase) {
  const binding = { repository, head: testCase.head };
  const reports: TestCoverageReport[] = testCase.reports.map((report) => ({
    binding,
    testId: report.testId,
    attribution: 'per-test',
    format: report.format,
    provenance,
    bytes: Buffer.from(report.content),
  }));
  const result = buildTestpilotLineMap(binding, testCase.changedFiles, reports);
  const labels: Omit<Labels, 'coveredLines'> = { memberships: [], uncovered: [], unknown: [] };
  for (const file of result.files) {
    for (const covered of file.covered)
      for (const testId of covered.testIds)
        labels.memberships.push(...expand(file.path, [covered], testId));
    for (const report of file.reports) {
      if (!report.reported) {
        labels.unknown.push(
          ...expand(
            file.path,
            testCase.changedFiles.find((changed) => changed.path === file.path)!.lines,
            report.testId,
          ).map((label) => ({ ...label, reason: 'file-absent' as const })),
        );
      } else {
        labels.uncovered.push(...expand(file.path, report.uncovered, report.testId));
        labels.unknown.push(
          ...expand(file.path, report.notInstrumented, report.testId).map((label) => ({
            ...label,
            reason: 'not-instrumented' as const,
          })),
        );
      }
    }
  }
  return { result, labels };
}

function membershipCounts(expected: readonly Membership[], observed: readonly Membership[]) {
  const expectedSet = new Set(expected.map(key));
  const observedSet = new Set(observed.map(key));
  const truePositives = [...observedSet].filter((label) => expectedSet.has(label)).length;
  const extras = [...observedSet].filter((label) => !expectedSet.has(label)).length;
  const misses = [...expectedSet].filter((label) => !observedSet.has(label)).length;
  return {
    precision: truePositives / (truePositives + extras),
    recall: truePositives / (truePositives + misses),
    truePositives,
    extras,
    misses,
  };
}

describe('Testpilot exact attribution corpus', () => {
  it('matches independently authored LCOV and Cobertura labels and line totals', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id)).toEqual(['overlapping-lcov-cobertura']);
    for (const testCase of corpus.cases) {
      const { result, labels } = evaluate(testCase);
      expect(result.summary.coveredLines).toBe(testCase.expected.coveredLines);
      assertOneToOne(testCase.expected.memberships, labels.memberships);
      assertOneToOne(testCase.expected.uncovered, labels.uncovered);
      assertOneToOne(testCase.expected.unknown, labels.unknown);
      expect(membershipCounts(testCase.expected.memberships, labels.memberships)).toEqual({
        precision: 1,
        recall: 1,
        truePositives: 3,
        extras: 0,
        misses: 0,
      });
    }
  });

  it('detects a perturbed test identity as both an extra and a miss', () => {
    const { labels } = evaluate(corpus.cases[0]!);
    const expected = corpus.cases[0]!.expected.memberships;
    const perturbed = labels.memberships.map((label, index) =>
      index === 0 ? { ...label, testId: 'wrong-test' } : label,
    );
    expect(membershipCounts(expected, perturbed)).toEqual({
      precision: 2 / 3,
      recall: 2 / 3,
      truePositives: 2,
      extras: 1,
      misses: 1,
    });
    expect(() => assertOneToOne(expected, perturbed)).toThrow();
  });

  it('rejects any foreign head across the full report input', () => {
    const testCase = corpus.cases[0]!;
    const binding = { repository, head: testCase.head };
    const reports: TestCoverageReport[] = testCase.reports.map((report, index) => ({
      binding: { ...binding, ...(index === 1 ? { head: '2'.repeat(40) } : {}) },
      testId: report.testId,
      attribution: 'per-test',
      format: report.format,
      provenance,
      bytes: Buffer.from(report.content),
    }));
    expect(() => buildTestpilotLineMap(binding, testCase.changedFiles, reports)).toThrow(
      TestpilotBindingMismatchError,
    );
  });
});
