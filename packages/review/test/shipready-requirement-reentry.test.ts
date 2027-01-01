import { describe, expect, it, vi } from 'vitest';
import {
  compareRequiredChecksAcrossHeads,
  type ShipReadyHeadComparison,
  type ShipReadyHeadSnapshot,
} from '../src/shipready-head-comparison.js';
import type { ShipReadyCheckBinding } from '../src/shipready-check-snapshot.js';
import type {
  ShipReadyRuleRevalidationReaders,
  ShipReadyRuleSnapshot,
} from '../src/shipready-rule-revalidation.js';
import type { BaseBranchRulesProjection, CheckInventory } from '../src/required-checks.js';

const HEAD_1 = '1'.repeat(40);
const HEAD_2 = '2'.repeat(40);
const HEAD_3 = '3'.repeat(40);

const BASE_SCOPE = {
  installationId: 71,
  repositoryId: 4201,
  baseBranch: 'main',
} as const;

const controlRequirement = {
  context: 'ci/control',
  integrationId: 501,
  rulesetId: 101,
  rulesetSourceType: 'Repository',
  rulesetSource: 'example-org/service-a',
} as const;

const reentryRequirement = {
  context: 'ci/reentry',
  integrationId: 502,
  rulesetId: 102,
  rulesetSourceType: 'Repository',
  rulesetSource: 'example-org/service-a',
} as const;

const reentryNewProviderRequirement = {
  ...reentryRequirement,
  integrationId: 503,
} as const;

type Requirement = BaseBranchRulesProjection['requirements'][number];
type CheckStatus = 'passed' | 'failed' | 'pending' | 'missing' | 'unknown';
type PartitionName = 'unchanged' | 'changed' | 'newlyRequired' | 'retired';

type PartitionMembership =
  | Readonly<{ partition: 'unchanged'; requirement: Requirement; status: CheckStatus }>
  | Readonly<{
      partition: 'changed';
      requirement: Requirement;
      beforeStatus: CheckStatus;
      afterStatus: CheckStatus;
    }>
  | Readonly<{ partition: 'newlyRequired'; requirement: Requirement; status: CheckStatus }>
  | Readonly<{ partition: 'retired'; requirement: Requirement; status: CheckStatus }>;

type ExpectedPairLabel = Readonly<{
  pair: 'h1->h2' | 'h2->h3' | 'h1->h3';
  status: 'compared';
  beforeStatus: 'ready' | 'blocked' | 'pending' | 'unknown';
  afterStatus: 'ready' | 'blocked' | 'pending' | 'unknown';
  memberships: readonly PartitionMembership[];
}>;

function bindingFor(headSha: string): ShipReadyCheckBinding {
  return { ...BASE_SCOPE, headSha };
}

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
  binding: ShipReadyCheckBinding,
  requirements: BaseBranchRulesProjection['requirements'],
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
  runs: CheckInventory['runs'],
): CheckInventory {
  return {
    installationId: binding.installationId,
    repositoryId: binding.repositoryId,
    headSha: binding.headSha,
    runs,
  };
}

function createSnapshot(
  headSha: string,
  requirements: BaseBranchRulesProjection['requirements'],
  runs: CheckInventory['runs'],
  readerOverrides: Partial<ShipReadyRuleRevalidationReaders> = {},
): ShipReadyHeadSnapshot {
  const binding = bindingFor(headSha);
  return {
    binding,
    readers: {
      readBinding: vi.fn(readerOverrides.readBinding ?? (async () => ({ ...binding }))),
      readRules: vi.fn(
        readerOverrides.readRules ?? (async () => rulesSnapshot(binding, requirements)),
      ),
      readChecks: vi.fn(readerOverrides.readChecks ?? (async () => checksSnapshot(binding, runs))),
    },
  };
}

function membershipKey(entry: PartitionMembership): string {
  const req = entry.requirement;
  const identity = [
    entry.partition,
    req.context,
    req.integrationId,
    req.rulesetId,
    req.rulesetSourceType,
    req.rulesetSource,
  ];
  if (entry.partition === 'changed') {
    return JSON.stringify([...identity, entry.beforeStatus, entry.afterStatus]);
  }
  return JSON.stringify([...identity, entry.status]);
}

