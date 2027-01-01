import { describe, expect, it, vi } from 'vitest';
import {
  computeAgentDecision,
  createShipReadySummary,
  deriveWorkflowState,
  type ShipReadySummary,
} from '@ctr/core';
import { explainShipReadyWithRequiredChecks } from '../src/shipready-check-explanation.js';
import type { BaseBranchRulesProjection, CheckInventory } from '../src/required-checks.js';
import type { ShipReadyCheckBinding } from '../src/shipready-check-snapshot.js';
import type { ShipReadyHeadRevalidationReaders } from '../src/shipready-head-revalidation.js';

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

function passingSummary(): ShipReadySummary {
  const decision = computeAgentDecision({ findings: [] });
  const workflow = deriveWorkflowState({
    decision,
    requiredSpecialists: ['security'],
    specialists: [{ agentId: 'security', required: true, status: 'completed' }],
  });
  return createShipReadySummary({ decision, workflow });
}

function makeRuns(count: number, target?: 'passed' | 'pending' | 'failed'): CheckInventory['runs'] {
  const runs: CheckInventory['runs'][number][] = Array.from(
    { length: count - (target ? 1 : 0) },
    (_, index) => ({
      id: index + 1,
      appId: index === 0 ? 20 : 30,
      name: index === 0 ? requirement.context : `unrelated-${index}`,
      headSha: binding.headSha,
      status: 'completed' as const,
      conclusion: 'success',
    }),
  );
  if (target) {
    runs.push({
      id: count,
      appId: requirement.integrationId,
      name: requirement.context,
      headSha: binding.headSha,
      status: target === 'pending' ? 'in_progress' : 'completed',
      conclusion: target === 'passed' ? 'success' : target === 'failed' ? 'failure' : null,
    });
  }
  return runs;
}

function makeReaders(runs: CheckInventory['runs']): ShipReadyHeadRevalidationReaders {
  const rules: BaseBranchRulesProjection = {
    repositoryId: binding.repositoryId,
    baseBranch: binding.baseBranch,
    requirements: [requirement],
  };
  return {
    readBinding: vi.fn(async () => binding),
    readRules: vi.fn(async () => rules),
    readChecks: vi.fn(async () => ({
      installationId: binding.installationId,
      repositoryId: binding.repositoryId,
      headSha: binding.headSha,
      runs,
    })),
  };
}

describe('ShipReady required-check inventory capacity', () => {
  it.each([999, 1000])(
    'assesses a final matching row in a %i-run inventory independent of order',
    async (count) => {
      for (const target of ['passed', 'pending', 'failed', undefined] as const) {
        const runs = makeRuns(count, target);
        const reversed = [...runs].reverse();
        const results = await Promise.all(
          [runs, reversed].map((orderedRuns) =>
            explainShipReadyWithRequiredChecks(passingSummary(), binding, makeReaders(orderedRuns)),
          ),
        );

        expect(results[0]?.requiredChecks).toEqual(results[1]?.requiredChecks);
        const checks = results[0]!.requiredChecks;
        if (target === undefined) {
          expect(checks.status).toBe('blocked');
          expect(checks.checks).toMatchObject([
            { context: 'verify', integrationId: 10, status: 'missing' },
          ]);
          expect(checks.missingOrFailed).toHaveLength(1);
          expect(checks.narrative).toContain('1 missing');
          expect(checks.narrative).not.toContain('uncertain');
        } else {
          const expectedStatus = target === 'passed' ? 'passed' : target;
          const overall =
            target === 'passed' ? 'ready' : target === 'pending' ? 'pending' : 'blocked';
          expect(checks.status).toBe(overall);
          expect(checks.checks).toMatchObject([
            { context: 'verify', integrationId: 10, status: expectedStatus },
          ]);
          expect(checks.narrative).toContain(
            target === 'pending' ? '1 pending' : target === 'failed' ? '1 failed' : '1 passed',
          );
          expect(checks.missingOrFailed).toHaveLength(target === 'failed' ? 1 : 0);
        }
        expect(checks.checks[0]).toMatchObject({
          rulesetId: 3,
          rulesetSourceType: 'Repository',
          rulesetSource: 'org/repo',
        });
      }
    },
  );

  it('reports unknown coverage for over-capacity, repeated boundary IDs, and a late wrong-head row', async () => {
    const overCapacity = makeRuns(1001, 'passed');
    const repeatedBoundaryId = [...makeRuns(999, 'passed')];
    repeatedBoundaryId[999] = { ...repeatedBoundaryId[999]!, id: repeatedBoundaryId[998]!.id };
    const lateWrongHead = [...makeRuns(999, 'passed')];
    lateWrongHead[999] = { ...lateWrongHead[999]!, headSha: 'b'.repeat(40) };

    for (const runs of [overCapacity, repeatedBoundaryId, lateWrongHead]) {
      const summary = passingSummary();
      const original = structuredClone(summary);
      const result = await explainShipReadyWithRequiredChecks(summary, binding, makeReaders(runs));
      expect(result.requiredChecks).toMatchObject({
        status: 'unknown',
        checks: [],
        missingOrFailed: [],
        pending: [],
        uncertain: [expect.stringContaining('missing checks cannot be determined')],
      });
      expect(result.requiredChecks.narrative).toContain('coverage is unavailable');
      expect(result.requiredChecks.narrative).not.toMatch(/\d+ missing|missing required check:/i);
      expect(result.summary).toEqual(original);
      expect(summary).toEqual(original);
    }
  });
});
