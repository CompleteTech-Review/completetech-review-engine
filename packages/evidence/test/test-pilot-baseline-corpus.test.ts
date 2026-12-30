import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildTestpilotLineMap, type TestCoverageReport } from '../src/testpilot-line-map.js';

interface Membership {
  path: string;
  line: number;
  testId: string;
}
interface Unknown extends Partial<Membership> {
  path: string;
  line: number;
  testId?: string;
  reason: 'not-instrumented' | 'file-absent' | 'no-reports';
}
interface Labels {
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
    new URL('../../../fixtures/evaluation/test-pilot-baseline-v1/corpus.json', import.meta.url),
    'utf8',
  ),
) as Corpus;
const repository = 'synthetic/test-pilot';
const provenance = { toolName: 'synthetic-coverage', toolVersion: '1', tier: 1 as const };

function rangeLabels(
  path: string,
  ranges: readonly { start: number; end: number }[],
  testId: string,
): Membership[] {
  return ranges.flatMap(({ start, end }) =>
    Array.from({ length: end - start + 1 }, (_, offset) => ({
      path,
      line: start + offset,
      testId,
    })),
  );
}

function key(value: object): string {
  return JSON.stringify(value, Object.keys(value).sort());
}

function assertOneToOne(expected: readonly object[], actual: readonly object[]): void {
  const expectedKeys = expected.map(key).sort();
  const actualKeys = actual.map(key).sort();
  expect(actualKeys).toEqual(expectedKeys);
}

function labelsFor(testCase: CorpusCase): Labels {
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
  const labels: Labels = { memberships: [], uncovered: [], unknown: [] };
  if (reports.length === 0)
    expect(result.files.every((file) => file.reports.length === 0)).toBe(true);

  for (const file of result.files) {
    for (const covered of file.covered)
      labels.memberships.push(
        ...rangeLabels(file.path, [covered], covered.testIds[0]!).flatMap((label) =>
          covered.testIds.map((testId) => ({ ...label, testId })),
        ),
      );
    for (const report of file.reports) {
      if (!report.reported) {
        labels.unknown.push(
          ...rangeLabels(
            file.path,
            testCase.changedFiles.find((changed) => changed.path === file.path)!.lines,
            report.testId,
          ).map(({ path, line, testId }) => ({
            path,
            line,
            testId,
            reason: 'file-absent' as const,
          })),
        );
        continue;
      }
      labels.uncovered.push(...rangeLabels(file.path, report.uncovered, report.testId));
      labels.unknown.push(
        ...rangeLabels(file.path, report.notInstrumented, report.testId).map(
          ({ path, line, testId }) => ({ path, line, testId, reason: 'not-instrumented' as const }),
        ),
      );
    }
  }
  if (reports.length === 0)
    for (const changed of testCase.changedFiles)
      labels.unknown.push(
        ...rangeLabels(changed.path, changed.lines, '').map(({ path, line }) => ({
          path,
          line,
          reason: 'no-reports' as const,
        })),
      );
  return labels;
}

describe('TestPilot line-map baseline corpus', () => {
  it('has the complete set of cases and matches every independent label one to one', () => {
    expect(corpus.version).toBe(1);
    const expectedIds = ['clean-no-reports', 'corrected-clean-head', 'seeded-overlap'];
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual(expectedIds);

    let truePositives = 0;
    let extras = 0;
    let misses = 0;
    for (const testCase of corpus.cases) {
      const actual = labelsFor(testCase);
      assertOneToOne(testCase.expected.memberships, actual.memberships);
      assertOneToOne(testCase.expected.uncovered, actual.uncovered);
      assertOneToOne(testCase.expected.unknown, actual.unknown);
      const expected = new Set(testCase.expected.memberships.map(key));
      const observed = new Set(actual.memberships.map(key));
      truePositives += [...observed].filter((label) => expected.has(label)).length;
      extras += [...observed].filter((label) => !expected.has(label)).length;
      misses += [...expected].filter((label) => !observed.has(label)).length;
    }

    expect({
      precision: truePositives / (truePositives + extras),
      recall: truePositives / (truePositives + misses),
      extras,
      misses,
    }).toEqual({ precision: 1, recall: 1, extras: 0, misses: 0 });
  });

  it('rejects a missing case and a changed test-to-line label', () => {
    expect(() =>
      assertOneToOne(
        corpus.cases.map(({ id }) => ({ id })),
        corpus.cases.slice(1).map(({ id }) => ({ id })),
      ),
    ).toThrow();
    const expected = corpus.cases[0]!.expected.memberships;
    const changed = expected.map((membership, index) =>
      index === 0 ? { ...membership, testId: 'wrong-test' } : membership,
    );
    expect(() => assertOneToOne(expected, changed)).toThrow();
  });
});
