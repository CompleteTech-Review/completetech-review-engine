import { describe, expect, it, vi } from 'vitest';
import {
  assessRequiredChecksWithHeadRevalidation,
  type ShipReadyHeadRevalidationReaders,
} from '../src/shipready-head-revalidation.js';
import type { ShipReadyCheckBinding } from '../src/shipready-check-snapshot.js';
import type { BaseBranchRulesProjection, CheckInventory } from '../src/required-checks.js';

const repoABinding: ShipReadyCheckBinding = {
  installationId: 1,
  repositoryId: 2,
  baseBranch: 'main',
  headSha: 'a'.repeat(40),
};

const repoBBinding: ShipReadyCheckBinding = {
  installationId: 101,
  repositoryId: 202,
  baseBranch: 'release',
  headSha: 'b'.repeat(40),
};

const repoARequirement = {
  context: 'verify',
  integrationId: 10,
  rulesetId: 3,
  rulesetSourceType: 'Repository',
  rulesetSource: 'org/repo-a',
};

const injectedRequirement = {
  context: 'injected-blocker',
  integrationId: 99,
  rulesetId: 999,
  rulesetSourceType: 'Repository',
  rulesetSource: 'org/repo-a',
};

function rulesFor(binding: ShipReadyCheckBinding): BaseBranchRulesProjection {
  return {
    repositoryId: binding.repositoryId,
    baseBranch: binding.baseBranch,
    requirements: [{ ...repoARequirement }],
  };
}

function checksFor(
  binding: ShipReadyCheckBinding,
  runs: CheckInventory['runs'] = [],
): CheckInventory {
  return {
    installationId: binding.installationId,
    repositoryId: binding.repositoryId,
    headSha: binding.headSha,
    runs,
  };
}

function createReaders(
  binding: ShipReadyCheckBinding,
  overrides: Partial<ShipReadyHeadRevalidationReaders> = {},
): {
  readBinding: ReturnType<typeof vi.fn<ShipReadyHeadRevalidationReaders['readBinding']>>;
  readRules: ReturnType<typeof vi.fn<ShipReadyHeadRevalidationReaders['readRules']>>;
  readChecks: ReturnType<typeof vi.fn<ShipReadyHeadRevalidationReaders['readChecks']>>;
} {
  return {
    readBinding: vi.fn(overrides.readBinding ?? (async () => ({ ...binding }))),
    readRules: vi.fn(overrides.readRules ?? (async () => rulesFor(binding))),
    readChecks: vi.fn(overrides.readChecks ?? (async () => checksFor(binding))),
  };
}

