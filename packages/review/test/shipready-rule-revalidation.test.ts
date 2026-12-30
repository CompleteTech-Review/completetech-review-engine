import { describe, expect, it, vi } from 'vitest';
import {
  assessRequiredChecksWithRuleRevalidation,
  type ShipReadyRuleRevalidationReaders,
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

const verifyRequirement = {
  context: 'verify',
  integrationId: 10,
  rulesetId: 3,
  rulesetSourceType: 'Repository',
  rulesetSource: 'org/repo',
};

const lintRequirement = {
  context: 'lint',
  integrationId: 11,
  rulesetId: 4,
  rulesetSourceType: 'Organization',
  rulesetSource: 'org',
};

const verifyRun = {
  id: 100,
  appId: 10,
  name: 'verify',
  headSha: binding.headSha,
  status: 'completed' as const,
  conclusion: 'success',
};

const lintRun = {
  id: 101,
  appId: 11,
  name: 'lint',
  headSha: binding.headSha,
  status: 'completed' as const,
  conclusion: 'success',
};

function rulesSnapshot(
  requirements: BaseBranchRulesProjection['requirements'],
  overrides: Partial<BaseBranchRulesProjection> = {},
): ShipReadyRuleSnapshot {
  return {
    complete: true,
    value: {
      repositoryId: binding.repositoryId,
      baseBranch: binding.baseBranch,
      requirements,
      ...overrides,
    },
  };
}

function checksFor(runs: CheckInventory['runs'] = [verifyRun]): CheckInventory {
  return {
    installationId: binding.installationId,
    repositoryId: binding.repositoryId,
    headSha: binding.headSha,
    runs,
  };
}

function createReaders(
  overrides: Partial<ShipReadyRuleRevalidationReaders> = {},
): ShipReadyRuleRevalidationReaders {
  return {
    readBinding: vi.fn(overrides.readBinding ?? (async () => ({ ...binding }))),
    readRules: vi.fn(overrides.readRules ?? (async () => rulesSnapshot([verifyRequirement]))),
    readChecks: vi.fn(overrides.readChecks ?? (async () => checksFor())),
  };
}

describe('assessRequiredChecksWithRuleRevalidation', () => {
  it('returns ready for an unchanged passing requirement set and verifies call order', async () => {
    const events: string[] = [];
    let bindingCalls = 0;
    let rulesCalls = 0;
    const readers = createReaders({
      readBinding: async () => {
        bindingCalls += 1;
        events.push(`binding:${bindingCalls}`);
        return { ...binding };
      },
      readRules: async () => {
        rulesCalls += 1;
        events.push(`rules:${rulesCalls}`);
        return rulesSnapshot([verifyRequirement, lintRequirement]);
      },
      readChecks: async () => {
        events.push('checks');
        return checksFor([verifyRun, lintRun]);
      },
    });

    await expect(assessRequiredChecksWithRuleRevalidation(binding, readers)).resolves.toEqual({
      status: 'ready',
      checks: [
        { requirement: verifyRequirement, status: 'passed' },
        { requirement: lintRequirement, status: 'passed' },
      ],
    });
    expect(events).toEqual(['binding:1', 'rules:1', 'checks', 'rules:2', 'binding:2']);
  });

  it('accepts a reordered requirement list when the multiset matches', async () => {
    const readers = createReaders({
      readRules: vi
        .fn()
        .mockResolvedValueOnce(rulesSnapshot([verifyRequirement, lintRequirement]))
        .mockResolvedValueOnce(rulesSnapshot([lintRequirement, verifyRequirement])),
      readChecks: async () => checksFor([verifyRun, lintRun]),
    });

    await expect(assessRequiredChecksWithRuleRevalidation(binding, readers)).resolves.toEqual({
      status: 'ready',
      checks: [
        { requirement: verifyRequirement, status: 'passed' },
        { requirement: lintRequirement, status: 'passed' },
      ],
    });
  });

  it('returns unknown when a requirement is added during check collection', async () => {
    const readers = createReaders({
      readRules: vi
        .fn()
        .mockResolvedValueOnce(rulesSnapshot([verifyRequirement]))
        .mockResolvedValueOnce(rulesSnapshot([verifyRequirement, lintRequirement])),
    });

    await expect(assessRequiredChecksWithRuleRevalidation(binding, readers)).resolves.toEqual({
      status: 'unknown',
      checks: [],
    });
  });

  it('returns unknown when a requirement is removed during check collection', async () => {
    const readers = createReaders({
      readRules: vi
        .fn()
        .mockResolvedValueOnce(rulesSnapshot([verifyRequirement, lintRequirement]))
        .mockResolvedValueOnce(rulesSnapshot([verifyRequirement])),
      readChecks: async () => checksFor([verifyRun, lintRun]),
    });

    await expect(assessRequiredChecksWithRuleRevalidation(binding, readers)).resolves.toEqual({
      status: 'unknown',
      checks: [],
    });
  });

  it('returns unknown when duplicate requirement counts change', async () => {
    const readers = createReaders({
      readRules: vi
        .fn()
        .mockResolvedValueOnce(
          rulesSnapshot([verifyRequirement, verifyRequirement, lintRequirement]),
        )
        .mockResolvedValueOnce(
          rulesSnapshot([verifyRequirement, lintRequirement, lintRequirement]),
        ),
      readChecks: async () => checksFor([verifyRun, lintRun]),
    });

    await expect(assessRequiredChecksWithRuleRevalidation(binding, readers)).resolves.toEqual({
      status: 'unknown',
      checks: [],
    });
  });

  it('returns unknown when integration identity changes', async () => {
    const readers = createReaders({
      readRules: vi
        .fn()
        .mockResolvedValueOnce(rulesSnapshot([verifyRequirement]))
        .mockResolvedValueOnce(rulesSnapshot([{ ...verifyRequirement, integrationId: 99 }])),
    });

    await expect(assessRequiredChecksWithRuleRevalidation(binding, readers)).resolves.toEqual({
      status: 'unknown',
      checks: [],
    });
  });

  it('returns unknown when ruleset provenance changes', async () => {
    const readers = createReaders({
      readRules: vi
        .fn()
        .mockResolvedValueOnce(rulesSnapshot([verifyRequirement]))
        .mockResolvedValueOnce(
          rulesSnapshot([{ ...verifyRequirement, rulesetId: 999, rulesetSource: 'org/other' }]),
        ),
    });

    await expect(assessRequiredChecksWithRuleRevalidation(binding, readers)).resolves.toEqual({
      status: 'unknown',
      checks: [],
    });
  });

  it('returns unknown when either rules snapshot is partial', async () => {
    const firstPartial = createReaders({
      readRules: vi
        .fn()
        .mockResolvedValueOnce({ complete: false })
        .mockResolvedValueOnce(rulesSnapshot([verifyRequirement])),
    });
    await expect(assessRequiredChecksWithRuleRevalidation(binding, firstPartial)).resolves.toEqual({
      status: 'unknown',
      checks: [],
    });
    expect(firstPartial.readChecks).toHaveBeenCalledTimes(0);

    const secondPartial = createReaders({
      readRules: vi
        .fn()
        .mockResolvedValueOnce(rulesSnapshot([verifyRequirement]))
        .mockResolvedValueOnce({ complete: false }),
    });
    await expect(assessRequiredChecksWithRuleRevalidation(binding, secondPartial)).resolves.toEqual(
      {
        status: 'unknown',
        checks: [],
      },
    );
    expect(secondPartial.readChecks).toHaveBeenCalledTimes(1);
  });

  it('returns unknown when any reader rejects', async () => {
    const rulesReject = createReaders({
      readRules: vi
        .fn()
        .mockResolvedValueOnce(rulesSnapshot([verifyRequirement]))
        .mockRejectedValueOnce(new Error('rules unavailable')),
    });
    await expect(assessRequiredChecksWithRuleRevalidation(binding, rulesReject)).resolves.toEqual({
      status: 'unknown',
      checks: [],
    });

    const checksReject = createReaders({
      readChecks: vi.fn().mockRejectedValueOnce(new Error('checks unavailable')),
    });
    await expect(assessRequiredChecksWithRuleRevalidation(binding, checksReject)).resolves.toEqual({
      status: 'unknown',
      checks: [],
    });

    const bindingReject = createReaders({
      readBinding: vi
        .fn()
        .mockResolvedValueOnce({ ...binding })
        .mockRejectedValueOnce(new Error('binding unavailable')),
    });
    await expect(assessRequiredChecksWithRuleRevalidation(binding, bindingReject)).resolves.toEqual(
      {
        status: 'unknown',
        checks: [],
      },
    );
  });

  it('returns unknown when the binding changes after rules and checks are read', async () => {
    const readers = createReaders({
      readBinding: vi
        .fn()
        .mockResolvedValueOnce({ ...binding })
        .mockResolvedValueOnce({ ...binding, headSha: 'b'.repeat(40) }),
    });

    await expect(assessRequiredChecksWithRuleRevalidation(binding, readers)).resolves.toEqual({
      status: 'unknown',
      checks: [],
    });
  });

  it('isolates snapshots from later mutation of reader-owned objects', async () => {
    const inputBinding = { ...binding };
    const ownedRequirement = { ...verifyRequirement };
    const ownedRules: {
      complete: true;
      value: {
        repositoryId: number;
        baseBranch: string;
        requirements: (typeof verifyRequirement)[];
      };
    } = {
      complete: true,
      value: {
        repositoryId: binding.repositoryId,
        baseBranch: binding.baseBranch,
        requirements: [ownedRequirement],
      },
    };
    const ownedRun = { ...verifyRun };
    const ownedChecks = {
      installationId: binding.installationId,
      repositoryId: binding.repositoryId,
      headSha: binding.headSha,
      runs: [ownedRun],
    };

    let rulesCalls = 0;
    const readers = createReaders({
      readBinding: async () => {
        inputBinding.headSha = 'c'.repeat(40);
        return { ...binding };
      },
      readRules: async () => {
        rulesCalls += 1;
        if (rulesCalls === 2) {
          ownedRequirement.context = 'mutated';
          ownedRules.value.requirements.push({ ...lintRequirement });
          ownedRun.conclusion = 'failure';
          ownedChecks.runs.length = 0;
          return rulesSnapshot([{ ...verifyRequirement }]);
        }
        return ownedRules;
      },
      readChecks: async () => ownedChecks,
    });

    await expect(assessRequiredChecksWithRuleRevalidation(inputBinding, readers)).resolves.toEqual({
      status: 'ready',
      checks: [{ requirement: verifyRequirement, status: 'passed' }],
    });
  });

  it('returns unknown on invalid input binding without calling any reader', async () => {
    const readers = createReaders();
    await expect(
      assessRequiredChecksWithRuleRevalidation({ ...binding, headSha: 'not-a-sha' }, readers),
    ).resolves.toEqual({ status: 'unknown', checks: [] });
    expect(readers.readBinding).toHaveBeenCalledTimes(0);
    expect(readers.readRules).toHaveBeenCalledTimes(0);
    expect(readers.readChecks).toHaveBeenCalledTimes(0);
  });
});
