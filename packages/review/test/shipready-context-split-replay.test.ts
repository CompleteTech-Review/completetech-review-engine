import { describe, expect, it, vi } from 'vitest';
import {
  computeAgentDecision,
  createShipReadySummary,
  deriveWorkflowState,
  type ShipReadySummary,
} from '@ctr/core';
import type { BaseBranchRulesProjection, CheckInventory } from '../src/required-checks.js';
import {
  explainShipReadyWithRequiredChecks,
  ShipReadyCheckExplanationSchema,
  type ShipReadyCheckEntry,
} from '../src/shipready-check-explanation.js';
import {
  assessRequiredChecksFromReaders,
  type ShipReadyCheckBinding,
} from '../src/shipready-check-snapshot.js';
import {
  assessRequiredChecksWithRuleRevalidation,
  type ShipReadyRuleRevalidationReaders,
} from '../src/shipready-rule-revalidation.js';

type Requirement = BaseBranchRulesProjection['requirements'][number];
type Run = CheckInventory['runs'][number];
type CheckStatus = 'passed' | 'failed' | 'pending' | 'missing' | 'unknown';
type OverallStatus = 'ready' | 'blocked' | 'pending' | 'unknown';
type PhaseId = 'unrestricted' | 'split' | 'collapsed';

type ExpectedCheck = Readonly<{
  requirement: Requirement;
  status: CheckStatus;
}>;

type ExpectedPhaseResult = Readonly<{
  status: OverallStatus;
  checks: readonly ExpectedCheck[];
}>;

type Scenario = Readonly<{
  id: string;
  description: string;
  runs: readonly Run[];
  expected: Record<PhaseId, ExpectedPhaseResult>;
}>;

const headSha = 'c'.repeat(40);
const binding: ShipReadyCheckBinding = {
  installationId: 71,
  repositoryId: 4201,
  baseBranch: 'main',
  headSha,
};

const context = 'ci/verify';

const unrestrictedReq: Requirement = {
  context,
  integrationId: null,
  rulesetId: 101,
  rulesetSourceType: 'Organization',
  rulesetSource: 'example-org',
};

const appAReq: Requirement = {
  context,
  integrationId: 501,
  rulesetId: 102,
  rulesetSourceType: 'Repository',
  rulesetSource: 'example-org/service-a',
};

const appBReq: Requirement = {
  context,
  integrationId: 502,
  rulesetId: 103,
  rulesetSourceType: 'Repository',
  rulesetSource: 'example-org/service-a',
};

const phases: readonly { id: PhaseId; requirements: readonly Requirement[] }[] = [
  { id: 'unrestricted', requirements: [unrestrictedReq] },
  { id: 'split', requirements: [appAReq, appBReq] },
  { id: 'collapsed', requirements: [unrestrictedReq] },
];

const appAPass: Run = {
  id: 1,
  appId: 501,
  name: context,
  headSha,
  status: 'completed',
  conclusion: 'success',
};

const appBFail: Run = {
  id: 2,
  appId: 502,
  name: context,
  headSha,
  status: 'completed',
  conclusion: 'failure',
};

const appBPass: Run = {
  id: 3,
  appId: 502,
  name: context,
  headSha,
  status: 'completed',
  conclusion: 'success',
};

const unrelatedPass: Run = {
  id: 4,
  appId: 999,
  name: context,
  headSha,
  status: 'completed',
  conclusion: 'success',
};

// Hand-labeled independent oracle for every scenario and lifecycle phase.
const scenarios: readonly Scenario[] = [
  {
    id: 'apps-disagree',
    description: 'App 501 succeeds while app 502 fails on the shared check context.',
    runs: [appAPass, appBFail],
    expected: {
      unrestricted: {
        status: 'unknown',
        checks: [{ requirement: unrestrictedReq, status: 'unknown' }],
      },
      split: {
        status: 'blocked',
        checks: [
          { requirement: appAReq, status: 'passed' },
          { requirement: appBReq, status: 'failed' },
        ],
      },
      collapsed: {
        status: 'unknown',
        checks: [{ requirement: unrestrictedReq, status: 'unknown' }],
      },
    },
  },
  {
    id: 'one-app-disappears',
    description: 'App 501 succeeds while app 502 produces no run on the head SHA.',
    runs: [appAPass],
    expected: {
      unrestricted: {
        status: 'ready',
        checks: [{ requirement: unrestrictedReq, status: 'passed' }],
      },
      split: {
        status: 'blocked',
        checks: [
          { requirement: appAReq, status: 'passed' },
          { requirement: appBReq, status: 'missing' },
        ],
      },
      collapsed: {
        status: 'ready',
        checks: [{ requirement: unrestrictedReq, status: 'passed' }],
      },
    },
  },
  {
    id: 'both-pass',
    description: 'Both pinned apps (501 and 502) complete with success.',
    runs: [appAPass, appBPass],
    expected: {
      unrestricted: {
        status: 'ready',
        checks: [{ requirement: unrestrictedReq, status: 'passed' }],
      },
      split: {
        status: 'ready',
        checks: [
          { requirement: appAReq, status: 'passed' },
          { requirement: appBReq, status: 'passed' },
        ],
      },
      collapsed: {
        status: 'ready',
        checks: [{ requirement: unrestrictedReq, status: 'passed' }],
      },
    },
  },
  {
    id: 'unrelated-app-only-success',
    description: 'Only unrelated app 999 reports success for the shared context.',
    runs: [unrelatedPass],
    expected: {
      unrestricted: {
        status: 'ready',
        checks: [{ requirement: unrestrictedReq, status: 'passed' }],
      },
      split: {
        status: 'blocked',
        checks: [
          { requirement: appAReq, status: 'missing' },
          { requirement: appBReq, status: 'missing' },
        ],
      },
      collapsed: {
        status: 'ready',
        checks: [{ requirement: unrestrictedReq, status: 'passed' }],
      },
    },
  },
];

