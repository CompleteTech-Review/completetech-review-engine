import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { NormalizationError } from '../src/sarif.js';
import {
  TestpilotBindingMismatchError,
  type TestCoverageReport,
} from '../src/testpilot-line-map.js';
import {
  detectTestpilotTestSubstitution,
  TEST_SUBSTITUTION_MAX_CORRESPONDENCES,
  TEST_SUBSTITUTION_MAX_EXPANDED_LINES,
  type SourceLineCorrespondence,
} from '../src/testpilot-test-substitution.js';

interface CorpusReport {
  testId: string;
  head?: string;
  format: 'lcov' | 'cobertura-xml';
  content: string;
}

interface ExpectedRange {
  beforePath: string;
  beforeStart: number;
  beforeEnd: number;
  afterPath: string;
  afterStart: number;
  afterEnd: number;
  beforeTestIds?: string[];
  afterTestIds?: string[];
  retainedTestIds?: string[];
  beforeState?: 'covered' | 'uncovered' | 'not_instrumented';
  afterState?: 'covered' | 'uncovered' | 'not_instrumented';
}

interface CorpusCase {
  id: string;
  kind: 'comparison' | 'error';
  repository: string;
  afterRepository?: string;
  beforeHead: string;
  afterHead: string;
  correspondences: SourceLineCorrespondence[];
  beforeInventory?: { complete: boolean; testIds: string[] };
  afterInventory?: { complete: boolean; testIds: string[] };
  beforeReports: CorpusReport[];
  afterReports: CorpusReport[];
  expected?: {
    totalCoveredLinesConstant: boolean;
    substituted: ExpectedRange[];
    retained: ExpectedRange[];
    uncovered: ExpectedRange[];
    notInstrumented: ExpectedRange[];
    incompleteInventory: ExpectedRange[];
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
    new URL('../../../fixtures/evaluation/testpilot-test-substitution-v1.json', import.meta.url),
    'utf8',
  ),
) as Corpus;

const repository = 'synthetic/test-pilot';
const provenance = { toolName: 'synthetic-coverage', toolVersion: '1', tier: 1 as const };

