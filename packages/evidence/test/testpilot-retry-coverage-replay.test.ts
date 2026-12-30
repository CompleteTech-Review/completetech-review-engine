import { describe, expect, it } from 'vitest';
import { TestpilotBindingMismatchError, type LineMapBinding } from '../src/testpilot-line-map.js';
import {
  composeTestpilotReportShards,
  TestpilotShardConflictError,
  TestpilotShardProvenanceMismatchError,
  type ExpectedTestShard,
  type TestCoverageShard,
} from '../src/testpilot-report-shards.js';

const stableHead: LineMapBinding = { repository: 'org/repo', head: 'a'.repeat(40) };
const changedHead: LineMapBinding = { repository: 'org/repo', head: 'b'.repeat(40) };
const provenance = { toolName: 'coverage', toolVersion: '1', tier: 1 as const };

// Overlapping changed lines across three files:
// src/billing.ts (1..8):
//   line 1: alpha-1 covered,  alpha-2 uncovered (0), beta-1 uncovered (0)
//   line 2: alpha-1 covered,  alpha-2 omitted,       beta-1 covered
//   line 3: alpha-1 covered,  alpha-2 covered,       beta-1 covered (overlap)
//   line 4: alpha-1 uncovered,alpha-2 covered,       beta-1 omitted
//   line 5: alpha-1 uncovered,alpha-2 uncovered (0), beta-1 uncovered (0)
//   line 6: alpha-1 covered,  alpha-2 omitted,       beta-1 omitted
//   line 7: alpha-1 omitted,  alpha-2 omitted,       beta-1 covered
//   line 8: omitted in all executions
// src/tax.ts (1..3):
//   line 1: alpha-1 covered,  alpha-2 file absent,   beta-1 omitted
//   line 2: alpha-1 uncovered,alpha-2 file absent,   beta-1 covered
//   line 3: omitted in all executions
// src/unreported.ts (1..2): absent from every shard of every execution.
const changedFiles = [
  { path: 'src/billing.ts', lines: [{ start: 1, end: 8 }] },
  { path: 'src/tax.ts', lines: [{ start: 1, end: 3 }] },
  { path: 'src/unreported.ts', lines: [{ start: 1, end: 2 }] },
];

const expectedEntry = (
  testId: string,
  executionId: string,
  shardId: string,
  binding: LineMapBinding = stableHead,
): ExpectedTestShard => ({ binding, testId, executionId, shardId });

const coverageShard = (
  testId: string,
  executionId: string,
  shardId: string,
  lcov: string,
  overrides: Partial<TestCoverageShard> = {},
): TestCoverageShard => ({
  binding: stableHead,
  testId,
  executionId,
  shardId,
  attribution: 'per-test',
  format: 'lcov',
  provenance,
  bytes: Buffer.from(lcov),
  ...overrides,
});

const reverse = <T>(items: readonly T[]): T[] => [...items].reverse();