function extractMemberships(comparison: ShipReadyHeadComparison): PartitionMembership[] {
  if (comparison.status !== 'compared') return [];
  const entries: PartitionMembership[] = [];
  for (const item of comparison.unchanged) {
    entries.push({ partition: 'unchanged', requirement: item.requirement, status: item.status });
  }
  for (const item of comparison.changed) {
    entries.push({
      partition: 'changed',
      requirement: item.requirement,
      beforeStatus: item.beforeStatus,
      afterStatus: item.afterStatus,
    });
  }
  for (const item of comparison.newlyRequired) {
    entries.push({
      partition: 'newlyRequired',
      requirement: item.requirement,
      status: item.status,
    });
  }
  for (const item of comparison.retired) {
    entries.push({ partition: 'retired', requirement: item.requirement, status: item.status });
  }
  return entries;
}

/**
 * Score observed partition memberships against literal expected memberships
 * one-to-one (multiset matching without double-counting).
 */
function scoreMemberships(
  observed: readonly PartitionMembership[],
  expected: readonly PartitionMembership[],
) {
  const remainingExpected = new Map<string, PartitionMembership[]>();
  for (const entry of expected) {
    const key = membershipKey(entry);
    const bucket = remainingExpected.get(key);
    if (bucket) bucket.push(entry);
    else remainingExpected.set(key, [entry]);
  }

  const matched: PartitionMembership[] = [];
  const unexpected: PartitionMembership[] = [];

  for (const entry of observed) {
    const key = membershipKey(entry);
    const bucket = remainingExpected.get(key);
    if (bucket && bucket.length > 0) {
      bucket.pop();
      matched.push(entry);
    } else {
      unexpected.push(entry);
    }
  }

  const missed: PartitionMembership[] = [];
  for (const bucket of remainingExpected.values()) {
    missed.push(...bucket);
  }

  const precision = observed.length === 0 ? 1 : matched.length / observed.length;
  const recall = expected.length === 0 ? 1 : matched.length / expected.length;

  return { matched, missed, unexpected, precision, recall };
}

function assertNoMergeDecision(comparison: ShipReadyHeadComparison): void {
  expect('verdict' in comparison).toBe(false);
  expect('approved' in comparison).toBe(false);
  expect('mergeable' in comparison).toBe(false);
}

function assertReaderCounts(snapshot: ShipReadyHeadSnapshot): void {
  expect(snapshot.readers.readBinding).toHaveBeenCalledTimes(2);
  expect(snapshot.readers.readRules).toHaveBeenCalledTimes(2);
  expect(snapshot.readers.readChecks).toHaveBeenCalledTimes(1);
}

function assertPartitionExact(
  comparison: Extract<ShipReadyHeadComparison, { status: 'compared' }>,
  expected: readonly PartitionMembership[],
): void {
  const partitions: readonly PartitionName[] = ['unchanged', 'changed', 'newlyRequired', 'retired'];
  for (const partition of partitions) {
    const actualPartition = comparison[partition];
    const expectedPartition = expected
      .filter((item) => item.partition === partition)
      .map((item) => {
        if (item.partition === 'changed') {
          return {
            requirement: item.requirement,
            beforeStatus: item.beforeStatus,
            afterStatus: item.afterStatus,
          };
        }
        return { requirement: item.requirement, status: item.status };
      });
    expect(actualPartition).toEqual(expectedPartition);
  }
}

function baseHead1Snapshot(): ShipReadyHeadSnapshot {
  return createSnapshot(
    HEAD_1,
    [controlRequirement, reentryRequirement],
    [
      makeRun({ id: 101, appId: 501, name: controlRequirement.context, headSha: HEAD_1 }),
      makeRun({
        id: 102,
        appId: 502,
        name: reentryRequirement.context,
        headSha: HEAD_1,
        conclusion: 'failure',
      }),
    ],
  );
}

