import { describe, expect, it, vi } from 'vitest';
import {
  compareRequiredChecksAcrossHeads,
  type ShipReadyHeadComparison,
  type ShipReadyHeadSnapshot,
  type ShipReadyRequirement,
} from '../src/shipready-head-comparison.js';
import type { ShipReadyCheckBinding } from '../src/shipready-check-snapshot.js';
import type { ShipReadyRuleRevalidationReaders } from '../src/shipready-rule-revalidation.js';
import type { BaseBranchRulesProjection, CheckInventory } from '../src/required-checks.js';

const common = {
  installationId: 1,
  repositoryId: 2,
  baseBranch: 'main',
};

const bindings: ShipReadyCheckBinding[] = ['a', 'b', 'c'].map((letter) => ({
  ...common,
  headSha: letter.repeat(40),
}));

const stable: ShipReadyRequirement = {
  context: 'policy-evaluation',
  integrationId: 10,
  rulesetId: 4,
  rulesetSourceType: 'Repository',
  rulesetSource: 'org/repo',
};
const disappearing: ShipReadyRequirement = {
  context: 'release-gate',
  integrationId: 20,
  rulesetId: 5,
  rulesetSourceType: 'Repository',
  rulesetSource: 'org/repo',
};
const returning: ShipReadyRequirement = {
  ...disappearing,
  integrationId: 21,
  rulesetId: 6,
};
const duplicate: ShipReadyRequirement = {
  context: 'documentation',
  integrationId: 30,
  rulesetId: 7,
  rulesetSourceType: 'Organization',
  rulesetSource: 'org',
};

type Label = Readonly<{
  push: 0 | 1 | 2;
  expectedStatus: 'ready' | 'pending' | 'blocked';
  requirements: readonly ShipReadyRequirement[];
  stableStatus: 'passed' | 'pending' | 'failed';
}>;

const labels: readonly Label[] = [
  {
    push: 0,
    expectedStatus: 'ready',
    requirements: [stable, disappearing, duplicate, duplicate],
    stableStatus: 'passed',
  },
  {
    push: 1,
    expectedStatus: 'pending',
    requirements: [stable, duplicate],
    stableStatus: 'pending',
  },
  {
    push: 2,
    expectedStatus: 'blocked',
    requirements: [stable, returning, duplicate, duplicate],
    stableStatus: 'failed',
  },
];

function makeRun(
  id: number,
  appId: number,
  name: string,
  headSha: string,
  status: CheckInventory['runs'][number]['status'] = 'completed',
  conclusion: string | null = 'success',
): CheckInventory['runs'][number] {
  return { id, appId, name, headSha, status, conclusion };
}

function runsFor(label: Label, binding: ShipReadyCheckBinding): CheckInventory['runs'] {
  const runs: CheckInventory['runs'][number][] = [];
  let id = label.push * 100;
  for (const requirement of label.requirements) {
    let conclusion: string | null = 'success';
    let status: CheckInventory['runs'][number]['status'] = 'completed';
    if (requirement === stable) {
      if (label.stableStatus === 'pending') {
        status = 'in_progress';
        conclusion = null;
      } else if (label.stableStatus === 'failed') {
        conclusion = 'failure';
      }
    }
    runs.push(
      makeRun(
        ++id,
        requirement.integrationId!,
        requirement.context,
        binding.headSha,
        status,
        conclusion,
      ),
    );
  }
  return runs;
}

function snapshot(label: Label, incomplete = false): ShipReadyHeadSnapshot {
  const binding = bindings[label.push]!;
  const rules: BaseBranchRulesProjection = {
    repositoryId: binding.repositoryId,
    baseBranch: binding.baseBranch,
    requirements: label.requirements,
  };
  const readers: ShipReadyRuleRevalidationReaders = {
    readBinding: vi.fn(async () => ({ ...binding })),
    readRules: vi.fn(async () =>
      incomplete ? { complete: false as const } : { complete: true as const, value: rules },
    ),
    readChecks: vi.fn(async () => ({
      installationId: binding.installationId,
      repositoryId: binding.repositoryId,
      headSha: binding.headSha,
      runs: runsFor(label, binding),
    })),
  };
  return { binding, readers };
}

function identity(requirement: ShipReadyRequirement): string {
  return JSON.stringify([
    requirement.context,
    requirement.integrationId,
    requirement.rulesetId,
    requirement.rulesetSourceType,
    requirement.rulesetSource,
  ]);
}

type Counted = Map<string, number>;

function add(counts: Counted, requirement: ShipReadyRequirement, status: string): void {
  const key = JSON.stringify([identity(requirement), status]);
  counts.set(key, (counts.get(key) ?? 0) + 1);
}

function fromLabel(label: Label): Counted {
  const counts: Counted = new Map();
  for (const requirement of label.requirements) {
    add(counts, requirement, requirement === stable ? label.stableStatus : 'passed');
  }
  return counts;
}

