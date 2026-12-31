import { describe, expect, it } from 'vitest';
import { assessTestpilotJointCoverage } from '../src/testpilot-joint-coverage.js';
import { TestpilotBindingMismatchError, type LineMapBinding } from '../src/testpilot-line-map.js';
import {
  TestpilotShardConflictError,
  TestpilotShardProvenanceMismatchError,
  type ExpectedTestShard,
  type TestCoverageShard,
} from '../src/testpilot-report-shards.js';

const binding: LineMapBinding = { repository: 'org/repo', head: 'a'.repeat(40) };
const provenance = { toolName: 'coverage', toolVersion: '1', tier: 1 as const };
const changes = [
  { path: 'a.ts', lines: [{ start: 1, end: 8 }] },
  { path: 'missing.ts', lines: [{ start: 1, end: 2 }] },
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

const coberturaXml = (filename: string, lines: readonly [number, number][]): string =>
  `<coverage><packages><package><classes><class filename="${filename}"><lines>${lines
    .map(([line, hits]) => `<line number="${line}" hits="${hits}"/>`)
    .join('')}</lines></class></classes></package></packages></coverage>`;

describe('TestPilot joint coverage completeness', () => {
  it('distinguishes complete-backed, partial-only, uncovered, and uninstrumented lines with partial overlap', () => {
    const expected = [
      expectedShard('complete-test', 'shard-1', 'exec-complete'),
      expectedShard('partial-test', 'shard-1', 'exec-partial'),
      expectedShard('partial-test', 'shard-2', 'exec-partial'),
    ];
    // complete-test covers 1..3, reports 6 as uncovered, leaves 4,5,7,8 uninstrumented
    const completeShard = shard(
      'complete-test',
      'shard-1',
      'SF:a.ts\nDA:1,1\nDA:2,1\nDA:3,1\nDA:6,0\nend_of_record\n',
      { executionId: 'exec-complete' },
    );
    // partial-test (shard-2 missing) covers 2..5, reports 7 as uncovered, leaves 1,6,8 uninstrumented
    const partialShard = shard(
      'partial-test',
      'shard-1',
      'SF:a.ts\nDA:2,1\nDA:3,1\nDA:4,1\nDA:5,1\nDA:7,0\nend_of_record\n',
      { executionId: 'exec-partial' },
    );

    const result = assessTestpilotJointCoverage(binding, changes, expected, [
      completeShard,
      partialShard,
    ]);

    expect(result.complete).toBe(false);
    expect(result.missing).toEqual([
      { testId: 'partial-test', executionId: 'exec-partial', shardId: 'shard-2' },
    ]);
    expect(result.summary).toEqual({
      changedLines: 10,
      completeCoveredLines: 3,
      partialOnlyLines: 2,
      uncoveredLines: 2,
      notInstrumentedLines: 3,
      expectedShards: 3,
      receivedShards: 2,
      missingShards: 1,
    });

    expect(result.files[0]).toMatchObject({
      path: 'a.ts',
      completeCovered: [
        {
          start: 1,
          end: 1,
          tests: [{ testId: 'complete-test', executionId: 'exec-complete' }],
          partialTests: [],
        },
        {
          start: 2,
          end: 3,
          tests: [{ testId: 'complete-test', executionId: 'exec-complete' }],
          partialTests: [{ testId: 'partial-test', executionId: 'exec-partial' }],
        },
      ],
      partialOnly: [
        {
          start: 4,
          end: 5,
          tests: [{ testId: 'partial-test', executionId: 'exec-partial' }],
        },
      ],
      noReportedHit: {
        uncovered: [{ start: 6, end: 7 }],
        notInstrumented: [{ start: 8, end: 8 }],
      },
    });
    expect(result.files[1]).toMatchObject({
      path: 'missing.ts',
      completeCovered: [],
      partialOnly: [],
      noReportedHit: {
        uncovered: [],
        notInstrumented: [{ start: 1, end: 2 }],
      },
    });
    // Per-test uncovered vs uninstrumented distinctions are preserved intact.
    expect(result.files[0]?.tests).toEqual([
      {
        testId: 'complete-test',
        executionId: 'exec-complete',
        complete: true,
        reported: true,
        uncovered: [{ start: 6, end: 6 }],
        notInstrumented: [
          { start: 4, end: 5 },
          { start: 7, end: 8 },
        ],
      },
      {
        testId: 'partial-test',
        executionId: 'exec-partial',
        complete: false,
        reported: true,
        uncovered: [{ start: 7, end: 7 }],
        notInstrumented: [
          { start: 1, end: 1 },
          { start: 6, end: 6 },
          { start: 8, end: 8 },
        ],
      },
    ]);
  });

  it('handles mixed LCOV and Cobertura shards across complete and partial tests', () => {
    const expected = [
      expectedShard('test-lcov', 's1', 'exec-lcov'),
      expectedShard('test-cob', 's1', 'exec-cob'),
      expectedShard('test-cob', 's2', 'exec-cob'),
    ];
    const lcov = shard('test-lcov', 's1', 'SF:a.ts\nDA:1,2\nDA:2,0\nend_of_record\n', {
      executionId: 'exec-lcov',
    });
    const cobertura = shard(
      'test-cob',
      's1',
      coberturaXml('a.ts', [
        [2, 1],
        [3, 1],
        [4, 0],
      ]),
      { executionId: 'exec-cob', format: 'cobertura-xml' },
    );

    const result = assessTestpilotJointCoverage(binding, changes, expected, [lcov, cobertura]);

    expect(result.complete).toBe(false);
    expect(result.summary.completeCoveredLines).toBe(1);
    expect(result.summary.partialOnlyLines).toBe(2);
    expect(result.summary.uncoveredLines).toBe(1);
    expect(result.summary.notInstrumentedLines).toBe(6);
    expect(result.files[0]?.completeCovered).toEqual([
      {
        start: 1,
        end: 1,
        tests: [{ testId: 'test-lcov', executionId: 'exec-lcov' }],
        partialTests: [],
      },
    ]);
    expect(result.files[0]?.partialOnly).toEqual([
      {
        start: 2,
        end: 3,
        tests: [{ testId: 'test-cob', executionId: 'exec-cob' }],
      },
    ]);
    expect(result.files[0]?.noReportedHit).toEqual({
      uncovered: [{ start: 4, end: 4 }],
      notInstrumented: [{ start: 5, end: 8 }],
    });
  });

  it('promotes partial-only lines to complete-backed when the missing shard arrives late', () => {
    const expected = [
      expectedShard('test-a', 'shard-1', 'exec-a'),
      expectedShard('test-a', 'shard-2', 'exec-a'),
    ];
    const shard1 = shard('test-a', 'shard-1', 'SF:a.ts\nDA:1,1\nDA:2,1\nDA:3,0\nend_of_record\n', {
      executionId: 'exec-a',
    });
    const shard2 = shard(
      'test-a',
      'shard-2',
      coberturaXml('a.ts', [
        [3, 1],
        [4, 0],
      ]),
      { executionId: 'exec-a', format: 'cobertura-xml' },
    );

    const before = assessTestpilotJointCoverage(binding, changes, expected, [shard1]);
    expect(before.complete).toBe(false);
    expect(before.missing).toEqual([
      { testId: 'test-a', executionId: 'exec-a', shardId: 'shard-2' },
    ]);
    expect(before.files[0]?.completeCovered).toEqual([]);
    expect(before.files[0]?.partialOnly).toEqual([
      { start: 1, end: 2, tests: [{ testId: 'test-a', executionId: 'exec-a' }] },
    ]);
    expect(before.files[0]?.noReportedHit).toEqual({
      uncovered: [{ start: 3, end: 3 }],
      notInstrumented: [{ start: 4, end: 8 }],
    });

    const after = assessTestpilotJointCoverage(binding, changes, expected, [shard1, shard2]);
    expect(after.complete).toBe(true);
    expect(after.missing).toEqual([]);
    expect(after.files[0]?.completeCovered).toEqual([
      {
        start: 1,
        end: 3,
        tests: [{ testId: 'test-a', executionId: 'exec-a' }],
        partialTests: [],
      },
    ]);
    expect(after.files[0]?.partialOnly).toEqual([]);
    expect(after.files[0]?.noReportedHit).toEqual({
      uncovered: [{ start: 4, end: 4 }],
      notInstrumented: [{ start: 5, end: 8 }],
    });
  });

  it('deduplicates repeated identical shard delivery and rejects conflicting redelivery', () => {
    const expected = [
      expectedShard('test-a', 'shard-1', 'exec-a'),
      expectedShard('test-a', 'shard-2', 'exec-a'),
    ];
    const shard1 = shard('test-a', 'shard-1', 'SF:a.ts\nDA:1,1\nend_of_record\n', {
      executionId: 'exec-a',
    });
    const redelivery = shard('test-a', 'shard-1', 'SF:a.ts\nDA:1,1\nend_of_record\n', {
      executionId: 'exec-a',
    });

    const first = assessTestpilotJointCoverage(binding, changes, expected, [shard1]);
    const repeated = assessTestpilotJointCoverage(binding, changes, expected, [shard1, redelivery]);
    expect(repeated).toEqual(first);

    const conflicting = shard('test-a', 'shard-1', 'SF:a.ts\nDA:1,0\nend_of_record\n', {
      executionId: 'exec-a',
    });
    expect(() =>
      assessTestpilotJointCoverage(binding, changes, expected, [shard1, conflicting]),
    ).toThrow(TestpilotShardConflictError);
  });

  it('rejects mismatched execution identities, mismatched bindings, and aggregate reports', () => {
    const expected = [expectedShard('test-a', 'shard-1', 'exec-expected')];
    const wrongExec = shard('test-a', 'shard-1', 'SF:a.ts\nDA:1,1\nend_of_record\n', {
      executionId: 'exec-other',
    });
    expect(() => assessTestpilotJointCoverage(binding, changes, expected, [wrongExec])).toThrow(
      TestpilotShardProvenanceMismatchError,
    );

    const mixedExpected = [
      expectedShard('test-a', 'shard-1', 'exec-1'),
      expectedShard('test-a', 'shard-2', 'exec-2'),
    ];
    expect(() => assessTestpilotJointCoverage(binding, changes, mixedExpected, [])).toThrow(
      TestpilotShardProvenanceMismatchError,
    );

    const staleHead = shard('test-a', 'shard-1', 'SF:a.ts\nDA:1,1\nend_of_record\n', {
      executionId: 'exec-expected',
      binding: { ...binding, head: 'b'.repeat(40) },
    });
    expect(() => assessTestpilotJointCoverage(binding, changes, expected, [staleHead])).toThrow(
      TestpilotBindingMismatchError,
    );

    const aggregate = shard('test-a', 'shard-1', 'SF:a.ts\nDA:1,1\nend_of_record\n', {
      executionId: 'exec-expected',
      attribution: 'aggregate' as 'per-test',
    });
    expect(() => assessTestpilotJointCoverage(binding, changes, expected, [aggregate])).toThrow(
      'invalid_input',
    );
  });

  it('is deterministic across input ordering and never marks absent shards as failed', () => {
    const expectedA = [
      expectedShard('test-a', 's1', 'exec-a'),
      expectedShard('test-a', 's2', 'exec-a'),
      expectedShard('test-b', 's1', 'exec-b'),
    ];
    const expectedB = [...expectedA].reverse();
    const sA1 = shard('test-a', 's1', 'SF:a.ts\nDA:1,1\nDA:2,1\nend_of_record\n', {
      executionId: 'exec-a',
    });
    const sB1 = shard('test-b', 's1', 'SF:a.ts\nDA:2,1\nDA:3,1\nend_of_record\n', {
      executionId: 'exec-b',
    });

    const first = assessTestpilotJointCoverage(binding, changes, expectedA, [sA1, sB1]);
    const second = assessTestpilotJointCoverage(binding, [...changes].reverse(), expectedB, [
      sB1,
      sA1,
    ]);
    expect(second).toEqual(first);
    expect(JSON.stringify(first)).not.toMatch(/fail/i);
  });
});