function baseHead2Snapshot(): ShipReadyHeadSnapshot {
  return createSnapshot(
    HEAD_2,
    [controlRequirement],
    [makeRun({ id: 201, appId: 501, name: controlRequirement.context, headSha: HEAD_2 })],
  );
}

const matchingLabels: readonly ExpectedPairLabel[] = [
  {
    pair: 'h1->h2',
    status: 'compared',
    beforeStatus: 'blocked',
    afterStatus: 'ready',
    memberships: [
      { partition: 'unchanged', requirement: controlRequirement, status: 'passed' },
      { partition: 'retired', requirement: reentryRequirement, status: 'failed' },
    ],
  },
  {
    pair: 'h2->h3',
    status: 'compared',
    beforeStatus: 'ready',
    afterStatus: 'ready',
    memberships: [
      { partition: 'unchanged', requirement: controlRequirement, status: 'passed' },
      { partition: 'newlyRequired', requirement: reentryRequirement, status: 'passed' },
    ],
  },
  {
    pair: 'h1->h3',
    status: 'compared',
    beforeStatus: 'blocked',
    afterStatus: 'ready',
    memberships: [
      { partition: 'unchanged', requirement: controlRequirement, status: 'passed' },
      {
        partition: 'changed',
        requirement: reentryRequirement,
        beforeStatus: 'failed',
        afterStatus: 'passed',
      },
    ],
  },
];

