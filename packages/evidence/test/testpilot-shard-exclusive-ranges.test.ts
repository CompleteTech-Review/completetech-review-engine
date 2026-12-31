import { describe, expect, it } from 'vitest';
import { TestpilotBindingMismatchError, type LineMapBinding } from '../src/testpilot-line-map.js';
import {
  analyzeTestpilotShardExclusiveRanges,
  composeTestpilotReportShards,
  TestpilotShardConflictError,
  TestpilotShardProvenanceMismatchError,
  type ExpectedTestShard,
  type TestCoverageShard,
} from '../src/testpilot-report-shards.js';

const binding: LineMapBinding = { repository: 'org/repo', head: 'a'.repeat(40) };
const provenance = { toolName: 'coverage', toolVersion: '1', tier: 1 as const };
const changes = [
  { path: 'a.ts', lines: [{ start: 1, end: 10 }] },
  { path: 'b.ts', lines: [{ start: 1, end: 4 }] },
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

const cobertura = (file: string, lines: readonly [number, number][]): string =>
  `<coverage><packages><package><classes><class filename="${file}"><lines>${lines
    .map(([line, hits]) => `<line number="${line}" hits="${hits}"/>`)
    .join('')}</lines></class></classes></package></packages></coverage>`;

describe('TestPilot shard exclusive ranges', () => {
  it('computes exclusive ranges per shard from interval boundaries and preserves lineMap', () => {
    const expected = [expectedShard('test-a', 'shard-1'), expectedShard('test-a', 'shard-2')];
    const s1 = shard(
      'test-a',
      'shard-1',
      'SF:a.ts\nDA:1,1\nDA:2,1\nDA:3,1\nDA:4,1\nDA:5,1\nDA:6,0\nend_of_record\nSF:b.ts\nDA:1,2\nend_of_record\n',
    );
    const s2 = shard(
      'test-a',
      'shard-2',
      'SF:a.ts\nDA:3,1\nDA:4,1\nDA:7,1\nDA:8,1\nend_of_record\n',
    );

    const expectedLineMap = composeTestpilotReportShards(binding, changes, expected, [s1, s2]);
    const result = analyzeTestpilotShardExclusiveRanges(binding, changes, expected, [s1, s2]);

    expect(result.binding).toEqual(binding);
    expect(result.complete).toBe(true);
    expect(result.lineMap).toEqual(expectedLineMap);
    expect(result.tests).toEqual([
      {
        testId: 'test-a',
        executionId: 'exec-1',
        complete: true,
        exclusivityStatus: 'complete',
        expectedShardIds: ['shard-1', 'shard-2'],
        receivedShardIds: ['shard-1', 'shard-2'],
        missingShardIds: [],
        shards: [
          {
            shardId: 'shard-1',
            files: [
              {
                path: 'a.ts',
                exclusiveCovered: [
                  { start: 1, end: 2 },
                  { start: 5, end: 5 },
                ],
              },
              {
                path: 'b.ts',
                exclusiveCovered: [{ start: 1, end: 1 }],
              },
            ],
          },
          {
            shardId: 'shard-2',
            files: [
              {
                path: 'a.ts',
                exclusiveCovered: [{ start: 7, end: 8 }],
              },
            ],
          },
        ],
      },
    ]);
  });

  it('handles mixed LCOV and Cobertura overlaps across shards', () => {
    const expected = [
      expectedShard('test-a', 'cobertura-part'),
      expectedShard('test-a', 'lcov-part'),
    ];
    const lcov = shard(
      'test-a',
      'lcov-part',
      'SF:a.ts\nDA:1,1\nDA:2,1\nDA:3,1\nDA:4,1\nend_of_record\n',
    );
    const xml = shard(
      'test-a',
      'cobertura-part',
      cobertura('a.ts', [
        [3, 1],
        [4, 2],
        [5, 1],
        [6, 1],
        [7, 0],
      ]),
      { format: 'cobertura-xml' },
    );

    const result = analyzeTestpilotShardExclusiveRanges(binding, changes, expected, [lcov, xml]);
    expect(result.complete).toBe(true);
    expect(result.tests[0]?.shards).toEqual([
      {
        shardId: 'cobertura-part',
        files: [{ path: 'a.ts', exclusiveCovered: [{ start: 5, end: 6 }] }],
      },
      {
        shardId: 'lcov-part',
        files: [{ path: 'a.ts', exclusiveCovered: [{ start: 1, end: 2 }] }],
      },
    ]);
  });

  it('deduplicates identical duplicate deliveries without masking exclusivity', () => {
    const expected = [expectedShard('test-a', 'shard-1'), expectedShard('test-a', 'shard-2')];
    const s1 = shard('test-a', 'shard-1', 'SF:a.ts\nDA:1,1\nDA:2,1\nend_of_record\n');
    const s1Dup = shard('test-a', 'shard-1', 'SF:a.ts\nDA:1,1\nDA:2,1\nend_of_record\n');
    const s2 = shard('test-a', 'shard-2', 'SF:a.ts\nDA:2,1\nDA:3,1\nend_of_record\n');

    const result = analyzeTestpilotShardExclusiveRanges(binding, changes, expected, [
      s1,
      s1Dup,
      s2,
    ]);
    expect(result.complete).toBe(true);
    expect(result.lineMap.summary.receivedShards).toBe(2);
    expect(result.tests[0]?.shards).toEqual([
      { shardId: 'shard-1', files: [{ path: 'a.ts', exclusiveCovered: [{ start: 1, end: 1 }] }] },
      { shardId: 'shard-2', files: [{ path: 'a.ts', exclusiveCovered: [{ start: 3, end: 3 }] }] },
    ]);
  });

  it('scopes exclusivity per test when different tests share the same shard name', () => {
    const expected = [
      expectedShard('test-a', 'worker-1', 'exec-a'),
      expectedShard('test-b', 'worker-1', 'exec-b'),
    ];
    const sA = shard('test-a', 'worker-1', 'SF:a.ts\nDA:1,1\nDA:2,1\nend_of_record\n', {
      executionId: 'exec-a',
    });
    const sB = shard('test-b', 'worker-1', 'SF:a.ts\nDA:1,1\nDA:3,1\nend_of_record\n', {
      executionId: 'exec-b',
    });

    const result = analyzeTestpilotShardExclusiveRanges(binding, changes, expected, [sA, sB]);
    expect(result.complete).toBe(true);
    expect(result.tests).toEqual([
      {
        testId: 'test-a',
        executionId: 'exec-a',
        complete: true,
        exclusivityStatus: 'complete',
        expectedShardIds: ['worker-1'],
        receivedShardIds: ['worker-1'],
        missingShardIds: [],
        shards: [
          {
            shardId: 'worker-1',
            files: [{ path: 'a.ts', exclusiveCovered: [{ start: 1, end: 2 }] }],
          },
        ],
      },
      {
        testId: 'test-b',
        executionId: 'exec-b',
        complete: true,
        exclusivityStatus: 'complete',
        expectedShardIds: ['worker-1'],
        receivedShardIds: ['worker-1'],
        missingShardIds: [],
        shards: [
          {
            shardId: 'worker-1',
            files: [
              {
                path: 'a.ts',
                exclusiveCovered: [
                  { start: 1, end: 1 },
                  { start: 3, end: 3 },
                ],
              },
            ],
          },
        ],
      },
    ]);
  });

  it('handles empty hits and fully overlapping shards without claiming exclusivity', () => {
    const expected = [
      expectedShard('test-a', 'empty-shard'),
      expectedShard('test-a', 'overlap-1'),
      expectedShard('test-a', 'overlap-2'),
    ];
    const empty = shard('test-a', 'empty-shard', 'SF:a.ts\nDA:1,0\nDA:2,0\nend_of_record\n');
    const o1 = shard('test-a', 'overlap-1', 'SF:a.ts\nDA:3,1\nDA:4,1\nend_of_record\n');
    const o2 = shard('test-a', 'overlap-2', 'SF:a.ts\nDA:3,2\nDA:4,2\nend_of_record\n');

    const result = analyzeTestpilotShardExclusiveRanges(binding, changes, expected, [
      empty,
      o1,
      o2,
    ]);
    expect(result.complete).toBe(true);
    expect(result.tests[0]?.shards).toEqual([
      { shardId: 'empty-shard', files: [] },
      { shardId: 'overlap-1', files: [] },
      { shardId: 'overlap-2', files: [] },
    ]);
  });

  it('suppresses exclusivity for tests with missing expected shards while keeping complete tests', () => {
    const expected = [
      expectedShard('test-a', 'shard-1', 'exec-a'),
      expectedShard('test-a', 'shard-2', 'exec-a'),
      expectedShard('test-b', 'shard-1', 'exec-b'),
    ];
    const sA1 = shard('test-a', 'shard-1', 'SF:a.ts\nDA:1,1\nDA:2,1\nend_of_record\n', {
      executionId: 'exec-a',
    });
    const sB1 = shard('test-b', 'shard-1', 'SF:a.ts\nDA:5,1\nend_of_record\n', {
      executionId: 'exec-b',
    });

    const result = analyzeTestpilotShardExclusiveRanges(binding, changes, expected, [sA1, sB1]);
    expect(result.complete).toBe(false);
    expect(result.lineMap.missing).toEqual([
      { testId: 'test-a', executionId: 'exec-a', shardId: 'shard-2' },
    ]);
    // Received coverage for test-a stays in lineMap.
    expect(result.lineMap.files[0]?.covered).toEqual([
      { start: 1, end: 2, testIds: ['test-a'] },
      { start: 5, end: 5, testIds: ['test-b'] },
    ]);
    // Exclusivity for test-a is suppressed as uncertain; test-b remains definitive.
    expect(result.tests[0]).toEqual({
      testId: 'test-a',
      executionId: 'exec-a',
      complete: false,
      exclusivityStatus: 'uncertain_missing_shards',
      expectedShardIds: ['shard-1', 'shard-2'],
      receivedShardIds: ['shard-1'],
      missingShardIds: ['shard-2'],
      shards: [{ shardId: 'shard-1', files: [] }],
    });
    expect(result.tests[1]).toEqual({
      testId: 'test-b',
      executionId: 'exec-b',
      complete: true,
      exclusivityStatus: 'complete',
      expectedShardIds: ['shard-1'],
      receivedShardIds: ['shard-1'],
      missingShardIds: [],
      shards: [
        { shardId: 'shard-1', files: [{ path: 'a.ts', exclusiveCovered: [{ start: 5, end: 5 }] }] },
      ],
    });
  });

  it('rejects conflicts, binding mismatches, and execution provenance mismatches', () => {
    const expected = [expectedShard('test-a', 'shard-1', 'exec-1')];
    const s1 = shard('test-a', 'shard-1', 'SF:a.ts\nDA:1,1\nend_of_record\n');
    const conflicting = shard('test-a', 'shard-1', 'SF:a.ts\nDA:1,0\nend_of_record\n');

    expect(() =>
      analyzeTestpilotShardExclusiveRanges(binding, changes, expected, [s1, conflicting]),
    ).toThrow(TestpilotShardConflictError);

    expect(() =>
      analyzeTestpilotShardExclusiveRanges(binding, changes, expected, [
        shard('test-a', 'shard-1', 'SF:a.ts\nDA:1,1\nend_of_record\n', {
          binding: { ...binding, head: 'b'.repeat(40) },
        }),
      ]),
    ).toThrow(TestpilotBindingMismatchError);

    expect(() =>
      analyzeTestpilotShardExclusiveRanges(binding, changes, expected, [
        shard('test-a', 'shard-1', 'SF:a.ts\nDA:1,1\nend_of_record\n', {
          executionId: 'exec-other',
        }),
      ]),
    ).toThrow(TestpilotShardProvenanceMismatchError);
  });

  it('is invariant under permutation of changedFiles, expected inventory, and shards', () => {
    const expected = [
      expectedShard('test-a', 's1', 'exec-a'),
      expectedShard('test-a', 's2', 'exec-a'),
      expectedShard('test-a', 's3', 'exec-a'),
      expectedShard('test-b', 's1', 'exec-b'),
    ];
    const shards = [
      shard('test-a', 's1', 'SF:a.ts\nDA:1,1\nDA:2,1\nDA:3,1\nend_of_record\n', {
        executionId: 'exec-a',
      }),
      shard(
        'test-a',
        's2',
        cobertura('a.ts', [
          [2, 1],
          [3, 1],
          [4, 1],
          [5, 1],
        ]),
        { executionId: 'exec-a', format: 'cobertura-xml' },
      ),
      shard('test-a', 's3', 'SF:a.ts\nDA:4,1\nDA:6,1\nend_of_record\n', {
        executionId: 'exec-a',
      }),
      shard('test-b', 's1', 'SF:b.ts\nDA:2,1\nDA:3,1\nend_of_record\n', {
        executionId: 'exec-b',
      }),
    ];

    const first = analyzeTestpilotShardExclusiveRanges(binding, changes, expected, shards);
    const second = analyzeTestpilotShardExclusiveRanges(
      binding,
      [...changes].reverse(),
      [expected[3]!, expected[1]!, expected[2]!, expected[0]!],
      [shards[2]!, shards[3]!, shards[0]!, shards[1]!],
    );

    expect(second).toEqual(first);
    expect(first.tests[0]?.shards).toEqual([
      { shardId: 's1', files: [{ path: 'a.ts', exclusiveCovered: [{ start: 1, end: 1 }] }] },
      { shardId: 's2', files: [{ path: 'a.ts', exclusiveCovered: [{ start: 5, end: 5 }] }] },
      { shardId: 's3', files: [{ path: 'a.ts', exclusiveCovered: [{ start: 6, end: 6 }] }] },
    ]);
  });

  it('never infers passing status or recommends dropping shards', () => {
    const expected = [expectedShard('test-a', 'shard-1'), expectedShard('test-a', 'shard-2')];
    const s1 = shard('test-a', 'shard-1', 'SF:a.ts\nDA:1,1\nend_of_record\n');
    const s2 = shard('test-a', 'shard-2', 'SF:a.ts\nDA:1,1\nend_of_record\n');

    const result = analyzeTestpilotShardExclusiveRanges(binding, changes, expected, [s1, s2]);
    const serialized = JSON.stringify(result);
    expect(serialized).not.toMatch(/pass|drop|redundant|safeToRemove|recommend/i);
  });
});
