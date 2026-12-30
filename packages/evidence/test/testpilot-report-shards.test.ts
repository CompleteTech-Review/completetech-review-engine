import { describe, expect, it } from 'vitest';
import { TestpilotBindingMismatchError, type LineMapBinding } from '../src/testpilot-line-map.js';
import {
  composeTestpilotReportShards,
  TestpilotShardConflictError,
  TestpilotShardProvenanceMismatchError,
  type ExpectedTestShard,
  type TestCoverageShard,
} from '../src/testpilot-report-shards.js';

const binding: LineMapBinding = { repository: 'org/repo', head: 'a'.repeat(40) };
const provenance = { toolName: 'coverage', toolVersion: '1', tier: 1 as const };
const changes = [
  { path: 'a.ts', lines: [{ start: 1, end: 6 }] },
  { path: 'b.ts', lines: [{ start: 1, end: 2 }] },
  { path: 'missing.ts', lines: [{ start: 1, end: 1 }] },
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

describe('TestPilot sharded coverage composition', () => {
  it('unions covered lines across shards while keeping uncovered and uninstrumented distinct', () => {
    const expected = [expectedShard('test-a', 'shard-1'), expectedShard('test-a', 'shard-2')];
    // Line 1: covered in shard-1, notInstrumented in shard-2 -> covered
    // Line 2: uncovered in shard-1, covered in shard-2 -> covered (union wins)
    // Line 3: covered in both -> covered (counted once)
    // Line 4: uncovered in shard-1, notInstrumented in shard-2 -> uncovered
    // Line 5: notInstrumented in both -> notInstrumented
    // Line 6: uncovered in both -> uncovered
    const s1 = shard(
      'test-a',
      'shard-1',
      'SF:a.ts\nDA:1,1\nDA:2,0\nDA:3,2\nDA:4,0\nDA:6,0\nend_of_record\n',
    );
    const s2 = shard(
      'test-a',
      'shard-2',
      'SF:a.ts\nDA:2,1\nDA:3,1\nDA:6,0\nend_of_record\nSF:b.ts\nDA:1,1\nend_of_record\n',
    );

    const result = composeTestpilotReportShards(binding, changes, expected, [s1, s2]);
    expect(result.complete).toBe(true);
    expect(result.missing).toEqual([]);
    expect(result.summary).toEqual({
      changedLines: 9,
      coveredLines: 4,
      expectedShards: 2,
      receivedShards: 2,
      missingShards: 0,
    });
    expect(result.tests).toEqual([
      {
        testId: 'test-a',
        executionId: 'exec-1',
        complete: true,
        expectedShardIds: ['shard-1', 'shard-2'],
        receivedShardIds: ['shard-1', 'shard-2'],
        missingShardIds: [],
      },
    ]);
    expect(result.files[0]).toEqual({
      path: 'a.ts',
      covered: [{ start: 1, end: 3, testIds: ['test-a'] }],
      tests: [
        {
          testId: 'test-a',
          executionId: 'exec-1',
          complete: true,
          reported: true,
          uncovered: [
            { start: 4, end: 4 },
            { start: 6, end: 6 },
          ],
          notInstrumented: [{ start: 5, end: 5 }],
        },
      ],
    });
    expect(result.files[1]).toEqual({
      path: 'b.ts',
      covered: [{ start: 1, end: 1, testIds: ['test-a'] }],
      tests: [
        {
          testId: 'test-a',
          executionId: 'exec-1',
          complete: true,
          reported: true,
          uncovered: [],
          notInstrumented: [{ start: 2, end: 2 }],
        },
      ],
    });
    expect(result.files[2]).toEqual({
      path: 'missing.ts',
      covered: [],
      tests: [
        {
          testId: 'test-a',
          executionId: 'exec-1',
          complete: true,
          reported: false,
          uncovered: [],
          notInstrumented: [],
        },
      ],
    });
  });

  it('produces identical results when expected inventory and shards are reordered', () => {
    const expectedA = [
      expectedShard('test-a', 'shard-1', 'exec-a'),
      expectedShard('test-a', 'shard-2', 'exec-a'),
      expectedShard('test-b', 'shard-1', 'exec-b'),
    ];
    const expectedB = [expectedA[2]!, expectedA[1]!, expectedA[0]!];

    const sA1 = shard('test-a', 'shard-1', 'SF:a.ts\nDA:1,1\nDA:2,1\nend_of_record\n', {
      executionId: 'exec-a',
    });
    const sA2 = shard('test-a', 'shard-2', 'SF:a.ts\nDA:2,1\nDA:3,0\nend_of_record\n', {
      executionId: 'exec-a',
    });
    const sB1 = shard(
      'test-b',
      'shard-1',
      'SF:a.ts\nDA:2,1\nDA:3,1\nend_of_record\nSF:b.ts\nDA:2,1\nend_of_record\n',
      { executionId: 'exec-b' },
    );

    const first = composeTestpilotReportShards(binding, changes, expectedA, [sA1, sA2, sB1]);
    const second = composeTestpilotReportShards(binding, [...changes].reverse(), expectedB, [
      sB1,
      sA2,
      sA1,
    ]);
    expect(second).toEqual(first);
    expect(first.summary.coveredLines).toBe(4);
    expect(first.files[0]?.covered).toEqual([
      { start: 1, end: 1, testIds: ['test-a'] },
      { start: 2, end: 2, testIds: ['test-a', 'test-b'] },
      { start: 3, end: 3, testIds: ['test-b'] },
    ]);
  });

  it('normalizes both LCOV and Cobertura shards for the same test', () => {
    const expected = [
      expectedShard('test-a', 'lcov-part'),
      expectedShard('test-a', 'cobertura-part'),
    ];
    const lcov = shard('test-a', 'lcov-part', 'SF:a.ts\nDA:1,1\nDA:2,0\nend_of_record\n');
    const xml =
      '<coverage><packages><package><classes><class filename="a.ts"><lines><line number="2" hits="1"/><line number="3" hits="0"/></lines></class></classes></package></packages></coverage>';
    const cobertura = shard('test-a', 'cobertura-part', xml, { format: 'cobertura-xml' });

    const result = composeTestpilotReportShards(binding, changes, expected, [lcov, cobertura]);
    expect(result.complete).toBe(true);
    expect(result.files[0]?.covered).toEqual([{ start: 1, end: 2, testIds: ['test-a'] }]);
    expect(result.files[0]?.tests[0]).toEqual({
      testId: 'test-a',
      executionId: 'exec-1',
      complete: true,
      reported: true,
      uncovered: [{ start: 3, end: 3 }],
      notInstrumented: [{ start: 4, end: 6 }],
    });
  });

  it('surfaces missing shards as incomplete without dropping received coverage', () => {
    const expected = [expectedShard('test-a', 'shard-1'), expectedShard('test-a', 'shard-2')];
    const s1 = shard('test-a', 'shard-1', 'SF:a.ts\nDA:1,1\nDA:2,0\nend_of_record\n');

    const result = composeTestpilotReportShards(binding, changes, expected, [s1]);
    expect(result.complete).toBe(false);
    expect(result.summary).toEqual({
      changedLines: 9,
      coveredLines: 1,
      expectedShards: 2,
      receivedShards: 1,
      missingShards: 1,
    });
    expect(result.missing).toEqual([
      { testId: 'test-a', executionId: 'exec-1', shardId: 'shard-2' },
    ]);
    expect(result.tests[0]).toEqual({
      testId: 'test-a',
      executionId: 'exec-1',
      complete: false,
      expectedShardIds: ['shard-1', 'shard-2'],
      receivedShardIds: ['shard-1'],
      missingShardIds: ['shard-2'],
    });
    expect(result.files[0]?.tests[0]?.complete).toBe(false);
    expect(result.files[0]?.covered).toEqual([{ start: 1, end: 1, testIds: ['test-a'] }]);
  });

  it('deduplicates identical duplicate shards and rejects conflicting duplicates', () => {
    const expected = [expectedShard('test-a', 'shard-1')];
    const s1 = shard('test-a', 'shard-1', 'SF:a.ts\nDA:1,1\nend_of_record\n');
    const identical = shard('test-a', 'shard-1', 'SF:a.ts\nDA:1,1\nend_of_record\n');

    const ok = composeTestpilotReportShards(binding, changes, expected, [s1, identical]);
    expect(ok.complete).toBe(true);
    expect(ok.summary.receivedShards).toBe(1);
    expect(ok.summary.coveredLines).toBe(1);

    const conflictingBytes = shard('test-a', 'shard-1', 'SF:a.ts\nDA:1,0\nend_of_record\n');
    expect(() =>
      composeTestpilotReportShards(binding, changes, expected, [s1, conflictingBytes]),
    ).toThrow(TestpilotShardConflictError);

    const conflictingTool = shard('test-a', 'shard-1', 'SF:a.ts\nDA:1,1\nend_of_record\n', {
      provenance: { ...provenance, toolVersion: '2' },
    });
    expect(() =>
      composeTestpilotReportShards(binding, changes, expected, [s1, conflictingTool]),
    ).toThrow(TestpilotShardConflictError);
  });

  it('rejects stale heads, repository mismatches, and execution provenance mismatches', () => {
    const expected = [expectedShard('test-a', 'shard-1', 'exec-1')];
    const staleHead = shard('test-a', 'shard-1', 'SF:a.ts\nDA:1,1\nend_of_record\n', {
      binding: { ...binding, head: 'b'.repeat(40) },
    });
    expect(() => composeTestpilotReportShards(binding, changes, expected, [staleHead])).toThrow(
      TestpilotBindingMismatchError,
    );

    const wrongRepo = shard('test-a', 'shard-1', 'SF:a.ts\nDA:1,1\nend_of_record\n', {
      binding: { ...binding, repository: 'other/repo' },
    });
    expect(() => composeTestpilotReportShards(binding, changes, expected, [wrongRepo])).toThrow(
      TestpilotBindingMismatchError,
    );

    const staleExpected = [
      expectedShard('test-a', 'shard-1', 'exec-1', { ...binding, head: 'c'.repeat(40) }),
    ];
    expect(() => composeTestpilotReportShards(binding, changes, staleExpected, [])).toThrow(
      TestpilotBindingMismatchError,
    );

    const wrongExec = shard('test-a', 'shard-1', 'SF:a.ts\nDA:1,1\nend_of_record\n', {
      executionId: 'exec-other',
    });
    expect(() => composeTestpilotReportShards(binding, changes, expected, [wrongExec])).toThrow(
      TestpilotShardProvenanceMismatchError,
    );

    const mixedExpectedExec = [
      expectedShard('test-a', 'shard-1', 'exec-1'),
      expectedShard('test-a', 'shard-2', 'exec-2'),
    ];
    expect(() => composeTestpilotReportShards(binding, changes, mixedExpectedExec, [])).toThrow(
      TestpilotShardProvenanceMismatchError,
    );
  });

  it('rejects aggregate reports with no per-test attribution and never infers test IDs from TN or filenames', () => {
    const expected = [expectedShard('test-a', 'shard-1')];
    const aggregate = shard(
      'test-a',
      'shard-1',
      'TN:other-test\nSF:test-a.test.ts\nDA:1,1\nend_of_record\n',
      {
        attribution: 'aggregate' as 'per-test',
      },
    );
    expect(() => composeTestpilotReportShards(binding, changes, expected, [aggregate])).toThrow(
      'invalid_input',
    );

    // Unexpected shard even if its file name matches an expected test is rejected.
    const unexpected = shard(
      'other-test',
      'shard-1',
      'TN:test-a\nSF:test-a.ts\nDA:1,1\nend_of_record\n',
    );
    expect(() => composeTestpilotReportShards(binding, changes, expected, [unexpected])).toThrow(
      'invalid_input',
    );
  });

  it('enforces size, sparse-array, and range bounds', () => {
    const expected = Array.from({ length: 65 }, (_, i) => expectedShard('test-a', `shard-${i}`));
    expect(() => composeTestpilotReportShards(binding, changes, expected, [])).toThrow(
      'size_limit',
    );

    const validExpected = [expectedShard('test-a', 'shard-1')];
    expect(() =>
      composeTestpilotReportShards(binding, changes, validExpected, [
        shard('test-a', 'shard-1', 'SF:a.ts\nDA:1,1\nend_of_record\n', {
          bytes: Buffer.alloc(16 * 1024 * 1024 + 1),
        }),
      ]),
    ).toThrow('size_limit');

    const sparse: TestCoverageShard[] = [];
    sparse.length = 1;
    expect(() => composeTestpilotReportShards(binding, changes, validExpected, sparse)).toThrow(
      'invalid_input',
    );

    expect(() =>
      composeTestpilotReportShards(
        binding,
        [
          {
            path: 'a.ts',
            lines: [{ start: Number.MAX_SAFE_INTEGER, end: Number.MAX_SAFE_INTEGER }],
          },
        ],
        validExpected,
        [],
      ),
    ).toThrow('invalid_changed_lines');
  });

  it('handles getter-backed bindings and buffers safely by reading once', () => {
    const expected = [expectedShard('test-a', 'shard-1')];
    let bindingReads = 0;
    let byteReads = 0;
    const validBytes = Buffer.from('SF:a.ts\nDA:1,1\nend_of_record\n');
    const tricky: TestCoverageShard = {
      ...shard('test-a', 'shard-1', ''),
      get binding() {
        return ++bindingReads === 1 ? binding : { ...binding, head: 'b'.repeat(40) };
      },
      get bytes() {
        return ++byteReads === 1 ? validBytes : Buffer.alloc(16 * 1024 * 1024);
      },
    };
    const result = composeTestpilotReportShards(binding, changes, expected, [tricky]);
    expect([bindingReads, byteReads]).toEqual([1, 1]);
    expect(result.summary.coveredLines).toBe(1);
  });
});