function beforeInventory(
  result: Extract<ShipReadyHeadComparison, { status: 'compared' }>,
): Counted {
  const counts: Counted = new Map();
  for (const entry of result.unchanged) add(counts, entry.requirement, entry.status);
  for (const entry of result.changed) add(counts, entry.requirement, entry.beforeStatus);
  for (const entry of result.retired) add(counts, entry.requirement, entry.status);
  return counts;
}

function afterInventory(result: Extract<ShipReadyHeadComparison, { status: 'compared' }>): Counted {
  const counts: Counted = new Map();
  for (const entry of result.unchanged) add(counts, entry.requirement, entry.status);
  for (const entry of result.changed) add(counts, entry.requirement, entry.afterStatus);
  for (const entry of result.newlyRequired) add(counts, entry.requirement, entry.status);
  return counts;
}

function expectSameMultiset(actual: Counted, expected: Counted): void {
  expect([...actual.entries()].sort()).toEqual([...expected.entries()].sort());
}

function requireCompared(result: ShipReadyHeadComparison) {
  expect(result.status).toBe('compared');
  if (result.status !== 'compared') throw new Error('comparison was withheld');
  return result;
}

describe('ShipReady three-push required-check inventory corpus', () => {
  it('reconstructs all endpoint multisets for adjacent and direct comparisons', async () => {
    const [first, middle, last] = labels.map((label) => snapshot(label));
    const comparisons = await Promise.all([
      compareRequiredChecksAcrossHeads(first!, middle!),
      compareRequiredChecksAcrossHeads(middle!, last!),
      compareRequiredChecksAcrossHeads(first!, last!),
    ]);
    const pairs = [
      [labels[0]!, labels[1]!],
      [labels[1]!, labels[2]!],
      [labels[0]!, labels[2]!],
    ] as const;

    comparisons.forEach((raw, index) => {
      const result = requireCompared(raw);
      const [before, after] = pairs[index]!;
      expect(result.before.status).toBe(before.expectedStatus);
      expect(result.after.status).toBe(after.expectedStatus);
      expectSameMultiset(beforeInventory(result), fromLabel(before));
      expectSameMultiset(afterInventory(result), fromLabel(after));
    });

    const firstToMiddle = requireCompared(comparisons[0]!);
    const middleToLast = requireCompared(comparisons[1]!);
    const firstToLast = requireCompared(comparisons[2]!);
    expect(firstToMiddle.retired.map((entry) => entry.requirement)).toContainEqual(disappearing);
    expect(middleToLast.newlyRequired.map((entry) => entry.requirement)).toContainEqual(returning);
    expect(firstToLast.retired.map((entry) => entry.requirement)).toContainEqual(disappearing);
    expect(firstToLast.newlyRequired.map((entry) => entry.requirement)).toContainEqual(returning);
    expect(firstToLast.changed).toContainEqual({
      requirement: stable,
      beforeStatus: 'passed',
      afterStatus: 'failed',
    });
    expect(firstToMiddle.changed).toContainEqual({
      requirement: stable,
      beforeStatus: 'passed',
      afterStatus: 'pending',
    });
    expect(middleToLast.changed).toContainEqual({
      requirement: stable,
      beforeStatus: 'pending',
      afterStatus: 'failed',
    });
    expect(
      firstToMiddle.unchanged.filter(
        (entry) => identity(entry.requirement) === identity(duplicate),
      ),
    ).toHaveLength(1);
    expect(
      middleToLast.newlyRequired.filter(
        (entry) => identity(entry.requirement) === identity(duplicate),
      ),
    ).toHaveLength(1);
    expect(
      firstToLast.unchanged.filter((entry) => identity(entry.requirement) === identity(duplicate)),
    ).toHaveLength(2);
  });

  it('withholds comparisons that include an incomplete middle read, preserving the direct endpoints', async () => {
    const first = snapshot(labels[0]!);
    const middle = snapshot(labels[1]!, true);
    const last = snapshot(labels[2]!);

    const firstToMiddle = await compareRequiredChecksAcrossHeads(first, middle);
    const middleToLast = await compareRequiredChecksAcrossHeads(middle, last);
    const firstToLast = await compareRequiredChecksAcrossHeads(first, last);

    expect(firstToMiddle).toMatchObject({ status: 'withheld', reason: 'unknown_assessment' });
    expect(middleToLast).toMatchObject({ status: 'withheld', reason: 'unknown_assessment' });
    const direct = requireCompared(firstToLast);
    expect(direct.before.status).toBe(labels[0]!.expectedStatus);
    expect(direct.after.status).toBe(labels[2]!.expectedStatus);
    expectSameMultiset(beforeInventory(direct), fromLabel(labels[0]!));
    expectSameMultiset(afterInventory(direct), fromLabel(labels[2]!));
  });
});