function requirementKey(entry: Requirement): string {
  return JSON.stringify([
    entry.context,
    entry.integrationId,
    entry.rulesetId,
    entry.rulesetSourceType,
    entry.rulesetSource,
  ]);
}

function normalizeChecks(checks: readonly ExpectedCheck[]) {
  return checks
    .map(({ requirement, status }) => ({
      key: requirementKey(requirement),
      requirement,
      status,
    }))
    .sort((left, right) => left.key.localeCompare(right.key));
}

function normalizeExplanationChecks(checks: readonly ShipReadyCheckEntry[]) {
  return normalizeChecks(
    checks.map((item) => ({
      requirement: {
        context: item.context,
        integrationId: item.integrationId,
        rulesetId: item.rulesetId,
        rulesetSourceType: item.rulesetSourceType,
        rulesetSource: item.rulesetSource,
      },
      status: item.status,
    })),
  );
}

function makeRules(requirements: readonly Requirement[]): BaseBranchRulesProjection {
  return {
    repositoryId: binding.repositoryId,
    baseBranch: binding.baseBranch,
    requirements,
  };
}

function makeInventory(runs: readonly Run[]): CheckInventory {
  return {
    installationId: binding.installationId,
    repositoryId: binding.repositoryId,
    headSha: binding.headSha,
    runs,
  };
}

function makePassingSummary(): ShipReadySummary {
  const decision = computeAgentDecision({ findings: [] });
  const workflow = deriveWorkflowState({
    decision,
    requiredSpecialists: ['security'],
    specialists: [{ agentId: 'security', required: true, status: 'completed' }],
  });
  return createShipReadySummary({ decision, workflow });
}

function formatExpectedEntry(entry: ExpectedCheck): string {
  const integration =
    entry.requirement.integrationId === null
      ? 'any integration'
      : `integration ${entry.requirement.integrationId}`;
  return `${entry.status} required check: ${entry.requirement.context} (${integration}, ruleset ${entry.requirement.rulesetId}, ${entry.requirement.rulesetSourceType} ${entry.requirement.rulesetSource})`;
}

function makeRevalidationReaders(
  before: readonly Requirement[],
  after: readonly Requirement[],
  runs: readonly Run[],
): ShipReadyRuleRevalidationReaders {
  let rulesReads = 0;
  return {
    readBinding: vi.fn(async () => ({ ...binding })),
    readRules: vi.fn(async () => {
      rulesReads += 1;
      return {
        complete: true as const,
        value: makeRules(rulesReads === 1 ? before : after),
      };
    }),
    readChecks: vi.fn(async () => makeInventory(runs)),
  };
}

