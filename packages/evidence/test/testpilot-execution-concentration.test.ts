import { describe, expect, it } from 'vitest';
import {
  EXECUTION_CONCENTRATION_MAX_RANGES,
  projectTestpilotExecutionConcentration,
} from '../src/testpilot-execution-concentration.js';
import {
  assessTestpilotJointCoverage,
  type TestpilotJointCoverageReport,
} from '../src/testpilot-joint-coverage.js';
import { TestpilotBindingMismatchError, type LineMapBinding } from '../src/testpilot-line-map.js';
import {
  TestpilotShardProvenanceMismatchError,
  type ExpectedTestShard,
  type TestCoverageShard,
} from '../src/testpilot-report-shards.js';
import { NormalizationError } from '../src/sarif.js';

const binding: LineMapBinding = { repository: 'org/repo', head: 'a'.repeat(40) };
const provenance = { toolName: 'coverage', toolVersion: '1', tier: 1 as const };

const expectedShard = (
  testId: string,
  shardId: string,
  executionId: string,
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
  executionId: string,
  overrides: Partial<TestCoverageShard> = {},
): TestCoverageShard => ({
  binding,
  testId,
  executionId,
  shardId,
  attribution: 'per-test',
  format: 'lcov',
  provenance,
  bytes: Buffer.from(content),
  ...overrides,
});

/** Line-by-line oracle for small fixtures. */
function oracleSingleExecutionLines(report: TestpilotJointCoverageReport): Map<
  string,
  {
    single: Map<number, { executionId: string; testIds: string[] }>;
    multi: Map<number, { executionIds: string[]; testIds: string[] }>;
    partial: Set<number>;
    uncovered: Set<number>;
    notInstrumented: Set<number>;
  }
> {
  const result = new Map();
  for (const file of report.files) {
    const single = new Map<number, { executionId: string; testIds: string[] }>();
    const multi = new Map<number, { executionIds: string[]; testIds: string[] }>();
    const partial = new Set<number>();
    const uncovered = new Set<number>();
    const notInstrumented = new Set<number>();

    for (const r of file.completeCovered) {
      const execIds = [...new Set(r.tests.map((t) => t.executionId))].sort();
      const testIds = [...new Set(r.tests.map((t) => t.testId))].sort();
      for (let line = r.start; line <= r.end; line++) {
        if (execIds.length === 1) {
          single.set(line, { executionId: execIds[0]!, testIds });
        } else if (execIds.length > 1) {
          multi.set(line, { executionIds: execIds, testIds });
        }
      }
    }
    for (const r of file.partialOnly) {
      for (let line = r.start; line <= r.end; line++) partial.add(line);
    }
    for (const r of file.noReportedHit.uncovered) {
      for (let line = r.start; line <= r.end; line++) uncovered.add(line);
    }
    for (const r of file.noReportedHit.notInstrumented) {
      for (let line = r.start; line <= r.end; line++) notInstrumented.add(line);
    }
    result.set(file.path, { single, multi, partial, uncovered, notInstrumented });
  }
  return result;
}

