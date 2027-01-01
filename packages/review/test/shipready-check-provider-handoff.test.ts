import { describe, expect, it, vi } from 'vitest';
import { computeAgentDecision, createShipReadySummary, deriveWorkflowState } from '@ctr/core';
import {
  explainShipReadyWithRequiredChecks,
  ShipReadyCheckExplanationSchema,
} from '../src/shipready-check-explanation.js';
import type { BaseBranchRulesProjection, CheckInventory } from '../src/required-checks.js';
import type { ShipReadyCheckBinding } from '../src/shipready-check-snapshot.js';
import type { ShipReadyHeadRevalidationReaders } from '../src/shipready-head-revalidation.js';
import {
  assessRequiredChecksWithRuleRevalidation,
  type ShipReadyRuleRevalidationReaders,
  type ShipReadyRuleSnapshot,
} from '../src/shipready-rule-revalidation.js';

const binding: ShipReadyCheckBinding = {
  installationId: 1,
  repositoryId: 2,
  baseBranch: 'main',
  headSha: 'a'.repeat(40),
};

const anyProducer = {
  context: 'verify',
  integrationId: null,
  rulesetId: 3,
  rulesetSourceType: 'Repository',
  rulesetSource: 'org/repo',
};
const pinnedProducer = {
  ...anyProducer,
  integrationId: 20,
  rulesetId: 4,
};
const independent = {
  context: 'lint',
  integrationId: 30,
  rulesetId: 8,
  rulesetSourceType: 'Organization',
  rulesetSource: 'org',
};

const run = (
  id: number,
  appId: number,
  name: string,
  status: 'completed' | 'in_progress',
  conclusion: string | null,
) => ({ id, appId, name, headSha: binding.headSha, status, conclusion });

const previousProducer = run(1, 10, 'verify', 'completed', 'success');
const controlRun = run(2, 30, 'lint', 'completed', 'success');
const pendingProducer = run(3, 20, 'verify', 'in_progress', null);
const terminalProducer = run(4, 20, 'verify', 'completed', 'success');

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

function checksSnapshot(runs: CheckInventory['runs']): CheckInventory {
  return {
    installationId: binding.installationId,
    repositoryId: binding.repositoryId,
    headSha: binding.headSha,
    runs,
  };
}

function summary() {
  const decision = computeAgentDecision({ findings: [] });
  const workflow = deriveWorkflowState({
    decision,
    requiredSpecialists: ['security'],
    specialists: [{ agentId: 'security', required: true, status: 'completed' }],
  });
  return createShipReadySummary({ decision, workflow });
}

function readers(
  snapshots: readonly ShipReadyRuleSnapshot[],
  checks: CheckInventory,
): ShipReadyRuleRevalidationReaders {
  let rulesRead = 0;
  const readRules = vi.fn(async () => {
    const snapshot = snapshots[Math.min(rulesRead, snapshots.length - 1)];
    rulesRead += 1;
    if (!snapshot) throw new Error('missing synthetic rules snapshot');
    return structuredClone(snapshot);
  });

  return {
    readBinding: vi.fn(async () => ({ ...binding })),
    readRules,
    readChecks: vi.fn(async () => structuredClone(checks)),
  };
}

function makeExplanationReaders(
  requirements: BaseBranchRulesProjection['requirements'],
  checks: CheckInventory,
  readBinding: () => Promise<ShipReadyCheckBinding> = async () => ({ ...binding }),
): ShipReadyHeadRevalidationReaders {
  return {
    readBinding: vi.fn(readBinding),
    readRules: vi.fn(async () => ({
      repositoryId: binding.repositoryId,
      baseBranch: binding.baseBranch,
      requirements: structuredClone(requirements),
    })),
    readChecks: vi.fn(async () => structuredClone(checks)),
  };
}

