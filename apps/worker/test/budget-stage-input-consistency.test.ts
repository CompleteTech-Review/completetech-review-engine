import { describe, expect, it } from 'vitest';
import {
  ArchGuardFindingSchema,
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

const baseFinding = (id: string) => ({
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

const archGuardFinding = (id: string) =>
  ArchGuardFindingSchema.parse({
    ...baseFinding(id),
    agentId: 'arch-guard',
    evidenceLevel: 'model_inferred',
    architecture: {
      type: 'dependency-violation',
      affectedComponents: ['packages/core', 'apps/worker'],
      recommendation: 'Route calls through the public interface',
    },
  });

function replayDecision(stages: readonly unknown[], spentMicros = 11) {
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
  const check = mapWorkflowStateToCheck({
    state: workflow.state,
    failureMode: 'fail_open',
    mandatoryAgentAffected: stopped.stages.some(
      (stage) => stage.required && stage.status !== 'completed',
    ),
  });
  return { stopped, decision, workflow, check };
}

describe('workflow budget stop stage input consistency', () => {
  const deniedGate = evaluateSpendGate(headroom, 11);
  const allowedGate = evaluateSpendGate(headroom, 10);

  it('uses one observation when a required pending stage getter flips to optional', () => {
    let requiredReads = 0;
    const stages = [
      {
        id: 'required-pending',
        status: 'pending',
        findings: [],
        get required() {
          requiredReads += 1;
          return requiredReads === 1;
        },
      },
    ];

    const result = decideWorkflowBudgetStop({ gate: deniedGate, stages });

    expect(requiredReads).toBe(1);
    expect(result.stages).toEqual([{ id: 'required-pending', required: true, status: 'waiting' }]);
    expect(result.completeness).toBe('incomplete');
    expect(result.outcome).toBe('budget_stopped');
  });

  it('uses one observation when a stage id getter changes to repeat an earlier id after validation', () => {
    let idReads = 0;
    const stages = [
      {
        id: 'completed-first',
        required: true,
        status: 'completed',
        findings: [baseFinding('first-finding')],
      },
      {
        required: true,
        status: 'pending',
        findings: [],
        get id() {
          idReads += 1;
          return idReads === 1 ? 'pending-second' : 'completed-first';
        },
      },
    ];

    const result = decideWorkflowBudgetStop({ gate: deniedGate, stages });

    expect(idReads).toBe(1);
    expect(result.stages.map((stage) => stage.id)).toEqual(['completed-first', 'pending-second']);
    expect(new Set(result.stages.map((stage) => stage.id)).size).toBe(2);
  });

  it('uses one observation when a pending stage findings getter swaps collections', () => {
    let findingsReads = 0;
    const stages = [
      {
        id: 'pending-stage',
        required: true,
        status: 'pending',
        get findings() {
          findingsReads += 1;
          return findingsReads === 1 ? [] : [baseFinding('swapped-finding')];
        },
      },
    ];

    const result = decideWorkflowBudgetStop({ gate: deniedGate, stages });

    expect(findingsReads).toBe(1);
    expect(result.findings).toEqual([]);
    expect(result.stages).toEqual([{ id: 'pending-stage', required: true, status: 'waiting' }]);
  });

  it('uses one observation when a completed stage findings getter swaps to a sparse or empty array', () => {
    let findingsReads = 0;
    const retained = baseFinding('retained-finding');
    const stages = [
      {
        id: 'completed-stage',
        required: true,
        status: 'completed',
        get findings() {
          findingsReads += 1;
          if (findingsReads === 1) return [retained];
          const sparse: unknown[] = [];
          sparse.length = 1;
          return sparse;
        },
      },
    ];

    const result = decideWorkflowBudgetStop({ gate: deniedGate, stages });

    expect(findingsReads).toBe(1);
    expect(result.findings).toEqual([retained]);
  });

  it('uses one observation when a stage status getter flips between completed and pending', () => {
    let statusReads = 0;
    const stages = [
      {
        id: 'flipping-status',
        required: true,
        findings: [baseFinding('only-when-completed')],
        get status() {
          statusReads += 1;
          return statusReads === 1 ? 'pending' : 'completed';
        },
      },
    ];

    expect(() => decideWorkflowBudgetStop({ gate: deniedGate, stages })).toThrow(
      'only completed stages may contain findings',
    );
    expect(statusReads).toBe(1);
  });

  it('reads finding agentId once so the selected specialist schema matches the retained finding', () => {
    let agentIdReads = 0;
    const specialist = archGuardFinding('arch-1');
    const trickyFinding = {
      ...specialist,
      get agentId() {
        agentIdReads += 1;
        return agentIdReads === 1 ? 'arch-guard' : 'reviewer';
      },
    };

    const result = decideWorkflowBudgetStop({
      gate: deniedGate,
      stages: [
        {
          id: 'arch-review',
          required: true,
          status: 'completed',
          findings: [trickyFinding],
        },
      ],
    });

    expect(agentIdReads).toBe(1);
    expect(result.findings).toEqual([specialist]);
    expect(ArchGuardFindingSchema.safeParse(result.findings[0]).success).toBe(true);
  });

  it('rejects malformed specialist findings even when agentId flips on subsequent reads', () => {
    let agentIdReads = 0;
    const invalidSpecialist = {
      ...archGuardFinding('arch-bad'),
      evidenceLevel: 'runtime_verified',
      get agentId() {
        agentIdReads += 1;
        return agentIdReads === 1 ? 'arch-guard' : 'reviewer';
      },
    };

    expect(() =>
      decideWorkflowBudgetStop({
        gate: deniedGate,
        stages: [
          {
            id: 'arch-review',
            required: true,
            status: 'completed',
            findings: [invalidSpecialist],
          },
        ],
      }),
    ).toThrow();
    expect(agentIdReads).toBe(1);
  });

  it('preserves dense-array checks and rejects holes and inherited entries', () => {
    const sparseStages: unknown[] = [];
    sparseStages.length = 1;
    expect(() => decideWorkflowBudgetStop({ gate: deniedGate, stages: sparseStages })).toThrow(
      'stages must not contain holes',
    );

    const inheritedFindings: unknown[] = [];
    inheritedFindings.length = 1;
    Object.setPrototypeOf(
      inheritedFindings,
      Object.assign(Object.create(Array.prototype), { 0: baseFinding('inherited') }),
    );
    expect(() =>
      decideWorkflowBudgetStop({
        gate: deniedGate,
        stages: [
          {
            id: 'completed-stage',
            required: true,
            status: 'completed',
            findings: inheritedFindings,
          },
        ],
      }),
    ).toThrow('findings must not contain holes');
  });

  it('handles an ordinary mixed completed and pending example and replays deterministically', () => {
    const specialist = archGuardFinding('arch-mixed');
    const ordinary = baseFinding('ordinary-mixed');
    const stages = [
      { id: 'arch-review', required: true, status: 'completed', findings: [specialist] },
      { id: 'required-followup', required: true, status: 'pending', findings: [] },
      { id: 'general-review', required: false, status: 'completed', findings: [ordinary] },
      { id: 'optional-followup', required: false, status: 'pending', findings: [] },
    ];

    const first = replayDecision(stages, 11);
    const second = replayDecision(stages, 11);
    expect(second).toEqual(first);
    expect(first.stopped).toEqual({
      outcome: 'budget_stopped',
      completeness: 'incomplete',
      budget: { exhausted: true, reasons: ['reservation_exhausted', 'run_cap'] },
      findings: [specialist, ordinary],
      stages: [
        { id: 'arch-review', required: true, status: 'completed' },
        { id: 'required-followup', required: true, status: 'waiting' },
        { id: 'general-review', required: false, status: 'completed' },
        { id: 'optional-followup', required: false, status: 'stopped_budget' },
      ],
    });
    expect(first.decision.outcome).toBe('incomplete');
    expect(first.workflow.state).toBe('incomplete');
    expect(first.check.reviewEvent).toBe('COMMENT');
    expect(first.check.reviewEvent).not.toBe('APPROVE');

    const continuing = decideWorkflowBudgetStop({ gate: allowedGate, stages });
    expect(continuing.outcome).toBe('continue');
    expect(continuing.completeness).toBe('incomplete');
    expect(continuing.stages.map((stage) => stage.status)).toEqual([
      'completed',
      'waiting',
      'completed',
      'waiting',
    ]);
    expect(continuing.findings).toEqual([specialist, ordinary]);
  });
});
