import { describe, expect, it } from 'vitest';
import { TestpilotBindingMismatchError, type LineMapBinding } from '../src/testpilot-line-map.js';
import {
  composeTestpilotReportShards,
  TestpilotShardConflictError,
  TestpilotShardProvenanceMismatchError,
  type ExpectedTestShard,
  type TestCoverageShard,
} from '../src/testpilot-report-shards.js';
import { buildTestpilotShardCoverageConfidence } from '../src/testpilot-shard-coverage-confidence.js';

const binding: LineMapBinding = { repository: 'org/repo', head: 'a'.repeat(40) };
const provenance = { toolName: 'coverage', toolVersion: '1', tier: 1 as const };
const changes = [
  { path: 'a.ts', lines: [{ start: 1, end: 8 }] },
  { path: 'b.ts', lines: [{ start: 1, end: 3 }] },
  { path: 'unreported.ts', lines: [{ start: 1, end: 2 }] },
];

const expectedShard = (
  testId: string,
  shardId: string,
  executionId = 'exec-1',
  overrideBinding: LineMapBinding = binding,
): ExpectedTestShard => ({
  binding: overrideBinding,
  testId,
  executionId,
  shardId,
});

const shard = (
  testId: string,
  shardId: string,
  content: string,
  overrides: Partial<TestCoverageShard> = {},
): TestCoverageShard => ({
  binding,
  testId,
  executionId: 'exec-1',
  shardId,
  attribution: 'per-test',
  format: 'lcov',
  provenance,
  bytes: Buffer.from(content),
  ...overrides,
});

const coberturaDoc = (
  files: readonly { filePath: string; lines: readonly { line: number; hits: number }[] }[],
): string =>
  `<coverage><packages><package><classes>${files
    .map(
      ({ filePath, lines }) =>
        `<class filename="${filePath}"><lines>${lines
          .map(({ line, hits }) => `<line number="${line}" hits="${hits}"/>`)
          .join('')}</lines></class>`,
    )
    .join('')}</classes></package></packages></coverage>`;

