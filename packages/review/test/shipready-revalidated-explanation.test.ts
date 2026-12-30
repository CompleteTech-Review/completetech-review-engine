import { describe, expect, it, vi } from 'vitest';
import {
  computeAgentDecision,
  createShipReadySummary,
  deriveWorkflowState,
  type ShipReadySummary,
} from '@ctr/core';
import {
  explainShipReadyWithRequiredChecks,
  explainShipReadyWithRevalidatedRequiredChecks,
  ShipReadyCheckExplanationSchema,
} from '../src/shipready-check-explanation.js';
import type { BaseBranchRulesProjection, CheckInventory } from '../src/required-checks.js';
import type { ShipReadyCheckBinding } from '../src/shipready-check-snapshot.js';
import type { ShipReadyHeadRevalidationReaders } from '../src/shipready-head-revalidation.js';
import type {
  ShipReadyRuleRevalidationReaders,
  ShipReadyRuleSnapshot,
} from '../src/shipready-rule-revalidation.js';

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

function makePassingSummary(): ShipReadySummary {
  const decision = computeAgentDecision({ findings: [] });
  const workflow = deriveWorkflowState({
    decision,
    requiredSpecialists: ['security'],
    specialists: [{ agentId: 'security', required: true, status: 'completed' }],
  });
  return createShipReadySummary({ decision, workflow });
}

