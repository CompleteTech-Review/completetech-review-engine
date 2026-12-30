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
const rules: BaseBranchRulesProjection = {
  repositoryId: 2,
  baseBranch: 'main',
  requirements: [{ ...requirement }],
};
const checks: CheckInventory = {
  installationId: 1,
  repositoryId: 2,
  headSha: binding.headSha,
  runs: [
    {
      id: 4,
      appId: 10,
      name: 'verify',
      headSha: binding.headSha,
      status: 'completed',
      conclusion: 'success',
    },
  ],
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function flushCapture() {
  await new Promise<void>((resolve) => setImmediate(resolve));
}

describe('reader isolation for required checks', () => {
  it('preserves the rules projection when it resolves before checks', async () => {
    const delayedChecks = deferred<CheckInventory>();
    const returnedRules = structuredClone(rules) as unknown as {
      repositoryId: number;
      baseBranch: string;
      requirements: { context: string }[];
    };
    const result = assessRequiredChecksFromReaders(binding, {
      readRules: vi.fn(
        async (): Promise<BaseBranchRulesProjection> =>
          returnedRules as unknown as BaseBranchRulesProjection,
      ),
      readChecks: vi.fn(() => delayedChecks.promise),
    });

    await flushCapture();
    returnedRules.requirements[0]!.context = 'mutated';
    delayedChecks.resolve(checks);

    await expect(result).resolves.toEqual({
      status: 'ready',
      checks: [{ requirement, status: 'passed' }],
    });
  });

  it('preserves the check projection when it resolves before rules', async () => {
    const delayedRules = deferred<BaseBranchRulesProjection>();
    const returnedChecks = structuredClone(checks) as unknown as {
      installationId: number;
      repositoryId: number;
      headSha: string;
      runs: { conclusion: string | null }[];
    };
    const result = assessRequiredChecksFromReaders(binding, {
      readRules: vi.fn(() => delayedRules.promise),
      readChecks: vi.fn(
        async (): Promise<CheckInventory> => returnedChecks as unknown as CheckInventory,
      ),
    });

    await flushCapture();
    returnedChecks.runs[0]!.conclusion = 'failure';
    delayedRules.resolve(rules);

    await expect(result).resolves.toEqual({
      status: 'ready',
      checks: [{ requirement, status: 'passed' }],
    });
  });

  it.each(['rules', 'checks'] as const)(
    'isolates a synchronous %s reader throw and still retains the sibling result',
    async (failingReader) => {
      const secret = 'private reader detail';
      const siblingDone = vi.fn();
      const readers = {
        readRules: vi.fn(() => {
          if (failingReader === 'rules') throw new Error(secret);
          siblingDone();
          return Promise.resolve(rules);
        }),
        readChecks: vi.fn(() => {
          if (failingReader === 'checks') throw new Error(secret);
          siblingDone();
          return Promise.resolve(checks);
        }),
      };

      const assessment = await assessRequiredChecksFromReaders(binding, readers);
      expect(assessment).toEqual({ status: 'unknown', checks: [] });
      expect(siblingDone).toHaveBeenCalledOnce();
      expect(readers.readRules).toHaveBeenCalledOnce();
      expect(readers.readChecks).toHaveBeenCalledOnce();
      expect(JSON.stringify(assessment)).not.toContain(secret);
    },
  );

  it('keeps unknown check statuses and sanitized rejected-reader results', async () => {
    const unknownChecks: CheckInventory = {
      ...checks,
      runs: [{ ...checks.runs[0]!, conclusion: 'provider_specific_state' }],
    };
    await expect(
      assessRequiredChecksFromReaders(binding, {
        readRules: async () => rules,
        readChecks: async () => unknownChecks,
      }),
    ).resolves.toMatchObject({ status: 'unknown', checks: [{ status: 'unknown' }] });

    const secret = 'sensitive upstream message';
    const rejected = await assessRequiredChecksFromReaders(binding, {
      readRules: async () => {
        throw new Error(secret);
      },
      readChecks: async () => checks,
    });
    expect(rejected).toEqual({ status: 'unknown', checks: [] });
    expect(JSON.stringify(rejected)).not.toContain(secret);
  });
});