function buildReplayFixtures() {
  // Both tests share the same shard names (shard-1, shard-2).
  const initialExpected: ExpectedTestShard[] = [
    expectedEntry('test-alpha', 'exec-alpha-1', 'shard-1'),
    expectedEntry('test-alpha', 'exec-alpha-1', 'shard-2'),
    expectedEntry('test-beta', 'exec-beta-1', 'shard-1'),
    expectedEntry('test-beta', 'exec-beta-1', 'shard-2'),
  ];

  // Rerun replaces only test-alpha's execution ID in the independent expected inventory.
  const rerunExpected: ExpectedTestShard[] = [
    expectedEntry('test-alpha', 'exec-alpha-2', 'shard-1'),
    expectedEntry('test-alpha', 'exec-alpha-2', 'shard-2'),
    expectedEntry('test-beta', 'exec-beta-1', 'shard-1'),
    expectedEntry('test-beta', 'exec-beta-1', 'shard-2'),
  ];

  const alphaExec1Shard1 = coverageShard(
    'test-alpha',
    'exec-alpha-1',
    'shard-1',
    'SF:src/billing.ts\nDA:1,1\nDA:2,1\nDA:4,0\nend_of_record\n',
  );
  const alphaExec1Shard2 = coverageShard(
    'test-alpha',
    'exec-alpha-1',
    'shard-2',
    'SF:src/billing.ts\nDA:3,1\nDA:5,0\nDA:6,1\nend_of_record\nSF:src/tax.ts\nDA:1,1\nDA:2,0\nend_of_record\n',
  );

  // Rerun drops coverage on billing lines 1, 2, 6 and omits src/tax.ts completely.
  const alphaExec2Shard1 = coverageShard(
    'test-alpha',
    'exec-alpha-2',
    'shard-1',
    'SF:src/billing.ts\nDA:1,0\nDA:4,1\nend_of_record\n',
  );
  const alphaExec2Shard2 = coverageShard(
    'test-alpha',
    'exec-alpha-2',
    'shard-2',
    'SF:src/billing.ts\nDA:3,1\nDA:5,0\nend_of_record\n',
  );

  // Include a misleading TN label in beta's shard to verify attribution never infers identity from report contents.
  const betaExec1Shard1 = coverageShard(
    'test-beta',
    'exec-beta-1',
    'shard-1',
    'TN:test-alpha\nSF:src/billing.ts\nDA:1,0\nDA:2,1\nend_of_record\nSF:src/tax.ts\nDA:2,1\nend_of_record\n',
  );
  const betaExec1Shard2 = coverageShard(
    'test-beta',
    'exec-beta-1',
    'shard-2',
    'SF:src/billing.ts\nDA:3,1\nDA:5,0\nDA:7,1\nend_of_record\n',
  );

  return {
    initialExpected,
    rerunExpected,
    alphaExec1Shard1,
    alphaExec1Shard2,
    alphaExec2Shard1,
    alphaExec2Shard2,
    betaExec1Shard1,
    betaExec1Shard2,
  };
}

