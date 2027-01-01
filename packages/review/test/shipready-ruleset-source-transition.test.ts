import { describe, expect, it, vi } from 'vitest';
import {
  compareRequiredChecksAcrossHeads,
  type ShipReadyCheckItemStatus,
  type ShipReadyHeadComparison,
  type ShipReadyHeadSnapshot,
  type ShipReadyRequirement,
} from '../src/shipready-head-comparison.js';
import type { ShipReadyCheckBinding } from '../src/shipready-check-snapshot.js';
import type {
  ShipReadyRuleRevalidationReaders,
  ShipReadyRuleSnapshot,
} from '../src/shipready-rule-revalidation.js';
import type { BaseBranchRulesProjection, CheckInventory } from '../src/required-checks.js';

const beforeHeadSha = '1'.repeat(40);
const afterHeadSha = '2'.repeat(40);

const beforeBinding: ShipReadyCheckBinding = {
  installationId: 71,
  repositoryId: 4201,
  baseBranch: 'main',
  headSha: beforeHeadSha,
};

const afterBinding: ShipReadyCheckBinding = {
  installationId: 71,
  repositoryId: 4201,
  baseBranch: 'main',
  headSha: afterHeadSha,
};

// Every requirement below keeps the same context and integrationId while varying ruleset ownership.
const orgSource: ShipReadyRequirement = {
  context: 'ci/build',
  integrationId: 501,
  rulesetId: 101,
  rulesetSourceType: 'Organization',
  rulesetSource: 'example-org',
};

const repoSourceA: ShipReadyRequirement = {
  context: 'ci/build',
  integrationId: 501,
  rulesetId: 202,
  rulesetSourceType: 'Repository',
  rulesetSource: 'example-org/service-a',
};

const repoSourceB: ShipReadyRequirement = {
  context: 'ci/build',
  integrationId: 501,
  rulesetId: 303,
  rulesetSourceType: 'Repository',
  rulesetSource: 'example-org/service-a',
};

const repoSourceDiffType: ShipReadyRequirement = {
  context: 'ci/build',
  integrationId: 501,
  rulesetId: 202,
  rulesetSourceType: 'Organization',
  rulesetSource: 'example-org/service-a',
};

const repoSourceDiffName: ShipReadyRequirement = {
  context: 'ci/build',
  integrationId: 501,
  rulesetId: 202,
  rulesetSourceType: 'Repository',
  rulesetSource: 'example-org/service-b',
};

type IdentityTuple = Readonly<{
  context: string;
  integrationId: number | null;
  rulesetId: number;
  rulesetSourceType: string;
  rulesetSource: string;
}>;

type ExpectedTransitionEntry = Readonly<{
  bucket: 'retained' | 'retired' | 'newlyRequired';
  requirement: IdentityTuple;
  beforeStatus?: ShipReadyCheckItemStatus;
  afterStatus?: ShipReadyCheckItemStatus;
  status?: ShipReadyCheckItemStatus;
}>;

type MatrixCase = Readonly<{
  id: string;
  beforeRequirements: readonly ShipReadyRequirement[];
  afterRequirements: readonly ShipReadyRequirement[];
  beforeRuns: readonly CheckInventory['runs'][number][];
  afterRuns: readonly CheckInventory['runs'][number][];
  expectedBeforeOverall: 'ready' | 'blocked' | 'pending' | 'unknown';
  expectedAfterOverall: 'ready' | 'blocked' | 'pending' | 'unknown';
  expectedEntries: readonly ExpectedTransitionEntry[];
}>;

type Score = Readonly<{
  truePositives: number;
  falsePositives: number;
  falseNegatives: number;
  precision: number;
  recall: number;
  exactMatches: number;
  totalCases: number;
}>;

function makeRun(
  overrides: Partial<CheckInventory['runs'][number]> & {
    id: number;
    appId: number;
    name: string;
    headSha: string;
  },
): CheckInventory['runs'][number] {
  return {
    status: 'completed',
    conclusion: 'success',
    ...overrides,
  };
}

function rulesSnapshot(
  requirements: readonly ShipReadyRequirement[],
  binding: ShipReadyCheckBinding,
): ShipReadyRuleSnapshot {
  return {
    complete: true,
    value: {
      repositoryId: binding.repositoryId,
      baseBranch: binding.baseBranch,
      requirements,
    },
  };
}