describe('ShipReady required check producer handoff', () => {
  it('replays stable any-producer and pinned-producer observations with provenance', async () => {
    const observations = [
      {
        label: 'previous producer passes while any producer is accepted',
        requirement: anyProducer,
        runs: [previousProducer, controlRun],
        status: 'ready',
        producerStatus: 'passed',
      },
      {
        label: 'previous producer no longer satisfies the pinned rule',
        requirement: pinnedProducer,
        runs: [previousProducer, controlRun],
        status: 'blocked',
        producerStatus: 'missing',
      },
      {
        label: 'new producer has a pending run',
        requirement: pinnedProducer,
        runs: [previousProducer, pendingProducer, controlRun],
        status: 'pending',
        producerStatus: 'pending',
      },
      {
        label: 'new producer reaches a successful terminal result',
        requirement: pinnedProducer,
        runs: [previousProducer, terminalProducer, controlRun],
        status: 'ready',
        producerStatus: 'passed',
      },
    ] as const;

    for (const observation of observations) {
      const requirements = [observation.requirement, independent];
      const snapshot = rulesSnapshot(requirements);
      const inventory = checksSnapshot(observation.runs);
      const ruleReaders = readers([snapshot, snapshot], inventory);
      const assessment = await assessRequiredChecksWithRuleRevalidation(binding, ruleReaders);
      expect(assessment.status, observation.label).toBe(observation.status);
      expect(assessment.checks.map(({ requirement, status }) => ({ requirement, status }))).toEqual(
        [
          { requirement: observation.requirement, status: observation.producerStatus },
          { requirement: independent, status: 'passed' },
        ],
      );
      expect(ruleReaders.readRules).toHaveBeenCalledTimes(2);

      const explanationReaders = makeExplanationReaders(requirements, inventory);
      const explanation = await explainShipReadyWithRequiredChecks(
        summary(),
        binding,
        explanationReaders,
      );
      expect(ShipReadyCheckExplanationSchema.parse(explanation)).toEqual(explanation);
      expect(explanation.requiredChecks.status, observation.label).toBe(observation.status);
      expect(explanation.requiredChecks.checks).toEqual([
        { ...observation.requirement, status: observation.producerStatus },
        { ...independent, status: 'passed' },
      ]);
      expect(
        explanation.requiredChecks.checks.map(({ integrationId, rulesetId }) => [
          integrationId,
          rulesetId,
        ]),
      ).toEqual([
        [observation.requirement.integrationId, observation.requirement.rulesetId],
        [independent.integrationId, independent.rulesetId],
      ]);
    }
  });

  it('returns the existing unavailable explanation when the rule changes between reads', async () => {
    const driftReaders = readers(
      [
        rulesSnapshot([anyProducer, independent]),
        rulesSnapshot([{ ...pinnedProducer, rulesetSource: 'org/changed' }, independent]),
      ],
      checksSnapshot([previousProducer, controlRun]),
    );
    const assessment = await assessRequiredChecksWithRuleRevalidation(binding, driftReaders);
    expect(assessment).toEqual({ status: 'unknown', checks: [] });
    expect(driftReaders.readRules).toHaveBeenCalledTimes(2);

    const unavailableBinding = { ...binding, headSha: 'b'.repeat(40) };
    const explanationReader = makeExplanationReaders(
      [pinnedProducer, independent],
      checksSnapshot([previousProducer, controlRun]),
      vi
        .fn<() => Promise<ShipReadyCheckBinding>>()
        .mockResolvedValueOnce({ ...binding })
        .mockResolvedValueOnce(unavailableBinding),
    );
    const explanation = await explainShipReadyWithRequiredChecks(
      summary(),
      binding,
      explanationReader,
    );
    expect(ShipReadyCheckExplanationSchema.parse(explanation)).toEqual(explanation);
    expect(explanation.requiredChecks).toEqual({
      status: 'unknown',
      narrative:
        'Required checks: unknown (Required check coverage is unavailable or binding changed during revalidation; missing checks cannot be determined.)',
      missingOrFailed: [],
      pending: [],
      uncertain: [
        'Required check coverage is unavailable or binding changed during revalidation; missing checks cannot be determined.',
      ],
      checks: [],
    });
    expect(explanationReader.readBinding).toHaveBeenCalledTimes(2);
  });
});
