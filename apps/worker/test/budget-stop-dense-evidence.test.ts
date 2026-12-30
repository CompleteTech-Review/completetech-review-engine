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

const finding = (id: string) => ({
  id,
  fingerprint: `fingerprint-${id}`,
  agentId: 'reviewer',
  title: id,
  body: 'Retained completed evidence.',
  severity: 'low',
  evidenceLevel: 'static_tool',
  confidence: 1,
  file: 'src/example.ts',
  status: 'open',
  headSha: 'a'.repeat(40),
});

const complete = (id: string, required: boolean, findings: ReturnType<typeof finding>[] = []) => ({
  id,
  required,
  status: 'completed',
  findings,
});
const pending = (id: string, required: boolean) => ({
  id,
  required,
  status: 'pending',
  findings: [],
});

function stageHole(atEnd: boolean): unknown[] {
  const values: unknown[] = [];
  values.length = 2;
  values[atEnd ? 0 : 1] = pending('present', true);
  return values;
}

function findingHole(atEnd: boolean): ReturnType<typeof finding>[] {
  const values: ReturnType<typeof finding>[] = [];
  values.length = 2;
  values[atEnd ? 0 : 1] = finding('present');
  return values;
}

describe('workflow budget stop dense evidence', () => {
  const gate = evaluateSpendGate(headroom, 11);
  const allowedGate = evaluateSpendGate(headroom, 10);

  it('rejects stage holes at the beginning and end', () => {
    for (const stages of [stageHole(false), stageHole(true)]) {
      expect(() => decideWorkflowBudgetStop({ gate, stages })).toThrow();
    }
  });

  it('rejects inherited numeric stage entries', () => {
    const stages: unknown[] = [];
    stages.length = 1;
    Object.setPrototypeOf(
      stages,
      Object.assign(Object.create(Array.prototype), { 0: pending('inherited', true) }),
    );
    expect(() => decideWorkflowBudgetStop({ gate, stages })).toThrow();
  });

  it('rejects sparse completed findings at the beginning and end', () => {
    for (const findings of [findingHole(false), findingHole(true)]) {
      expect(() =>
        decideWorkflowBudgetStop({ gate, stages: [complete('review', true, findings)] }),
      ).toThrow();
    }
  });

  it('rejects inherited numeric finding entries', () => {
    const findings: ReturnType<typeof finding>[] = [];
    findings.length = 1;
    Object.setPrototypeOf(
      findings,
      Object.assign(Object.create(Array.prototype), { 0: finding('inherited') }),
    );
    expect(() =>
      decideWorkflowBudgetStop({
        gate,
        stages: [complete('review', true, findings as ReturnType<typeof finding>[])],
      }),
    ).toThrow();
  });

  it('preserves dense mixed required and optional stages and finding order under either gate', () => {
    const stages = [
      complete('review-a', true, [finding('a-1'), finding('a-2')]),
      pending('required-next', true),
      complete('review-b', false, [finding('b-1')]),
      pending('optional-next', false),
    ];
    const stopped = decideWorkflowBudgetStop({ gate, stages });
    expect(stopped.findings.map(({ id }) => id)).toEqual(['a-1', 'a-2', 'b-1']);
    expect(stopped.stages.map(({ status }) => status)).toEqual([
      'completed',
      'waiting',
      'completed',
      'stopped_budget',
    ]);
    expect(stopped.completeness).toBe('incomplete');

    const continuing = decideWorkflowBudgetStop({ gate: allowedGate, stages });
    expect(continuing.findings.map(({ id }) => id)).toEqual(['a-1', 'a-2', 'b-1']);
    expect(continuing.stages.map(({ status }) => status)).toEqual([
      'completed',
      'waiting',
      'completed',
      'waiting',
    ]);
    expect(continuing.outcome).toBe('continue');
  });

  it('passes retained findings through decision and finish without approving on exhaustion', () => {
    const stopped = decideWorkflowBudgetStop({
      gate,
      stages: [complete('review', true, [finding('retained')]), pending('optional', false)],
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
    const check = mapWorkflowStateToCheck({
      state: workflow.state,
      failureMode: 'fail_open',
      mandatoryAgentAffected: false,
    });
    expect(decision.findingEvaluations).toHaveLength(1);
    expect(check.reviewEvent).toBe('COMMENT');
    expect(check.reviewEvent).not.toBe('APPROVE');
  });
});
