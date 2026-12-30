import { describe, expect, it } from 'vitest';
import {
  computeAgentDecision,
  createShipReadySummary,
  deriveWorkflowState,
  evaluateSpendGate,
  mapWorkflowStateToCheck,
  sanitizePublishedText,
  type SpendHeadroom,
  type SpendStopReason,
} from '@ctr/core';
import { decideWorkflowBudgetStop } from '../src/workflow-budget-stop.js';

const advisory = {
  id: 'finding-advisory',
  fingerprint: 'fingerprint-advisory',
  agentId: 'reviewer',
  title: 'Completed advisory finding',
  body: 'The completed stage recorded this advisory finding.',
  severity: 'low',
  evidenceLevel: 'static_tool',
  confidence: 1,
  file: 'src/example.ts',
  status: 'open',
  headSha: 'a'.repeat(40),
} as const;

const blocker = {
  ...advisory,
  id: 'finding-blocker',
  fingerprint: 'fingerprint-blocker',
  title: 'Completed blocking finding',
  body: 'The completed stage recorded this blocking finding.',
  severity: 'blocker',
} as const;

type BoundCase = {
  label: string;
  headroom: SpendHeadroom;
  cost: number;
  expectedReasons: SpendStopReason[];
  expectedRemaining: number;
};

const exhaustedBoundCases: readonly BoundCase[] = [
  {
    label: 'isolated run cap',
    headroom: {
      status: 'reserved',
      reservationRemainingMicros: 100,
      runRemainingMicros: 10,
      dailyRemainingMicros: 100,
      monthlyRemainingMicros: 100,
    },
    cost: 11,
    expectedReasons: ['run_cap'],
    expectedRemaining: 10,
  },
  {
    label: 'isolated daily cap',
    headroom: {
      status: 'reserved',
      reservationRemainingMicros: 100,
      runRemainingMicros: 100,
      dailyRemainingMicros: 10,
      monthlyRemainingMicros: 100,
    },
    cost: 11,
    expectedReasons: ['daily_cap'],
    expectedRemaining: 10,
  },
  {
    label: 'isolated monthly cap',
    headroom: {
      status: 'reserved',
      reservationRemainingMicros: 100,
      runRemainingMicros: 100,
      dailyRemainingMicros: 100,
      monthlyRemainingMicros: 10,
    },
    cost: 11,
    expectedReasons: ['monthly_cap'],
    expectedRemaining: 10,
  },
  {
    label: 'simultaneous run and daily caps (daily tighter)',
    headroom: {
      status: 'reserved',
      reservationRemainingMicros: 100,
      runRemainingMicros: 10,
      dailyRemainingMicros: 8,
      monthlyRemainingMicros: 100,
    },
    cost: 11,
    expectedReasons: ['run_cap', 'daily_cap'],
    expectedRemaining: 8,
  },
  {
    label: 'simultaneous run, daily, and monthly caps (monthly tightest)',
    headroom: {
      status: 'reserved',
      reservationRemainingMicros: 100,
      runRemainingMicros: 10,
      dailyRemainingMicros: 9,
      monthlyRemainingMicros: 5,
    },
    cost: 11,
    expectedReasons: ['run_cap', 'daily_cap', 'monthly_cap'],
    expectedRemaining: 5,
  },
  {
    label: 'simultaneous reservation, run, daily, and monthly caps',
    headroom: {
      status: 'reserved',
      reservationRemainingMicros: 10,
      runRemainingMicros: 9,
      dailyRemainingMicros: 8,
      monthlyRemainingMicros: 7,
    },
    cost: 11,
    expectedReasons: ['reservation_exhausted', 'run_cap', 'daily_cap', 'monthly_cap'],
    expectedRemaining: 7,
  },
];

