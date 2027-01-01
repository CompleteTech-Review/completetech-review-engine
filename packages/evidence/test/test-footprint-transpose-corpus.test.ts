import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ChangedFile, LineRange } from '../src/changed-lines.js';
import { buildTestpilotLineMap, type TestCoverageReport } from '../src/testpilot-line-map.js';
import { buildTestpilotTestFootprint } from '../src/testpilot-test-footprint.js';

interface CorpusCase {
  readonly id: string;
  readonly changedFiles: readonly ChangedFile[];
  readonly reports: readonly {
    readonly testId: string;
    readonly files: readonly { readonly path: string; readonly content: string }[];
  }[];
  readonly expected: {
    readonly covered: readonly {
      readonly path: string;
      readonly line: number;
      readonly testId: string;
    }[];
    readonly uncovered: readonly {
      readonly path: string;
      readonly line: number;
      readonly testId: string;
    }[];
    readonly notInstrumented: readonly {
      readonly path: string;
      readonly line: number;
      readonly testId: string;
    }[];
    readonly absent: readonly { readonly path: string; readonly testId: string }[];
  };
}

interface Corpus {
  readonly binding: { readonly repository: string; readonly head: string };
  readonly cases: readonly CorpusCase[];
}

const corpus = JSON.parse(
  readFileSync(
    resolve(
      process.cwd(),
      '../../fixtures/evaluation/test-footprint-transpose-corpus-v1/corpus.json',
    ),
    'utf8',
  ),
) as Corpus;
const provenance = { toolName: 'synthetic-coverage', toolVersion: '1', tier: 1 as const };

function expand(path: string, ranges: readonly LineRange[]): string[] {
  const cells: string[] = [];
  for (const range of ranges)
    for (let line = range.start; line <= range.end; line++) cells.push(`${path}:${line}`);
  return cells;
}

function cellKey(cell: { readonly path: string; readonly line: number; readonly testId: string }) {
  return `${cell.path}:${cell.line}\0${cell.testId}`;
}

function reportInputs(testCase: CorpusCase): TestCoverageReport[] {
  return testCase.reports.map((item) => ({
    binding: corpus.binding,
    testId: item.testId,
    attribution: 'per-test',
    format: 'lcov',
    provenance,
    bytes: Buffer.from(
      item.files.map(({ path, content }) => `SF:${path}\n${content}end_of_record\n`).join(''),
    ),
  }));
}

function score(actual: readonly string[], expected: readonly string[]) {
  const actualSet = new Set(actual);
  const expectedSet = new Set(expected);
  const truePositives = [...actualSet].filter((key) => expectedSet.has(key)).length;
  const falsePositives = [...actualSet].filter((key) => !expectedSet.has(key)).length;
  const falseNegatives = [...expectedSet].filter((key) => !actualSet.has(key)).length;
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precision: actualSet.size === 0 ? 1 : truePositives / actualSet.size,
    recall: expectedSet.size === 0 ? 1 : truePositives / expectedSet.size,
  };
}

function requireExactLabels(actual: readonly string[], expected: readonly string[]): void {
  const result = score(actual, expected);
  if (result.falsePositives !== 0 || result.falseNegatives !== 0)
    throw new Error(
      `label mismatch: ${JSON.stringify({
        ...result,
        falsePositives: actual.filter((key) => !new Set(expected).has(key)),
        falseNegatives: expected.filter((key) => !new Set(actual).has(key)),
      })}`,
    );
}

describe('TestPilot test-footprint transpose corpus', () => {
  for (const testCase of corpus.cases) {
    it(`${testCase.id}: recovers the hand-labelled matrix and global union`, () => {
      const reports = reportInputs(testCase);
      const footprint = buildTestpilotTestFootprint(corpus.binding, testCase.changedFiles, reports);
      if (testCase.id === 'clean-permutation-split-ranges') {
        const baseline = corpus.cases[0]!;
        expect(footprint).toEqual(
          buildTestpilotTestFootprint(
            corpus.binding,
            baseline.changedFiles,
            reportInputs(baseline),
          ),
        );
      }
      const actual = {
        covered: [] as string[],
        uncovered: [] as string[],
        notInstrumented: [] as string[],
      };
      const absent: string[] = [];

      for (const test of footprint.tests)
        for (const file of test.files) {
          if (!file.reported) {
            absent.push(`${file.path}\0${test.testId}`);
            continue;
          }
          actual.covered.push(
            ...expand(file.path, file.covered).map((key) => `${key}\0${test.testId}`),
          );
          actual.uncovered.push(
            ...expand(file.path, file.uncovered).map((key) => `${key}\0${test.testId}`),
          );
          actual.notInstrumented.push(
            ...expand(file.path, file.notInstrumented).map((key) => `${key}\0${test.testId}`),
          );
        }

      for (const state of ['covered', 'uncovered', 'notInstrumented'] as const) {
        const expected = testCase.expected[state].map(cellKey);
        const observed = actual[state].sort();
        try {
          requireExactLabels(observed, expected);
        } catch (error) {
          throw new Error(`${state}: ${String(error)}`, { cause: error });
        }
        const result = score(observed, expected);
        expect(result.precision).toBe(1);
        expect(result.recall).toBe(1);
      }
      expect(absent.sort()).toEqual(
        testCase.expected.absent.map(({ path, testId }) => `${path}\0${testId}`).sort(),
      );

      const unionLines = new Set(actual.covered.map((key) => key.slice(0, key.indexOf('\0'))));
      expect(unionLines.size).toBe(footprint.summary.coveredLines);
      const lineMap = buildTestpilotLineMap(corpus.binding, testCase.changedFiles, reports);
      expect(lineMap.summary.coveredLines).toBe(unionLines.size);
      expect(footprint.summary.changedLines).toBe(9);
    });
  }

  it('fails exact-label scoring for a deliberately missed or spurious cell', () => {
    const expected = corpus.cases[0]!.expected.covered.map(cellKey);
    const missed = expected.slice(1);
    const spurious = [...expected, 'alpha.ts:99\0test-a'];
    expect(() => requireExactLabels(missed, expected)).toThrow('label mismatch');
    expect(() => requireExactLabels(spurious, expected)).toThrow('label mismatch');
  });
});
