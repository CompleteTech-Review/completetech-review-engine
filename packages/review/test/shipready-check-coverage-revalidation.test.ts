import { describe, expect, it, vi } from 'vitest';
import {
  assessRequiredChecksWithCheckCoverageRevalidation,
  assessRequiredChecksWithRuleRevalidation,
  type ShipReadyCheckCoverageRevalidationReaders,
  type ShipReadyRuleSnapshot,
} from '../src/shipready-rule-revalidation.js';
import type { ShipReadyCheckBinding } from '../src/shipready-check-snapshot.js';
import type { BaseBranchRulesProjection, CheckInventory } from '../src/required-checks.js';

const binding: ShipReadyCheckBinding = {
  installationId: 1,
  repositoryId: 2,
  baseBranch: 'main',
  headSha: 'a'.repeat(40),
};

const requirement = {
  context: 'verify',
  integrationId: 10,
  rulesetId: 3,
  rulesetSourceType: 'Repository',
  rulesetSource: 'org/repo',
};

const passingRun = {
  id: 100,
  appId: 10,
  name: 'verify',
  headSha: binding.headSha,
  status: 'completed' as const,
  conclusion: 'success',
};
const failingRun = { ...passingRun, id: 101, conclusion: 'failure' };

function rulesSnapshot(
  requirements: BaseBranchRulesProjection['requirements'] = [requirement],
): ShipReadyRuleSnapshot {
  return {
    complete: true,
    value: { repositoryId: binding.repositoryId, baseBranch: binding.baseBranch, requirements },
  };
}

function checks(runs: CheckInventory['runs'] = [passingRun]): CheckInventory {
  return {
    installationId: binding.installationId,
    repositoryId: binding.repositoryId,
    headSha: binding.headSha,
    runs,
  };
}

function readers(
  overrides: Partial<ShipReadyCheckCoverageRevalidationReaders> = {},
): ShipReadyCheckCoverageRevalidationReaders {
  return {
    readBinding: vi.fn(overrides.readBinding ?? (async () => ({ ...binding }))),
    readRules: vi.fn(overrides.readRules ?? (async () => rulesSnapshot())),
    readChecks: vi.fn(overrides.readChecks ?? (async () => ({ complete: true, value: checks() }))),
  };
}

describe('assessRequiredChecksWithCheckCoverageRevalidation', () => {
  it.each([
    ['apparent pass', [passingRun]],
    ['apparent failure', [failingRun]],
    ['no matching run', []],
  ])('keeps a partial inventory (%s) unknown without missing blockers', async (_label, runs) => {
    const readChecks = async () => {
      checks(runs);
      return { complete: false } as const;
    };
    const result = await assessRequiredChecksWithCheckCoverageRevalidation(
      binding,
      readers({ readChecks }),
    );
    expect(result).toEqual({ status: 'unknown', checks: [] });
    expect(result.checks.some((item) => item.status === 'missing')).toBe(false);
  });

  it('distinguishes complete empty, failing and passing inventories', async () => {
    const assess = (inventory: CheckInventory) =>
      assessRequiredChecksWithCheckCoverageRevalidation(
        binding,
        readers({ readChecks: async () => ({ complete: true, value: inventory }) }),
      );

    await expect(assess(checks([]))).resolves.toEqual({
      status: 'blocked',
      checks: [{ requirement, status: 'missing' }],
    });
    await expect(assess(checks([failingRun]))).resolves.toEqual({
      status: 'blocked',
      checks: [{ requirement, status: 'failed' }],
    });
    await expect(assess(checks([passingRun]))).resolves.toEqual({
      status: 'ready',
      checks: [{ requirement, status: 'passed' }],
    });
  });

  it('returns unknown when rules change during collection', async () => {
    const readRules = vi
      .fn()
      .mockResolvedValueOnce(rulesSnapshot())
      .mockResolvedValueOnce(rulesSnapshot([{ ...requirement, context: 'other' }]));
    await expect(
      assessRequiredChecksWithCheckCoverageRevalidation(binding, readers({ readRules })),
    ).resolves.toEqual({ status: 'unknown', checks: [] });
  });

  it('returns unknown when the head moves during collection', async () => {
    const readBinding = vi
      .fn()
      .mockResolvedValueOnce({ ...binding })
      .mockResolvedValueOnce({ ...binding, headSha: 'b'.repeat(40) });
    await expect(
      assessRequiredChecksWithCheckCoverageRevalidation(binding, readers({ readBinding })),
    ).resolves.toEqual({ status: 'unknown', checks: [] });
  });

  it('keeps the original complete-only reader entry point working', async () => {
    await expect(
      assessRequiredChecksWithRuleRevalidation(binding, {
        readBinding: async () => ({ ...binding }),
        readRules: async () => rulesSnapshot(),
        readChecks: async () => checks(),
      }),
    ).resolves.toEqual({ status: 'ready', checks: [{ requirement, status: 'passed' }] });
  });
});
