import { describe, expect, it } from 'vitest';
import { assessTestpilotJointCoverage } from '../src/testpilot-joint-coverage.js';
import { type LineMapBinding } from '../src/testpilot-line-map.js';
import {
  composeTestpilotReportShards,
  type ExpectedTestShard,
  type TestCoverageShard,
} from '../src/testpilot-report-shards.js';
import { buildTestpilotShardCoverageConfidence } from '../src/testpilot-shard-coverage-confidence.js';

const binding: LineMapBinding = { repository: 'org/repo', head: 'a'.repeat(40) };
const provenance = { toolName: 'coverage', toolVersion: '1', tier: 1 as const };
const changedFiles = [{ path: 'src/a.ts', lines: [{ start: 1, end: 7 }] }];
const executionIds = { alpha: 'exec-alpha', beta: 'exec-beta', gamma: 'exec-gamma' } as const;

const expected: ExpectedTestShard[] = [
  { binding, testId: 'alpha', executionId: executionIds.alpha, shardId: 'a1' },
  { binding, testId: 'alpha', executionId: executionIds.alpha, shardId: 'a2' },
  { binding, testId: 'beta', executionId: executionIds.beta, shardId: 'b1' },
  { binding, testId: 'beta', executionId: executionIds.beta, shardId: 'b2' },
  { binding, testId: 'gamma', executionId: executionIds.gamma, shardId: 'g1' },
];

const report = (
  testId: string,
  executionId: string,
  shardId: string,
  lines: readonly (readonly [line: number, hits: number])[],
): TestCoverageShard => ({
  binding,
  testId,
  executionId,
  shardId,
  attribution: 'per-test',
  format: 'lcov',
  provenance,
  bytes: Buffer.from(
    `SF:src/a.ts\n${lines.map(([line, hits]) => `DA:${line},${hits}`).join('\n')}\nend_of_record\n`,
  ),
});

const alphaFirst = report('alpha', executionIds.alpha, 'a1', [
  [1, 1],
  [2, 1],
  [4, 0],
  [6, 0],
]);
const alphaFinalNoHits = report('alpha', executionIds.alpha, 'a2', [
  [1, 0],
  [3, 0],
]);
const betaFirst = report('beta', executionIds.beta, 'b1', [
  [2, 1],
  [3, 1],
  [5, 0],
]);
const betaFinalNoHits = report('beta', executionIds.beta, 'b2', [
  [2, 0],
  [4, 0],
]);
const gammaComplete = report('gamma', executionIds.gamma, 'g1', [
  [1, 1],
  [4, 1],
]);
const baseline = [alphaFirst, betaFirst, gammaComplete];
const missingReports = [alphaFinalNoHits, betaFinalNoHits];

const expectedContributors: Readonly<Record<number, readonly string[]>> = {
  1: ['alpha', 'gamma'],
  2: ['alpha', 'beta'],
  3: ['beta'],
  4: ['gamma'],
  5: [],
  6: [],
  7: [],
};

function permutations<T>(items: readonly T[]): T[][] {
  if (items.length === 0) return [[]];
  return items.flatMap((item, index) =>
    permutations([...items.slice(0, index), ...items.slice(index + 1)]).map((tail) => [
      item,
      ...tail,
    ]),
  );
}

function expand<T extends { start: number; end: number }>(ranges: readonly T[]): Map<number, T> {
  const lines = new Map<number, T>();
  for (const range of ranges) {
    for (let line = range.start; line <= range.end; line++) lines.set(line, range);
  }
  return lines;
}