describe('ShipReady requirement reentry replay', () => {
  it('replays retirement on h2 and reinstatement with a matching passing check on h3', async () => {
    const h1 = baseHead1Snapshot();
    const h2 = baseHead2Snapshot();
    const h3 = createSnapshot(
      HEAD_3,
      [controlRequirement, reentryRequirement],
      [
        makeRun({ id: 301, appId: 501, name: controlRequirement.context, headSha: HEAD_3 }),
        makeRun({ id: 302, appId: 502, name: reentryRequirement.context, headSha: HEAD_3 }),
      ],
    );

    const pairs = [
      { pair: 'h1->h2' as const, result: await compareRequiredChecksAcrossHeads(h1, h2) },
      { pair: 'h2->h3' as const, result: await compareRequiredChecksAcrossHeads(h2, h3) },
      { pair: 'h1->h3' as const, result: await compareRequiredChecksAcrossHeads(h1, h3) },
    ];

    for (const [index, { pair, result }] of pairs.entries()) {
      const label = matchingLabels[index]!;
      expect(pair).toBe(label.pair);
      assertNoMergeDecision(result);
      expect(result.status).toBe('compared');
      if (result.status !== 'compared') continue;
      expect(result.before.status).toBe(label.beforeStatus);
      expect(result.after.status).toBe(label.afterStatus);
      assertPartitionExact(result, label.memberships);

      const score = scoreMemberships(extractMemberships(result), label.memberships);
      expect(score.missed).toEqual([]);
      expect(score.unexpected).toEqual([]);
      expect(score.matched).toHaveLength(label.memberships.length);
      expect(score.precision).toBe(1);
      expect(score.recall).toBe(1);
    }

    // Each snapshot is evaluated once per pair it participates in (2 pairs each).
    for (const snapshot of [h1, h2, h3]) {
      expect(snapshot.readers.readBinding).toHaveBeenCalledTimes(4);
      expect(snapshot.readers.readRules).toHaveBeenCalledTimes(4);
      expect(snapshot.readers.readChecks).toHaveBeenCalledTimes(2);
    }
  });

  it('exercises reinstatement with missing, pending, and unsuccessful current checks', async () => {
    const cases: readonly {
      name: string;
      reentryRuns: CheckInventory['runs'];
      h3Status: 'blocked' | 'pending';
      reentryStatus: 'missing' | 'pending' | 'failed';
      outerPartition: PartitionMembership;
    }[] = [
      {
        name: 'missing check',
        reentryRuns: [],
        h3Status: 'blocked',
        reentryStatus: 'missing',
        outerPartition: {
          partition: 'changed',
          requirement: reentryRequirement,
          beforeStatus: 'failed',
          afterStatus: 'missing',
        },
      },
      {
        name: 'pending check',
        reentryRuns: [
          makeRun({
            id: 312,
            appId: 502,
            name: reentryRequirement.context,
            headSha: HEAD_3,
            status: 'in_progress',
            conclusion: null,
          }),
        ],
        h3Status: 'pending',
        reentryStatus: 'pending',
        outerPartition: {
          partition: 'changed',
          requirement: reentryRequirement,
          beforeStatus: 'failed',
          afterStatus: 'pending',
        },
      },
      {
        name: 'unsuccessful check',
        reentryRuns: [
          makeRun({
            id: 322,
            appId: 502,
            name: reentryRequirement.context,
            headSha: HEAD_3,
            conclusion: 'failure',
          }),
        ],
        h3Status: 'blocked',
        reentryStatus: 'failed',
        outerPartition: {
          partition: 'unchanged',
          requirement: reentryRequirement,
          status: 'failed',
        },
      },
    ];

    for (const scenario of cases) {
      const h1 = baseHead1Snapshot();
      const h2 = baseHead2Snapshot();
      const h3 = createSnapshot(
        HEAD_3,
        [controlRequirement, reentryRequirement],
        [
          makeRun({ id: 301, appId: 501, name: controlRequirement.context, headSha: HEAD_3 }),
          ...scenario.reentryRuns,
        ],
      );

      const h1ToH2 = await compareRequiredChecksAcrossHeads(h1, h2);
      const h2ToH3 = await compareRequiredChecksAcrossHeads(h2, h3);
      const h1ToH3 = await compareRequiredChecksAcrossHeads(h1, h3);

      for (const result of [h1ToH2, h2ToH3, h1ToH3]) {
        assertNoMergeDecision(result);
        expect(result.status).toBe('compared');
      }
      if (
        h1ToH2.status !== 'compared' ||
        h2ToH3.status !== 'compared' ||
        h1ToH3.status !== 'compared'
      ) {
        throw new Error(`expected compared results for ${scenario.name}`);
      }

      const expectedH1ToH2: readonly PartitionMembership[] = [
        { partition: 'unchanged', requirement: controlRequirement, status: 'passed' },
        { partition: 'retired', requirement: reentryRequirement, status: 'failed' },
      ];
      const expectedH2ToH3: readonly PartitionMembership[] = [
        { partition: 'unchanged', requirement: controlRequirement, status: 'passed' },
        {
          partition: 'newlyRequired',
          requirement: reentryRequirement,
          status: scenario.reentryStatus,
        },
      ];
      const expectedH1ToH3: readonly PartitionMembership[] = [
        { partition: 'unchanged', requirement: controlRequirement, status: 'passed' },
        scenario.outerPartition,
      ];

      expect(h2ToH3.after.status).toBe(scenario.h3Status);
      expect(h1ToH3.after.status).toBe(scenario.h3Status);

      assertPartitionExact(h1ToH2, expectedH1ToH2);
      assertPartitionExact(h2ToH3, expectedH2ToH3);
      assertPartitionExact(h1ToH3, expectedH1ToH3);

      for (const [actual, expected] of [
        [h1ToH2, expectedH1ToH2],
        [h2ToH3, expectedH2ToH3],
        [h1ToH3, expectedH1ToH3],
      ] as const) {
        const score = scoreMemberships(extractMemberships(actual), expected);
        expect(score.missed).toEqual([]);
        expect(score.unexpected).toEqual([]);
        expect(score.precision).toBe(1);
        expect(score.recall).toBe(1);
      }
    }
  });

  it('separates a reinstated requirement whose provider constraint changed', async () => {
    const h1 = baseHead1Snapshot();
    const h2 = baseHead2Snapshot();
    const h3OldProviderOnly = createSnapshot(
      HEAD_3,
      [controlRequirement, reentryNewProviderRequirement],
      [
        makeRun({ id: 301, appId: 501, name: controlRequirement.context, headSha: HEAD_3 }),
        makeRun({ id: 302, appId: 502, name: reentryRequirement.context, headSha: HEAD_3 }),
      ],
    );

    const h2ToH3 = await compareRequiredChecksAcrossHeads(h2, h3OldProviderOnly);
    const h1ToH3 = await compareRequiredChecksAcrossHeads(h1, h3OldProviderOnly);
    assertNoMergeDecision(h2ToH3);
    assertNoMergeDecision(h1ToH3);
    expect(h2ToH3.status).toBe('compared');
    expect(h1ToH3.status).toBe('compared');
    if (h2ToH3.status !== 'compared' || h1ToH3.status !== 'compared') return;

    expect(h2ToH3.after.status).toBe('blocked');
    assertPartitionExact(h2ToH3, [
      { partition: 'unchanged', requirement: controlRequirement, status: 'passed' },
      {
        partition: 'newlyRequired',
        requirement: reentryNewProviderRequirement,
        status: 'missing',
      },
    ]);

    expect(h1ToH3.after.status).toBe('blocked');
    assertPartitionExact(h1ToH3, [
      { partition: 'unchanged', requirement: controlRequirement, status: 'passed' },
      {
        partition: 'newlyRequired',
        requirement: reentryNewProviderRequirement,
        status: 'missing',
      },
      { partition: 'retired', requirement: reentryRequirement, status: 'failed' },
    ]);

    const h3NewProviderPassing = createSnapshot(
      HEAD_3,
      [controlRequirement, reentryNewProviderRequirement],
      [
        makeRun({ id: 301, appId: 501, name: controlRequirement.context, headSha: HEAD_3 }),
        makeRun({ id: 303, appId: 503, name: reentryRequirement.context, headSha: HEAD_3 }),
      ],
    );

    const h1ToH3New = await compareRequiredChecksAcrossHeads(
      baseHead1Snapshot(),
      h3NewProviderPassing,
    );
    expect(h1ToH3New.status).toBe('compared');
    if (h1ToH3New.status !== 'compared') return;
    expect(h1ToH3New.after.status).toBe('ready');
    assertPartitionExact(h1ToH3New, [
      { partition: 'unchanged', requirement: controlRequirement, status: 'passed' },
      {
        partition: 'newlyRequired',
        requirement: reentryNewProviderRequirement,
        status: 'passed',
      },
      { partition: 'retired', requirement: reentryRequirement, status: 'failed' },
    ]);
  });

  it('withholds comparisons without partitions when final rules change during h3 revalidation', async () => {
    const h1 = baseHead1Snapshot();
    const h2 = baseHead2Snapshot();
    const h3UnstableRules = createSnapshot(
      HEAD_3,
      [controlRequirement, reentryRequirement],
      [
        makeRun({ id: 301, appId: 501, name: controlRequirement.context, headSha: HEAD_3 }),
        makeRun({ id: 302, appId: 502, name: reentryRequirement.context, headSha: HEAD_3 }),
      ],
      {
        readRules: vi
          .fn()
          .mockResolvedValueOnce(
            rulesSnapshot(bindingFor(HEAD_3), [controlRequirement, reentryRequirement]),
          )
          .mockResolvedValueOnce(rulesSnapshot(bindingFor(HEAD_3), [controlRequirement])),
      },
    );

    const h1ToH2 = await compareRequiredChecksAcrossHeads(h1, h2);
    const h2ToH3 = await compareRequiredChecksAcrossHeads(h2, h3UnstableRules);
    const h1ToH3 = await compareRequiredChecksAcrossHeads(
      baseHead1Snapshot(),
      createSnapshot(
        HEAD_3,
        [controlRequirement, reentryRequirement],
        [
          makeRun({ id: 301, appId: 501, name: controlRequirement.context, headSha: HEAD_3 }),
          makeRun({ id: 302, appId: 502, name: reentryRequirement.context, headSha: HEAD_3 }),
        ],
        {
          readRules: vi
            .fn()
            .mockResolvedValueOnce(
              rulesSnapshot(bindingFor(HEAD_3), [controlRequirement, reentryRequirement]),
            )
            .mockResolvedValueOnce(rulesSnapshot(bindingFor(HEAD_3), [controlRequirement])),
        },
      ),
    );

    assertNoMergeDecision(h1ToH2);
    expect(h1ToH2.status).toBe('compared');
    assertReaderCounts(h1);
    // Final binding read is skipped because rules revalidation already failed.
    expect(h3UnstableRules.readers.readBinding).toHaveBeenCalledTimes(1);
    expect(h3UnstableRules.readers.readRules).toHaveBeenCalledTimes(2);
    expect(h3UnstableRules.readers.readChecks).toHaveBeenCalledTimes(1);

    for (const withheld of [h2ToH3, h1ToH3]) {
      assertNoMergeDecision(withheld);
      expect(withheld.status).toBe('withheld');
      if (withheld.status !== 'withheld') continue;
      expect(withheld.reason).toBe('unknown_assessment');
      expect(withheld.after).toEqual({ status: 'unknown', checks: [] });
      expect('unchanged' in withheld).toBe(false);
      expect('changed' in withheld).toBe(false);
      expect('newlyRequired' in withheld).toBe(false);
      expect('retired' in withheld).toBe(false);
    }
  });

  it('detects a deliberately swapped head label as a one-to-one scoring miss', async () => {
    const h1 = baseHead1Snapshot();
    const h2 = baseHead2Snapshot();
    const h3 = createSnapshot(
      HEAD_3,
      [controlRequirement, reentryRequirement],
      [
        makeRun({ id: 301, appId: 501, name: controlRequirement.context, headSha: HEAD_3 }),
        makeRun({ id: 302, appId: 502, name: reentryRequirement.context, headSha: HEAD_3 }),
      ],
    );

    // Swap h2 and h3 labels when scoring h1->h2 against the h1->h3 expectation.
    const observedH1ToH2 = await compareRequiredChecksAcrossHeads(h1, h2);
    const observedH1ToH3 = await compareRequiredChecksAcrossHeads(h1, h3);

    const h1ToH2Label = matchingLabels[0]!;
    const h1ToH3Label = matchingLabels[2]!;

    const honestScore = scoreMemberships(
      extractMemberships(observedH1ToH2),
      h1ToH2Label.memberships,
    );
    expect(honestScore.precision).toBe(1);
    expect(honestScore.recall).toBe(1);
    expect(honestScore.missed).toEqual([]);
    expect(honestScore.unexpected).toEqual([]);

    const swappedScoreH1ToH2 = scoreMemberships(
      extractMemberships(observedH1ToH2),
      h1ToH3Label.memberships,
    );
    expect(swappedScoreH1ToH2.precision).toBeLessThan(1);
    expect(swappedScoreH1ToH2.recall).toBeLessThan(1);
    expect(swappedScoreH1ToH2.matched).toEqual([
      { partition: 'unchanged', requirement: controlRequirement, status: 'passed' },
    ]);
    expect(swappedScoreH1ToH2.missed).toEqual([
      {
        partition: 'changed',
        requirement: reentryRequirement,
        beforeStatus: 'failed',
        afterStatus: 'passed',
      },
    ]);
    expect(swappedScoreH1ToH2.unexpected).toEqual([
      { partition: 'retired', requirement: reentryRequirement, status: 'failed' },
    ]);

    const swappedScoreH1ToH3 = scoreMemberships(
      extractMemberships(observedH1ToH3),
      h1ToH2Label.memberships,
    );
    expect(swappedScoreH1ToH3.precision).toBeLessThan(1);
    expect(swappedScoreH1ToH3.recall).toBeLessThan(1);
    expect(swappedScoreH1ToH3.matched).toEqual([
      { partition: 'unchanged', requirement: controlRequirement, status: 'passed' },
    ]);
    expect(swappedScoreH1ToH3.missed).toEqual([
      { partition: 'retired', requirement: reentryRequirement, status: 'failed' },
    ]);
    expect(swappedScoreH1ToH3.unexpected).toEqual([
      {
        partition: 'changed',
        requirement: reentryRequirement,
        beforeStatus: 'failed',
        afterStatus: 'passed',
      },
    ]);
  });
});
