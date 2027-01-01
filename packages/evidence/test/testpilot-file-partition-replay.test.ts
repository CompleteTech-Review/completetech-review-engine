import { describe, expect, it } from 'vitest';
import { assessTestpilotJointCoverage } from '../src/testpilot-joint-coverage.js';
import type { LineMapBinding } from '../src/testpilot-line-map.js';
import type { ExpectedTestShard, TestCoverageShard } from '../src/testpilot-report-shards.js';

const binding: LineMapBinding = { repository: 'org/repo', head: 'a'.repeat(40) };
const provenance = { toolName: 'coverage', toolVersion: '1', tier: 1 as const };
const changed = [
  { path: 'packages/left/shared.ts', lines: [{ start: 1, end: 4 }] },
  { path: 'packages/right/shared.ts', lines: [{ start: 1, end: 4 }] },
  { path: 'src/empty.ts', lines: [] },
] as const;

const expected: ExpectedTestShard[] = [
  { binding, testId: 'test-alpha', executionId: 'exec-alpha', shardId: 'shard-1' },
  { binding, testId: 'test-alpha', executionId: 'exec-alpha', shardId: 'shard-2' },
  { binding, testId: 'test-beta', executionId: 'exec-beta', shardId: 'shard-1' },
  { binding, testId: 'test-unchanged', executionId: 'exec-unchanged', shardId: 'shard-1' },
];

const shard = (
  testId: string,
  executionId: string,
  shardId: string,
  format: TestCoverageShard['format'],
  content: string,
): TestCoverageShard => ({
  binding,
  testId,
  executionId,
  shardId,
  attribution: 'per-test',
  format,
  provenance,
  bytes: Buffer.from(content),
});

const lcov = shard(
  'test-alpha',
  'exec-alpha',
  'shard-1',
  'lcov',
  [
    'SF:packages/left/shared.ts',
    'DA:1,1',
    'DA:2,1',
    'DA:4,0',
    'end_of_record',
    'SF:packages/right/shared.ts',
    'DA:1,1',
    'DA:3,0',
    'end_of_record',
    'SF:docs/unchanged.ts',
    'DA:20,1',
    'end_of_record',
    '',
  ].join('\n'),
);

const cobertura = shard(
  'test-beta',
  'exec-beta',
  'shard-1',
  'cobertura-xml',
  '<coverage><packages><package><classes>' +
    '<class filename="packages/left/shared.ts"><lines>' +
    '<line number="2" hits="1"/><line number="3" hits="1"/>' +
    '</lines></class>' +
    '<class filename="packages/right/shared.ts"><lines>' +
    '<line number="1" hits="1"/><line number="2" hits="1"/>' +
    '</lines></class>' +
    '<class filename="docs/unchanged.ts"><lines><line number="20" hits="1"/></lines></class>' +
    '</classes></package></packages></coverage>',
);

const unchangedOnly = shard(
  'test-unchanged',
  'exec-unchanged',
  'shard-1',
  'lcov',
  'SF:docs/unchanged.ts\nDA:20,1\nend_of_record\n',
);

const reports = [lcov, cobertura, unchangedOnly];

function project(files: readonly (typeof changed)[number][], inputReports = reports) {
  return assessTestpilotJointCoverage(binding, files, expected, inputReports);
}

function lineTotals(result: ReturnType<typeof project>) {
  return {
    changedLines: result.summary.changedLines,
    completeCoveredLines: result.summary.completeCoveredLines,
    partialOnlyLines: result.summary.partialOnlyLines,
    uncoveredLines: result.summary.uncoveredLines,
    notInstrumentedLines: result.summary.notInstrumentedLines,
  };
}