describe('TestPilot retry coverage replay', () => {
  it('establishes the initial baseline with shared shard names and overlapping changed lines', () => {
    const f = buildReplayFixtures();
    const initialShards = [
      f.alphaExec1Shard1,
      f.alphaExec1Shard2,
      f.betaExec1Shard1,
      f.betaExec1Shard2,
    ];

    const forward = composeTestpilotReportShards(
      stableHead,
      changedFiles,
      f.initialExpected,
      initialShards,
    );
    const reversed = composeTestpilotReportShards(
      stableHead,
      reverse(changedFiles),
      reverse(f.initialExpected),
      reverse(initialShards),
    );

    expect(reversed).toEqual(forward);
    expect(forward.complete).toBe(true);
    expect(forward.missing).toEqual([]);
    expect(forward.summary).toEqual({
      changedLines: 13,
      coveredLines: 7,
      expectedShards: 4,
      receivedShards: 4,
      missingShards: 0,
    });
    expect(forward.files).toEqual([
      {
        path: 'src/billing.ts',
        covered: [
          { start: 1, end: 1, testIds: ['test-alpha'] },
          { start: 2, end: 3, testIds: ['test-alpha', 'test-beta'] },
          { start: 6, end: 6, testIds: ['test-alpha'] },
          { start: 7, end: 7, testIds: ['test-beta'] },
        ],
        tests: [
          {
            testId: 'test-alpha',
            executionId: 'exec-alpha-1',
            complete: true,
            reported: true,
            uncovered: [{ start: 4, end: 5 }],
            notInstrumented: [{ start: 7, end: 8 }],
          },
          {
            testId: 'test-beta',
            executionId: 'exec-beta-1',
            complete: true,
            reported: true,
            uncovered: [
              { start: 1, end: 1 },
              { start: 5, end: 5 },
            ],
            notInstrumented: [
              { start: 4, end: 4 },
              { start: 6, end: 6 },
              { start: 8, end: 8 },
            ],
          },
        ],
      },
      {
        path: 'src/tax.ts',
        covered: [
          { start: 1, end: 1, testIds: ['test-alpha'] },
          { start: 2, end: 2, testIds: ['test-beta'] },
        ],
        tests: [
          {
            testId: 'test-alpha',
            executionId: 'exec-alpha-1',
            complete: true,
            reported: true,
            uncovered: [{ start: 2, end: 2 }],
            notInstrumented: [{ start: 3, end: 3 }],
          },
          {
            testId: 'test-beta',
            executionId: 'exec-beta-1',
            complete: true,
            reported: true,
            uncovered: [],
            notInstrumented: [
              { start: 1, end: 1 },
              { start: 3, end: 3 },
            ],
          },
        ],
      },
      {
        path: 'src/unreported.ts',
        covered: [],
        tests: [
          {
            testId: 'test-alpha',
            executionId: 'exec-alpha-1',
            complete: true,
            reported: false,
            uncovered: [],
            notInstrumented: [],
          },
          {
            testId: 'test-beta',
            executionId: 'exec-beta-1',
            complete: true,
            reported: false,
            uncovered: [],
            notInstrumented: [],
          },
        ],
      },
    ]);
  });

  it('rejects superseded shards, mixed attempts, and conflicting duplicates regardless of arrival order', () => {
    const f = buildReplayFixtures();

    const rejectedScenarios: {
      name: string;
      expected: readonly ExpectedTestShard[];
      shards: readonly TestCoverageShard[];
      error: new () => Error;
    }[] = [
      {
        name: 'old shards supplied against rerun expected inventory',
        expected: f.rerunExpected,
        shards: [f.alphaExec1Shard1, f.alphaExec1Shard2, f.betaExec1Shard1, f.betaExec1Shard2],
        error: TestpilotShardProvenanceMismatchError,
      },
      {
        name: 'mixed attempts with old shard-1 and new shard-2',
        expected: f.rerunExpected,
        shards: [f.alphaExec1Shard1, f.alphaExec2Shard2, f.betaExec1Shard1, f.betaExec1Shard2],
        error: TestpilotShardProvenanceMismatchError,
      },
      {
        name: 'mixed attempts with new shard-1 and old shard-2',
        expected: f.rerunExpected,
        shards: [f.alphaExec2Shard1, f.alphaExec1Shard2, f.betaExec1Shard1, f.betaExec1Shard2],
        error: TestpilotShardProvenanceMismatchError,
      },
      {
        name: 'mixed attempts inside the expected inventory itself',
        expected: [
          expectedEntry('test-alpha', 'exec-alpha-1', 'shard-1'),
          expectedEntry('test-alpha', 'exec-alpha-2', 'shard-2'),
          expectedEntry('test-beta', 'exec-beta-1', 'shard-1'),
          expectedEntry('test-beta', 'exec-beta-1', 'shard-2'),
        ],
        shards: [f.alphaExec2Shard1, f.alphaExec2Shard2, f.betaExec1Shard1, f.betaExec1Shard2],
        error: TestpilotShardProvenanceMismatchError,
      },
      {
        name: 'conflicting coverage bytes for the same rerun shard identity',
        expected: f.rerunExpected,
        shards: [
          f.alphaExec2Shard1,
          coverageShard(
            'test-alpha',
            'exec-alpha-2',
            'shard-1',
            'SF:src/billing.ts\nDA:1,1\nDA:4,1\nend_of_record\n',
          ),
          f.alphaExec2Shard2,
          f.betaExec1Shard1,
          f.betaExec1Shard2,
        ],
        error: TestpilotShardConflictError,
      },
      {
        name: 'conflicting tool provenance for the same rerun shard identity',
        expected: f.rerunExpected,
        shards: [
          f.alphaExec2Shard1,
          coverageShard(
            'test-alpha',
            'exec-alpha-2',
            'shard-1',
            'SF:src/billing.ts\nDA:1,0\nDA:4,1\nend_of_record\n',
            { provenance: { ...provenance, toolVersion: '2' } },
          ),
          f.alphaExec2Shard2,
          f.betaExec1Shard1,
          f.betaExec1Shard2,
        ],
        error: TestpilotShardConflictError,
      },
    ];

    for (const scenario of rejectedScenarios) {
      expect(
        () =>
          composeTestpilotReportShards(
            stableHead,
            changedFiles,
            scenario.expected,
            scenario.shards,
          ),
        `forward: ${scenario.name}`,
      ).toThrow(scenario.error);
      expect(
        () =>
          composeTestpilotReportShards(
            stableHead,
            reverse(changedFiles),
            reverse(scenario.expected),
            reverse(scenario.shards),
          ),
        `reverse: ${scenario.name}`,
      ).toThrow(scenario.error);
    }
  });

  it('reports a missing replacement shard as incomplete without inheriting earlier coverage', () => {
    const f = buildReplayFixtures();
    const partialShards = [f.alphaExec2Shard1, f.betaExec1Shard1, f.betaExec1Shard2];

    const forward = composeTestpilotReportShards(
      stableHead,
      changedFiles,
      f.rerunExpected,
      partialShards,
    );
    const reversed = composeTestpilotReportShards(
      stableHead,
      reverse(changedFiles),
      reverse(f.rerunExpected),
      reverse(partialShards),
    );

    expect(reversed).toEqual(forward);
    expect(forward.complete).toBe(false);
    expect(forward.summary).toEqual({
      changedLines: 13,
      coveredLines: 5,
      expectedShards: 4,
      receivedShards: 3,
      missingShards: 1,
    });
    expect(forward.missing).toEqual([
      { testId: 'test-alpha', executionId: 'exec-alpha-2', shardId: 'shard-2' },
    ]);
    expect(forward.tests).toEqual([
      {
        testId: 'test-alpha',
        executionId: 'exec-alpha-2',
        complete: false,
        expectedShardIds: ['shard-1', 'shard-2'],
        receivedShardIds: ['shard-1'],
        missingShardIds: ['shard-2'],
      },
      {
        testId: 'test-beta',
        executionId: 'exec-beta-1',
        complete: true,
        expectedShardIds: ['shard-1', 'shard-2'],
        receivedShardIds: ['shard-1', 'shard-2'],
        missingShardIds: [],
      },
    ]);
    expect(forward.files[0]).toEqual({
      path: 'src/billing.ts',
      covered: [
        { start: 2, end: 3, testIds: ['test-beta'] },
        { start: 4, end: 4, testIds: ['test-alpha'] },
        { start: 7, end: 7, testIds: ['test-beta'] },
      ],
      tests: [
        {
          testId: 'test-alpha',
          executionId: 'exec-alpha-2',
          complete: false,
          reported: true,
          uncovered: [{ start: 1, end: 1 }],
          notInstrumented: [
            { start: 2, end: 3 },
            { start: 5, end: 8 },
          ],
        },
        {
          testId: 'test-beta',
          executionId: 'exec-beta-1',
          complete: true,
          reported: true,
          uncovered: [
            { start: 1, end: 1 },
            { start: 5, end: 5 },
          ],
          notInstrumented: [
            { start: 4, end: 4 },
            { start: 6, end: 6 },
            { start: 8, end: 8 },
          ],
        },
      ],
    });
    expect(forward.files[1]).toEqual({
      path: 'src/tax.ts',
      covered: [{ start: 2, end: 2, testIds: ['test-beta'] }],
      tests: [
        {
          testId: 'test-alpha',
          executionId: 'exec-alpha-2',
          complete: false,
          reported: false,
          uncovered: [],
          notInstrumented: [],
        },
        {
          testId: 'test-beta',
          executionId: 'exec-beta-1',
          complete: true,
          reported: true,
          uncovered: [],
          notInstrumented: [
            { start: 1, end: 1 },
            { start: 3, end: 3 },
          ],
        },
      ],
    });
  });

  it('deduplicates exact retries and produces the corrected run without inheriting old coverage', () => {
    const f = buildReplayFixtures();
    const completeShards = [
      f.alphaExec2Shard1,
      f.alphaExec2Shard2,
      f.betaExec1Shard1,
      f.betaExec1Shard2,
    ];
    const retriedShards = [
      f.alphaExec2Shard1,
      coverageShard(
        'test-alpha',
        'exec-alpha-2',
        'shard-1',
        'SF:src/billing.ts\nDA:1,0\nDA:4,1\nend_of_record\n',
      ),
      f.alphaExec2Shard2,
      f.betaExec1Shard1,
      coverageShard(
        'test-beta',
        'exec-beta-1',
        'shard-1',
        'TN:test-alpha\nSF:src/billing.ts\nDA:1,0\nDA:2,1\nend_of_record\nSF:src/tax.ts\nDA:2,1\nend_of_record\n',
      ),
      f.betaExec1Shard2,
    ];

    const forward = composeTestpilotReportShards(
      stableHead,
      changedFiles,
      f.rerunExpected,
      completeShards,
    );
    const reversed = composeTestpilotReportShards(
      stableHead,
      reverse(changedFiles),
      reverse(f.rerunExpected),
      reverse(completeShards),
    );
    const retriedForward = composeTestpilotReportShards(
      stableHead,
      changedFiles,
      f.rerunExpected,
      retriedShards,
    );
    const retriedReversed = composeTestpilotReportShards(
      stableHead,
      reverse(changedFiles),
      reverse(f.rerunExpected),
      reverse(retriedShards),
    );

    expect(reversed).toEqual(forward);
    expect(retriedForward).toEqual(forward);
    expect(retriedReversed).toEqual(forward);
    expect(forward.complete).toBe(true);
    expect(forward.missing).toEqual([]);
    expect(forward.summary).toEqual({
      changedLines: 13,
      coveredLines: 5,
      expectedShards: 4,
      receivedShards: 4,
      missingShards: 0,
    });
    expect(forward.tests).toEqual([
      {
        testId: 'test-alpha',
        executionId: 'exec-alpha-2',
        complete: true,
        expectedShardIds: ['shard-1', 'shard-2'],
        receivedShardIds: ['shard-1', 'shard-2'],
        missingShardIds: [],
      },
      {
        testId: 'test-beta',
        executionId: 'exec-beta-1',
        complete: true,
        expectedShardIds: ['shard-1', 'shard-2'],
        receivedShardIds: ['shard-1', 'shard-2'],
        missingShardIds: [],
      },
    ]);
    expect(forward.files).toEqual([
      {
        path: 'src/billing.ts',
        covered: [
          { start: 2, end: 2, testIds: ['test-beta'] },
          { start: 3, end: 3, testIds: ['test-alpha', 'test-beta'] },
          { start: 4, end: 4, testIds: ['test-alpha'] },
          { start: 7, end: 7, testIds: ['test-beta'] },
        ],
        tests: [
          {
            testId: 'test-alpha',
            executionId: 'exec-alpha-2',
            complete: true,
            reported: true,
            uncovered: [
              { start: 1, end: 1 },
              { start: 5, end: 5 },
            ],
            notInstrumented: [
              { start: 2, end: 2 },
              { start: 6, end: 8 },
            ],
          },
          {
            testId: 'test-beta',
            executionId: 'exec-beta-1',
            complete: true,
            reported: true,
            uncovered: [
              { start: 1, end: 1 },
              { start: 5, end: 5 },
            ],
            notInstrumented: [
              { start: 4, end: 4 },
              { start: 6, end: 6 },
              { start: 8, end: 8 },
            ],
          },
        ],
      },
      {
        path: 'src/tax.ts',
        covered: [{ start: 2, end: 2, testIds: ['test-beta'] }],
        tests: [
          {
            testId: 'test-alpha',
            executionId: 'exec-alpha-2',
            complete: true,
            reported: false,
            uncovered: [],
            notInstrumented: [],
          },
          {
            testId: 'test-beta',
            executionId: 'exec-beta-1',
            complete: true,
            reported: true,
            uncovered: [],
            notInstrumented: [
              { start: 1, end: 1 },
              { start: 3, end: 3 },
            ],
          },
        ],
      },
      {
        path: 'src/unreported.ts',
        covered: [],
        tests: [
          {
            testId: 'test-alpha',
            executionId: 'exec-alpha-2',
            complete: true,
            reported: false,
            uncovered: [],
            notInstrumented: [],
          },
          {
            testId: 'test-beta',
            executionId: 'exec-beta-1',
            complete: true,
            reported: false,
            uncovered: [],
            notInstrumented: [],
          },
        ],
      },
    ]);
  });

  it('rejects shards or expected entries from another head while allowing a consistent changed-head control', () => {
    const f = buildReplayFixtures();
    const rerunShards = [
      f.alphaExec2Shard1,
      f.alphaExec2Shard2,
      f.betaExec1Shard1,
      f.betaExec1Shard2,
    ];

    expect(() =>
      composeTestpilotReportShards(changedHead, changedFiles, f.rerunExpected, rerunShards),
    ).toThrow(TestpilotBindingMismatchError);

    const changedHeadExpected = f.rerunExpected.map((entry) => ({
      ...entry,
      binding: changedHead,
    }));
    expect(() =>
      composeTestpilotReportShards(changedHead, changedFiles, changedHeadExpected, rerunShards),
    ).toThrow(TestpilotBindingMismatchError);

    const changedHeadShards = rerunShards.map((entry) => ({
      ...entry,
      binding: changedHead,
    }));
    const forward = composeTestpilotReportShards(
      changedHead,
      changedFiles,
      changedHeadExpected,
      changedHeadShards,
    );
    const reversed = composeTestpilotReportShards(
      changedHead,
      reverse(changedFiles),
      reverse(changedHeadExpected),
      reverse(changedHeadShards),
    );
    expect(reversed).toEqual(forward);
    expect(forward.binding).toEqual(changedHead);
    expect(forward.complete).toBe(true);
    expect(forward.summary.coveredLines).toBe(5);
  });
});