function checksSnapshot(
  binding: ShipReadyCheckBinding,
  runs: readonly CheckInventory['runs'][number][],
): CheckInventory {
  return {
    installationId: binding.installationId,
    repositoryId: binding.repositoryId,
    headSha: binding.headSha,
    runs,
  };
}

function createSnapshot(
  binding: ShipReadyCheckBinding,
  requirements: BaseBranchRulesProjection['requirements'],
  runs: CheckInventory['runs'],
  readerOverrides: Partial<ShipReadyRuleRevalidationReaders> = {},
): ShipReadyHeadSnapshot {
  return {
    binding,
    readers: {
      readBinding: vi.fn(readerOverrides.readBinding ?? (async () => ({ ...binding }))),
      readRules: vi.fn(
        readerOverrides.readRules ?? (async () => rulesSnapshot(requirements, binding)),
      ),
      readChecks: vi.fn(readerOverrides.readChecks ?? (async () => checksSnapshot(binding, runs))),
    },
  };
}

function fullIdentityKey(requirement: IdentityTuple): string {
  return JSON.stringify([
    requirement.context,
    requirement.integrationId,
    requirement.rulesetId,
    requirement.rulesetSourceType,
    requirement.rulesetSource,
  ]);
}

function formatClassifiedLabel(entry: ExpectedTransitionEntry): string {
  if (entry.bucket === 'retained') {
    return `${entry.bucket}:${fullIdentityKey(entry.requirement)}:${entry.beforeStatus}->${entry.afterStatus}`;
  }
  return `${entry.bucket}:${fullIdentityKey(entry.requirement)}:${entry.status}`;
}

function extractClassifiedLabels(result: ShipReadyHeadComparison): string[] {
  if (result.status !== 'compared') return [];
  const labels: string[] = [];
  for (const entry of result.unchanged) {
    labels.push(
      formatClassifiedLabel({
        bucket: 'retained',
        requirement: entry.requirement,
        beforeStatus: entry.status,
        afterStatus: entry.status,
      }),
    );
  }
  for (const entry of result.changed) {
    labels.push(
      formatClassifiedLabel({
        bucket: 'retained',
        requirement: entry.requirement,
        beforeStatus: entry.beforeStatus,
        afterStatus: entry.afterStatus,
      }),
    );
  }
  for (const entry of result.retired) {
    labels.push(
      formatClassifiedLabel({
        bucket: 'retired',
        requirement: entry.requirement,
        status: entry.status,
      }),
    );
  }
  for (const entry of result.newlyRequired) {
    labels.push(
      formatClassifiedLabel({
        bucket: 'newlyRequired',
        requirement: entry.requirement,
        status: entry.status,
      }),
    );
  }
  return labels.sort();
}

/**
 * Deliberately misattributed control classifier that collapses requirements by
 * `(context, integrationId)` only, ignoring `rulesetId`, `rulesetSourceType`,
 * and `rulesetSource` while emitting the original requirement metadata.
 */
function classifyWithoutRulesetOwnership(
  beforeChecks: readonly { requirement: ShipReadyRequirement; status: ShipReadyCheckItemStatus }[],
  afterChecks: readonly { requirement: ShipReadyRequirement; status: ShipReadyCheckItemStatus }[],
): string[] {
  const coarseKey = (requirement: ShipReadyRequirement) =>
    JSON.stringify([requirement.context, requirement.integrationId]);

  const group = (
    items: readonly { requirement: ShipReadyRequirement; status: ShipReadyCheckItemStatus }[],
  ) => {
    const map = new Map<
      string,
      { requirement: ShipReadyRequirement; status: ShipReadyCheckItemStatus }[]
    >();
    for (const item of items) {
      const key = coarseKey(item.requirement);
      const list = map.get(key);
      if (list) list.push(item);
      else map.set(key, [item]);
    }
    return map;
  };

  const beforeByCoarse = group(beforeChecks);
  const afterByCoarse = group(afterChecks);
  const keys = Array.from(new Set([...beforeByCoarse.keys(), ...afterByCoarse.keys()])).sort();
  const labels: string[] = [];

  for (const key of keys) {
    const beforeItems = beforeByCoarse.get(key) ?? [];
    const afterItems = afterByCoarse.get(key) ?? [];
    const paired = Math.min(beforeItems.length, afterItems.length);
    for (let index = 0; index < paired; index += 1) {
      labels.push(
        formatClassifiedLabel({
          bucket: 'retained',
          requirement: afterItems[index]!.requirement,
          beforeStatus: beforeItems[index]!.status,
          afterStatus: afterItems[index]!.status,
        }),
      );
    }
    for (let index = paired; index < beforeItems.length; index += 1) {
      labels.push(
        formatClassifiedLabel({
          bucket: 'retired',
          requirement: beforeItems[index]!.requirement,
          status: beforeItems[index]!.status,
        }),
      );
    }
    for (let index = paired; index < afterItems.length; index += 1) {
      labels.push(
        formatClassifiedLabel({
          bucket: 'newlyRequired',
          requirement: afterItems[index]!.requirement,
          status: afterItems[index]!.status,
        }),
      );
    }
  }

  return labels.sort();
}