function replayPipeline(
  headroom: SpendHeadroom,
  nextCallMaxCostMicros: number,
  stages: readonly unknown[],
) {
  const gate = evaluateSpendGate(headroom, nextCallMaxCostMicros);
  const stopped = decideWorkflowBudgetStop({ gate, stages });
  const decision = computeAgentDecision({ findings: stopped.findings, budget: stopped.budget });
  const workflow = deriveWorkflowState({
    decision,
    specialists: stopped.stages.map((stage) => ({
      agentId: stage.id,
      required: stage.required,
      status:
        stage.status === 'completed'
          ? 'completed'
          : stage.status === 'waiting'
            ? 'missing'
            : 'skipped',
    })),
  });
  const blockingFindingPresent = decision.findingEvaluations.some((item) => item.blocking);
  const mandatoryAgentAffected = workflow.specialistResults.some(
    (item) => item.required && item.status !== 'completed',
  );
  const checks = {
    fail_closed: mapWorkflowStateToCheck({
      state: workflow.state,
      failureMode: 'fail_closed',
      mandatoryAgentAffected,
      blockingFindingPresent,
    }),
    fail_open: mapWorkflowStateToCheck({
      state: workflow.state,
      failureMode: 'fail_open',
      mandatoryAgentAffected,
      blockingFindingPresent,
    }),
    fail_closed_for_mandatory: mapWorkflowStateToCheck({
      state: workflow.state,
      failureMode: 'fail_closed_for_mandatory',
      mandatoryAgentAffected,
      blockingFindingPresent,
    }),
  };
  const summary = createShipReadySummary({ decision, workflow });
  return { gate, stopped, decision, workflow, checks, summary };
}

