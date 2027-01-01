import { describe, expect, it, vi } from 'vitest';
import { computeAgentDecision, createShipReadySummary, deriveWorkflowState } from '@ctr/core';
import {
  explainShipReadyWithRequiredChecksAndRuleRevalidation,
  ShipReadyCheckExplanationSchema,
} from '../src/shipready-check-explanation.js';
import type { BaseBranchRulesProjection } from '../src/required-checks.js';
import type { ShipReadyCheckBinding } from '../src/shipready-check-snapshot.js';
import type { ShipReadyRuleRevalidationReaders } from '../src/shipready-rule-revalidation.js';

const binding: ShipReadyCheckBinding = {
  installationId: 1,
  repositoryId: 2,
  baseBranch: 'main',
  headSha: 'a'.repeat(40),
};

const requirement = (context: string, integrationId: number, rulesetId = 3) => ({
  context,
  integrationId,
  rulesetId,
  rulesetSourceType: 'Repository',
  rulesetSource: 'org/repo',
});

function makeSummary() {
  const decision = computeAgentDecision({ findings: [] });
  const workflow = deriveWorkflowState({
    decision,
    requiredSpecialists: ['security'],
    specialists: [{ agentId: 'security', required: true, status: 'completed' }],
  });
  return createShipReadySummary({ decision, workflow });
}

function makeReaders(
  readRules: ShipReadyRuleRevalidationReaders['readRules'],
  readChecks: ShipReadyRuleRevalidationReaders['readChecks'] = async () => ({
    installationId: binding.installationId,
    repositoryId: binding.repositoryId,
    headSha: binding.headSha,
    runs: [],
  }),
): ShipReadyRuleRevalidationReaders {
  return {
    readBinding: vi.fn(async () => binding),
    readRules: vi.fn(readRules),
    readChecks: vi.fn(readChecks),
  };
}

const projection = (...requirements: BaseBranchRulesProjection['requirements']) => ({
  repositoryId: binding.repositoryId,
  baseBranch: binding.baseBranch,
  requirements,
});

describe('explainShipReadyWithRequiredChecksAndRuleRevalidation', () => {
  it.each([
    ['added', [requirement('verify', 10)], [requirement('verify', 10), requirement('lint', 20)]],
    ['retired', [requirement('verify', 10), requirement('lint', 20)], [requirement('verify', 10)]],
    ['rebound', [requirement('verify', 10)], [requirement('verify', 20)]],
  ])(
    'reports unknown coverage when a required check is %s during inventory collection',
    async (_change, before, after) => {
      let rulesRead = 0;
      const readers = makeReaders(async () => {
        rulesRead += 1;
        return { complete: true, value: projection(...(rulesRead === 1 ? before : after)) };
      });

      const result = await explainShipReadyWithRequiredChecksAndRuleRevalidation(
        makeSummary(),
        binding,
        readers,
      );

      expect(result.requiredChecks.status).toBe('unknown');
      expect(result.requiredChecks.checks).toEqual([]);
      expect(result.requiredChecks.missingOrFailed).toEqual([]);
      expect(result.requiredChecks.uncertain).toHaveLength(1);
      expect(result.requiredChecks.narrative).toContain('coverage is unavailable');
      expect(readers.readChecks).toHaveBeenCalledOnce();
    },
  );

  it('keeps exact missing and failed blockers for a stable reordered ruleset, including duplicate context names', async () => {
    const first = [requirement('ci', 10), requirement('ci', 20), requirement('lint', 30)];
    const reordered = [requirement('lint', 30), requirement('ci', 20), requirement('ci', 10)];
    let rulesRead = 0;
    const readers = makeReaders(
      async () => ({
        complete: true,
        value: projection(...(++rulesRead === 1 ? first : reordered)),
      }),
      async () => ({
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
        ],
      }),
    );

    const summary = makeSummary();
    const original = structuredClone(summary);
    const result = await explainShipReadyWithRequiredChecksAndRuleRevalidation(
      summary,
      binding,
      readers,
    );

    expect(ShipReadyCheckExplanationSchema.parse(result)).toEqual(result);
    expect(result.summary).toEqual(original);
    expect(result.requiredChecks.status).toBe('blocked');
    expect(
      result.requiredChecks.checks.map(({ context, integrationId, status }) => [
        context,
        integrationId,
        status,
      ]),
    ).toEqual([
      ['ci', 10, 'failed'],
      ['ci', 20, 'missing'],
      ['lint', 30, 'missing'],
    ]);
    expect(result.requiredChecks.missingOrFailed).toHaveLength(3);
    expect(result.requiredChecks.missingOrFailed[0]).toContain('integration 10');
    expect(result.requiredChecks.missingOrFailed[1]).toContain('integration 20');
    expect(result.requiredChecks.missingOrFailed[2]).toContain('lint');
  });

  it('reports incomplete rule coverage as unknown without invented missing checks', async () => {
    const readers = makeReaders(async () => ({ complete: false }));
    const result = await explainShipReadyWithRequiredChecksAndRuleRevalidation(
      makeSummary(),
      binding,
      readers,
    );

    expect(result.requiredChecks.status).toBe('unknown');
    expect(result.requiredChecks.checks).toEqual([]);
    expect(result.requiredChecks.missingOrFailed).toEqual([]);
    expect(result.requiredChecks.uncertain).toHaveLength(1);
    expect(readers.readChecks).not.toHaveBeenCalled();
  });

  it('validates the summary before invoking any readers', async () => {
    const readers = makeReaders(async () => ({ complete: true, value: projection() }));
    const invalid = { ...makeSummary(), state: 'invalid' };

    await expect(
      explainShipReadyWithRequiredChecksAndRuleRevalidation(invalid as never, binding, readers),
    ).rejects.toThrow();
    expect(readers.readBinding).not.toHaveBeenCalled();
    expect(readers.readRules).not.toHaveBeenCalled();
    expect(readers.readChecks).not.toHaveBeenCalled();
  });
});
