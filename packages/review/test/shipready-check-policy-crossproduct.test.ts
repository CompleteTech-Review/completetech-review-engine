import { describe, expect, it, vi } from 'vitest';
import {
  computeAgentDecision,
  createShipReadySummary,
  deriveWorkflowState,
  type Finding,
} from '@ctr/core';
import {
  explainShipReadyWithRequiredChecks,
  ShipReadyCheckExplanationSchema,
} from '../src/shipready-check-explanation.js';
import type { BaseBranchRulesProjection, CheckInventory } from '../src/required-checks.js';
import type { ShipReadyCheckBinding } from '../src/shipready-check-snapshot.js';
import type { ShipReadyHeadRevalidationReaders } from '../src/shipready-head-revalidation.js';

const binding: ShipReadyCheckBinding = {
  installationId: 7,
  repositoryId: 42,
  baseBranch: 'main',
  headSha: 'a'.repeat(40),
};

const blocker: Finding = {
  id: 'finding-blocker',
  fingerprint: 'fingerprint-blocker',
  agentId: 'security',
  title: 'Unsafe operation',
  body: 'The operation can lose data.',
  severity: 'blocker',
  evidenceLevel: 'static_tool',
  confidence: 0.98,
  file: 'src/store.ts',
  line: 12,
  status: 'open',
  headSha: binding.headSha,
};

type SummaryCase = Readonly<{
  label: string;
  expected: Readonly<{
    state: string;
    blocking: boolean;
    requiresHuman: boolean;
    blockerCount: number;
    incompleteCount: number;
    coverageStatuses: readonly string[];
  }>;
  summary: ReturnType<typeof createShipReadySummary>;
}>;

type SummaryExpectation = SummaryCase['expected'];

function summaryCase(
  label: string,
  decisionInput: Parameters<typeof computeAgentDecision>[0],
  workflowInput: {
    requiredSpecialists?: string[];
    specialists?: { agentId: string; status: 'completed' | 'failed' | 'missing' | 'skipped' }[];
  },
  expected: SummaryExpectation,
): SummaryCase {
  const decision = computeAgentDecision(decisionInput);
  const workflow = deriveWorkflowState({ decision, ...workflowInput });
  const summary = createShipReadySummary({ decision, workflow });
  return {
    label,
    summary,
    expected,
  };
}

const summaryCases: readonly SummaryCase[] = [
  summaryCase(
    'passing policy',
    { findings: [] },
    {
      requiredSpecialists: ['security'],
      specialists: [{ agentId: 'security', status: 'completed' }],
    },
    {
      state: 'approved',
      blocking: false,
      requiresHuman: false,
      blockerCount: 0,
      incompleteCount: 0,
      coverageStatuses: ['completed'],
    },
  ),
  summaryCase(
    'advisory policy',
    { findings: [{ ...blocker, severity: 'low', evidenceLevel: 'model_inferred' }] },
    {
      requiredSpecialists: ['security'],
      specialists: [{ agentId: 'security', status: 'completed' }],
    },
    {
      state: 'approved_with_notes',
      blocking: false,
      requiresHuman: false,
      blockerCount: 0,
      incompleteCount: 0,
      coverageStatuses: ['completed'],
    },
  ),
  summaryCase(
    'blocking policy',
    { findings: [blocker] },
    {
      requiredSpecialists: ['security'],
      specialists: [{ agentId: 'security', status: 'completed' }],
    },
    {
      state: 'changes_requested',
      blocking: true,
      requiresHuman: false,
      blockerCount: 1,
      incompleteCount: 0,
      coverageStatuses: ['completed'],
    },
  ),
  summaryCase(
    'inconclusive policy',
    {
      findings: [],
      votes: [{ agentId: 'verifier', findingId: 'unresolved-finding', vote: 'disagree' }],
    },
    {
      requiredSpecialists: ['security'],
      specialists: [{ agentId: 'security', status: 'completed' }],
    },
    {
      state: 'disputed',
      blocking: true,
      requiresHuman: true,
      blockerCount: 0,
      incompleteCount: 0,
      coverageStatuses: ['completed'],
    },
  ),
  summaryCase(
    'fail-closed policy',
    { findings: [] },
    {
      requiredSpecialists: ['security'],
      specialists: [{ agentId: 'security', status: 'missing' }],
    },
    {
      state: 'incomplete',
      blocking: true,
      requiresHuman: true,
      blockerCount: 1,
      incompleteCount: 1,
      coverageStatuses: ['missing'],
    },
  ),
];

type CheckEvidence = 'missing' | 'pending' | 'failed' | 'passing' | 'unavailable';
type CheckCase = Readonly<{
  label: CheckEvidence;
  expected: Readonly<{
    status: 'ready' | 'blocked' | 'pending' | 'unknown';
    itemStatus: string | null;
  }>;
}>;