describe('TestPilot execution concentration projection', () => {
  it('flags complete lines supported by multiple tests that share a single execution ID', () => {
    const changes = [{ path: 'src/app.ts', lines: [{ start: 1, end: 8 }] }];
    const expected = [
      expectedShard('test-a', 's1', 'exec-shared'),
      expectedShard('test-b', 's1', 'exec-shared'),
      expectedShard('test-c', 's1', 'exec-other'),
    ];
    const shards = [
      // test-a and test-b share exec-shared on lines 1..4; test-c (exec-other) joins on lines 4..5
      shard(
        'test-a',
        's1',
        'SF:src/app.ts\nDA:1,1\nDA:2,1\nDA:3,1\nDA:4,1\nDA:7,0\nend_of_record\n',
        'exec-shared',
      ),
      shard(
        'test-b',
        's1',
        'SF:src/app.ts\nDA:2,1\nDA:3,1\nDA:4,1\nend_of_record\n',
        'exec-shared',
      ),
      shard('test-c', 's1', 'SF:src/app.ts\nDA:4,1\nDA:5,1\nend_of_record\n', 'exec-other'),
    ];

    const joint = assessTestpilotJointCoverage(binding, changes, expected, shards);
    const projected = projectTestpilotExecutionConcentration(joint);

    expect(projected.binding).toEqual(binding);
    expect(projected.evidenceLevel).toBe('model_inferred');
    expect(projected.staticAttributionOnly).toBe(true);
    expect(projected.executionClaimed).toBe(false);
    expect(projected.complete).toBe(true);
    expect(projected.missing).toEqual([]);

    expect(projected.files[0]).toEqual({
      path: 'src/app.ts',
      singleExecutionLines: 4,
      multiExecutionLines: 1,
      partialOnlyLines: 0,
      uncoveredLines: 1,
      notInstrumentedLines: 2,
      singleExecutionRanges: [
        { start: 1, end: 1, executionId: 'exec-shared', testIds: ['test-a'] },
        { start: 2, end: 3, executionId: 'exec-shared', testIds: ['test-a', 'test-b'] },
        { start: 5, end: 5, executionId: 'exec-other', testIds: ['test-c'] },
      ],
      multiExecutionRanges: [
        {
          start: 4,
          end: 4,
          executionIds: ['exec-other', 'exec-shared'],
          testIds: ['test-a', 'test-b', 'test-c'],
        },
      ],
      partialOnlyRanges: [],
      noReportedHit: {
        uncovered: [{ start: 7, end: 7 }],
        notInstrumented: [
          { start: 6, end: 6 },
          { start: 8, end: 8 },
        ],
      },
    });
    expect(projected.summary).toEqual({
      changedLines: 8,
      completeCoveredLines: 5,
      singleExecutionLines: 4,
      multiExecutionLines: 1,
      partialOnlyLines: 0,
      uncoveredLines: 1,
      notInstrumentedLines: 2,
      expectedShards: 3,
      receivedShards: 3,
      missingShards: 0,
    });
  });

  it('keeps partial hits and uninstrumented lines separate and preserves incomplete inventory status', () => {
    const changes = [
      { path: 'a.ts', lines: [{ start: 1, end: 7 }] },
      { path: 'b.ts', lines: [{ start: 1, end: 2 }] },
    ];
    const expected = [
      expectedShard('complete-1', 's1', 'exec-1'),
      expectedShard('partial-1', 's1', 'exec-2'),
      expectedShard('partial-1', 's2', 'exec-2'),
    ];
    const shards = [
      // complete-1 covers 1..3 (exec-1), reports 6 uncovered
      shard(
        'complete-1',
        's1',
        'SF:a.ts\nDA:1,1\nDA:2,1\nDA:3,1\nDA:6,0\nend_of_record\n',
        'exec-1',
      ),
      // partial-1 (missing s2) overlaps 2..5 (exec-2); lines 4..5 are partial-only
      shard(
        'partial-1',
        's1',
        'SF:a.ts\nDA:2,1\nDA:3,1\nDA:4,1\nDA:5,1\nend_of_record\n',
        'exec-2',
      ),
    ];

    const joint = assessTestpilotJointCoverage(binding, changes, expected, shards);
    const projected = projectTestpilotExecutionConcentration(joint);

    expect(projected.complete).toBe(false);
    expect(projected.missing).toEqual([
      { testId: 'partial-1', executionId: 'exec-2', shardId: 's2' },
    ]);
    // Adjacent complete ranges with identical complete execution+testIds merge even when a partial test starts at line 2.
    expect(projected.files[0]).toEqual({
      path: 'a.ts',
      singleExecutionLines: 3,
      multiExecutionLines: 0,
      partialOnlyLines: 2,
      uncoveredLines: 1,
      notInstrumentedLines: 1,
      singleExecutionRanges: [{ start: 1, end: 3, executionId: 'exec-1', testIds: ['complete-1'] }],
      multiExecutionRanges: [],
      partialOnlyRanges: [{ start: 4, end: 5 }],
      noReportedHit: {
        uncovered: [{ start: 6, end: 6 }],
        notInstrumented: [{ start: 7, end: 7 }],
      },
    });
    expect(projected.files[1]).toEqual({
      path: 'b.ts',
      singleExecutionLines: 0,
      multiExecutionLines: 0,
      partialOnlyLines: 0,
      uncoveredLines: 0,
      notInstrumentedLines: 2,
      singleExecutionRanges: [],
      multiExecutionRanges: [],
      partialOnlyRanges: [],
      noReportedHit: {
        uncovered: [],
        notInstrumented: [{ start: 1, end: 2 }],
      },
    });
  });

  it('rejects conflicting execution IDs for one test both through joint coverage and directly', () => {
    const changes = [{ path: 'a.ts', lines: [{ start: 1, end: 2 }] }];
    const conflictingExpected = [
      expectedShard('test-a', 's1', 'exec-1'),
      expectedShard('test-a', 's2', 'exec-2'),
    ];
    expect(() => assessTestpilotJointCoverage(binding, changes, conflictingExpected, [])).toThrow(
      TestpilotShardProvenanceMismatchError,
    );

    const syntheticConflict: TestpilotJointCoverageReport = {
      binding,
      complete: true,
      summary: {
        changedLines: 2,
        completeCoveredLines: 2,
        partialOnlyLines: 0,
        uncoveredLines: 0,
        notInstrumentedLines: 0,
        expectedShards: 1,
        receivedShards: 1,
        missingShards: 0,
      },
      tests: [
        {
          testId: 'test-a',
          executionId: 'exec-1',
          complete: true,
          expectedShardIds: ['s1'],
          receivedShardIds: ['s1'],
          missingShardIds: [],
        },
      ],
      missing: [],
      files: [
        {
          path: 'a.ts',
          completeCovered: [
            {
              start: 1,
              end: 2,
              tests: [{ testId: 'test-a', executionId: 'exec-2' }],
              partialTests: [],
            },
          ],
          partialOnly: [],
          noReportedHit: { uncovered: [], notInstrumented: [] },
          tests: [],
        },
      ],
    };

    expect(() => projectTestpilotExecutionConcentration(syntheticConflict)).toThrow(
      TestpilotShardProvenanceMismatchError,
    );
  });

  it('is deterministic across shuffled shards and cross-checks with a line-by-line oracle', () => {
    const changes = [{ path: 'lib/core.ts', lines: [{ start: 1, end: 12 }] }];
    const expected = [
      expectedShard('t1', 's1', 'e1'),
      expectedShard('t2', 's1', 'e1'),
      expectedShard('t3', 's1', 'e2'),
      expectedShard('t4', 's1', 'e3'),
      expectedShard('t4', 's2', 'e3'),
    ];
    const shards = [
      shard('t1', 's1', 'SF:lib/core.ts\nDA:1,1\nDA:2,1\nDA:3,1\nDA:4,1\nend_of_record\n', 'e1'),
      shard('t2', 's1', 'SF:lib/core.ts\nDA:2,1\nDA:3,1\nDA:5,1\nDA:6,1\nend_of_record\n', 'e1'),
      shard(
        't3',
        's1',
        'SF:lib/core.ts\nDA:3,1\nDA:4,1\nDA:6,1\nDA:7,1\nDA:8,0\nend_of_record\n',
        'e2',
      ),
      shard('t4', 's1', 'SF:lib/core.ts\nDA:9,1\nDA:10,1\nDA:11,0\nend_of_record\n', 'e3'),
    ];

    const forward = assessTestpilotJointCoverage(binding, changes, expected, shards);
    const reversed = assessTestpilotJointCoverage(
      binding,
      changes,
      [...expected].reverse(),
      [...shards].reverse(),
    );

    const projectedForward = projectTestpilotExecutionConcentration(forward);
    const projectedReversed = projectTestpilotExecutionConcentration(reversed);
    expect(projectedReversed).toEqual(projectedForward);

    const oracle = oracleSingleExecutionLines(forward).get('lib/core.ts')!;
    const file = projectedForward.files[0]!;

    const expandedSingle = new Map<number, { executionId: string; testIds: readonly string[] }>();
    for (const r of file.singleExecutionRanges) {
      for (let line = r.start; line <= r.end; line++) {
        expandedSingle.set(line, { executionId: r.executionId, testIds: r.testIds });
      }
    }
    const expandedMulti = new Map<
      number,
      { executionIds: readonly string[]; testIds: readonly string[] }
    >();
    for (const r of file.multiExecutionRanges) {
      for (let line = r.start; line <= r.end; line++) {
        expandedMulti.set(line, { executionIds: r.executionIds, testIds: r.testIds });
      }
    }
    const expandedPartial = new Set<number>();
    for (const r of file.partialOnlyRanges) {
      for (let line = r.start; line <= r.end; line++) expandedPartial.add(line);
    }
    const expandedUncovered = new Set<number>();
    for (const r of file.noReportedHit.uncovered) {
      for (let line = r.start; line <= r.end; line++) expandedUncovered.add(line);
    }
    const expandedNotInst = new Set<number>();
    for (const r of file.noReportedHit.notInstrumented) {
      for (let line = r.start; line <= r.end; line++) expandedNotInst.add(line);
    }

    expect(expandedSingle).toEqual(oracle.single);
    expect(expandedMulti).toEqual(oracle.multi);
    expect(expandedPartial).toEqual(oracle.partial);
    expect(expandedUncovered).toEqual(oracle.uncovered);
    expect(expandedNotInst).toEqual(oracle.notInstrumented);
  });

  it('handles very large ranges without expanding them and enforces range bounds', () => {
    const hugeReport: TestpilotJointCoverageReport = {
      binding,
      complete: true,
      summary: {
        changedLines: 2_000_000,
        completeCoveredLines: 1_500_000,
        partialOnlyLines: 250_000,
        uncoveredLines: 150_000,
        notInstrumentedLines: 100_000,
        expectedShards: 1,
        receivedShards: 1,
        missingShards: 0,
      },
      tests: [
        {
          testId: 'test-huge',
          executionId: 'exec-huge',
          complete: true,
          expectedShardIds: ['s1'],
          receivedShardIds: ['s1'],
          missingShardIds: [],
        },
      ],
      missing: [],
      files: [
        {
          path: 'big.ts',
          completeCovered: [
            {
              start: 1,
              end: 1_000_000,
              tests: [{ testId: 'test-huge', executionId: 'exec-huge' }],
              partialTests: [],
            },
            {
              start: 1_000_001,
              end: 1_500_000,
              tests: [{ testId: 'test-huge', executionId: 'exec-huge' }],
              partialTests: [],
            },
          ],
          partialOnly: [
            {
              start: 1_500_001,
              end: 1_750_000,
              tests: [{ testId: 'test-part', executionId: 'exec-part' }],
            },
          ],
          noReportedHit: {
            uncovered: [{ start: 1_750_001, end: 1_900_000 }],
            notInstrumented: [{ start: 1_900_001, end: 2_000_000 }],
          },
          tests: [],
        },
      ],
    };

    const projected = projectTestpilotExecutionConcentration(hugeReport);
    expect(projected.files[0]?.singleExecutionRanges).toEqual([
      { start: 1, end: 1_500_000, executionId: 'exec-huge', testIds: ['test-huge'] },
    ]);
    expect(projected.files[0]?.singleExecutionLines).toBe(1_500_000);
    expect(projected.files[0]?.partialOnlyLines).toBe(250_000);
    expect(projected.files[0]?.uncoveredLines).toBe(150_000);
    expect(projected.files[0]?.notInstrumentedLines).toBe(100_000);

    const tooManyRanges: TestpilotJointCoverageReport = {
      ...hugeReport,
      files: [
        {
          path: 'many.ts',
          completeCovered: Array.from(
            { length: EXECUTION_CONCENTRATION_MAX_RANGES + 1 },
            (_, i) => ({
              start: i * 2 + 1,
              end: i * 2 + 1,
              tests: [{ testId: 'test-huge', executionId: 'exec-huge' }],
              partialTests: [],
            }),
          ),
          partialOnly: [],
          noReportedHit: { uncovered: [], notInstrumented: [] },
          tests: [],
        },
      ],
    };

    expect(() => projectTestpilotExecutionConcentration(tooManyRanges)).toThrow(NormalizationError);
  });

  it('rejects invalid bindings and preserves binding mismatch errors from joint coverage', () => {
    const changes = [{ path: 'a.ts', lines: [{ start: 1, end: 1 }] }];
    const expected = [expectedShard('test-a', 's1', 'exec-a')];
    const stale = shard('test-a', 's1', 'SF:a.ts\nDA:1,1\nend_of_record\n', 'exec-a', {
      binding: { ...binding, head: 'b'.repeat(40) },
    });
    expect(() => assessTestpilotJointCoverage(binding, changes, expected, [stale])).toThrow(
      TestpilotBindingMismatchError,
    );

    const badBinding = {
      binding: { repository: 'not-a-repo', head: 'bad' },
      complete: true,
      summary: {
        changedLines: 0,
        completeCoveredLines: 0,
        partialOnlyLines: 0,
        uncoveredLines: 0,
        notInstrumentedLines: 0,
        expectedShards: 0,
        receivedShards: 0,
        missingShards: 0,
      },
      tests: [],
      missing: [],
      files: [],
    } satisfies TestpilotJointCoverageReport;

    expect(() => projectTestpilotExecutionConcentration(badBinding)).toThrow(NormalizationError);
  });
});
