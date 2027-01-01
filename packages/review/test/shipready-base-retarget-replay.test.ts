import { describe, expect, it, vi } from 'vitest';
import {
  assessRequiredChecksFromReaders,
  type ShipReadyCheckBinding,
} from '../src/shipready-check-snapshot.js';
import type { BaseBranchRulesProjection, CheckInventory } from '../src/required-checks.js';

const headSha = 'a'.repeat(40);
const base = {
  installationId: 71,
  repositoryId: 4201,
  headSha,
} as const;
const requirement = (context: string, rulesetId: number) => ({
  context,
  integrationId: 501,
  rulesetId,
  rulesetSourceType: 'Repository',
  rulesetSource: 'example-org/service-a',
});
const shared = requirement('ci/shared', 101);
const mainOnly = requirement('ci/main-only', 102);
const releaseOnly = requirement('ci/release-only', 103);
const mainRules: BaseBranchRulesProjection = {
  repositoryId: base.repositoryId,
  baseBranch: 'main',
  requirements: [shared, mainOnly],
};
const releaseRules: BaseBranchRulesProjection = {
  repositoryId: base.repositoryId,
  baseBranch: 'release/next',
  requirements: [shared, releaseOnly],
};
const inventory: CheckInventory = {
  installationId: base.installationId,
  repositoryId: base.repositoryId,
  headSha,
  runs: [
    {
      id: 1,
      appId: 501,
      name: shared.context,
      headSha,
      status: 'completed',
      conclusion: 'success',
    },
    {
      id: 2,
      appId: 501,
      name: mainOnly.context,
      headSha,
      status: 'completed',
      conclusion: 'failure',
    },
  ],
};

// These inline labels are the independent oracle for this small replay.
const labels = {
  main: {
    status: 'blocked',
    blockers: [mainOnly],
    uncertain: false,
    missing: [
      { requirement: shared, expected: false },
      { requirement: mainOnly, expected: false },
    ],
  },
  release: {
    status: 'blocked',
    blockers: [releaseOnly],
    uncertain: false,
    missing: [
      { requirement: shared, expected: false },
      { requirement: releaseOnly, expected: true },
    ],
  },
  incompleteRules: { status: 'unknown', blockers: [], uncertain: true },
  wrongBranch: { status: 'unknown', blockers: [], uncertain: true },
} as const;

function makeBinding(baseBranch: string): ShipReadyCheckBinding {
  return { ...base, baseBranch };
}

function expectedBlockers(result: Awaited<ReturnType<typeof assessRequiredChecksFromReaders>>) {
  return result.checks
    .filter((item) => item.status === 'missing' || item.status === 'failed')
    .map((item) => item.requirement);
}

function expectLabel(
  result: Awaited<ReturnType<typeof assessRequiredChecksFromReaders>>,
  label: { status: string; blockers: readonly unknown[]; uncertain: boolean },
) {
  expect(result.status).toBe(label.status);
  expect(expectedBlockers(result)).toEqual(label.blockers);
  expect(result.status === 'unknown').toBe(label.uncertain);
}