function rulesSnapshot(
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

function checksFor(runs: CheckInventory['runs'] = [verifyRun]): CheckInventory {
  return {
    installationId: binding.installationId,
    repositoryId: binding.repositoryId,
    headSha: binding.headSha,
    runs,
  };
}

function makeRuleReaders(
  overrides: Partial<ShipReadyRuleRevalidationReaders> = {},
): ShipReadyRuleRevalidationReaders {
  return {
    readBinding: vi.fn(overrides.readBinding ?? (async () => ({ ...binding }))),
    readRules: vi.fn(overrides.readRules ?? (async () => rulesSnapshot([verifyRequirement]))),
    readChecks: vi.fn(overrides.readChecks ?? (async () => checksFor())),
  };
}

function makeHeadReaders(
  requirements: BaseBranchRulesProjection['requirements'],
  runs: CheckInventory['runs'],
): ShipReadyHeadRevalidationReaders {
  return {
    readBinding: vi.fn(async () => ({ ...binding })),
    readRules: vi.fn(async () => ({
      repositoryId: binding.repositoryId,
      baseBranch: binding.baseBranch,
      requirements,
    })),
    readChecks: vi.fn(async () => checksFor(runs)),
  };
}

function expectUncertainWithoutStaleOrFabricatedBlockers(
  result: Awaited<ReturnType<typeof explainShipReadyWithRevalidatedRequiredChecks>>,
  originalSummary: ShipReadySummary,
) {
  expect(ShipReadyCheckExplanationSchema.parse(result)).toEqual(result);
  expect(result.summary).toEqual(originalSummary);
  expect(result.requiredChecks.status).toBe('unknown');
  expect(result.requiredChecks.checks).toEqual([]);
  expect(result.requiredChecks.missingOrFailed).toEqual([]);
  expect(result.requiredChecks.pending).toEqual([]);
  expect(result.requiredChecks.uncertain).toHaveLength(1);
  expect(result.requiredChecks.uncertain[0]).toMatch(/unavailable|binding changed|revalidation/i);
  expect(result.requiredChecks.narrative).toMatch(/unknown/i);
  expect(result.requiredChecks.narrative).toMatch(/unavailable|revalidation/i);
  expect(result.requiredChecks.narrative).not.toMatch(/\bready\b/i);
  expect(result.requiredChecks.narrative).not.toMatch(/\bpassed\b/i);
  expect(result.requiredChecks.narrative).not.toMatch(/\b0 missing\b/i);
  expect(result.requiredChecks.narrative).not.toMatch(/missing required check:/i);
}

describe('explainShipReadyWithRevalidatedRequiredChecks', () => {
  it('reports stable missing requirements as blocked without changing the summary decision', async () => {
    const summary = makePassingSummary();
    const original = structuredClone(summary);
    const readers = makeRuleReaders({
      readRules: vi.fn(async () => rulesSnapshot([verifyRequirement])),
      readChecks: vi.fn(async () => checksFor([])),
    });

    const result = await explainShipReadyWithRevalidatedRequiredChecks(summary, binding, readers);
    expect(ShipReadyCheckExplanationSchema.parse(result)).toEqual(result);
    expect(summary).toEqual(original);
    expect(result.summary).toEqual(original);
    expect(result.summary.state).toBe('approved');
    expect(result.summary.blocking).toBe(false);
    expect(result.summary.requiresHuman).toBe(false);
    expect(result.summary.coverage).toEqual(original.coverage);

    expect(result.requiredChecks.status).toBe('blocked');
    expect(result.requiredChecks.narrative).toBe('Required checks: blocked (1 missing).');
    expect(result.requiredChecks.missingOrFailed).toEqual([
      'missing required check: verify (integration 10, ruleset 3, Repository org/repo)',
    ]);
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

  it('accepts reordered equivalent rules and reports ready with unchanged summary', async () => {
    const summary = makePassingSummary();
    const original = structuredClone(summary);
    const readers = makeRuleReaders({
      readRules: vi
        .fn()
        .mockResolvedValueOnce(rulesSnapshot([verifyRequirement, lintRequirement]))
        .mockResolvedValueOnce(rulesSnapshot([lintRequirement, verifyRequirement])),
      readChecks: vi.fn(async () => checksFor([verifyRun, lintRun])),
    });

    const result = await explainShipReadyWithRevalidatedRequiredChecks(summary, binding, readers);
    expect(ShipReadyCheckExplanationSchema.parse(result)).toEqual(result);
    expect(result.summary).toEqual(original);
    expect(result.requiredChecks.status).toBe('ready');
    expect(result.requiredChecks.narrative).toBe('Required checks: ready (2 passed).');
    expect(result.requiredChecks.missingOrFailed).toEqual([]);
    expect(result.requiredChecks.pending).toEqual([]);
    expect(result.requiredChecks.uncertain).toEqual([]);
    expect(result.requiredChecks.checks).toEqual([
      { ...verifyRequirement, status: 'passed' },
      { ...lintRequirement, status: 'passed' },
    ]);
  });

  it('fails closed when integration requirements change during the check read', async () => {
    const summary = makePassingSummary();
    const original = structuredClone(summary);
    const readers = makeRuleReaders({
      readRules: vi
        .fn()
        .mockResolvedValueOnce(rulesSnapshot([verifyRequirement]))
        .mockResolvedValueOnce(rulesSnapshot([{ ...verifyRequirement, integrationId: 99 }])),
      readChecks: vi.fn(async () => checksFor([verifyRun])),
    });

    const result = await explainShipReadyWithRevalidatedRequiredChecks(summary, binding, readers);
    expectUncertainWithoutStaleOrFabricatedBlockers(result, original);
  });

  it('fails closed when a new requirement is added during the check read', async () => {
    const summary = makePassingSummary();
    const original = structuredClone(summary);
    const readers = makeRuleReaders({
      readRules: vi
        .fn()
        .mockResolvedValueOnce(rulesSnapshot([verifyRequirement]))
        .mockResolvedValueOnce(rulesSnapshot([verifyRequirement, lintRequirement])),
      readChecks: vi.fn(async () => checksFor([verifyRun])),
    });

    const result = await explainShipReadyWithRevalidatedRequiredChecks(summary, binding, readers);
    expectUncertainWithoutStaleOrFabricatedBlockers(result, original);
  });

  it('fails closed when the final rules read rejects or is partial', async () => {
    const summary = makePassingSummary();
    const original = structuredClone(summary);

    const rejectedReaders = makeRuleReaders({
      readRules: vi
        .fn()
        .mockResolvedValueOnce(rulesSnapshot([verifyRequirement]))
        .mockRejectedValueOnce(new Error('rules unavailable')),
      readChecks: vi.fn(async () => checksFor([verifyRun])),
    });
    const rejectedResult = await explainShipReadyWithRevalidatedRequiredChecks(
      summary,
      binding,
      rejectedReaders,
    );
    expectUncertainWithoutStaleOrFabricatedBlockers(rejectedResult, original);

    const partialReaders = makeRuleReaders({
      readRules: vi
        .fn()
        .mockResolvedValueOnce(rulesSnapshot([verifyRequirement]))
        .mockResolvedValueOnce({ complete: false }),
      readChecks: vi.fn(async () => checksFor([verifyRun])),
    });
    const partialResult = await explainShipReadyWithRevalidatedRequiredChecks(
      summary,
      binding,
      partialReaders,
    );
    expectUncertainWithoutStaleOrFabricatedBlockers(partialResult, original);
  });

  it('fails closed when the final binding read rejects', async () => {
    const summary = makePassingSummary();
    const original = structuredClone(summary);
    const readers = makeRuleReaders({
      readBinding: vi
        .fn()
        .mockResolvedValueOnce({ ...binding })
        .mockRejectedValueOnce(new Error('binding unavailable')),
      readChecks: vi.fn(async () => checksFor([verifyRun])),
    });

    const result = await explainShipReadyWithRevalidatedRequiredChecks(summary, binding, readers);
    expectUncertainWithoutStaleOrFabricatedBlockers(result, original);
  });

  it('fails closed when the head SHA changes during revalidation', async () => {
    const summary = makePassingSummary();
    const original = structuredClone(summary);
    const readers = makeRuleReaders({
      readBinding: vi
        .fn()
        .mockResolvedValueOnce({ ...binding })
        .mockResolvedValueOnce({ ...binding, headSha: 'b'.repeat(40) }),
      readChecks: vi.fn(async () => checksFor([verifyRun])),
    });

    const result = await explainShipReadyWithRevalidatedRequiredChecks(summary, binding, readers);
    expectUncertainWithoutStaleOrFabricatedBlockers(result, original);
  });

  it('sanitizes untrusted display text while preserving integration and ruleset ids', async () => {
    const summary = makePassingSummary();
    const readers = makeRuleReaders({
      readRules: vi.fn(async () =>
        rulesSnapshot([
          {
            context: '<script>alert(1)</script> @person ci ```ts',
            integrationId: 10,
            rulesetId: 7,
            rulesetSourceType: '<img src=x>Repository',
            rulesetSource: 'org/repo @owner',
          },
        ]),
      ),
      readChecks: vi.fn(async () => checksFor([])),
    });

    const result = await explainShipReadyWithRevalidatedRequiredChecks(summary, binding, readers);
    expect(ShipReadyCheckExplanationSchema.parse(result)).toEqual(result);
    const serialized = JSON.stringify(result.requiredChecks);
    expect(serialized).not.toContain('<script>');
    expect(serialized).not.toContain('<img');
    expect(serialized).not.toContain('@person');
    expect(serialized).not.toContain('@owner');
    expect(serialized).not.toContain('```');
    expect(result.requiredChecks.checks[0]?.integrationId).toBe(10);
    expect(result.requiredChecks.checks[0]?.rulesetId).toBe(7);
    expect(result.requiredChecks.missingOrFailed[0]).not.toContain('\n');
  });

  it('rejects an invalid summary input without calling any reader', async () => {
    const readers = makeRuleReaders();
    const invalid = { ...makePassingSummary(), state: 'invalid_state' };
    await expect(
      explainShipReadyWithRevalidatedRequiredChecks(invalid as ShipReadySummary, binding, readers),
    ).rejects.toThrow();
    expect(readers.readBinding).not.toHaveBeenCalled();
    expect(readers.readRules).not.toHaveBeenCalled();
    expect(readers.readChecks).not.toHaveBeenCalled();
  });

  it('matches explainShipReadyWithRequiredChecks output format on stable inputs', async () => {
    const summary = makePassingSummary();
    const requirements = [verifyRequirement, lintRequirement];
    const runs = [verifyRun];

    const fromHead = await explainShipReadyWithRequiredChecks(
      summary,
      binding,
      makeHeadReaders(requirements, runs),
    );
    const fromRules = await explainShipReadyWithRevalidatedRequiredChecks(
      summary,
      binding,
      makeRuleReaders({
        readRules: vi.fn(async () => rulesSnapshot(requirements)),
        readChecks: vi.fn(async () => checksFor(runs)),
      }),
    );

    expect(fromRules).toEqual(fromHead);
  });
});
