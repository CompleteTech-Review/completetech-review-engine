import { describe, expect, it, vi } from 'vitest';
import {
  computeAgentDecision,
  createShipReadySummary,
  deriveWorkflowState,
  type ShipReadySummary,
} from '@ctr/core';
import {
  explainShipReadyWithRequiredChecks,
  ShipReadyCheckExplanationSchema,
} from '../src/shipready-check-explanation.js';
import type { BaseBranchRulesProjection, CheckInventory } from '../src/required-checks.js';
import type { ShipReadyCheckBinding } from '../src/shipready-check-snapshot.js';
import type { ShipReadyHeadRevalidationReaders } from '../src/shipready-head-revalidation.js';

const binding: ShipReadyCheckBinding = {
  installationId: 1,
  repositoryId: 2,
  baseBranch: 'main',
  headSha: 'a'.repeat(40),
};

function makePassingSummary(): ShipReadySummary {
  const decision = computeAgentDecision({ findings: [] });
  const workflow = deriveWorkflowState({
    decision,
    requiredSpecialists: ['security'],
    specialists: [{ agentId: 'security', required: true, status: 'completed' }],
  });
  return createShipReadySummary({ decision, workflow });
}

function makeReaders(
  overrides: Partial<{
    readBinding: () => Promise<ShipReadyCheckBinding>;
    readRules: () => Promise<BaseBranchRulesProjection>;
    readChecks: () => Promise<CheckInventory>;
  }> = {},
): ShipReadyHeadRevalidationReaders {
  return {
    readBinding: overrides.readBinding ?? vi.fn(async () => binding),
    readRules:
      overrides.readRules ??
      vi.fn(async () => ({
        repositoryId: binding.repositoryId,
        baseBranch: binding.baseBranch,
        requirements: [],
      })),
    readChecks:
      overrides.readChecks ??
      vi.fn(async () => ({
        installationId: binding.installationId,
        repositoryId: binding.repositoryId,
        headSha: binding.headSha,
        runs: [],
      })),
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe('explainShipReadyWithRequiredChecks', () => {
  it('presents an outstanding required check alongside a passing specialist summary without changing its decision', async () => {
    const summary = makePassingSummary();
    const original = structuredClone(summary);
    const readers = makeReaders({
      readRules: vi.fn(async () => ({
        repositoryId: binding.repositoryId,
        baseBranch: binding.baseBranch,
        requirements: [
          {
            context: 'verify',
            integrationId: 10,
            rulesetId: 3,
            rulesetSourceType: 'Repository',
            rulesetSource: 'org/repo',
          },
        ],
      })),
    });

    const result = await explainShipReadyWithRequiredChecks(summary, binding, readers);
    expect(ShipReadyCheckExplanationSchema.parse(result)).toEqual(result);

    expect(summary).toEqual(original);
    expect(result.summary).toEqual(original);
    expect(result.summary.state).toBe('approved');
    expect(result.summary.blocking).toBe(false);
    expect(result.summary.requiresHuman).toBe(false);
    expect(result.summary.coverage).toEqual(original.coverage);

    expect(result.requiredChecks.status).toBe('blocked');
    expect(result.requiredChecks.missingOrFailed).toHaveLength(1);
    expect(result.requiredChecks.missingOrFailed[0]).toContain('missing required check: verify');
    expect(result.requiredChecks.missingOrFailed[0]).toContain('integration 10');
    expect(result.requiredChecks.missingOrFailed[0]).toContain('ruleset 3');
    expect(result.requiredChecks.pending).toEqual([]);
    expect(result.requiredChecks.uncertain).toEqual([]);
    expect(result.requiredChecks.checks).toEqual([
      {
        context: 'verify',
        integrationId: 10,
        rulesetId: 3,
        rulesetSourceType: 'Repository',
        rulesetSource: 'org/repo',
        status: 'missing',
      },
    ]);
  });

  it('keeps mixed failure, pending, passed, and duplicate-name integration contexts distinct', async () => {
    const summary = makePassingSummary();
    const original = structuredClone(summary);
    const readers = makeReaders({
      readRules: vi.fn(async () => ({
        repositoryId: binding.repositoryId,
        baseBranch: binding.baseBranch,
        requirements: [
          {
            context: 'ci',
            integrationId: 10,
            rulesetId: 3,
            rulesetSourceType: 'Repository',
            rulesetSource: 'org/repo',
          },
          {
            context: 'ci',
            integrationId: 20,
            rulesetId: 3,
            rulesetSourceType: 'Repository',
            rulesetSource: 'org/repo',
          },
          {
            context: 'ci',
            integrationId: null,
            rulesetId: 4,
            rulesetSourceType: 'Organization',
            rulesetSource: 'org',
          },
        ],
      })),
      readChecks: vi.fn(async () => ({
        installationId: binding.installationId,
        repositoryId: binding.repositoryId,
        headSha: binding.headSha,
        runs: [
          {
            id: 1,
            appId: 10,
            name: 'ci',
            headSha: binding.headSha,
            status: 'completed' as const,
            conclusion: 'failure',
          },
          {
            id: 2,
            appId: 20,
            name: 'ci',
            headSha: binding.headSha,
            status: 'in_progress' as const,
            conclusion: null,
          },
        ],
      })),
    });

    const result = await explainShipReadyWithRequiredChecks(summary, binding, readers);
    expect(ShipReadyCheckExplanationSchema.parse(result)).toEqual(result);

    expect(result.summary).toEqual(original);
    // integration 10 failed, integration 20 pending, integration null sees both failure and pending -> unknown
    expect(result.requiredChecks.status).toBe('unknown');
    expect(result.requiredChecks.missingOrFailed).toHaveLength(1);
    expect(result.requiredChecks.missingOrFailed[0]).toContain('failed required check: ci');
    expect(result.requiredChecks.missingOrFailed[0]).toContain('integration 10');
    expect(result.requiredChecks.pending).toHaveLength(1);
    expect(result.requiredChecks.pending[0]).toContain('pending required check: ci');
    expect(result.requiredChecks.pending[0]).toContain('integration 20');
    expect(result.requiredChecks.uncertain).toHaveLength(1);
    expect(result.requiredChecks.uncertain[0]).toContain('unknown required check: ci');
    expect(result.requiredChecks.uncertain[0]).toContain('any integration');
    expect(result.requiredChecks.checks.map((item) => [item.integrationId, item.status])).toEqual([
      [10, 'failed'],
      [20, 'pending'],
      [null, 'unknown'],
    ]);
  });

  it('reports failed and pending requirements as blocked when no check is uncertain', async () => {
    const summary = makePassingSummary();
    const readers = makeReaders({
      readRules: vi.fn(async () => ({
        repositoryId: binding.repositoryId,
        baseBranch: binding.baseBranch,
        requirements: [
          {
            context: 'lint',
            integrationId: 10,
            rulesetId: 3,
            rulesetSourceType: 'Repository',
            rulesetSource: 'org/repo',
          },
          {
            context: 'build',
            integrationId: 20,
            rulesetId: 3,
            rulesetSourceType: 'Repository',
            rulesetSource: 'org/repo',
          },
          {
            context: 'unit',
            integrationId: 30,
            rulesetId: 3,
            rulesetSourceType: 'Repository',
            rulesetSource: 'org/repo',
          },
        ],
      })),
      readChecks: vi.fn(async () => ({
        installationId: binding.installationId,
        repositoryId: binding.repositoryId,
        headSha: binding.headSha,
        runs: [
          {
            id: 1,
            appId: 10,
            name: 'lint',
            headSha: binding.headSha,
            status: 'completed' as const,
            conclusion: 'failure',
          },
          {
            id: 2,
            appId: 20,
            name: 'build',
            headSha: binding.headSha,
            status: 'queued' as const,
            conclusion: null,
          },
          {
            id: 3,
            appId: 30,
            name: 'unit',
            headSha: binding.headSha,
            status: 'completed' as const,
            conclusion: 'success',
          },
        ],
      })),
    });

    const result = await explainShipReadyWithRequiredChecks(summary, binding, readers);
    expect(result.requiredChecks.status).toBe('blocked');
    expect(result.requiredChecks.missingOrFailed).toHaveLength(1);
    expect(result.requiredChecks.pending).toHaveLength(1);
    expect(result.requiredChecks.uncertain).toEqual([]);
    expect(result.requiredChecks.narrative).toContain('1 failed');
    expect(result.requiredChecks.narrative).toContain('1 pending');
  });

  it('never describes a changed head as evidence of missing checks', async () => {
    const summary = makePassingSummary();
    const original = structuredClone(summary);
    const inventory = deferred<CheckInventory>();
    let observations = 0;
    const readers = makeReaders({
      readBinding: vi.fn(async () =>
        ++observations === 1 ? binding : { ...binding, headSha: 'b'.repeat(40) },
      ),
      readRules: vi.fn(async () => ({
        repositoryId: binding.repositoryId,
        baseBranch: binding.baseBranch,
        requirements: [
          {
            context: 'verify',
            integrationId: 10,
            rulesetId: 3,
            rulesetSourceType: 'Repository',
            rulesetSource: 'org/repo',
          },
        ],
      })),
      readChecks: vi.fn(() => inventory.promise),
    });

    const explanationPromise = explainShipReadyWithRequiredChecks(summary, binding, readers);
    await Promise.resolve();
    await Promise.resolve();
    inventory.resolve({
      installationId: binding.installationId,
      repositoryId: binding.repositoryId,
      headSha: binding.headSha,
      runs: [],
    });

    const result = await explanationPromise;
    expect(ShipReadyCheckExplanationSchema.parse(result)).toEqual(result);
    expect(result.summary).toEqual(original);
    expect(result.requiredChecks.status).toBe('unknown');
    expect(result.requiredChecks.checks).toEqual([]);
    expect(result.requiredChecks.missingOrFailed).toEqual([]);
    expect(result.requiredChecks.pending).toEqual([]);
    expect(result.requiredChecks.uncertain).toHaveLength(1);
    expect(result.requiredChecks.uncertain[0]).toMatch(/unavailable|uncertain|revalidation/i);
    expect(result.requiredChecks.narrative).toMatch(/unavailable|uncertain/i);
    expect(result.requiredChecks.narrative).not.toMatch(/\b0 missing\b/i);
    expect(result.requiredChecks.narrative).not.toMatch(/\bno missing\b/i);
    expect(result.requiredChecks.narrative).not.toMatch(/missing required check:/i);
  });

  it('never describes an unavailable check inventory as evidence of missing checks', async () => {
    const summary = makePassingSummary();
    const readers = makeReaders({
      readRules: vi.fn(async () => ({
        repositoryId: binding.repositoryId,
        baseBranch: binding.baseBranch,
        requirements: [
          {
            context: 'verify',
            integrationId: 10,
            rulesetId: 3,
            rulesetSourceType: 'Repository',
            rulesetSource: 'org/repo',
          },
        ],
      })),
      readChecks: vi.fn(async () => {
        throw new Error('inventory unavailable');
      }),
    });

    const result = await explainShipReadyWithRequiredChecks(summary, binding, readers);
    expect(result.requiredChecks.status).toBe('unknown');
    expect(result.requiredChecks.checks).toEqual([]);
    expect(result.requiredChecks.missingOrFailed).toEqual([]);
    expect(result.requiredChecks.uncertain).toHaveLength(1);
    expect(result.requiredChecks.narrative).toMatch(/unavailable|uncertain/i);
    expect(result.requiredChecks.narrative).not.toMatch(/missing required check:/i);
  });

  it('reports complete empty rules as ready without altering summary flags', async () => {
    const decision = computeAgentDecision({ findings: [] });
    const workflow = deriveWorkflowState({
      decision,
      requiredSpecialists: ['security'],
      specialists: [{ agentId: 'security', required: true, status: 'completed' }],
      humanReviewRequested: true,
    });
    const summary = createShipReadySummary({ decision, workflow });
    const original = structuredClone(summary);
    const readers = makeReaders();

    const result = await explainShipReadyWithRequiredChecks(summary, binding, readers);
    expect(ShipReadyCheckExplanationSchema.parse(result)).toEqual(result);
    expect(result.summary).toEqual(original);
    expect(result.summary.state).toBe(original.state);
    expect(result.summary.blocking).toBe(original.blocking);
    expect(result.summary.requiresHuman).toBe(original.requiresHuman);
    expect(result.summary.coverage).toEqual(original.coverage);
    expect(result.requiredChecks.status).toBe('ready');
    expect(result.requiredChecks.checks).toEqual([]);
    expect(result.requiredChecks.missingOrFailed).toEqual([]);
    expect(result.requiredChecks.pending).toEqual([]);
    expect(result.requiredChecks.uncertain).toEqual([]);
    expect(result.requiredChecks.narrative).toContain('no required checks configured');
  });

  it('sanitizes markup, mentions, and code fences in check and ruleset names', async () => {
    const summary = makePassingSummary();
    const readers = makeReaders({
      readRules: vi.fn(async () => ({
        repositoryId: binding.repositoryId,
        baseBranch: binding.baseBranch,
        requirements: [
          {
            context: '<script>alert(1)</script> @person ci ```ts',
            integrationId: 10,
            rulesetId: 7,
            rulesetSourceType: '<img src=x>Repository',
            rulesetSource: 'org/repo @owner',
          },
        ],
      })),
    });

    const result = await explainShipReadyWithRequiredChecks(summary, binding, readers);
    expect(ShipReadyCheckExplanationSchema.parse(result)).toEqual(result);
    const serialized = JSON.stringify(result.requiredChecks);
    expect(serialized).not.toContain('<script>');
    expect(serialized).not.toContain('<img');
    expect(serialized).not.toContain('@person');
    expect(serialized).not.toContain('@owner');
    expect(serialized).not.toContain('```');
    expect(result.requiredChecks.checks[0]?.integrationId).toBe(10);
    expect(result.requiredChecks.checks[0]?.rulesetId).toBe(7);
  });

  it('rejects an invalid summary input without calling readers', async () => {
    const readers = makeReaders();
    const invalid = { ...makePassingSummary(), state: 'invalid_state' };
    await expect(
      explainShipReadyWithRequiredChecks(invalid as ShipReadySummary, binding, readers),
    ).rejects.toThrow();
    expect(readers.readBinding).not.toHaveBeenCalled();
    expect(readers.readRules).not.toHaveBeenCalled();
    expect(readers.readChecks).not.toHaveBeenCalled();
  });
});