describe('shipready head revalidation isolation', () => {
  it('returns an independent unknown result so mutating one cannot taint another repository', async () => {
    const repoAReaders = createReaders(repoABinding, {
      readBinding: async () => ({ ...repoABinding, headSha: 'c'.repeat(40) }),
    });
    const first = await assessRequiredChecksWithHeadRevalidation(repoABinding, repoAReaders);
    expect(first).toEqual({ status: 'unknown', checks: [] });
    expect(repoAReaders.readBinding).toHaveBeenCalledTimes(1);
    expect(repoAReaders.readRules).toHaveBeenCalledTimes(0);
    expect(repoAReaders.readChecks).toHaveBeenCalledTimes(0);

    // Mutate the returned unknown object and its checks array.
    const mutableFirst = first as {
      status: string;
      checks: { requirement: typeof injectedRequirement; status: string }[];
    };
    mutableFirst.status = 'blocked';
    mutableFirst.checks.push({ requirement: injectedRequirement, status: 'missing' });

    const repoBReaders = createReaders(repoBBinding, {
      readBinding: async () => ({ ...repoBBinding, repositoryId: 999 }),
    });
    const second = await assessRequiredChecksWithHeadRevalidation(repoBBinding, repoBReaders);
    expect(second).toEqual({ status: 'unknown', checks: [] });
    expect(second).not.toBe(first);
    expect(second.checks).not.toBe(first.checks);
    expect(repoBReaders.readBinding).toHaveBeenCalledTimes(1);
    expect(repoBReaders.readRules).toHaveBeenCalledTimes(0);
    expect(repoBReaders.readChecks).toHaveBeenCalledTimes(0);
  });

  it.each([
    null,
    undefined,
    { ...repoABinding, headSha: 'not-a-sha' },
    { ...repoABinding, repositoryId: 0 },
    { ...repoABinding, baseBranch: 'invalid..branch' },
  ])('fails closed on invalid initial binding %j before any reader starts', async (invalid) => {
    const readers = createReaders(repoABinding);
    const result = await assessRequiredChecksWithHeadRevalidation(
      invalid as unknown as ShipReadyCheckBinding,
      readers,
    );
    expect(result).toEqual({ status: 'unknown', checks: [] });
    expect(readers.readBinding).toHaveBeenCalledTimes(0);
    expect(readers.readRules).toHaveBeenCalledTimes(0);
    expect(readers.readChecks).toHaveBeenCalledTimes(0);
  });

  it('fails closed when the initial binding observation is null or mismatched', async () => {
    const nullReaders = createReaders(repoABinding, {
      readBinding: async () => null as unknown as ShipReadyCheckBinding,
    });
    await expect(
      assessRequiredChecksWithHeadRevalidation(repoABinding, nullReaders),
    ).resolves.toEqual({ status: 'unknown', checks: [] });
    expect(nullReaders.readBinding).toHaveBeenCalledTimes(1);
    expect(nullReaders.readRules).toHaveBeenCalledTimes(0);
    expect(nullReaders.readChecks).toHaveBeenCalledTimes(0);

    const mismatchReaders = createReaders(repoABinding, {
      readBinding: async () => ({ ...repoABinding, installationId: 999 }),
    });
    await expect(
      assessRequiredChecksWithHeadRevalidation(repoABinding, mismatchReaders),
    ).resolves.toEqual({ status: 'unknown', checks: [] });
    expect(mismatchReaders.readBinding).toHaveBeenCalledTimes(1);
    expect(mismatchReaders.readRules).toHaveBeenCalledTimes(0);
    expect(mismatchReaders.readChecks).toHaveBeenCalledTimes(0);
  });

  it('fails closed when the final binding observation mismatches after reads settle', async () => {
    let calls = 0;
    const events: string[] = [];
    const readers = createReaders(repoABinding, {
      readBinding: async () => {
        calls += 1;
        events.push(`binding:${calls}`);
        return calls === 1 ? { ...repoABinding } : { ...repoABinding, headSha: 'd'.repeat(40) };
      },
      readRules: async () => {
        events.push('rules');
        return rulesFor(repoABinding);
      },
      readChecks: async () => {
        events.push('checks');
        return checksFor(repoABinding);
      },
    });
    const result = await assessRequiredChecksWithHeadRevalidation(repoABinding, readers);
    expect(result).toEqual({ status: 'unknown', checks: [] });
    expect(readers.readBinding).toHaveBeenCalledTimes(2);
    expect(readers.readRules).toHaveBeenCalledTimes(1);
    expect(readers.readChecks).toHaveBeenCalledTimes(1);
    expect(events[0]).toBe('binding:1');
    expect(events[3]).toBe('binding:2');
  });

  it('fails closed without leaking details when either binding observation rejects', async () => {
    const secret = 'private-binding-error';
    const firstRejectReaders = createReaders(repoABinding, {
      readBinding: async () => {
        throw new Error(secret);
      },
    });
    const firstResult = await assessRequiredChecksWithHeadRevalidation(
      repoABinding,
      firstRejectReaders,
    );
    expect(firstResult).toEqual({ status: 'unknown', checks: [] });
    expect(JSON.stringify(firstResult)).not.toContain(secret);
    expect(firstRejectReaders.readBinding).toHaveBeenCalledTimes(1);
    expect(firstRejectReaders.readRules).toHaveBeenCalledTimes(0);
    expect(firstRejectReaders.readChecks).toHaveBeenCalledTimes(0);

    let calls = 0;
    const secondRejectReaders = createReaders(repoABinding, {
      readBinding: async () => {
        calls += 1;
        if (calls === 2) throw new Error(secret);
        return { ...repoABinding };
      },
    });
    const secondResult = await assessRequiredChecksWithHeadRevalidation(
      repoABinding,
      secondRejectReaders,
    );
    expect(secondResult).toEqual({ status: 'unknown', checks: [] });
    expect(JSON.stringify(secondResult)).not.toContain(secret);
    expect(secondResult).not.toBe(firstResult);
    expect(secondResult.checks).not.toBe(firstResult.checks);
    expect(secondRejectReaders.readBinding).toHaveBeenCalledTimes(2);
    expect(secondRejectReaders.readRules).toHaveBeenCalledTimes(1);
    expect(secondRejectReaders.readChecks).toHaveBeenCalledTimes(1);
  });

  it('reports missing required checks when both binding observations stay stable', async () => {
    const events: string[] = [];
    let calls = 0;
    const readers = createReaders(repoABinding, {
      readBinding: async () => {
        calls += 1;
        events.push(`binding:${calls}`);
        return { ...repoABinding };
      },
      readRules: async () => {
        events.push('rules');
        return rulesFor(repoABinding);
      },
      readChecks: async () => {
        events.push('checks');
        return checksFor(repoABinding, []);
      },
    });
    const result = await assessRequiredChecksWithHeadRevalidation(repoABinding, readers);
    expect(result).toEqual({
      status: 'blocked',
      checks: [{ requirement: repoARequirement, status: 'missing' }],
    });
    expect(readers.readBinding).toHaveBeenCalledTimes(2);
    expect(readers.readRules).toHaveBeenCalledTimes(1);
    expect(readers.readChecks).toHaveBeenCalledTimes(1);
    expect(events[0]).toBe('binding:1');
    expect(events[3]).toBe('binding:2');
  });
});