function checkPrefix(arrived: readonly TestCoverageShard[]): void {
  const shards = [...baseline, ...arrived];
  const composed = composeTestpilotReportShards(binding, changedFiles, expected, shards);
  const joint = assessTestpilotJointCoverage(binding, changedFiles, expected, shards);
  const confidence = buildTestpilotShardCoverageConfidence(binding, changedFiles, expected, shards);
  const completeIds = new Set([
    'gamma',
    ...(arrived.includes(alphaFinalNoHits) ? ['alpha'] : []),
    ...(arrived.includes(betaFinalNoHits) ? ['beta'] : []),
  ]);
  const seenByTest = {
    alpha: arrived.includes(alphaFinalNoHits) ? ['a1', 'a2'] : ['a1'],
    beta: arrived.includes(betaFinalNoHits) ? ['b1', 'b2'] : ['b1'],
    gamma: ['g1'],
  };

  expect(composed.complete).toBe(arrived.length === 2);
  expect(joint.complete).toBe(composed.complete);
  expect(confidence.complete).toBe(composed.complete);
  expect(composed.summary).toEqual({
    changedLines: 7,
    coveredLines: 4,
    expectedShards: 5,
    receivedShards: 3 + arrived.length,
    missingShards: 2 - arrived.length,
  });
  expect(composed.tests).toEqual(
    ['alpha', 'beta', 'gamma'].map((testId) => ({
      testId,
      executionId: executionIds[testId as keyof typeof executionIds],
      complete: completeIds.has(testId),
      expectedShardIds:
        testId === 'gamma' ? ['g1'] : testId === 'alpha' ? ['a1', 'a2'] : ['b1', 'b2'],
      receivedShardIds: seenByTest[testId as keyof typeof seenByTest],
      missingShardIds:
        testId === 'alpha' && !arrived.includes(alphaFinalNoHits)
          ? ['a2']
          : testId === 'beta' && !arrived.includes(betaFinalNoHits)
            ? ['b2']
            : [],
    })),
  );
  expect(joint.tests).toEqual(composed.tests);
  expect(confidence.tests).toEqual(composed.tests);
  expect(joint.missing).toEqual(composed.missing);
  expect(confidence.missing).toEqual(composed.missing);

  const composedCovered = expand(composed.files[0]!.covered);
  const jointComplete = expand(joint.files[0]!.completeCovered);
  const jointPartial = expand(joint.files[0]!.partialOnly);
  const confidenceRanges = expand(confidence.files[0]!.ranges);
  let coveredLines = 0;
  let completeCoveredLines = 0;
  let partialOnlyLines = 0;
  for (let line = 1; line <= 7; line++) {
    const contributors = expectedContributors[line]!;
    const expectedObserved = contributors.length > 0;
    const actual = composedCovered.get(line);
    expect(actual?.testIds ?? []).toEqual(contributors);
    expect(Boolean(actual)).toBe(expectedObserved);
    if (!expectedObserved) continue;
    coveredLines++;
    const full = contributors.filter((testId) => completeIds.has(testId));
    const partial = contributors.filter((testId) => !completeIds.has(testId));
    const jointLine = jointComplete.get(line);
    const partialLine = jointPartial.get(line);
    const confidenceLine = confidenceRanges.get(line)!;
    if (full.length > 0) {
      completeCoveredLines++;
      expect(jointLine?.tests.map((test) => test.testId)).toEqual(full);
      expect(jointLine?.partialTests.map((test) => test.testId)).toEqual(partial);
      expect(partialLine).toBeUndefined();
      expect(confidenceLine.confidence).toBe('complete_test_covered');
      expect(confidenceLine.completeTestIds).toEqual(full);
      expect(confidenceLine.incompleteTestIds).toEqual(partial);
    } else {
      partialOnlyLines++;
      expect(jointLine).toBeUndefined();
      expect(partialLine?.tests.map((test) => test.testId)).toEqual(partial);
      expect(confidenceLine.confidence).toBe('incomplete_tests_only');
      expect(confidenceLine.completeTestIds).toEqual([]);
      expect(confidenceLine.incompleteTestIds).toEqual(partial);
    }
  }
  expect(composed.summary.coveredLines).toBe(coveredLines);
  expect(joint.summary.completeCoveredLines).toBe(completeCoveredLines);
  expect(joint.summary.partialOnlyLines).toBe(partialOnlyLines);
  expect(confidence.summary.coveredLines).toBe(coveredLines);
  expect(confidence.summary.completeTestCoveredLines).toBe(completeCoveredLines);
  expect(confidence.summary.incompleteOnlyCoveredLines).toBe(partialOnlyLines);
  expect(
    confidence.summary.completeTestCoveredLines + confidence.summary.incompleteOnlyCoveredLines,
  ).toBe(coveredLines);
  expect(composed.files[0]?.path).toBe('src/a.ts');
  expect(joint.files[0]?.path).toBe('src/a.ts');
  expect(confidence.files[0]?.path).toBe('src/a.ts');
  expect(composed.files[0]?.tests.map(({ testId, executionId }) => [testId, executionId])).toEqual(
    ['alpha', 'beta', 'gamma'].map((testId) => [
      testId,
      executionIds[testId as keyof typeof executionIds],
    ]),
  );
  expect(joint.files[0]?.noReportedHit).toEqual({
    uncovered: [{ start: 5, end: 6 }],
    notInstrumented: [{ start: 7, end: 7 }],
  });
  expect(composed.files[0]?.tests.find((test) => test.testId === 'alpha')).toMatchObject({
    uncovered: arrived.includes(alphaFinalNoHits)
      ? [
          { start: 3, end: 4 },
          { start: 6, end: 6 },
        ]
      : [
          { start: 4, end: 4 },
          { start: 6, end: 6 },
        ],
    notInstrumented: arrived.includes(alphaFinalNoHits)
      ? [
          { start: 5, end: 5 },
          { start: 7, end: 7 },
        ]
      : [
          { start: 3, end: 3 },
          { start: 5, end: 5 },
          { start: 7, end: 7 },
        ],
  });
}