describe('ShipReady base retarget replay', () => {
  it('reassesses changed bases on one head with branch-bound readers and a reused inventory', async () => {
    const readRules = vi.fn(async ({ baseBranch }: { repositoryId: number; baseBranch: string }) =>
      baseBranch === 'main' ? mainRules : releaseRules,
    );
    const readChecks = vi.fn(async (_sha: string) => inventory);
    const readers = { readRules, readChecks };

    const onMain = await assessRequiredChecksFromReaders(makeBinding('main'), readers);
    const onRelease = await assessRequiredChecksFromReaders(makeBinding('release/next'), readers);
    const returnedToMain = await assessRequiredChecksFromReaders(makeBinding('main'), readers);

    expectLabel(onMain, labels.main);
    expectLabel(onRelease, labels.release);
    expectLabel(returnedToMain, labels.main);
    expect(returnedToMain).toEqual(onMain);
    expect(readRules.mock.calls.map(([arg]) => arg)).toEqual([
      { repositoryId: base.repositoryId, baseBranch: 'main' },
      { repositoryId: base.repositoryId, baseBranch: 'release/next' },
      { repositoryId: base.repositoryId, baseBranch: 'main' },
    ]);
    expect(readChecks.mock.calls).toEqual([[headSha], [headSha], [headSha]]);
    expect(await Promise.all(readChecks.mock.results.map((call) => call.value))).toEqual([
      inventory,
      inventory,
      inventory,
    ]);
    expect(mainRules.requirements).toEqual([shared, mainOnly]);
    expect(releaseRules.requirements).toEqual([shared, releaseOnly]);
    expect(mainRules.requirements).toContain(shared);
    expect(releaseRules.requirements).toContain(shared);
    expect(mainRules.requirements).not.toContain(releaseOnly);
    expect(releaseRules.requirements).not.toContain(mainOnly);
  });

  it('keeps missing-check scores separate from incomplete and wrong-branch uncertainty', async () => {
    const mainResult = await assessRequiredChecksFromReaders(makeBinding('main'), {
      readRules: async () => mainRules,
      readChecks: async () => inventory,
    });
    const releaseResult = await assessRequiredChecksFromReaders(makeBinding('release/next'), {
      readRules: async () => releaseRules,
      readChecks: async () => inventory,
    });
    const assessed = [
      { result: mainResult, labels: labels.main.missing },
      { result: releaseResult, labels: labels.release.missing },
    ];
    const predictedMissing = assessed.flatMap(({ result }) =>
      result.checks.filter((item) => item.status === 'missing').map((item) => item.requirement),
    );
    const expectedMissing = assessed.flatMap(({ labels: entries }) =>
      entries.filter((entry) => entry.expected).map((entry) => entry.requirement),
    );
    const expectedKeys = new Set(expectedMissing.map((item) => JSON.stringify(item)));
    const truePositives = predictedMissing.filter((item) =>
      expectedKeys.has(JSON.stringify(item)),
    ).length;
    const precision = truePositives / predictedMissing.length;
    const recall = truePositives / expectedMissing.length;

    expect(predictedMissing).toEqual([releaseOnly]);
    expect({ precision, recall }).toEqual({ precision: 1, recall: 1 });

    const incomplete = await assessRequiredChecksFromReaders(makeBinding('main'), {
      readRules: async () => Promise.reject(new Error('offline rules read incomplete')),
      readChecks: async () => inventory,
    });
    const wrongBranch = await assessRequiredChecksFromReaders(makeBinding('main'), {
      readRules: async () => releaseRules,
      readChecks: async () => inventory,
    });
    expectLabel(incomplete, labels.incompleteRules);
    expectLabel(wrongBranch, labels.wrongBranch);
    expect(incomplete.checks).toEqual([]);
    expect(wrongBranch.checks).toEqual([]);
  });

  it('binds overlapping asynchronous reads to their invocation when they finish in reverse order', async () => {
    let finishMain!: (value: BaseBranchRulesProjection) => void;
    let finishRelease!: (value: BaseBranchRulesProjection) => void;
    const readRules = vi.fn(
      ({ baseBranch }: { repositoryId: number; baseBranch: string }) =>
        new Promise<BaseBranchRulesProjection>((resolve) => {
          if (baseBranch === 'main') finishMain = resolve;
          else finishRelease = resolve;
        }),
    );
    const readChecks = vi.fn(async (_sha: string) => inventory);

    const mainPending = assessRequiredChecksFromReaders(makeBinding('main'), {
      readRules,
      readChecks,
    });
    const releasePending = assessRequiredChecksFromReaders(makeBinding('release/next'), {
      readRules,
      readChecks,
    });
    await Promise.resolve();
    finishRelease(releaseRules);
    finishMain(mainRules);
    const [mainResult, releaseResult] = await Promise.all([mainPending, releasePending]);

    expectLabel(mainResult, labels.main);
    expectLabel(releaseResult, labels.release);
    expect(readRules.mock.calls.map(([arg]) => arg)).toEqual([
      { repositoryId: base.repositoryId, baseBranch: 'main' },
      { repositoryId: base.repositoryId, baseBranch: 'release/next' },
    ]);
    expect(readChecks.mock.calls).toEqual([[headSha], [headSha]]);
  });
});
