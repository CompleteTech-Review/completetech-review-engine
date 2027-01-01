import { describe, expect, it, vi } from 'vitest';
import { computeAgentDecision, createShipReadySummary, deriveWorkflowState } from '@ctr/core';
import { explainShipReadyWithRequiredChecks } from '../src/shipready-check-explanation.js';
import type { BaseBranchRulesProjection, CheckInventory } from '../src/required-checks.js';
import type { ShipReadyCheckBinding } from '../src/shipready-check-snapshot.js';
import type { ShipReadyHeadRevalidationReaders } from '../src/shipready-head-revalidation.js';

const binding: ShipReadyCheckBinding = {
  installationId: 7,
  repositoryId: 42,
  baseBranch: 'main',
  headSha: 'a'.repeat(40),
};

const requirements: BaseBranchRulesProjection['requirements'] = [
  {
    context: 'Build',
    integrationId: 101,
    rulesetId: 11,
    rulesetSourceType: 'Repository',
    rulesetSource: 'example/project',
  },
  {
    context: 'Deploy',
    integrationId: 202,
    rulesetId: 12,
    rulesetSourceType: 'Organization',
    rulesetSource: 'example',
  },
];

const summary = createShipReadySummary({
  decision: computeAgentDecision({ findings: [] }),
  workflow: deriveWorkflowState({
    decision: computeAgentDecision({ findings: [] }),
    requiredSpecialists: ['security'],
    specialists: [{ agentId: 'security', required: true, status: 'completed' }],
  }),
});

type Run = CheckInventory['runs'][number];
type CheckStatus = 'passed' | 'failed' | 'pending' | 'missing' | 'unknown';
type OverallStatus = 'ready' | 'blocked' | 'pending' | 'unknown';

function run(
  id: number,
  name: string,
  appId: number,
  status: Run['status'],
  conclusion: string | null,
): Run {
  return { id, name, appId, status, conclusion, headSha: binding.headSha };
}

function expectedCheck(
  context: string,
  integrationId: number,
  rulesetId: number,
  sourceType: string,
  source: string,
  status: CheckStatus,
) {
  return {
    context,
    integrationId,
    rulesetId,
    rulesetSourceType: sourceType,
    rulesetSource: source,
    status,
  };
}

const buildPassed = expectedCheck('Build', 101, 11, 'Repository', 'example/project', 'passed');
const buildFailed = expectedCheck('Build', 101, 11, 'Repository', 'example/project', 'failed');
const buildPending = expectedCheck('Build', 101, 11, 'Repository', 'example/project', 'pending');
const buildUnknown = expectedCheck('Build', 101, 11, 'Repository', 'example/project', 'unknown');
const deployPassed = expectedCheck('Deploy', 202, 12, 'Organization', 'example', 'passed');