describe('TestPilot shard coverage confidence', () => {
  it('distinguishes lines covered solely by incomplete tests from lines also covered by complete tests with overlapping LCOV and Cobertura shards', () => {
    const expected = [
      expectedShard('test-complete', 's-lcov', 'exec-c'),
      expectedShard('test-complete', 's-cob', 'exec-c'),
      expectedShard('test-incomplete', 's-1', 'exec-i'),
      expectedShard('test-incomplete', 's-2', 'exec-i'),
    ];
    // test-complete has both shards (LCOV + Cobertura): covers a.ts 2..4, b.ts 1
    // test-incomplete is missing s-2: covers a.ts 1..3, a.ts 5 (zero hit on a.ts 6, 7)
    // Line 1: incomplete only
    // Line 2..3: both complete and incomplete -> complete_test_covered, retains both groups
    // Line 4: complete only -> complete_test_covered
    // Line 5: incomplete only -> incomplete_tests_only
    // Lines 6..8: zero-hit / uninstrumented -> never positive
    const lcovComplete = shard(
      'test-complete',
      's-lcov',
      'SF:a.ts\nDA:2,1\nDA:3,1\nDA:6,0\nend_of_record\n',
      { executionId: 'exec-c' },
    );
    const combinedCompleteCob = coberturaDoc([
      {
        filePath: 'a.ts',
        lines: [
          { line: 3, hits: 2 },
          { line: 4, hits: 1 },
          { line: 7, hits: 0 },
        ],
      },
      {
        filePath: 'b.ts',
        lines: [
          { line: 1, hits: 1 },
          { line: 2, hits: 0 },
        ],
      },
    ]);
    const cobComplete = shard('test-complete', 's-cob', combinedCompleteCob, {
      executionId: 'exec-c',
      format: 'cobertura-xml',
    });
    const incompleteShard = shard(
      'test-incomplete',
      's-1',
      'SF:a.ts\nDA:1,1\nDA:2,1\nDA:3,1\nDA:5,1\nDA:6,0\nend_of_record\n',
      { executionId: 'exec-i' },
    );
    const validShards: TestCoverageShard[] = [lcovComplete, cobComplete, incompleteShard];

    const mapper = composeTestpilotReportShards(binding, changes, expected, validShards);
    const result = buildTestpilotShardCoverageConfidence(binding, changes, expected, validShards);

    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.binding).toEqual(binding);
    expect(result.complete).toBe(false);
    expect(result.missing).toEqual(mapper.missing);
    expect(result.tests).toEqual(mapper.tests);
    expect(result.summary).toEqual({
      changedLines: mapper.summary.changedLines,
      coveredLines: mapper.summary.coveredLines,
      completeTestCoveredLines: 4,
      incompleteOnlyCoveredLines: 2,
      expectedShards: 4,
      receivedShards: 3,
      missingShards: 1,
      completeTests: 1,
      incompleteTests: 1,
    });
    expect(
      result.summary.completeTestCoveredLines + result.summary.incompleteOnlyCoveredLines,
    ).toBe(mapper.summary.coveredLines);

    expect(result.files).toEqual([
      {
        path: 'a.ts',
        completeTestCoveredLines: 3,
        incompleteOnlyCoveredLines: 2,
        coveredLines: 5,
        ranges: [
          {
            start: 1,
            end: 1,
            confidence: 'incomplete_tests_only',
            completeTestIds: [],
            incompleteTestIds: ['test-incomplete'],
          },
          {
            start: 2,
            end: 3,
            confidence: 'complete_test_covered',
            completeTestIds: ['test-complete'],
            incompleteTestIds: ['test-incomplete'],
          },
          {
            start: 4,
            end: 4,
            confidence: 'complete_test_covered',
            completeTestIds: ['test-complete'],
            incompleteTestIds: [],
          },
          {
            start: 5,
            end: 5,
            confidence: 'incomplete_tests_only',
            completeTestIds: [],
            incompleteTestIds: ['test-incomplete'],
          },
        ],
      },
      {
        path: 'b.ts',
        completeTestCoveredLines: 1,
        incompleteOnlyCoveredLines: 0,
        coveredLines: 1,
        ranges: [
          {
            start: 1,
            end: 1,
            confidence: 'complete_test_covered',
            completeTestIds: ['test-complete'],
            incompleteTestIds: [],
          },
        ],
      },
      {
        path: 'unreported.ts',
        completeTestCoveredLines: 0,
        incompleteOnlyCoveredLines: 0,
        coveredLines: 0,
        ranges: [],
      },
    ]);
  });

  it('deduplicates identical duplicate shard deliveries and rejects conflicting duplicates', () => {
    const expected = [
      expectedShard('test-a', 'shard-1', 'exec-a'),
      expectedShard('test-a', 'shard-2', 'exec-a'),
    ];
    const s1 = shard('test-a', 'shard-1', 'SF:a.ts\nDA:1,1\nDA:2,1\nend_of_record\n', {
      executionId: 'exec-a',
    });
    const duplicate = shard('test-a', 'shard-1', 'SF:a.ts\nDA:1,1\nDA:2,1\nend_of_record\n', {
      executionId: 'exec-a',
    });

    const result = buildTestpilotShardCoverageConfidence(binding, changes, expected, [
      s1,
      duplicate,
    ]);
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.complete).toBe(false);
    expect(result.summary.receivedShards).toBe(1);
    expect(result.summary.missingShards).toBe(1);
    expect(result.summary.coveredLines).toBe(2);
    expect(result.summary.completeTestCoveredLines).toBe(0);
    expect(result.summary.incompleteOnlyCoveredLines).toBe(2);

    const conflicting = shard('test-a', 'shard-1', 'SF:a.ts\nDA:1,0\nDA:2,1\nend_of_record\n', {
      executionId: 'exec-a',
    });
    expect(() =>
      buildTestpilotShardCoverageConfidence(binding, changes, expected, [s1, conflicting]),
    ).toThrow(TestpilotShardConflictError);
  });

  it('does not downgrade lines covered by a complete test when an unrelated test is incomplete', () => {
    const expected = [
      expectedShard('test-complete', 's-1', 'exec-c'),
      expectedShard('test-unrelated', 's-1', 'exec-u'),
      expectedShard('test-unrelated', 's-2', 'exec-u'),
    ];
    const completeShard = shard(
      'test-complete',
      's-1',
      'SF:a.ts\nDA:1,1\nDA:2,1\nend_of_record\n',
      {
        executionId: 'exec-c',
      },
    );
    const unrelatedShard = shard('test-unrelated', 's-1', 'SF:b.ts\nDA:1,0\nend_of_record\n', {
      executionId: 'exec-u',
    });

    const result = buildTestpilotShardCoverageConfidence(binding, changes, expected, [
      completeShard,
      unrelatedShard,
    ]);
    expect(result.complete).toBe(false);
    expect(result.summary.completeTests).toBe(1);
    expect(result.summary.incompleteTests).toBe(1);
    expect(result.summary.coveredLines).toBe(2);
    expect(result.summary.completeTestCoveredLines).toBe(2);
    expect(result.summary.incompleteOnlyCoveredLines).toBe(0);
    expect(result.files[0]?.ranges).toEqual([
      {
        start: 1,
        end: 2,
        confidence: 'complete_test_covered',
        completeTestIds: ['test-complete'],
        incompleteTestIds: [],
      },
    ]);
    // Missing shard must never turn a zero hit in b.ts into a positive observation.
    expect(result.files[1]?.coveredLines).toBe(0);
    expect(result.files[1]?.ranges).toEqual([]);
  });

  it('upgrades confidence without changing hit counts when a late shard completes a test', () => {
    const expected = [
      expectedShard('test-a', 'shard-1', 'exec-a'),
      expectedShard('test-a', 'shard-2', 'exec-a'),
    ];
    const s1 = shard('test-a', 'shard-1', 'SF:a.ts\nDA:1,1\nDA:2,1\nDA:3,0\nend_of_record\n', {
      executionId: 'exec-a',
    });
    // Late shard reports only zero hits on already-uncovered/uninstrumented lines.
    const lateZeroShard = shard('test-a', 'shard-2', 'SF:a.ts\nDA:3,0\nend_of_record\n', {
      executionId: 'exec-a',
    });

    const before = buildTestpilotShardCoverageConfidence(binding, changes, expected, [s1]);
    const after = buildTestpilotShardCoverageConfidence(binding, changes, expected, [
      s1,
      lateZeroShard,
    ]);

    expect(before.complete).toBe(false);
    expect(before.summary.coveredLines).toBe(2);
    expect(before.summary.completeTestCoveredLines).toBe(0);
    expect(before.summary.incompleteOnlyCoveredLines).toBe(2);

    expect(after.complete).toBe(true);
    expect(after.summary.coveredLines).toBe(before.summary.coveredLines);
    expect(after.summary.completeTestCoveredLines).toBe(2);
    expect(after.summary.incompleteOnlyCoveredLines).toBe(0);
    expect(after.files[0]?.ranges).toEqual([
      {
        start: 1,
        end: 2,
        confidence: 'complete_test_covered',
        completeTestIds: ['test-a'],
        incompleteTestIds: [],
      },
    ]);
  });

  it('keeps zero-hit and missing-shard lines non-positive and reconciles totals with the mapper', () => {
    const expected = [
      expectedShard('test-a', 'shard-1', 'exec-a'),
      expectedShard('test-a', 'shard-2', 'exec-a'),
    ];
    const zeroOnly = shard('test-a', 'shard-1', 'SF:a.ts\nDA:1,0\nDA:2,0\nend_of_record\n', {
      executionId: 'exec-a',
    });
    const mapper = composeTestpilotReportShards(binding, changes, expected, [zeroOnly]);
    const result = buildTestpilotShardCoverageConfidence(binding, changes, expected, [zeroOnly]);

    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.summary.coveredLines).toBe(0);
    expect(result.summary.coveredLines).toBe(mapper.summary.coveredLines);
    expect(result.summary.completeTestCoveredLines).toBe(0);
    expect(result.summary.incompleteOnlyCoveredLines).toBe(0);
    expect(result.files.every((file) => file.ranges.length === 0)).toBe(true);
  });

  it('coalesces adjacent equal ranges per path and produces identical output on reordered inputs', () => {
    const expectedA = [
      expectedShard('test-a', 's-1', 'exec-a'),
      expectedShard('test-b', 's-1', 'exec-b'),
      expectedShard('test-b', 's-2', 'exec-b'),
    ];
    const expectedB = [expectedA[2]!, expectedA[0]!, expectedA[1]!];

    const sA = shard('test-a', 's-1', 'SF:a.ts\nDA:1,1\nDA:2,1\nend_of_record\n', {
      executionId: 'exec-a',
    });
    const sB = shard('test-b', 's-1', 'SF:a.ts\nDA:1,1\nDA:2,1\nend_of_record\n', {
      executionId: 'exec-b',
    });

    const first = buildTestpilotShardCoverageConfidence(binding, changes, expectedA, [sA, sB]);
    const second = buildTestpilotShardCoverageConfidence(
      binding,
      [...changes].reverse(),
      expectedB,
      [sB, sA],
    );
    expect(second).toEqual(first);
    expect(first.files[0]?.ranges).toEqual([
      {
        start: 1,
        end: 2,
        confidence: 'complete_test_covered',
        completeTestIds: ['test-a'],
        incompleteTestIds: ['test-b'],
      },
    ]);
  });

  it('propagates binding and provenance mismatches from composeTestpilotReportShards', () => {
    const expected = [expectedShard('test-a', 'shard-1', 'exec-1')];
    const staleHead = shard('test-a', 'shard-1', 'SF:a.ts\nDA:1,1\nend_of_record\n', {
      binding: { ...binding, head: 'b'.repeat(40) },
    });
    expect(() =>
      buildTestpilotShardCoverageConfidence(binding, changes, expected, [staleHead]),
    ).toThrow(TestpilotBindingMismatchError);

    const wrongExec = shard('test-a', 'shard-1', 'SF:a.ts\nDA:1,1\nend_of_record\n', {
      executionId: 'exec-other',
    });
    expect(() =>
      buildTestpilotShardCoverageConfidence(binding, changes, expected, [wrongExec]),
    ).toThrow(TestpilotShardProvenanceMismatchError);
  });
});