function scoreLabels(
  cases: readonly { expected: readonly string[]; predicted: readonly string[] }[],
): Score {
  let truePositives = 0;
  let falsePositives = 0;
  let falseNegatives = 0;
  let exactMatches = 0;

  for (const entry of cases) {
    const expectedSet = new Set(entry.expected);
    const predictedSet = new Set(entry.predicted);
    if (
      entry.expected.length === entry.predicted.length &&
      entry.expected.every((label) => predictedSet.has(label))
    ) {
      exactMatches += 1;
    }
    for (const label of predictedSet) {
      if (expectedSet.has(label)) truePositives += 1;
      else falsePositives += 1;
    }
    for (const label of expectedSet) {
      if (!predictedSet.has(label)) falseNegatives += 1;
    }
  }

  const precision =
    truePositives + falsePositives === 0 ? 1 : truePositives / (truePositives + falsePositives);
  const recall =
    truePositives + falseNegatives === 0 ? 1 : truePositives / (truePositives + falseNegatives);

  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precision,
    recall,
    exactMatches,
    totalCases: cases.length,
  };
}

const matrixCases: readonly MatrixCase[] = [
  {
    id: 'direct-ownership-transfer-passing',
    beforeRequirements: [orgSource],
    afterRequirements: [repoSourceA],
    beforeRuns: [makeRun({ id: 1, appId: 501, name: 'ci/build', headSha: beforeHeadSha })],
    afterRuns: [makeRun({ id: 2, appId: 501, name: 'ci/build', headSha: afterHeadSha })],
    expectedBeforeOverall: 'ready',
    expectedAfterOverall: 'ready',
    expectedEntries: [
      { bucket: 'retired', requirement: orgSource, status: 'passed' },
      { bucket: 'newlyRequired', requirement: repoSourceA, status: 'passed' },
    ],
  },
  {
    id: 'overlapping-sources-both-retained-reordered',
    beforeRequirements: [orgSource, repoSourceA],
    afterRequirements: [repoSourceA, orgSource],
    beforeRuns: [makeRun({ id: 1, appId: 501, name: 'ci/build', headSha: beforeHeadSha })],
    afterRuns: [makeRun({ id: 2, appId: 501, name: 'ci/build', headSha: afterHeadSha })],
    expectedBeforeOverall: 'ready',
    expectedAfterOverall: 'ready',
    expectedEntries: [
      {
        bucket: 'retained',
        requirement: orgSource,
        beforeStatus: 'passed',
        afterStatus: 'passed',
      },
      {
        bucket: 'retained',
        requirement: repoSourceA,
        beforeStatus: 'passed',
        afterStatus: 'passed',
      },
    ],
  },
  {
    id: 'remove-one-overlapping-source-other-remains-passing',
    beforeRequirements: [orgSource, repoSourceA],
    afterRequirements: [repoSourceA],
    beforeRuns: [makeRun({ id: 1, appId: 501, name: 'ci/build', headSha: beforeHeadSha })],
    afterRuns: [makeRun({ id: 2, appId: 501, name: 'ci/build', headSha: afterHeadSha })],
    expectedBeforeOverall: 'ready',
    expectedAfterOverall: 'ready',
    expectedEntries: [
      {
        bucket: 'retained',
        requirement: repoSourceA,
        beforeStatus: 'passed',
        afterStatus: 'passed',
      },
      { bucket: 'retired', requirement: orgSource, status: 'passed' },
    ],
  },
  {
    id: 'remove-one-overlapping-source-other-remains-failing',
    beforeRequirements: [orgSource, repoSourceA],
    afterRequirements: [repoSourceA],
    beforeRuns: [
      makeRun({
        id: 1,
        appId: 501,
        name: 'ci/build',
        headSha: beforeHeadSha,
        conclusion: 'failure',
      }),
    ],
    afterRuns: [
      makeRun({
        id: 2,
        appId: 501,
        name: 'ci/build',
        headSha: afterHeadSha,
        conclusion: 'failure',
      }),
    ],
    expectedBeforeOverall: 'blocked',
    expectedAfterOverall: 'blocked',
    expectedEntries: [
      {
        bucket: 'retained',
        requirement: repoSourceA,
        beforeStatus: 'failed',
        afterStatus: 'failed',
      },
      { bucket: 'retired', requirement: orgSource, status: 'failed' },
    ],
  },
  {
    id: 'simultaneous-source-and-status-pass-to-fail',
    beforeRequirements: [orgSource],
    afterRequirements: [repoSourceA],
    beforeRuns: [makeRun({ id: 1, appId: 501, name: 'ci/build', headSha: beforeHeadSha })],
    afterRuns: [
      makeRun({
        id: 2,
        appId: 501,
        name: 'ci/build',
        headSha: afterHeadSha,
        conclusion: 'failure',
      }),
    ],
    expectedBeforeOverall: 'ready',
    expectedAfterOverall: 'blocked',
    expectedEntries: [
      { bucket: 'retired', requirement: orgSource, status: 'passed' },
      { bucket: 'newlyRequired', requirement: repoSourceA, status: 'failed' },
    ],
  },
  {
    id: 'simultaneous-source-and-status-fail-to-pass',
    beforeRequirements: [orgSource],
    afterRequirements: [repoSourceA],
    beforeRuns: [
      makeRun({
        id: 1,
        appId: 501,
        name: 'ci/build',
        headSha: beforeHeadSha,
        conclusion: 'failure',
      }),
    ],
    afterRuns: [makeRun({ id: 2, appId: 501, name: 'ci/build', headSha: afterHeadSha })],
    expectedBeforeOverall: 'blocked',
    expectedAfterOverall: 'ready',
    expectedEntries: [
      { bucket: 'retired', requirement: orgSource, status: 'failed' },
      { bucket: 'newlyRequired', requirement: repoSourceA, status: 'passed' },
    ],
  },
  {
    id: 'absent-check-remains-blocker-across-source-transfer',
    beforeRequirements: [orgSource],
    afterRequirements: [repoSourceA],
    beforeRuns: [],
    afterRuns: [makeRun({ id: 2, appId: 999, name: 'ci/build', headSha: afterHeadSha })],
    expectedBeforeOverall: 'blocked',
    expectedAfterOverall: 'blocked',
    expectedEntries: [
      { bucket: 'retired', requirement: orgSource, status: 'missing' },
      { bucket: 'newlyRequired', requirement: repoSourceA, status: 'missing' },
    ],
  },
  {
    id: 'source-transfer-from-passing-to-missing-blocker',
    beforeRequirements: [orgSource],
    afterRequirements: [repoSourceA],
    beforeRuns: [makeRun({ id: 1, appId: 501, name: 'ci/build', headSha: beforeHeadSha })],
    afterRuns: [],
    expectedBeforeOverall: 'ready',
    expectedAfterOverall: 'blocked',
    expectedEntries: [
      { bucket: 'retired', requirement: orgSource, status: 'passed' },
      { bucket: 'newlyRequired', requirement: repoSourceA, status: 'missing' },
    ],
  },
  {
    id: 'ruleset-id-change-only',
    beforeRequirements: [repoSourceA],
    afterRequirements: [repoSourceB],
    beforeRuns: [makeRun({ id: 1, appId: 501, name: 'ci/build', headSha: beforeHeadSha })],
    afterRuns: [makeRun({ id: 2, appId: 501, name: 'ci/build', headSha: afterHeadSha })],
    expectedBeforeOverall: 'ready',
    expectedAfterOverall: 'ready',
    expectedEntries: [
      { bucket: 'retired', requirement: repoSourceA, status: 'passed' },
      { bucket: 'newlyRequired', requirement: repoSourceB, status: 'passed' },
    ],
  },
  {
    id: 'ruleset-source-type-change-only',
    beforeRequirements: [repoSourceA],
    afterRequirements: [repoSourceDiffType],
    beforeRuns: [makeRun({ id: 1, appId: 501, name: 'ci/build', headSha: beforeHeadSha })],
    afterRuns: [makeRun({ id: 2, appId: 501, name: 'ci/build', headSha: afterHeadSha })],
    expectedBeforeOverall: 'ready',
    expectedAfterOverall: 'ready',
    expectedEntries: [
      { bucket: 'retired', requirement: repoSourceA, status: 'passed' },
      { bucket: 'newlyRequired', requirement: repoSourceDiffType, status: 'passed' },
    ],
  },
  {
    id: 'ruleset-source-name-change-only',
    beforeRequirements: [repoSourceA],
    afterRequirements: [repoSourceDiffName],
    beforeRuns: [makeRun({ id: 1, appId: 501, name: 'ci/build', headSha: beforeHeadSha })],
    afterRuns: [makeRun({ id: 2, appId: 501, name: 'ci/build', headSha: afterHeadSha })],
    expectedBeforeOverall: 'ready',
    expectedAfterOverall: 'ready',
    expectedEntries: [
      { bucket: 'retired', requirement: repoSourceA, status: 'passed' },
      { bucket: 'newlyRequired', requirement: repoSourceDiffName, status: 'passed' },
    ],
  },
];