const policyRows = [
  {
    label: 'queued',
    runStatus: 'queued',
    conclusion: null,
    check: 'pending',
    overall: 'pending',
    missing: [],
    pending: [
      'pending required check: Build (integration 101, ruleset 11, Repository example/project)',
    ],
    uncertain: [],
    narrative: 'Required checks: pending (1 pending).',
  },
  {
    label: 'in_progress',
    runStatus: 'in_progress',
    conclusion: null,
    check: 'pending',
    overall: 'pending',
    missing: [],
    pending: [
      'pending required check: Build (integration 101, ruleset 11, Repository example/project)',
    ],
    uncertain: [],
    narrative: 'Required checks: pending (1 pending).',
  },
  {
    label: 'waiting',
    runStatus: 'waiting',
    conclusion: null,
    check: 'pending',
    overall: 'pending',
    missing: [],
    pending: [
      'pending required check: Build (integration 101, ruleset 11, Repository example/project)',
    ],
    uncertain: [],
    narrative: 'Required checks: pending (1 pending).',
  },
  {
    label: 'requested',
    runStatus: 'requested',
    conclusion: null,
    check: 'pending',
    overall: 'pending',
    missing: [],
    pending: [
      'pending required check: Build (integration 101, ruleset 11, Repository example/project)',
    ],
    uncertain: [],
    narrative: 'Required checks: pending (1 pending).',
  },
  {
    label: 'pending',
    runStatus: 'pending',
    conclusion: null,
    check: 'pending',
    overall: 'pending',
    missing: [],
    pending: [
      'pending required check: Build (integration 101, ruleset 11, Repository example/project)',
    ],
    uncertain: [],
    narrative: 'Required checks: pending (1 pending).',
  },
  {
    label: 'success',
    runStatus: 'completed',
    conclusion: 'success',
    check: 'passed',
    overall: 'ready',
    missing: [],
    pending: [],
    uncertain: [],
    narrative: 'Required checks: ready (2 passed).',
  },
  {
    label: 'neutral',
    runStatus: 'completed',
    conclusion: 'neutral',
    check: 'passed',
    overall: 'ready',
    missing: [],
    pending: [],
    uncertain: [],
    narrative: 'Required checks: ready (2 passed).',
  },
  {
    label: 'skipped',
    runStatus: 'completed',
    conclusion: 'skipped',
    check: 'passed',
    overall: 'ready',
    missing: [],
    pending: [],
    uncertain: [],
    narrative: 'Required checks: ready (2 passed).',
  },
  {
    label: 'failure',
    runStatus: 'completed',
    conclusion: 'failure',
    check: 'failed',
    overall: 'blocked',
    missing: [
      'failed required check: Build (integration 101, ruleset 11, Repository example/project)',
    ],
    pending: [],
    uncertain: [],
    narrative: 'Required checks: blocked (1 failed).',
  },
  {
    label: 'timed_out',
    runStatus: 'completed',
    conclusion: 'timed_out',
    check: 'failed',
    overall: 'blocked',
    missing: [
      'failed required check: Build (integration 101, ruleset 11, Repository example/project)',
    ],
    pending: [],
    uncertain: [],
    narrative: 'Required checks: blocked (1 failed).',
  },
  {
    label: 'cancelled',
    runStatus: 'completed',
    conclusion: 'cancelled',
    check: 'failed',
    overall: 'blocked',
    missing: [
      'failed required check: Build (integration 101, ruleset 11, Repository example/project)',
    ],
    pending: [],
    uncertain: [],
    narrative: 'Required checks: blocked (1 failed).',
  },
  {
    label: 'action_required',
    runStatus: 'completed',
    conclusion: 'action_required',
    check: 'failed',
    overall: 'blocked',
    missing: [
      'failed required check: Build (integration 101, ruleset 11, Repository example/project)',
    ],
    pending: [],
    uncertain: [],
    narrative: 'Required checks: blocked (1 failed).',
  },
  {
    label: 'startup_failure',
    runStatus: 'completed',
    conclusion: 'startup_failure',
    check: 'failed',
    overall: 'blocked',
    missing: [
      'failed required check: Build (integration 101, ruleset 11, Repository example/project)',
    ],
    pending: [],
    uncertain: [],
    narrative: 'Required checks: blocked (1 failed).',
  },
  {
    label: 'stale',
    runStatus: 'completed',
    conclusion: 'stale',
    check: 'failed',
    overall: 'blocked',
    missing: [
      'failed required check: Build (integration 101, ruleset 11, Repository example/project)',
    ],
    pending: [],
    uncertain: [],
    narrative: 'Required checks: blocked (1 failed).',
  },
  {
    label: 'unrecognized conclusion',
    runStatus: 'completed',
    conclusion: 'future_result',
    check: 'unknown',
    overall: 'unknown',
    missing: [],
    pending: [],
    uncertain: [
      'unknown required check: Build (integration 101, ruleset 11, Repository example/project)',
    ],
    narrative: 'Required checks: unknown (1 uncertain).',
  },
] as const;