describe('ShipReady context split and collapse replay', () => {
  it.each(scenarios)(
    '$id replays unrestricted -> split -> collapsed with constant head and base',
    async (scenario) => {
      const readRules = vi.fn();
      const readChecks = vi.fn(async (_sha: string) => makeInventory(scenario.runs));
      const summary = makePassingSummary();
      const originalSummary = structuredClone(summary);

      const results = [];
      for (const phase of phases) {
        readRules.mockResolvedValueOnce(makeRules(phase.requirements));
        const snapshotResult = await assessRequiredChecksFromReaders(binding, {
          readRules,
          readChecks,
        });
        const expected = scenario.expected[phase.id];

        expect(snapshotResult.status).toBe(expected.status);
        expect(normalizeChecks(snapshotResult.checks)).toEqual(normalizeChecks(expected.checks));

        const revalidationReaders = makeRevalidationReaders(
          phase.requirements,
          phase.requirements,
          scenario.runs,
        );
        const revalidated = await assessRequiredChecksWithRuleRevalidation(
          binding,
          revalidationReaders,
        );
        expect(revalidated.status).toBe(expected.status);
        expect(normalizeChecks(revalidated.checks)).toEqual(normalizeChecks(expected.checks));
        expect(revalidationReaders.readBinding).toHaveBeenCalledTimes(2);
        expect(revalidationReaders.readRules).toHaveBeenCalledTimes(2);
        expect(revalidationReaders.readChecks).toHaveBeenCalledTimes(1);

        const explanation = await explainShipReadyWithRequiredChecks(summary, binding, {
          readBinding: async () => ({ ...binding }),
          readRules: async () => makeRules(phase.requirements),
          readChecks: async () => makeInventory(scenario.runs),
        });
        expect(ShipReadyCheckExplanationSchema.parse(explanation)).toEqual(explanation);
        expect(explanation.summary).toEqual(originalSummary);
        expect(explanation.requiredChecks.status).toBe(expected.status);
        expect(normalizeExplanationChecks(explanation.requiredChecks.checks)).toEqual(
          normalizeChecks(expected.checks),
        );
        expect(explanation.requiredChecks.missingOrFailed.sort()).toEqual(
          expected.checks
            .filter((entry) => entry.status === 'missing' || entry.status === 'failed')
            .map(formatExpectedEntry)
            .sort(),
        );
        expect(explanation.requiredChecks.uncertain.sort()).toEqual(
          expected.checks
            .filter((entry) => entry.status === 'unknown')
            .map(formatExpectedEntry)
            .sort(),
        );
        expect(explanation.requiredChecks.pending).toEqual([]);

        results.push(snapshotResult);
      }

      // Return to unrestricted matches the initial unrestricted assessment.
      expect(results[2]).toEqual(results[0]);
      // Every phase queried the exact same repository, base branch, and head SHA.
      expect(readRules.mock.calls.map(([arg]) => arg)).toEqual([
        { repositoryId: binding.repositoryId, baseBranch: binding.baseBranch },
        { repositoryId: binding.repositoryId, baseBranch: binding.baseBranch },
        { repositoryId: binding.repositoryId, baseBranch: binding.baseBranch },
      ]);
      expect(readChecks.mock.calls).toEqual([[headSha], [headSha], [headSha]]);
    },
  );

  it('retains exact ruleset and app identities in explanations across reordered rules and runs', async () => {
    const summary = makePassingSummary();
    const reversedSplit: readonly Requirement[] = [appBReq, appAReq];

    for (const scenario of scenarios) {
      const reversedRuns = [...scenario.runs].reverse();
      const expected = scenario.expected.split;

      const explanation = await explainShipReadyWithRequiredChecks(summary, binding, {
        readBinding: async () => ({ ...binding }),
        readRules: async () => makeRules(reversedSplit),
        readChecks: async () => makeInventory(reversedRuns),
      });

      expect(explanation.requiredChecks.status).toBe(expected.status);
      expect(explanation.requiredChecks.checks.map((entry) => entry.rulesetId)).toEqual([103, 102]);
      expect(explanation.requiredChecks.checks.map((entry) => entry.integrationId)).toEqual([
        502, 501,
      ]);
      expect(normalizeExplanationChecks(explanation.requiredChecks.checks)).toEqual(
        normalizeChecks(expected.checks),
      );
      expect(explanation.requiredChecks.missingOrFailed.sort()).toEqual(
        expected.checks
          .filter((entry) => entry.status === 'missing' || entry.status === 'failed')
          .map(formatExpectedEntry)
          .sort(),
      );
      expect(explanation.requiredChecks.uncertain).toEqual([]);
    }
  });

  it('considers all matching runs when collapsing back to an unrestricted requirement', async () => {
    const runOrders: readonly (readonly Run[])[] = [
      [appAPass, appBFail],
      [appBFail, appAPass],
      [unrelatedPass, appAPass, appBFail],
      [appBFail, unrelatedPass, appAPass],
    ];
    const summary = makePassingSummary();

    for (const runs of runOrders) {
      const result = await assessRequiredChecksFromReaders(binding, {
        readRules: async () => makeRules([unrestrictedReq]),
        readChecks: async () => makeInventory(runs),
      });
      expect(result.status).toBe('unknown');
      expect(result.checks).toEqual([{ requirement: unrestrictedReq, status: 'unknown' }]);

      const explanation = await explainShipReadyWithRequiredChecks(summary, binding, {
        readBinding: async () => ({ ...binding }),
        readRules: async () => makeRules([unrestrictedReq]),
        readChecks: async () => makeInventory(runs),
      });
      expect(explanation.requiredChecks.status).toBe('unknown');
      expect(explanation.requiredChecks.uncertain).toEqual([
        formatExpectedEntry({ requirement: unrestrictedReq, status: 'unknown' }),
      ]);
      expect(explanation.requiredChecks.missingOrFailed).toEqual([]);
    }
  });

  it('fails closed to unknown if rules split or collapse between revalidation reads', async () => {
    const transitions: readonly {
      name: string;
      before: readonly Requirement[];
      after: readonly Requirement[];
      runs: readonly Run[];
    }[] = [
      {
        name: 'unrestricted-to-split',
        before: [unrestrictedReq],
        after: [appAReq, appBReq],
        runs: [appAPass, appBPass],
      },
      {
        name: 'split-to-unrestricted',
        before: [appAReq, appBReq],
        after: [unrestrictedReq],
        runs: [appAPass, appBPass],
      },
    ];

    for (const transition of transitions) {
      const readers = makeRevalidationReaders(transition.before, transition.after, transition.runs);
      const result = await assessRequiredChecksWithRuleRevalidation(binding, readers);
      expect(result.status, transition.name).toBe('unknown');
      expect(result.checks, transition.name).toEqual([]);
    }
  });
});
