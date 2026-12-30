import { describe, expect, it } from 'vitest';
import {
  buildTestpilotLineMap,
  TestpilotBindingMismatchError,
  type TestCoverageReport,
} from '../src/testpilot-line-map.js';
import {
  composeTestpilotReportShards,
  type ExpectedTestShard,
  type TestCoverageShard,
} from '../src/testpilot-report-shards.js';

const binding = { repository: 'org/repo', head: 'a'.repeat(40) };
const provenance = { toolName: 'coverage', toolVersion: '1', tier: 1 as const };
const changedFiles = [
  {
    path: 'src/a.ts',
    lines: [
      { start: 1, end: 3 },
      { start: 6, end: 7 },
    ],
  },
  { path: 'src/b.ts', lines: [{ start: 2, end: 3 }] },
  { path: 'src/missing.ts', lines: [{ start: 1, end: 1 }] },
];

function report(
  testId: string,
  content: string,
  format: 'lcov' | 'cobertura-xml' = 'lcov',
): TestCoverageReport {
  return {
    binding,
    testId,
    attribution: 'per-test',
    format,
    provenance,
    bytes: Buffer.from(content),
  };
}

function expectedShard(testId: string, executionId: string, shardId: string): ExpectedTestShard {
  return { binding, testId, executionId, shardId };
}

function shard(
  testId: string,
  executionId: string,
  shardId: string,
  content: string,
  format: 'lcov' | 'cobertura-xml' = 'lcov',
  shardBinding = binding,
): TestCoverageShard {
  return {
    binding: shardBinding,
    testId,
    executionId,
    shardId,
    attribution: 'per-test',
    format,
    provenance,
    bytes: Buffer.from(content),
  };
}

function attributionByPathLine(
  files: readonly {
    readonly path: string;
    readonly covered: readonly {
      readonly start: number;
      readonly end: number;
      readonly testIds: readonly string[];
    }[];
  }[],
): Record<string, string[]> {
  const result: Record<string, string[]> = {};
  for (const file of files)
    for (const range of file.covered)
      for (let line = range.start; line <= range.end; line++)
        result[`${file.path}:${line}`] = [...range.testIds].sort();
  return result;
}

describe('TestPilot whole report and shard map equivalence', () => {
  it('preserves independently labeled changed-line attribution across whole and split executions', () => {
    const whole = [
      report(
        'test-alpha',
        'SF:src/a.ts\nDA:1,1\nDA:2,1\nDA:2,3\nDA:6,1\nend_of_record\nSF:src/b.ts\nDA:2,1\nend_of_record\n',
      ),
      report(
        'test-beta',
        'SF:src/a.ts\nDA:2,1\nDA:3,1\nDA:7,1\nend_of_record\nSF:src/b.ts\nDA:3,1\nend_of_record\n',
      ),
    ];
    const wholeMap = buildTestpilotLineMap(binding, changedFiles, whole);

    const expected = [
      expectedShard('test-alpha', 'exec-alpha', 'alpha-lcov'),
      expectedShard('test-alpha', 'exec-alpha', 'alpha-cobertura'),
      expectedShard('test-beta', 'exec-beta', 'beta-one'),
      expectedShard('test-beta', 'exec-beta', 'beta-two'),
    ];
    const shards = [
      shard(
        'test-alpha',
        'exec-alpha',
        'alpha-lcov',
        'SF:src/a.ts\nDA:1,1\nDA:2,1\nDA:2,3\nend_of_record\n',
      ),
      shard(
        'test-alpha',
        'exec-alpha',
        'alpha-cobertura',
        '<coverage><packages><package><classes><class filename="src/a.ts"><lines><line number="6" hits="1"/></lines></class><class filename="src/b.ts"><lines><line number="2" hits="1"/></lines></class></classes></package></packages></coverage>',
        'cobertura-xml',
      ),
      shard(
        'test-beta',
        'exec-beta',
        'beta-one',
        'SF:src/a.ts\nDA:2,1\nDA:3,1\nend_of_record\nSF:src/b.ts\nDA:3,1\nend_of_record\n',
      ),
      shard('test-beta', 'exec-beta', 'beta-two', 'SF:src/a.ts\nDA:7,1\nend_of_record\n'),
    ];
    const composed = composeTestpilotReportShards(binding, changedFiles, expected, shards);

    const independentlyLabeledExpected: Record<string, string[]> = {
      'src/a.ts:1': ['test-alpha'],
      'src/a.ts:2': ['test-alpha', 'test-beta'],
      'src/a.ts:3': ['test-beta'],
      'src/a.ts:6': ['test-alpha'],
      'src/a.ts:7': ['test-beta'],
      'src/b.ts:2': ['test-alpha'],
      'src/b.ts:3': ['test-beta'],
    };
    expect(attributionByPathLine(wholeMap.files)).toEqual(independentlyLabeledExpected);
    expect(attributionByPathLine(composed.files)).toEqual(independentlyLabeledExpected);
    expect(composed.complete).toBe(true);
    expect(composed.summary).toMatchObject({ changedLines: 8, coveredLines: 7, missingShards: 0 });
    expect(wholeMap.files.find((file) => file.path === 'src/missing.ts')?.reports).toEqual([
      { testId: 'test-alpha', reported: false, uncovered: [], notInstrumented: [] },
      { testId: 'test-beta', reported: false, uncovered: [], notInstrumented: [] },
    ]);
    expect(
      composed.files
        .find((file) => file.path === 'src/missing.ts')
        ?.tests.every((test) => !test.reported),
    ).toBe(true);
  });

  it('keeps missing-shard incompleteness visible even when received coverage spans every changed line', () => {
    const smallChanges = [{ path: 'src/a.ts', lines: [{ start: 1, end: 2 }] }];
    const expected = [
      expectedShard('test-alpha', 'exec-alpha', 'received'),
      expectedShard('test-alpha', 'exec-alpha', 'missing'),
    ];
    const result = composeTestpilotReportShards(binding, smallChanges, expected, [
      shard('test-alpha', 'exec-alpha', 'received', 'SF:src/a.ts\nDA:1,1\nDA:2,1\nend_of_record\n'),
    ]);

    expect(attributionByPathLine(result.files)).toEqual({
      'src/a.ts:1': ['test-alpha'],
      'src/a.ts:2': ['test-alpha'],
    });
    expect(result.complete).toBe(false);
    expect(result.summary).toMatchObject({ coveredLines: 2, missingShards: 1 });
    expect(result.missing).toEqual([
      { testId: 'test-alpha', executionId: 'exec-alpha', shardId: 'missing' },
    ]);
  });

  it('rejects stale report, expected inventory, and shard bindings', () => {
    const stale = { ...binding, head: 'b'.repeat(40) };
    expect(() =>
      buildTestpilotLineMap(binding, changedFiles, [
        { ...report('test-alpha', 'SF:src/a.ts\nDA:1,1\nend_of_record\n'), binding: stale },
      ]),
    ).toThrow(TestpilotBindingMismatchError);

    const expected = [expectedShard('test-alpha', 'exec-alpha', 'one')];
    expect(() =>
      composeTestpilotReportShards(
        binding,
        changedFiles,
        [{ ...expected[0]!, binding: stale }],
        [],
      ),
    ).toThrow(TestpilotBindingMismatchError);
    expect(() =>
      composeTestpilotReportShards(binding, changedFiles, expected, [
        shard(
          'test-alpha',
          'exec-alpha',
          'one',
          'SF:src/a.ts\nDA:1,1\nend_of_record\n',
          'lcov',
          stale,
        ),
      ]),
    ).toThrow(TestpilotBindingMismatchError);
  });
});