describe('TestPilot whole-diff and file-partition replay', () => {
  it('keeps file-scoped ranges, identities, and additive line totals equivalent', () => {
    const whole = project(changed);

    expect(whole.complete).toBe(false);
    expect(whole.missing).toEqual([
      { testId: 'test-alpha', executionId: 'exec-alpha', shardId: 'shard-2' },
    ]);
    expect(whole.summary).toEqual({
      changedLines: 8,
      completeCoveredLines: 4,
      partialOnlyLines: 1,
      uncoveredLines: 2,
      notInstrumentedLines: 1,
      expectedShards: 4,
      receivedShards: 3,
      missingShards: 1,
    });
    expect(whole.files).toEqual([
      {
        path: 'packages/left/shared.ts',
        completeCovered: [
          {
            start: 2,
            end: 2,
            tests: [{ testId: 'test-beta', executionId: 'exec-beta' }],
            partialTests: [{ testId: 'test-alpha', executionId: 'exec-alpha' }],
          },
          {
            start: 3,
            end: 3,
            tests: [{ testId: 'test-beta', executionId: 'exec-beta' }],
            partialTests: [],
          },
        ],
        partialOnly: [
          { start: 1, end: 1, tests: [{ testId: 'test-alpha', executionId: 'exec-alpha' }] },
        ],
        noReportedHit: { uncovered: [{ start: 4, end: 4 }], notInstrumented: [] },
        tests: expect.any(Array),
      },
      {
        path: 'packages/right/shared.ts',
        completeCovered: [
          {
            start: 1,
            end: 1,
            tests: [{ testId: 'test-beta', executionId: 'exec-beta' }],
            partialTests: [{ testId: 'test-alpha', executionId: 'exec-alpha' }],
          },
          {
            start: 2,
            end: 2,
            tests: [{ testId: 'test-beta', executionId: 'exec-beta' }],
            partialTests: [],
          },
        ],
        partialOnly: [],
        noReportedHit: {
          uncovered: [{ start: 3, end: 3 }],
          notInstrumented: [{ start: 4, end: 4 }],
        },
        tests: expect.any(Array),
      },
      {
        path: 'src/empty.ts',
        completeCovered: [],
        partialOnly: [],
        noReportedHit: { uncovered: [], notInstrumented: [] },
        tests: expect.any(Array),
      },
    ]);
    expect(whole.files[2]?.tests).toMatchObject([
      { testId: 'test-alpha', executionId: 'exec-alpha', complete: false, reported: false },
      { testId: 'test-beta', executionId: 'exec-beta', complete: true, reported: false },
      { testId: 'test-unchanged', executionId: 'exec-unchanged', complete: true, reported: false },
    ]);

    const slices = changed.map((file) => project([file]));
    expect(slices.map((slice) => slice.files)).toEqual(whole.files.map((file) => [file]));
    expect(
      slices.reduce(
        (totals, slice) => {
          const next = lineTotals(slice);
          for (const key of Object.keys(totals) as (keyof typeof totals)[])
            totals[key] += next[key];
          return totals;
        },
        {
          changedLines: 0,
          completeCoveredLines: 0,
          partialOnlyLines: 0,
          uncoveredLines: 0,
          notInstrumentedLines: 0,
        },
      ),
    ).toEqual(lineTotals(whole));

    // Every projection uses the complete inventory; global identities are counted once.
    expect(
      slices.map(({ summary }) => [
        summary.expectedShards,
        summary.receivedShards,
        summary.missingShards,
      ]),
    ).toEqual([
      [4, 3, 1],
      [4, 3, 1],
      [4, 3, 1],
    ]);
    expect(whole.tests).toEqual(slices[0]?.tests);
  });

  it('is invariant to mixed-format report order and changed-file order', () => {
    const forward = project(changed);
    const reversed = project([...changed].reverse(), [...reports].reverse());
    expect(reversed).toEqual(forward);

    const reversedSlices = [...changed]
      .reverse()
      .map((file) => project([file], [...reports].reverse()));
    expect(reversedSlices.map((slice) => slice.files[0])).toEqual([...forward.files].reverse());
  });
});
