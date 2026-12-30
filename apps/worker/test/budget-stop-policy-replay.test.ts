import { describe, expect, it } from 'vitest';
import {
  computeAgentDecision,
  deriveWorkflowState,
  evaluateSpendGate,
  mapWorkflowStateToCheck,
} from '@ctr/core';
import { decideWorkflowBudgetStop } from '../src/workflow-budget-stop.js';

const headroom = {
  status: 'reserved',
  reservationRemainingMicros: 10,
  runRemainingMicros: 10,
  dailyRemainingMicros: null,
  monthlyRemainingMicros: null,
} as const;

const advisory = {
  id: 'finding-advisory',
  fingerprint: 'fingerprint-advisory',
  agentId: 'reviewer',
  title: 'Completed review evidence',
  body: 'The completed stage reported this advisory finding.',
  severity: 'low',
  evidenceLevel: 'static_tool',
  confidence: 1,
  file: 'src/example.ts',
  status: 'open',
  headSha: 'a'.repeat(40),
} as const;

const blocking = {
  ...advisory,
  id: 'finding-blocking',
  fingerprint: 'fingerprint-blocking',
  severity: 'blocker',
  body: 'The completed stage reported a blocking finding.',
} as const;

function replay(stages: readonly unknown[], spentMicros = 11) {
  const stopped = decideWorkflowBudgetStop({
    gate: evaluateSpendGate(headroom, spentMicros),
    stages,
  });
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
  return { stopped, decision, workflow };
}

describe('workflow budget stop policy replay', () => {
  it('carries a real denied cap, completed findings, and explicit required and optional pending work to the check', () => {
    const result = replay([
      { id: 'completed-review', required: true, status: 'completed', findings: [advisory] },
      { id: 'required-next', required: true, status: 'pending', findings: [] },
      { id: 'optional-next', required: false, status: 'pending', findings: [] },
    ]);

    expect(result.stopped.outcome).toBe('budget_stopped');
    expect(result.stopped.completeness).toBe('incomplete');
    expect(result.stopped.stages.map(({ status }) => status)).toEqual([
      'completed',
      'waiting',
      'stopped_budget',
    ]);
    expect(result.stopped.findings).toEqual([advisory]);
    expect(result.decision.findingEvaluations).toHaveLength(1);
    expect(result.decision.outcome).toBe('incomplete');
    expect(result.workflow.state).toBe('incomplete');
    expect(result.workflow.specialistResults).toContainEqual(
      expect.objectContaining({ agentId: 'required-next', status: 'missing', blocking: true }),
    );

    for (const failureMode of ['fail_closed', 'fail_open'] as const) {
      const mapping = mapWorkflowStateToCheck({
        state: result.workflow.state,
        failureMode,
        mandatoryAgentAffected: true,
      });
      expect(mapping.checkConclusion).toBe('action_required');
      expect(mapping.reviewEvent).toBe('COMMENT');
    }
  });

  it('does not approve an optional-only cap stop even when no finding blocks and no required stage remains', () => {
    const result = replay([
      { id: 'completed-review', required: true, status: 'completed', findings: [] },
      { id: 'optional-next', required: false, status: 'pending', findings: [] },
    ]);

    expect(result.stopped.completeness).toBe('complete');
    expect(result.stopped.stages[1]?.status).toBe('stopped_budget');
    expect(result.decision.outcome).toBe('incomplete');
    expect(result.decision.findingEvaluations).toEqual([]);
    expect(result.workflow.state).toBe('incomplete');

    for (const failureMode of ['fail_closed', 'fail_open'] as const) {
      const mapping = mapWorkflowStateToCheck({
        state: result.workflow.state,
        failureMode,
        mandatoryAgentAffected: false,
      });
      expect(mapping.reviewEvent).toBe('COMMENT');
      expect(mapping.reviewEvent).not.toBe('APPROVE');
    }
    expect(
      mapWorkflowStateToCheck({
        state: result.workflow.state,
        failureMode: 'fail_closed',
        mandatoryAgentAffected: false,
      }).checkConclusion,
    ).toBe('action_required');
    expect(
      mapWorkflowStateToCheck({
        state: result.workflow.state,
        failureMode: 'fail_open',
        mandatoryAgentAffected: false,
      }).checkConclusion,
    ).toBe('success');
  });

  it('retains a completed blocking finding when the required stage is still unfinished', () => {
    const result = replay([
      { id: 'completed-review', required: true, status: 'completed', findings: [blocking] },
      { id: 'required-next', required: true, status: 'pending', findings: [] },
    ]);

    expect(result.stopped.findings).toEqual([blocking]);
    expect(result.decision.findingEvaluations[0]?.blocking).toBe(true);
    expect(result.workflow.state).toBe('incomplete');
    expect(result.workflow.blocking).toBe(true);
    for (const failureMode of ['fail_closed', 'fail_open'] as const) {
      const mapping = mapWorkflowStateToCheck({
        state: result.workflow.state,
        failureMode,
        mandatoryAgentAffected: true,
        blockingFindingPresent: true,
      });
      expect(mapping.checkConclusion).toBe('action_required');
      expect(mapping.reviewEvent).toBe('COMMENT');
    }
  });

  it('keeps a healthy gate as a non-blocking control with pending stages still waiting', () => {
    const result = replay(
      [
        { id: 'completed-review', required: true, status: 'completed', findings: [] },
        { id: 'required-next', required: true, status: 'pending', findings: [] },
        { id: 'optional-next', required: false, status: 'pending', findings: [] },
      ],
      10,
    );

    expect(result.stopped.outcome).toBe('continue');
    expect(result.stopped.stages.map(({ status }) => status)).toEqual([
      'completed',
      'waiting',
      'waiting',
    ]);
    expect(result.decision.outcome).toBe('non_blocking');
    expect(result.decision.budget).toEqual({ exhausted: false, reasons: [] });
    expect(result.workflow.state).toBe('incomplete');
    expect(
      mapWorkflowStateToCheck({
        state: result.workflow.state,
        failureMode: 'fail_open',
        mandatoryAgentAffected: true,
      }).checkConclusion,
    ).toBe('action_required');
  });
});
