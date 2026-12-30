import { describe, expect, it, vi } from 'vitest';
import {
  assessRequiredChecksFromReaders,
  type ShipReadyCheckBinding,
} from '../src/shipready-check-snapshot.js';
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
const rules = { repositoryId: 2, baseBranch: 'main', requirements: [requirement] };
const run = {
  id: 4,
  appId: 10,
  name: 'verify',
  headSha: binding.headSha,
  status: 'completed' as const,
  conclusion: 'success',
};
const checks = { installationId: 1, repositoryId: 2, headSha: binding.headSha, runs: [run] };

function readers(
  readRules: () => Promise<BaseBranchRulesProjection> = vi.fn(async () => rules),
  readChecks: () => Promise<CheckInventory> = vi.fn(async () => checks),
) {
  return { readRules, readChecks };
}

describe('assessRequiredChecksFromReaders', () => {
  it('passes exact scope arguments and preserves the required ruleset projection', async () => {
    const source = readers();
    await expect(assessRequiredChecksFromReaders(binding, source)).resolves.toEqual({
      status: 'ready',
      checks: [{ requirement, status: 'passed' }],
    });
    expect(source.readRules).toHaveBeenCalledExactlyOnceWith({
      repositoryId: 2,
      baseBranch: 'main',
    });
    expect(source.readChecks).toHaveBeenCalledExactlyOnceWith(binding.headSha);
  });

  it('blocks a missing required app check even when a same-name check from another app passes', async () => {
    const source = readers(
      vi.fn(async () => rules),
      vi.fn(async () => ({ ...checks, runs: [{ ...run, appId: 11 }] })),
    );
    await expect(assessRequiredChecksFromReaders(binding, source)).resolves.toMatchObject({
      status: 'blocked',
      checks: [{ requirement, status: 'missing' }],
    });
  });

  it('keeps pending runs pending', async () => {
    const source = readers(
      vi.fn(async () => rules),
      vi.fn(async () => ({
        ...checks,
        runs: [{ ...run, status: 'in_progress' as const, conclusion: null }],
      })),
    );
    await expect(assessRequiredChecksFromReaders(binding, source)).resolves.toMatchObject({
      status: 'pending',
      checks: [{ status: 'pending' }],
    });
  });

  it('returns unknown for a changed head or incomplete inventory', async () => {
    const changedHead = readers(
      vi.fn(async () => rules),
      vi.fn(async () => ({ ...checks, headSha: 'b'.repeat(40) })),
    );
    await expect(assessRequiredChecksFromReaders(binding, changedHead)).resolves.toEqual({
      status: 'unknown',
      checks: [],
    });

    const truncated = readers(
      vi.fn(async () => rules),
      vi.fn(async () => ({
        ...checks,
        runs: Array.from({ length: 1001 }, (_, id) => ({ ...run, id: id + 1 })),
      })),
    );
    await expect(assessRequiredChecksFromReaders(binding, truncated)).resolves.toEqual({
      status: 'unknown',
      checks: [],
    });
  });

  it('turns rejected reads into unknown without returning raw errors and retains the successful projection', async () => {
    const secretError = new Error('private reader details');
    const rejectedRules = readers(
      vi.fn(async () => Promise.reject(secretError)),
      vi.fn(async () => checks),
    );
    const rejectedResult = await assessRequiredChecksFromReaders(binding, rejectedRules);
    expect(rejectedResult).toEqual({ status: 'unknown', checks: [] });
    expect(JSON.stringify(rejectedResult)).not.toContain('private reader details');

    const rejectedChecks = readers(
      vi.fn(async () => rules),
      vi.fn(async () => Promise.reject(secretError)),
    );
    await expect(assessRequiredChecksFromReaders(binding, rejectedChecks)).resolves.toEqual({
      status: 'unknown',
      checks: [],
    });
  });

  it('captures the binding before either reader runs', async () => {
    const mutable = { ...binding };
    const source = readers(
      vi.fn(async () => {
        mutable.repositoryId = 99;
        mutable.baseBranch = 'changed';
        return rules;
      }),
      vi.fn(async () => {
        mutable.installationId = 98;
        mutable.headSha = 'b'.repeat(40);
        return checks;
      }),
    );
    await expect(assessRequiredChecksFromReaders(mutable, source)).resolves.toMatchObject({
      status: 'ready',
    });
    expect(source.readRules).toHaveBeenCalledWith({ repositoryId: 2, baseBranch: 'main' });
    expect(source.readChecks).toHaveBeenCalledWith(binding.headSha);
  });
});