const checkCases: readonly CheckCase[] = [
  { label: 'missing', expected: { status: 'blocked', itemStatus: 'missing' } },
  { label: 'pending', expected: { status: 'pending', itemStatus: 'pending' } },
  { label: 'failed', expected: { status: 'blocked', itemStatus: 'failed' } },
  { label: 'passing', expected: { status: 'ready', itemStatus: 'passed' } },
  { label: 'unavailable', expected: { status: 'unknown', itemStatus: null } },
];

function readers(evidence: CheckEvidence): ShipReadyHeadRevalidationReaders {
  const rules: BaseBranchRulesProjection = {
    repositoryId: binding.repositoryId,
    baseBranch: binding.baseBranch,
    requirements: [
      {
        context: '<script>verify</script> @reviewer ```ci',
        integrationId: 101,
        rulesetId: 11,
        rulesetSourceType: 'Repository',
        rulesetSource: 'example/project',
      },
    ],
  };
  const run: CheckInventory['runs'][number] = {
    id: 1,
    name: '<script>verify</script> @reviewer ```ci',
    appId: 101,
    headSha: binding.headSha,
    status: evidence === 'pending' ? 'in_progress' : 'completed',
    conclusion: evidence === 'passing' ? 'success' : evidence === 'failed' ? 'failure' : null,
  };
  return {
    readBinding: vi.fn(async () => binding),
    readRules: vi.fn(async () => rules),
    readChecks: vi.fn(async () => {
      if (evidence === 'unavailable') throw new Error('synthetic inventory unavailable');
      return {
        installationId: binding.installationId,
        repositoryId: binding.repositoryId,
        headSha: binding.headSha,
        runs: evidence === 'missing' ? [] : [run],
      };
    }),
  };
}

describe('ShipReady summary and required-check policy cross-product', () => {
  it.each(summaryCases.flatMap((policy) => checkCases.map((checks) => ({ policy, checks }))))(
    '$policy.label × $checks.label',
    async ({ policy, checks }) => {
      const before = structuredClone(policy.summary);
      const explanation = await explainShipReadyWithRequiredChecks(
        policy.summary,
        binding,
        readers(checks.label),
      );

      expect(explanation.summary).toEqual(before);
      expect(explanation.summary.state).toBe(policy.expected.state);
      expect(explanation.summary.blocking).toBe(policy.expected.blocking);
      expect(explanation.summary.requiresHuman).toBe(policy.expected.requiresHuman);
      expect(explanation.summary.blockers).toHaveLength(policy.expected.blockerCount);
      expect(explanation.summary.incomplete).toHaveLength(policy.expected.incompleteCount);
      expect(explanation.summary.coverage.map((item) => item.status)).toEqual(
        policy.expected.coverageStatuses,
      );

      expect(explanation.requiredChecks.status).toBe(checks.expected.status);
      expect(explanation.requiredChecks.checks.map((item) => item.status)).toEqual(
        checks.expected.itemStatus === null ? [] : [checks.expected.itemStatus],
      );
      expect(ShipReadyCheckExplanationSchema.parse(explanation)).toEqual(explanation);
      const published = JSON.stringify(explanation.requiredChecks);
      expect(published).not.toContain('<script>');
      expect(published).not.toContain('@reviewer');
      expect(published).not.toContain('```');
    },
  );

  it('keeps a specialist blocker when required checks pass and keeps missing checks visible beside approval', async () => {
    const failClosed = summaryCases.find((item) => item.label === 'fail-closed policy')!;
    const passing = summaryCases.find((item) => item.label === 'passing policy')!;
    const blockedWithGreenCheck = await explainShipReadyWithRequiredChecks(
      failClosed.summary,
      binding,
      readers('passing'),
    );
    const approvedWithMissingCheck = await explainShipReadyWithRequiredChecks(
      passing.summary,
      binding,
      readers('missing'),
    );

    expect(blockedWithGreenCheck.summary.state).toBe('incomplete');
    expect(blockedWithGreenCheck.summary.blockers).toContain(
      'missing required specialist: security',
    );
    expect(blockedWithGreenCheck.requiredChecks.status).toBe('ready');
    expect(approvedWithMissingCheck.summary.state).toBe('approved');
    expect(approvedWithMissingCheck.requiredChecks.status).toBe('blocked');
    expect(approvedWithMissingCheck.requiredChecks.missingOrFailed).toHaveLength(1);
    expect(approvedWithMissingCheck.requiredChecks.missingOrFailed[0]).toContain(
      'missing required check',
    );
  });
});