function readers(
  runs: readonly Run[],
  rules = requirements,
  incompleteChecks = false,
): ShipReadyHeadRevalidationReaders {
  return {
    readBinding: vi.fn(async () => binding),
    readRules: vi.fn(async () => ({
      repositoryId: binding.repositoryId,
      baseBranch: binding.baseBranch,
      requirements: rules,
    })),
    readChecks: vi.fn(async () => {
      if (incompleteChecks) throw new Error('incomplete');
      return {
        installationId: binding.installationId,
        repositoryId: binding.repositoryId,
        headSha: binding.headSha,
        runs,
      };
    }),
  };
}

describe('ShipReady check state crosswalk', () => {
  it.each(policyRows)(
    '$label maps to its documented assessment and exact explanation',
    async (row) => {
      const result = await explainShipReadyWithRequiredChecks(
        summary,
        binding,
        readers([
          run(1, 'Build', 101, row.runStatus, row.conclusion),
          run(2, 'Deploy', 202, 'completed', 'success'),
        ]),
      );

      const primary =
        row.check === 'passed'
          ? buildPassed
          : row.check === 'failed'
            ? buildFailed
            : row.check === 'pending'
              ? buildPending
              : buildUnknown;
      expect(result.requiredChecks).toEqual({
        status: row.overall as OverallStatus,
        narrative: row.narrative,
        missingOrFailed: row.missing,
        pending: row.pending,
        uncertain: row.uncertain,
        checks: [primary, deployPassed],
      });
    },
  );

  it.each([
    ['completed without a conclusion', run(1, 'Build', 101, 'completed', null)],
    ['nonterminal status with a conclusion', run(1, 'Build', 101, 'queued', 'success')],
  ])(
    '%s is malformed evidence and cannot produce an all-clear narrative',
    async (_label, malformed) => {
      const result = await explainShipReadyWithRequiredChecks(
        summary,
        binding,
        readers([malformed, run(2, 'Deploy', 202, 'completed', 'success')]),
      );
      expect(result.requiredChecks).toEqual({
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
      expect(result.requiredChecks.narrative).not.toContain('ready');
    },
  );

  it('treats an absent required context and a same-name result from another app as missing', async () => {
    const absent = await explainShipReadyWithRequiredChecks(
      summary,
      binding,
      readers([run(2, 'Deploy', 202, 'completed', 'success')]),
    );
    const wrongApp = await explainShipReadyWithRequiredChecks(
      summary,
      binding,
      readers([
        run(1, 'Build', 303, 'completed', 'success'),
        run(2, 'Deploy', 202, 'completed', 'success'),
      ]),
    );
    const expected = {
      status: 'blocked',
      narrative: 'Required checks: blocked (1 missing).',
      missingOrFailed: [
        'missing required check: Build (integration 101, ruleset 11, Repository example/project)',
      ],
      pending: [],
      uncertain: [],
      checks: [
        expectedCheck('Build', 101, 11, 'Repository', 'example/project', 'missing'),
        deployPassed,
      ],
    };
    expect(absent.requiredChecks).toEqual(expected);
    expect(wrongApp.requiredChecks).toEqual(expected);
  });

  it('keeps an incomplete reader unknown and prevents unrelated checks from changing an outcome', async () => {
    const baseRuns = [
      run(1, 'Build', 101, 'completed', 'failure'),
      run(2, 'Deploy', 202, 'completed', 'success'),
    ];
    const withUnrelated = [...baseRuns, run(3, 'Docs', 101, 'completed', 'success')];
    const failed = await explainShipReadyWithRequiredChecks(summary, binding, readers(baseRuns));
    const withExtra = await explainShipReadyWithRequiredChecks(
      summary,
      binding,
      readers(withUnrelated),
    );
    expect(withExtra.requiredChecks).toEqual(failed.requiredChecks);

    const unknown = await explainShipReadyWithRequiredChecks(
      summary,
      binding,
      readers(baseRuns, requirements, true),
    );
    expect(unknown.requiredChecks.status).toBe('unknown');
    expect(unknown.requiredChecks.checks).toEqual([]);
    expect(unknown.requiredChecks.narrative).toContain('coverage is unavailable');
    expect(unknown.requiredChecks.narrative).not.toContain('ready');
  });
});