describe('TestPilot shard completion order', () => {
  it('matches independent per-line contributors for every subset, order, and prefix', () => {
    for (const order of permutations(missingReports)) {
      checkPrefix([]);
      for (let prefix = 1; prefix <= order.length; prefix++) checkPrefix(order.slice(0, prefix));
    }
  });

  it('converges at equal subsets and deduplicates replay of the same shard', () => {
    const alphaThenBeta = [alphaFinalNoHits, betaFinalNoHits];
    const betaThenAlpha = [betaFinalNoHits, alphaFinalNoHits];
    const forward = composeTestpilotReportShards(binding, changedFiles, expected, [
      ...baseline,
      ...alphaThenBeta,
    ]);
    const reverse = composeTestpilotReportShards(binding, changedFiles, expected, [
      ...baseline,
      ...betaThenAlpha,
    ]);
    expect(reverse).toEqual(forward);
    expect(
      assessTestpilotJointCoverage(binding, changedFiles, expected, [
        ...baseline,
        ...alphaThenBeta,
      ]),
    ).toEqual(
      assessTestpilotJointCoverage(binding, changedFiles, expected, [
        ...baseline,
        ...betaThenAlpha,
      ]),
    );
    expect(
      buildTestpilotShardCoverageConfidence(binding, changedFiles, expected, [
        ...baseline,
        ...alphaThenBeta,
      ]),
    ).toEqual(
      buildTestpilotShardCoverageConfidence(binding, changedFiles, expected, [
        ...baseline,
        ...betaThenAlpha,
      ]),
    );

    const beforeFinalBeta = buildTestpilotShardCoverageConfidence(binding, changedFiles, expected, [
      ...baseline,
      alphaFinalNoHits,
    ]);
    expect(expand(beforeFinalBeta.files[0]!.ranges).get(3)?.confidence).toBe(
      'incomplete_tests_only',
    );
    const afterFinalBeta = buildTestpilotShardCoverageConfidence(binding, changedFiles, expected, [
      ...baseline,
      alphaFinalNoHits,
      betaFinalNoHits,
    ]);
    expect(expand(afterFinalBeta.files[0]!.ranges).get(3)?.confidence).toBe(
      'complete_test_covered',
    );
    expect(afterFinalBeta.summary.coveredLines).toBe(beforeFinalBeta.summary.coveredLines);

    const replayed = composeTestpilotReportShards(binding, changedFiles, expected, [
      ...baseline,
      alphaFinalNoHits,
      alphaFinalNoHits,
      betaFinalNoHits,
    ]);
    expect(replayed).toEqual(forward);
    expect(replayed.summary.receivedShards).toBe(5);
  });
});