describe('budget stop presentation matrix', () => {
  describe.each(exhaustedBoundCases)('$label', (bound) => {
    const budgetDecisionReason = `budget exhausted: ${bound.expectedReasons.join(', ')}`;
    const budgetDecisionDisplay = sanitizePublishedText(budgetDecisionReason, { singleLine: true });
    const budgetSummaryText = sanitizePublishedText(
      `Budget exhausted: ${bound.expectedReasons.join(', ')}`,
      { singleLine: true },
    );

    it('projects a pending optional stage and completed advisory without approving', () => {
      const stages = [
        { id: 'completed-advisory', required: true, status: 'completed', findings: [advisory] },
        { id: 'optional-next', required: false, status: 'pending', findings: [] },
      ];
      const beforeHeadroom = structuredClone(bound.headroom);
      const beforeStages = structuredClone(stages);

      const result = replayPipeline(bound.headroom, bound.cost, stages);

      expect(bound.headroom).toEqual(beforeHeadroom);
      expect(stages).toEqual(beforeStages);

      expect(result.gate).toEqual({
        allowed: false,
        remainingMicros: bound.expectedRemaining,
        reasons: bound.expectedReasons,
      });
      expect(result.stopped.outcome).toBe('budget_stopped');
      expect(result.stopped.completeness).toBe('complete');
      expect(result.stopped.stages.map((stage) => stage.status)).toEqual([
        'completed',
        'stopped_budget',
      ]);
      expect(result.stopped.findings.map((finding) => finding.id)).toEqual(['finding-advisory']);

      expect(result.decision.outcome).toBe('incomplete');
      expect(result.decision.blocking).toBe(true);
      expect(result.decision.budget).toEqual({
        exhausted: true,
        reasons: bound.expectedReasons,
      });
      expect(result.decision.reasons).toEqual([budgetDecisionReason]);
      expect(result.decision.findingEvaluations).toEqual([
        expect.objectContaining({ findingId: 'finding-advisory', blocking: false }),
      ]);

      expect(result.workflow.state).toBe('incomplete');
      expect(result.workflow.blocking).toBe(true);
      expect(result.workflow.requiresHuman).toBe(true);
      expect(result.workflow.reasons).toEqual([budgetDecisionReason]);

      expect(result.checks.fail_closed).toMatchObject({
        checkConclusion: 'action_required',
        reviewEvent: 'COMMENT',
        blocking: true,
      });
      for (const mode of ['fail_open', 'fail_closed_for_mandatory'] as const) {
        expect(result.checks[mode]).toMatchObject({
          checkConclusion: 'success',
          reviewEvent: 'COMMENT',
          blocking: false,
        });
        expect(result.checks[mode].reviewEvent).not.toBe('APPROVE');
      }

      expect(result.summary).toEqual({
        state: 'incomplete',
        blocking: true,
        requiresHuman: true,
        narrative: `Workflow state: incomplete. ${budgetDecisionDisplay}`,
        blockers: [budgetSummaryText],
        incomplete: ['skipped optional specialist: optional-next', budgetSummaryText],
        coverage: [
          { specialist: 'completed-advisory', required: true, status: 'completed' },
          { specialist: 'optional-next', required: false, status: 'skipped' },
        ],
      });
    });

    it('keeps budget exhaustion visible in summary lists when a missing required stage takes workflow precedence', () => {
      const result = replayPipeline(bound.headroom, bound.cost, [
        { id: 'completed-advisory', required: true, status: 'completed', findings: [advisory] },
        { id: 'required-next', required: true, status: 'pending', findings: [] },
        { id: 'optional-next', required: false, status: 'pending', findings: [] },
      ]);

      expect(result.gate.reasons).toEqual(bound.expectedReasons);
      expect(result.stopped.outcome).toBe('budget_stopped');
      expect(result.stopped.completeness).toBe('incomplete');
      expect(result.stopped.stages.map((stage) => stage.status)).toEqual([
        'completed',
        'waiting',
        'stopped_budget',
      ]);
      expect(result.stopped.findings.map((finding) => finding.id)).toEqual(['finding-advisory']);

      expect(result.decision.outcome).toBe('incomplete');
      expect(result.decision.reasons).toEqual([budgetDecisionReason]);
      expect(result.workflow.state).toBe('incomplete');
      expect(result.workflow.blocking).toBe(true);
      expect(result.workflow.requiresHuman).toBe(true);
      expect(result.workflow.reasons).toEqual(['required specialist required-next is missing']);

      for (const mode of ['fail_closed', 'fail_open', 'fail_closed_for_mandatory'] as const) {
        expect(result.checks[mode]).toMatchObject({
          effectiveFailureMode: 'fail_closed',
          checkConclusion: 'action_required',
          reviewEvent: 'COMMENT',
          blocking: true,
        });
      }

      expect(result.summary.narrative).toBe(
        'Workflow state: incomplete. missing required specialist: required-next',
      );
      expect(result.summary.blockers).toEqual([
        budgetSummaryText,
        'missing required specialist: required-next',
      ]);
      expect(result.summary.incomplete).toEqual([
        'skipped optional specialist: optional-next',
        'missing required specialist: required-next',
        budgetSummaryText,
      ]);
      expect(result.summary.coverage).toEqual([
        { specialist: 'completed-advisory', required: true, status: 'completed' },
        { specialist: 'optional-next', required: false, status: 'skipped' },
        { specialist: 'required-next', required: true, status: 'missing' },
      ]);
    });

    it('retains an existing blocker and advisory while keeping the check non-approving', () => {
      const result = replayPipeline(bound.headroom, bound.cost, [
        {
          id: 'completed-review',
          required: true,
          status: 'completed',
          findings: [advisory, blocker],
        },
        { id: 'optional-next', required: false, status: 'pending', findings: [] },
      ]);

      expect(result.gate.reasons).toEqual(bound.expectedReasons);
      expect(result.stopped.outcome).toBe('budget_stopped');
      expect(result.stopped.completeness).toBe('complete');
      expect(result.stopped.findings.map((finding) => finding.id)).toEqual([
        'finding-advisory',
        'finding-blocker',
      ]);

      const blockerEval = result.decision.findingEvaluations.find(
        (item) => item.findingId === 'finding-blocker',
      );
      expect(blockerEval?.blocking).toBe(true);
      expect(result.decision.outcome).toBe('blocking');
      expect(result.decision.blocking).toBe(true);
      expect(result.decision.reasons).toEqual([budgetDecisionReason, blockerEval?.reason]);
      expect(result.decision.findingEvaluations.map((item) => item.findingId)).toEqual([
        'finding-advisory',
        'finding-blocker',
      ]);

      expect(result.workflow.state).toBe('incomplete');
      expect(result.workflow.blocking).toBe(true);
      expect(result.workflow.requiresHuman).toBe(true);
      expect(result.workflow.reasons).toEqual([budgetDecisionReason]);

      for (const mode of ['fail_closed', 'fail_open', 'fail_closed_for_mandatory'] as const) {
        expect(result.checks[mode]).toMatchObject({
          checkConclusion: 'action_required',
          reviewEvent: 'COMMENT',
          blocking: true,
        });
      }

      expect(result.summary.narrative).toBe(`Workflow state: incomplete. ${budgetDecisionDisplay}`);
      expect(result.summary.blockers).toEqual([
        budgetSummaryText,
        `${blockerEval?.reason}: finding-blocker`,
      ]);
      expect(result.summary.incomplete).toEqual([
        'skipped optional specialist: optional-next',
        budgetSummaryText,
      ]);
      expect(result.summary.coverage).toEqual([
        { specialist: 'completed-review', required: true, status: 'completed' },
        { specialist: 'optional-next', required: false, status: 'skipped' },
      ]);
    });
  });

  it('retains all hidden reasons when missing required work, an existing blocker, and multiple caps coincide', () => {
    const multiBound: SpendHeadroom = {
      status: 'reserved',
      reservationRemainingMicros: 10,
      runRemainingMicros: 9,
      dailyRemainingMicros: 8,
      monthlyRemainingMicros: 7,
    };
    const result = replayPipeline(multiBound, 11, [
      {
        id: 'completed-review',
        required: true,
        status: 'completed',
        findings: [advisory, blocker],
      },
      { id: 'required-next', required: true, status: 'pending', findings: [] },
      { id: 'optional-next', required: false, status: 'pending', findings: [] },
    ]);

    const expectedReasons = ['reservation_exhausted', 'run_cap', 'daily_cap', 'monthly_cap'];
    const budgetDecisionReason = `budget exhausted: ${expectedReasons.join(', ')}`;
    const budgetSummaryText = sanitizePublishedText(
      `Budget exhausted: ${expectedReasons.join(', ')}`,
      { singleLine: true },
    );
    const blockerEval = result.decision.findingEvaluations.find(
      (item) => item.findingId === 'finding-blocker',
    );

    expect(result.decision.outcome).toBe('blocking');
    expect(result.decision.reasons).toEqual([budgetDecisionReason, blockerEval?.reason]);
    expect(result.workflow.state).toBe('incomplete');
    expect(result.workflow.reasons).toEqual(['required specialist required-next is missing']);
    expect(result.summary.blockers).toEqual([
      budgetSummaryText,
      `${blockerEval?.reason}: finding-blocker`,
      'missing required specialist: required-next',
    ]);
    expect(result.summary.incomplete).toEqual([
      'skipped optional specialist: optional-next',
      'missing required specialist: required-next',
      budgetSummaryText,
    ]);
    for (const mode of ['fail_closed', 'fail_open', 'fail_closed_for_mandatory'] as const) {
      expect(result.checks[mode].checkConclusion).toBe('action_required');
      expect(result.checks[mode].reviewEvent).toBe('COMMENT');
    }
  });

  describe('exact-cost and unset-bound controls', () => {
    it('allows exact-cost calls across all configured bounds without budget exhaustion', () => {
      const headroom: SpendHeadroom = {
        status: 'reserved',
        reservationRemainingMicros: 100,
        runRemainingMicros: 10,
        dailyRemainingMicros: 10,
        monthlyRemainingMicros: 10,
      };
      const withOptional = replayPipeline(headroom, 10, [
        { id: 'completed-advisory', required: true, status: 'completed', findings: [advisory] },
        { id: 'optional-next', required: false, status: 'pending', findings: [] },
      ]);

      expect(withOptional.gate).toEqual({
        allowed: true,
        remainingMicros: 10,
        reasons: [],
      });
      expect(withOptional.stopped.outcome).toBe('continue');
      expect(withOptional.stopped.stages.map((stage) => stage.status)).toEqual([
        'completed',
        'waiting',
      ]);
      expect(withOptional.decision.outcome).toBe('non_blocking');
      expect(withOptional.decision.budget).toEqual({ exhausted: false, reasons: [] });
      expect(withOptional.workflow.state).toBe('approved_with_notes');
      expect(withOptional.summary.blockers).toEqual([]);
      expect(withOptional.summary.incomplete).toEqual([
        'missing optional specialist: optional-next',
      ]);

      const allComplete = replayPipeline(headroom, 10, [
        { id: 'completed-clean', required: true, status: 'completed', findings: [] },
      ]);
      expect(allComplete.workflow.state).toBe('approved');
      expect(allComplete.checks.fail_closed.reviewEvent).toBe('APPROVE');
      expect(allComplete.summary.blockers).toEqual([]);
      expect(allComplete.summary.incomplete).toEqual([]);
    });

    it('allows zero-cost calls when all remaining bounds are zero', () => {
      const headroom: SpendHeadroom = {
        status: 'reserved',
        reservationRemainingMicros: 0,
        runRemainingMicros: 0,
        dailyRemainingMicros: 0,
        monthlyRemainingMicros: 0,
      };
      const result = replayPipeline(headroom, 0, [
        { id: 'completed-clean', required: true, status: 'completed', findings: [] },
      ]);

      expect(result.gate).toEqual({
        allowed: true,
        remainingMicros: 0,
        reasons: [],
      });
      expect(result.stopped.outcome).toBe('continue');
      expect(result.decision.budget).toEqual({ exhausted: false, reasons: [] });
      expect(result.workflow.state).toBe('approved');
    });

    it('ignores unset run, daily, and monthly bounds when evaluating headroom and reasons', () => {
      const allUnset: SpendHeadroom = {
        status: 'reserved',
        reservationRemainingMicros: 10,
        runRemainingMicros: null,
        dailyRemainingMicros: null,
        monthlyRemainingMicros: null,
      };

      const allowed = replayPipeline(allUnset, 10, [
        { id: 'completed-clean', required: true, status: 'completed', findings: [] },
      ]);
      expect(allowed.gate).toEqual({
        allowed: true,
        remainingMicros: 10,
        reasons: [],
      });

      const reservationOnly = replayPipeline(allUnset, 11, [
        { id: 'completed-advisory', required: true, status: 'completed', findings: [advisory] },
        { id: 'optional-next', required: false, status: 'pending', findings: [] },
      ]);
      expect(reservationOnly.gate).toEqual({
        allowed: false,
        remainingMicros: 10,
        reasons: ['reservation_exhausted'],
      });
      expect(reservationOnly.summary.blockers).toEqual([
        sanitizePublishedText('Budget exhausted: reservation_exhausted', { singleLine: true }),
      ]);

      const dailyOnlySet: SpendHeadroom = {
        status: 'reserved',
        reservationRemainingMicros: 100,
        runRemainingMicros: null,
        dailyRemainingMicros: 5,
        monthlyRemainingMicros: null,
      };
      const dailyDenied = replayPipeline(dailyOnlySet, 6, [
        { id: 'completed-advisory', required: true, status: 'completed', findings: [advisory] },
        { id: 'optional-next', required: false, status: 'pending', findings: [] },
      ]);
      expect(dailyDenied.gate).toEqual({
        allowed: false,
        remainingMicros: 5,
        reasons: ['daily_cap'],
      });
      expect(dailyDenied.summary.blockers).toEqual([
        sanitizePublishedText('Budget exhausted: daily_cap', { singleLine: true }),
      ]);
    });

    it('denies a closed reservation even at zero cost without approving', () => {
      const closed: SpendHeadroom = {
        status: 'settled',
        reservationRemainingMicros: 100,
        runRemainingMicros: null,
        dailyRemainingMicros: null,
        monthlyRemainingMicros: null,
      };
      const result = replayPipeline(closed, 0, [
        { id: 'completed-advisory', required: true, status: 'completed', findings: [advisory] },
      ]);

      expect(result.gate).toEqual({
        allowed: false,
        remainingMicros: 0,
        reasons: ['reservation_closed'],
      });
      expect(result.decision.outcome).toBe('incomplete');
      expect(result.workflow.state).toBe('incomplete');
      expect(result.checks.fail_closed.reviewEvent).toBe('COMMENT');
      expect(result.checks.fail_open.reviewEvent).toBe('COMMENT');
      expect(result.summary.blockers).toEqual([
        sanitizePublishedText('Budget exhausted: reservation_closed', { singleLine: true }),
      ]);
    });
  });
});