function makeReport(
  repo: string,
  head: string,
  testId: string,
  content: string,
  format: 'lcov' | 'cobertura-xml' = 'lcov',
): TestCoverageReport {
  return {
    binding: { repository: repo, head },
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

describe('detectTestpilotTestSubstitution', () => {
  it('scores labeled LCOV and Cobertura corpus cases', () => {
    expect(corpus.version).toBe(1);
    let tp = 0;
    let fp = 0;
    let fn = 0;

    for (const testCase of corpus.cases) {
      const beforeBinding = { repository: testCase.repository, head: testCase.beforeHead };
      const afterBinding = {
        repository: testCase.afterRepository ?? testCase.repository,
        head: testCase.afterHead,
      };
      const input = {
        before: {
          binding: beforeBinding,
          reports: testCase.beforeReports.map((r) =>
            makeReport(
              testCase.repository,
              r.head ?? testCase.beforeHead,
              r.testId,
              r.content,
              r.format,
            ),
          ),
          ...(testCase.beforeInventory === undefined
            ? {}
            : { inventory: { binding: beforeBinding, ...testCase.beforeInventory } }),
        },
        after: {
          binding: afterBinding,
          reports: testCase.afterReports.map((r) =>
            makeReport(
              afterBinding.repository,
              r.head ?? testCase.afterHead,
              r.testId,
              r.content,
              r.format,
            ),
          ),
          ...(testCase.afterInventory === undefined
            ? {}
            : { inventory: { binding: afterBinding, ...testCase.afterInventory } }),
        },
        correspondences: testCase.correspondences,
      };

      if (testCase.kind === 'error') {
        expect(() => detectTestpilotTestSubstitution(input)).toThrow(
          testCase.expectedError === 'TestpilotBindingMismatchError'
            ? TestpilotBindingMismatchError
            : NormalizationError,
        );
        continue;
      }

      const result = detectTestpilotTestSubstitution(input);
      expect(result.evidenceLevel).toBe('model_inferred');
      expect(result.executionClaimed).toBe(false);
      expect(result.renameInferenceClaimed).toBe(false);
      expect(result.summary.totalCoveredLinesConstant).toBe(
        testCase.expected!.totalCoveredLinesConstant,
      );

      // Conservation invariant across all buckets
      expect(
        result.summary.substitutedLines +
          result.summary.retainedLines +
          result.summary.uncoveredLines +
          result.summary.notInstrumentedLines +
          result.summary.incompleteInventoryLines,
      ).toBe(result.summary.mappedLines);

      const expectedSub = testCase.expected!.substituted.map((r) => ({
        beforePath: r.beforePath,
        beforeStart: r.beforeStart,
        beforeEnd: r.beforeEnd,
        afterPath: r.afterPath,
        afterStart: r.afterStart,
        afterEnd: r.afterEnd,
        beforeTestIds: r.beforeTestIds ?? [],
        afterTestIds: r.afterTestIds ?? [],
      }));
      const actualSub = result.substitutedRanges.map((r) => ({
        beforePath: r.beforePath,
        beforeStart: r.beforeStart,
        beforeEnd: r.beforeEnd,
        afterPath: r.afterPath,
        afterStart: r.afterStart,
        afterEnd: r.afterEnd,
        beforeTestIds: [...r.beforeTestIds],
        afterTestIds: [...r.afterTestIds],
      }));
      expect(actualSub).toEqual(expectedSub);

      const actualRetained = result.ranges
        .filter((r) => r.classification === 'retained')
        .map((r) => ({
          beforePath: r.beforePath,
          beforeStart: r.beforeStart,
          beforeEnd: r.beforeEnd,
          afterPath: r.afterPath,
          afterStart: r.afterStart,
          afterEnd: r.afterEnd,
          beforeTestIds: [...r.beforeTestIds],
          afterTestIds: [...r.afterTestIds],
          retainedTestIds: [...r.retainedTestIds],
        }));
      expect(actualRetained).toEqual(testCase.expected!.retained);

      const actualUncovered = result.ranges
        .filter((r) => r.classification === 'uncovered')
        .map((r) => ({
          beforePath: r.beforePath,
          beforeStart: r.beforeStart,
          beforeEnd: r.beforeEnd,
          afterPath: r.afterPath,
          afterStart: r.afterStart,
          afterEnd: r.afterEnd,
          beforeState: r.beforeState,
          afterState: r.afterState,
        }));
      expect(actualUncovered).toEqual(testCase.expected!.uncovered);

      const actualNotInstrumented = result.ranges
        .filter((r) => r.classification === 'not_instrumented')
        .map((r) => ({
          beforePath: r.beforePath,
          beforeStart: r.beforeStart,
          beforeEnd: r.beforeEnd,
          afterPath: r.afterPath,
          afterStart: r.afterStart,
          afterEnd: r.afterEnd,
          beforeState: r.beforeState,
          afterState: r.afterState,
        }));
      expect(actualNotInstrumented).toEqual(testCase.expected!.notInstrumented);

      const actualIncomplete = result.ranges
        .filter((r) => r.classification === 'incomplete_inventory')
        .map((r) => ({
          beforePath: r.beforePath,
          beforeStart: r.beforeStart,
          beforeEnd: r.beforeEnd,
          afterPath: r.afterPath,
          afterStart: r.afterStart,
          afterEnd: r.afterEnd,
          beforeTestIds: [...r.beforeTestIds],
          afterTestIds: [...r.afterTestIds],
        }));
      expect(actualIncomplete).toEqual(testCase.expected!.incompleteInventory);

      const expectedKeys = new Set(expectedSub.map(key));
      const observedKeys = new Set(actualSub.map(key));
      for (const label of observedKeys) {
        if (expectedKeys.has(label)) tp++;
        else fp++;
      }
      for (const label of expectedKeys) {
        if (!observedKeys.has(label)) fn++;
      }
    }

    expect({
      precision: tp / (tp + fp),
      recall: tp / (tp + fn),
      falsePositives: fp,
      falseNegatives: fn,
    }).toEqual({ precision: 1, recall: 1, falsePositives: 0, falseNegatives: 0 });
  });

  it('produces identical output when reports, inventories, and correspondences are shuffled', () => {
    const beforeBinding = { repository, head: 'a'.repeat(40) };
    const afterBinding = { repository, head: 'b'.repeat(40) };
    const c1: SourceLineCorrespondence = {
      beforePath: 'src/a.ts',
      beforeStart: 1,
      beforeEnd: 2,
      afterPath: 'src/a-moved.ts',
      afterStart: 10,
      afterEnd: 11,
    };
    const c2: SourceLineCorrespondence = {
      beforePath: 'src/b.ts',
      beforeStart: 5,
      beforeEnd: 5,
      afterPath: 'src/b.ts',
      afterStart: 8,
      afterEnd: 8,
    };
    const b1 = makeReport(
      repository,
      beforeBinding.head,
      'old-1',
      'SF:src/a.ts\nDA:1,1\nDA:2,1\nend_of_record\nSF:src/b.ts\nDA:5,1\nend_of_record\n',
    );
    const b2 = makeReport(
      repository,
      beforeBinding.head,
      'old-2',
      'SF:src/a.ts\nDA:1,1\nend_of_record\n',
    );
    const a1 = makeReport(
      repository,
      afterBinding.head,
      'new-1',
      'SF:src/a-moved.ts\nDA:10,1\nDA:11,1\nend_of_record\nSF:src/b.ts\nDA:8,1\nend_of_record\n',
    );
    const a2 = makeReport(
      repository,
      afterBinding.head,
      'new-2',
      'SF:src/a-moved.ts\nDA:11,1\nend_of_record\n',
    );

    const first = detectTestpilotTestSubstitution({
      before: {
        binding: beforeBinding,
        reports: [b1, b2],
        inventory: { binding: beforeBinding, complete: true, testIds: ['old-1', 'old-2'] },
      },
      after: {
        binding: afterBinding,
        reports: [a1, a2],
        inventory: { binding: afterBinding, complete: true, testIds: ['new-1', 'new-2'] },
      },
      correspondences: [c1, c2],
    });
    const second = detectTestpilotTestSubstitution({
      before: {
        binding: beforeBinding,
        reports: [b2, b1],
        inventory: { binding: beforeBinding, complete: true, testIds: ['old-2', 'old-1'] },
      },
      after: {
        binding: afterBinding,
        reports: [a2, a1],
        inventory: { binding: afterBinding, complete: true, testIds: ['new-2', 'new-1'] },
      },
      correspondences: [c2, c1],
    });
    expect(first).toEqual(second);
    expect(first.summary.totalCoveredLinesConstant).toBe(true);
    expect(first.summary.substitutedLines).toBe(3);
  });

  it('rejects duplicate, overlapping, unequal-length, and oversized correspondences', () => {
    const beforeBinding = { repository, head: 'a'.repeat(40) };
    const afterBinding = { repository, head: 'b'.repeat(40) };
    const base = {
      before: { binding: beforeBinding, reports: [] },
      after: { binding: afterBinding, reports: [] },
    };

    // Exact duplicate
    expect(() =>
      detectTestpilotTestSubstitution({
        ...base,
        correspondences: [
          {
            beforePath: 'src/a.ts',
            beforeStart: 1,
            beforeEnd: 2,
            afterPath: 'src/b.ts',
            afterStart: 1,
            afterEnd: 2,
          },
          {
            beforePath: 'src/a.ts',
            beforeStart: 1,
            beforeEnd: 2,
            afterPath: 'src/b.ts',
            afterStart: 1,
            afterEnd: 2,
          },
        ],
      }),
    ).toThrow(NormalizationError);

    // Duplicate target (after) side
    expect(() =>
      detectTestpilotTestSubstitution({
        ...base,
        correspondences: [
          {
            beforePath: 'src/a.ts',
            beforeStart: 1,
            beforeEnd: 1,
            afterPath: 'src/b.ts',
            afterStart: 5,
            afterEnd: 5,
          },
          {
            beforePath: 'src/c.ts',
            beforeStart: 1,
            beforeEnd: 1,
            afterPath: 'src/b.ts',
            afterStart: 5,
            afterEnd: 5,
          },
        ],
      }),
    ).toThrow(NormalizationError);

    // Unequal lengths (not one-to-one)
    expect(() =>
      detectTestpilotTestSubstitution({
        ...base,
        correspondences: [
          {
            beforePath: 'src/a.ts',
            beforeStart: 1,
            beforeEnd: 3,
            afterPath: 'src/a.ts',
            afterStart: 1,
            afterEnd: 2,
          },
        ],
      }),
    ).toThrow(NormalizationError);

    // Expansion bound
    expect(() =>
      detectTestpilotTestSubstitution({
        ...base,
        correspondences: [
          {
            beforePath: 'src/a.ts',
            beforeStart: 1,
            beforeEnd: TEST_SUBSTITUTION_MAX_EXPANDED_LINES + 1,
            afterPath: 'src/a.ts',
            afterStart: 1,
            afterEnd: TEST_SUBSTITUTION_MAX_EXPANDED_LINES + 1,
          },
        ],
      }),
    ).toThrow('size_limit');

    // Correspondence count bound
    const tooMany: SourceLineCorrespondence[] = Array.from(
      { length: TEST_SUBSTITUTION_MAX_CORRESPONDENCES + 1 },
      (_, i) => ({
        beforePath: 'src/a.ts',
        beforeStart: i + 1,
        beforeEnd: i + 1,
        afterPath: 'src/a.ts',
        afterStart: i + 1,
        afterEnd: i + 1,
      }),
    );
    expect(() =>
      detectTestpilotTestSubstitution({
        ...base,
        correspondences: tooMany,
      }),
    ).toThrow('size_limit');
  });

  it('rejects mismatched report and inventory bindings', () => {
    const beforeBinding = { repository, head: 'a'.repeat(40) };
    const afterBinding = { repository, head: 'b'.repeat(40) };
    const otherHead = 'c'.repeat(40);
    const correspondences: SourceLineCorrespondence[] = [
      {
        beforePath: 'src/a.ts',
        beforeStart: 1,
        beforeEnd: 1,
        afterPath: 'src/a.ts',
        afterStart: 1,
        afterEnd: 1,
      },
    ];

    expect(() =>
      detectTestpilotTestSubstitution({
        before: {
          binding: beforeBinding,
          reports: [
            makeReport(repository, otherHead, 't1', 'SF:src/a.ts\nDA:1,1\nend_of_record\n'),
          ],
        },
        after: { binding: afterBinding, reports: [] },
        correspondences,
      }),
    ).toThrow(TestpilotBindingMismatchError);

    expect(() =>
      detectTestpilotTestSubstitution({
        before: {
          binding: beforeBinding,
          reports: [],
          inventory: { binding: { repository, head: otherHead }, complete: true, testIds: [] },
        },
        after: { binding: afterBinding, reports: [] },
        correspondences,
      }),
    ).toThrow(TestpilotBindingMismatchError);
  });

  it('keeps retained coverage separate even when an inventory is incomplete and never infers test renames', () => {
    const beforeBinding = { repository, head: 'a'.repeat(40) };
    const afterBinding = { repository, head: 'b'.repeat(40) };
    const result = detectTestpilotTestSubstitution({
      before: {
        binding: beforeBinding,
        reports: [
          makeReport(
            repository,
            beforeBinding.head,
            'test_checkout_v1',
            'SF:src/a.ts\nDA:1,1\nDA:2,1\nend_of_record\n',
          ),
          makeReport(
            repository,
            beforeBinding.head,
            'shared-smoke',
            'SF:src/a.ts\nDA:1,1\nend_of_record\n',
          ),
        ],
        inventory: {
          binding: beforeBinding,
          complete: false,
          testIds: ['test_checkout_v1', 'shared-smoke'],
        },
      },
      after: {
        binding: afterBinding,
        reports: [
          makeReport(
            repository,
            afterBinding.head,
            'test_checkout_v2',
            'SF:src/a.ts\nDA:1,1\nDA:2,1\nend_of_record\n',
          ),
          makeReport(
            repository,
            afterBinding.head,
            'shared-smoke',
            'SF:src/a.ts\nDA:1,1\nend_of_record\n',
          ),
        ],
        inventory: {
          binding: afterBinding,
          complete: true,
          testIds: ['test_checkout_v2', 'shared-smoke'],
        },
      },
      correspondences: [
        {
          beforePath: 'src/a.ts',
          beforeStart: 1,
          beforeEnd: 2,
          afterPath: 'src/a.ts',
          afterStart: 1,
          afterEnd: 2,
        },
      ],
    });

    // Line 1 is retained by shared-smoke despite incomplete before inventory.
    // Line 2 has disjoint IDs (test_checkout_v1 vs test_checkout_v2) with incomplete before inventory -> incomplete_inventory.
    expect(result.summary.retainedLines).toBe(1);
    expect(result.summary.incompleteInventoryLines).toBe(1);
    expect(result.summary.substitutedLines).toBe(0);
    expect(result.renameInferenceClaimed).toBe(false);
    expect(result.substitutedRanges).toEqual([]);
  });

  it('treats inventory mismatched with supplied report IDs as incomplete', () => {
    const beforeBinding = { repository, head: 'a'.repeat(40) };
    const afterBinding = { repository, head: 'b'.repeat(40) };
    const result = detectTestpilotTestSubstitution({
      before: {
        binding: beforeBinding,
        reports: [
          makeReport(
            repository,
            beforeBinding.head,
            't-old',
            'SF:src/a.ts\nDA:1,1\nend_of_record\n',
          ),
        ],
        inventory: {
          binding: beforeBinding,
          complete: true,
          testIds: ['t-old', 't-missing'],
        },
      },
      after: {
        binding: afterBinding,
        reports: [
          makeReport(
            repository,
            afterBinding.head,
            't-new',
            'SF:src/a.ts\nDA:1,1\nend_of_record\n',
          ),
        ],
        inventory: {
          binding: afterBinding,
          complete: true,
          testIds: ['t-new'],
        },
      },
      correspondences: [
        {
          beforePath: 'src/a.ts',
          beforeStart: 1,
          beforeEnd: 1,
          afterPath: 'src/a.ts',
          afterStart: 1,
          afterEnd: 1,
        },
      ],
    });
    expect(result.before.inventoryComplete).toBe(false);
    expect(result.after.inventoryComplete).toBe(true);
    expect(result.summary.incompleteInventoryLines).toBe(1);
    expect(result.summary.substitutedLines).toBe(0);
  });

  it('handles empty correspondences and freezes returned objects', () => {
    const beforeBinding = { repository, head: 'a'.repeat(40) };
    const afterBinding = { repository, head: 'b'.repeat(40) };
    const result = detectTestpilotTestSubstitution({
      before: { binding: beforeBinding, reports: [] },
      after: { binding: afterBinding, reports: [] },
      correspondences: [],
    });
    expect(result.summary).toEqual({
      mappedLines: 0,
      beforeCoveredLines: 0,
      afterCoveredLines: 0,
      totalCoveredLinesConstant: true,
      substitutedLines: 0,
      retainedLines: 0,
      uncoveredLines: 0,
      notInstrumentedLines: 0,
      incompleteInventoryLines: 0,
      inventoryComplete: false,
    });
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.ranges)).toBe(true);
    expect(Object.isFrozen(result.substitutedRanges)).toBe(true);
    expect(Object.isFrozen(result.summary)).toBe(true);
  });
});
