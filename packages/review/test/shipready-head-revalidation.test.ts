import { describe, expect, it, vi } from 'vitest';
import {
  assessRequiredChecksWithHeadRevalidation,
  type ShipReadyHeadRevalidationReaders,
} from '../src/shipready-head-revalidation.js';
import type { ShipReadyCheckBinding } from '../src/shipready-check-snapshot.js';
import type { BaseBranchRulesProjection, CheckInventory } from '../src/required-checks.js';

const binding = {
  installationId: 1,
  repositoryId: 2,
  baseBranch: 'main',
  headSha: 'a'.repeat(40),
} as const;
const requirement = {
  context: 'verify',
  integrationId: 10,
  rulesetId: 3,
  rulesetSourceType: 'Repository',
  rulesetSource: 'org/repo',
};
const rules: BaseBranchRulesProjection = {
  repositoryId: 2,
  baseBranch: 'main',
  requirements: [requirement],
};
const run = {
  id: 4,
  appId: 10,
  name: 'verify',
  headSha: binding.headSha,
  status: 'completed' as const,
  conclusion: 'success',
};
const checks: CheckInventory = {
  installationId: 1,
  repositoryId: 2,
  headSha: binding.headSha,
  runs: [run],
};

function readers(
  readBinding: () => Promise<ShipReadyCheckBinding> = vi.fn(async () => binding),
  readRules: () => Promise<BaseBranchRulesProjection> = vi.fn(async () => rules),
  readChecks: () => Promise<CheckInventory> = vi.fn(async () => checks),
): ShipReadyHeadRevalidationReaders {
  return { readBinding, readRules, readChecks };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe('assessRequiredChecksWithHeadRevalidation', () => {
  it('returns unknown when the head advances while inventory is being read', async () => {
    const inventory = deferred<CheckInventory>();
    let observations = 0;
    const source = readers(
      vi.fn(async () => (++observations === 1 ? binding : { ...binding, headSha: 'b'.repeat(40) })),
      vi.fn(async () => rules),
      vi.fn(() => inventory.promise),
    );
    const assessment = assessRequiredChecksWithHeadRevalidation(binding, source);
    await Promise.resolve();
    await Promise.resolve();
    inventory.resolve(checks);
    await expect(assessment).resolves.toEqual({ status: 'unknown', checks: [] });
    expect(source.readBinding).toHaveBeenCalledTimes(2);
  });

  it('returns unknown when the base branch changes during collection', async () => {
    let observations = 0;
    const source = readers(
      vi.fn(async () => (++observations === 1 ? binding : { ...binding, baseBranch: 'release' })),
    );
    await expect(assessRequiredChecksWithHeadRevalidation(binding, source)).resolves.toEqual({
      status: 'unknown',
      checks: [],
    });
  });

  it('returns unknown when the binding reread rejects', async () => {
    const source = readers(
      vi.fn().mockResolvedValueOnce(binding).mockRejectedValueOnce(new Error('reader failure')),
    );
    await expect(assessRequiredChecksWithHeadRevalidation(binding, source)).resolves.toEqual({
      status: 'unknown',
      checks: [],
    });
  });

  it('retains stable missing required checks and their ruleset provenance', async () => {
    const source = readers(
      undefined,
      undefined,
      vi.fn(async () => ({ ...checks, runs: [] })),
    );
    await expect(assessRequiredChecksWithHeadRevalidation(binding, source)).resolves.toEqual({
      status: 'blocked',
      checks: [{ requirement, status: 'missing' }],
    });
  });

  it('retains stable success and pending results', async () => {
    await expect(assessRequiredChecksWithHeadRevalidation(binding, readers())).resolves.toEqual({
      status: 'ready',
      checks: [{ requirement, status: 'passed' }],
    });
    const pending = readers(
      undefined,
      undefined,
      vi.fn(async () => ({
        ...checks,
        runs: [{ ...run, status: 'in_progress' as const, conclusion: null }],
      })),
    );
    await expect(assessRequiredChecksWithHeadRevalidation(binding, pending)).resolves.toEqual({
      status: 'pending',
      checks: [{ requirement, status: 'pending' }],
    });
  });
});