describe('ShipReady ruleset source transition matrix', () => {
  it('classifies every matrix case using full requirement identity and keeps absent checks blocking', async () => {
    for (const testCase of matrixCases) {
      const before = createSnapshot(
        beforeBinding,
        testCase.beforeRequirements,
        testCase.beforeRuns,
      );
      const after = createSnapshot(afterBinding, testCase.afterRequirements, testCase.afterRuns);

      const result = await compareRequiredChecksAcrossHeads(before, after);

      expect(result.status, testCase.id).toBe('compared');
      if (result.status !== 'compared') continue;

      expect(result.before.status, `${testCase.id}: before overall`).toBe(
        testCase.expectedBeforeOverall,
      );
      expect(result.after.status, `${testCase.id}: after overall`).toBe(
        testCase.expectedAfterOverall,
      );

      const expectedLabels = testCase.expectedEntries.map(formatClassifiedLabel).sort();
      expect(extractClassifiedLabels(result), testCase.id).toEqual(expectedLabels);

      expect('verdict' in result, `${testCase.id}: no verdict`).toBe(false);
      expect('approved' in result, `${testCase.id}: no approved`).toBe(false);

      expect(before.readers.readBinding).toHaveBeenCalledTimes(2);
      expect(before.readers.readRules).toHaveBeenCalledTimes(2);
      expect(before.readers.readChecks).toHaveBeenCalledTimes(1);
      expect(after.readers.readBinding).toHaveBeenCalledTimes(2);
      expect(after.readers.readRules).toHaveBeenCalledTimes(2);
      expect(after.readers.readChecks).toHaveBeenCalledTimes(1);
    }
  });

  it('scores 100% exact classifications while a deliberately misattributed control fails', async () => {
    const realPairs: { expected: string[]; predicted: string[] }[] = [];
    const controlPairs: { expected: string[]; predicted: string[] }[] = [];

    for (const testCase of matrixCases) {
      const before = createSnapshot(
        beforeBinding,
        testCase.beforeRequirements,
        testCase.beforeRuns,
      );
      const after = createSnapshot(afterBinding, testCase.afterRequirements, testCase.afterRuns);
      const result = await compareRequiredChecksAcrossHeads(before, after);

      expect(result.status, testCase.id).toBe('compared');
      if (result.status !== 'compared') continue;

      const expected = testCase.expectedEntries.map(formatClassifiedLabel).sort();
      realPairs.push({ expected, predicted: extractClassifiedLabels(result) });
      controlPairs.push({
        expected,
        predicted: classifyWithoutRulesetOwnership(result.before.checks, result.after.checks),
      });
    }

    const realScore = scoreLabels(realPairs);
    expect(realScore).toEqual({
      truePositives: 22,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
      exactMatches: matrixCases.length,
      totalCases: matrixCases.length,
    });

    const controlScore = scoreLabels(controlPairs);
    expect(controlScore.exactMatches).toBeLessThan(realScore.exactMatches);
    expect(controlScore.falsePositives).toBeGreaterThan(0);
    expect(controlScore.falseNegatives).toBeGreaterThan(0);
    expect(controlScore.precision).toBeLessThan(1);
    expect(controlScore.recall).toBeLessThan(1);
  });

  it('withholds comparison when ruleset ownership changes during revalidation of either head', async () => {
    const driftingBefore = createSnapshot(
      beforeBinding,
      [orgSource],
      [makeRun({ id: 1, appId: 501, name: 'ci/build', headSha: beforeHeadSha })],
      {
        readRules: vi
          .fn()
          .mockResolvedValueOnce(rulesSnapshot([orgSource], beforeBinding))
          .mockResolvedValueOnce(rulesSnapshot([repoSourceA], beforeBinding)),
      },
    );
    const stableAfter = createSnapshot(
      afterBinding,
      [repoSourceA],
      [makeRun({ id: 2, appId: 501, name: 'ci/build', headSha: afterHeadSha })],
    );

    const beforeDriftResult = await compareRequiredChecksAcrossHeads(driftingBefore, stableAfter);
    expect(beforeDriftResult).toEqual({
      status: 'withheld',
      reason: 'unknown_assessment',
      before: { status: 'unknown', checks: [] },
      after: {
        status: 'ready',
        checks: [{ requirement: repoSourceA, status: 'passed' }],
      },
    });
    expect(driftingBefore.readers.readRules).toHaveBeenCalledTimes(2);
    expect(driftingBefore.readers.readChecks).toHaveBeenCalledTimes(1);

    const stableBefore = createSnapshot(
      beforeBinding,
      [orgSource],
      [makeRun({ id: 3, appId: 501, name: 'ci/build', headSha: beforeHeadSha })],
    );
    const driftingAfter = createSnapshot(
      afterBinding,
      [orgSource],
      [makeRun({ id: 4, appId: 501, name: 'ci/build', headSha: afterHeadSha })],
      {
        readRules: vi
          .fn()
          .mockResolvedValueOnce(rulesSnapshot([orgSource], afterBinding))
          .mockResolvedValueOnce(rulesSnapshot([repoSourceA], afterBinding)),
      },
    );

    const afterDriftResult = await compareRequiredChecksAcrossHeads(stableBefore, driftingAfter);
    expect(afterDriftResult).toEqual({
      status: 'withheld',
      reason: 'unknown_assessment',
      before: {
        status: 'ready',
        checks: [{ requirement: orgSource, status: 'passed' }],
      },
      after: { status: 'unknown', checks: [] },
    });
    expect(driftingAfter.readers.readRules).toHaveBeenCalledTimes(2);
    expect(driftingAfter.readers.readChecks).toHaveBeenCalledTimes(1);
  });

  it('produces identical results when overlapping requirement ordering changes', async () => {
    const forward = await compareRequiredChecksAcrossHeads(
      createSnapshot(
        beforeBinding,
        [orgSource, repoSourceA],
        [makeRun({ id: 1, appId: 501, name: 'ci/build', headSha: beforeHeadSha })],
      ),
      createSnapshot(
        afterBinding,
        [repoSourceA, orgSource],
        [makeRun({ id: 2, appId: 501, name: 'ci/build', headSha: afterHeadSha })],
      ),
    );
    const reversed = await compareRequiredChecksAcrossHeads(
      createSnapshot(
        beforeBinding,
        [repoSourceA, orgSource],
        [makeRun({ id: 1, appId: 501, name: 'ci/build', headSha: beforeHeadSha })],
      ),
      createSnapshot(
        afterBinding,
        [orgSource, repoSourceA],
        [makeRun({ id: 2, appId: 501, name: 'ci/build', headSha: afterHeadSha })],
      ),
    );

    expect(forward.status).toBe('compared');
    expect(reversed.status).toBe('compared');
    if (forward.status !== 'compared' || reversed.status !== 'compared') return;
    expect(reversed.before.status).toBe(forward.before.status);
    expect(reversed.after.status).toBe(forward.after.status);
    expect(reversed.unchanged).toEqual(forward.unchanged);
    expect(reversed.changed).toEqual(forward.changed);
    expect(reversed.newlyRequired).toEqual(forward.newlyRequired);
    expect(reversed.retired).toEqual(forward.retired);
  });
});
