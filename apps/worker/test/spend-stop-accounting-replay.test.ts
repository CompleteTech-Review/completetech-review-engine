import { describe, expect, it, vi } from 'vitest';
import {
  computeAgentDecision,
  computeSpendSnapshot,
  createShipReadySummary,
  deriveWorkflowState,
  detectSpendAnomalies,
  evaluateSpendGate,
  mapWorkflowStateToCheck,
  type SpendHeadroom,
  type SpendLedgerInput,
  type SpendStopReason,
} from '@ctr/core';
import { decideWorkflowBudgetStop } from '../src/workflow-budget-stop.js';

const completedAdvisory = {
  id: 'finding-completed-advisory',
  fingerprint: 'fingerprint-completed-advisory',
  agentId: 'reviewer',
  title: 'Completed review evidence',
  body: 'Observed before the budget stop prevented the next turn.',
  severity: 'low',
  evidenceLevel: 'static_tool',
  confidence: 1,
  file: 'src/example.ts',
  status: 'open',
  headSha: 'a'.repeat(40),
} as const;

const completedBlocker = {
  ...completedAdvisory,
  id: 'finding-completed-blocker',
  fingerprint: 'fingerprint-completed-blocker',
  title: 'Completed blocking evidence',
  severity: 'blocker',
  body: 'Blocking evidence recorded before the budget stop.',
} as const;

function makeLedger(): SpendLedgerInput {
  return {
    reservations: [
      {
        status: 'reserved',
        requestedCostMicros: 1_000,
        reservedCostMicros: 1_000,
      },
    ],
    usageEvents: [
      {
        kind: 'model',
        units: 2,
        costMicros: 400,
        details: { model: 'synthetic-model' },
      },
    ],
    settlements: [],
  };
}

function makeStages(findings: readonly unknown[] = [completedAdvisory]) {
  return [
    { id: 'completed-review', required: true, status: 'completed', findings },
    { id: 'required-next', required: true, status: 'pending', findings: [] },
    { id: 'optional-next', required: false, status: 'pending', findings: [] },
  ] as const;
}

function replayTurn(params: {
  headroom: SpendHeadroom;
  proposedMaxCostMicros: number;
  stages: readonly unknown[];
  ledger: SpendLedgerInput;
  dispatch: (stageId: string) => void;
}) {
  const beforeSnapshot = computeSpendSnapshot(params.ledger);
  const gate = evaluateSpendGate(params.headroom, params.proposedMaxCostMicros);
  const stopped = decideWorkflowBudgetStop({ gate, stages: params.stages });

  // Local replay boundary: only a continuing gate invokes the local dispatch spy.
  // A headroom snapshot is an observation, not durable authorization for paid execution.
  if (stopped.outcome === 'continue') {
    params.dispatch('required-next');
  }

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
  const summary = createShipReadySummary({ decision, workflow });
  const afterSnapshot = computeSpendSnapshot(params.ledger);
  const anomalies = detectSpendAnomalies(afterSnapshot);

  return {
    beforeSnapshot,
    afterSnapshot,
    anomalies,
    gate,
    stopped,
    decision,
    workflow,
    summary,
  };
}

const capCases: readonly {
  label: string;
  headroom: SpendHeadroom;
  proposedMaxCostMicros: number;
  expectedReason: SpendStopReason;
  expectedRemainingMicros: number;
}[] = [
  {
    label: 'run cap',
    headroom: {
      status: 'reserved',
      reservationRemainingMicros: 600,
      runRemainingMicros: 300,
      dailyRemainingMicros: 1_000,
      monthlyRemainingMicros: 5_000,
    },
    proposedMaxCostMicros: 301,
    expectedReason: 'run_cap',
    expectedRemainingMicros: 300,
  },
  {
    label: 'daily cap',
    headroom: {
      status: 'reserved',
      reservationRemainingMicros: 600,
      runRemainingMicros: 1_000,
      dailyRemainingMicros: 250,
      monthlyRemainingMicros: 5_000,
    },
    proposedMaxCostMicros: 251,
    expectedReason: 'daily_cap',
    expectedRemainingMicros: 250,
  },
  {
    label: 'monthly cap',
    headroom: {
      status: 'reserved',
      reservationRemainingMicros: 600,
      runRemainingMicros: 1_000,
      dailyRemainingMicros: 1_000,
      monthlyRemainingMicros: 200,
    },
    proposedMaxCostMicros: 201,
    expectedReason: 'monthly_cap',
    expectedRemainingMicros: 200,
  },
];

describe('spend stop accounting replay', () => {
  it.each(capCases)(
    'stops before dispatch on $label exhaustion and reports incomplete work with unchanged actual usage',
    ({ headroom, proposedMaxCostMicros, expectedReason, expectedRemainingMicros }) => {
      const dispatch = vi.fn<(stageId: string) => void>();
      const ledger = makeLedger();
      const result = replayTurn({
        headroom,
        proposedMaxCostMicros,
        stages: makeStages(),
        ledger,
        dispatch,
      });

      expect(result.gate).toEqual({
        allowed: false,
        remainingMicros: expectedRemainingMicros,
        reasons: [expectedReason],
      });
      expect(dispatch).not.toHaveBeenCalled();

      expect(result.stopped.outcome).toBe('budget_stopped');
      expect(result.stopped.completeness).toBe('incomplete');
      expect(result.stopped.findings).toEqual([completedAdvisory]);
      expect(result.stopped.stages.map(({ status }) => status)).toEqual([
        'completed',
        'waiting',
        'stopped_budget',
      ]);

      expect(result.decision.outcome).toBe('incomplete');
      expect(result.decision.budget).toEqual({ exhausted: true, reasons: [expectedReason] });
      expect(result.decision.findingEvaluations).toHaveLength(1);

      expect(result.workflow.state).toBe('incomplete');
      expect(result.workflow.blocking).toBe(true);

      const expectedBudgetLine = `Budget exhausted: ${expectedReason.replaceAll('_', '\\_')}`;
      expect(result.summary.state).toBe('incomplete');
      expect(result.summary.blocking).toBe(true);
      expect(result.summary.blockers).toContain(expectedBudgetLine);
      expect(result.summary.blockers).toContain('missing required specialist: required-next');
      expect(result.summary.incomplete).toContain('missing required specialist: required-next');
      expect(result.summary.incomplete).toContain('skipped optional specialist: optional-next');
      expect(result.summary.incomplete).toContain(expectedBudgetLine);
      expect(result.summary.coverage).toEqual([
        { specialist: 'completed-review', required: true, status: 'completed' },
        { specialist: 'optional-next', required: false, status: 'skipped' },
        { specialist: 'required-next', required: true, status: 'missing' },
      ]);

      // Actual observed usage stays distinct from still-open reserve and replay adds no usage.
      expect(result.beforeSnapshot).toEqual({
        committedMicros: 1_000,
        reservedMicros: 1_000,
        actualMicros: 400,
        settledMicros: 0,
        overageMicros: 0,
        releasedMicros: 0,
        byModel: {
          'synthetic-model': { actualMicros: 400, units: 2, events: 1 },
        },
        byTool: {},
        unattributedModelMicros: 0,
        unattributedToolMicros: 0,
      });
      expect(result.afterSnapshot).toEqual(result.beforeSnapshot);
      expect(result.afterSnapshot.reservedMicros - result.afterSnapshot.actualMicros).toBe(600);
      expect(result.anomalies).toEqual([]);

      for (const failureMode of ['fail_closed', 'fail_open'] as const) {
        const mapping = mapWorkflowStateToCheck({
          state: result.workflow.state,
          failureMode,
          mandatoryAgentAffected: true,
        });
        expect(mapping.checkConclusion).toBe('action_required');
        expect(mapping.reviewEvent).toBe('COMMENT');
        expect(mapping.reviewEvent).not.toBe('APPROVE');
      }
    },
  );

  it('keeps completed blocking findings visible alongside cap exhaustion reasons', () => {
    const dispatch = vi.fn<(stageId: string) => void>();
    const ledger = makeLedger();
    const headroom: SpendHeadroom = {
      status: 'reserved',
      reservationRemainingMicros: 600,
      runRemainingMicros: 300,
      dailyRemainingMicros: 250,
      monthlyRemainingMicros: 5_000,
    };

    const result = replayTurn({
      headroom,
      proposedMaxCostMicros: 350,
      stages: makeStages([completedBlocker]),
      ledger,
      dispatch,
    });

    expect(dispatch).not.toHaveBeenCalled();
    expect(result.gate.reasons).toEqual(['run_cap', 'daily_cap']);
    expect(result.decision.findingEvaluations[0]?.blocking).toBe(true);
    expect(result.summary.blockers).toContain('Budget exhausted: run\\_cap, daily\\_cap');
    expect(result.summary.blockers).toContain(
      'finding meets the blocking policy: finding-completed-blocker',
    );
    expect(result.summary.incomplete).toContain('Budget exhausted: run\\_cap, daily\\_cap');
    expect(result.afterSnapshot).toEqual(result.beforeSnapshot);
  });

  it('allows the exact-limit control to reach the local dispatch spy without reporting exhaustion', () => {
    const dispatch = vi.fn<(stageId: string) => void>();
    const ledger = makeLedger();
    const headroom: SpendHeadroom = {
      status: 'reserved',
      reservationRemainingMicros: 600,
      runRemainingMicros: 300,
      dailyRemainingMicros: 250,
      monthlyRemainingMicros: 200,
    };

    const result = replayTurn({
      headroom,
      proposedMaxCostMicros: 200,
      stages: makeStages(),
      ledger,
      dispatch,
    });

    expect(result.gate).toEqual({
      allowed: true,
      remainingMicros: 200,
      reasons: [],
    });
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledWith('required-next');

    expect(result.stopped.outcome).toBe('continue');
    expect(result.stopped.stages.map(({ status }) => status)).toEqual([
      'completed',
      'waiting',
      'waiting',
    ]);
    expect(result.decision.outcome).toBe('non_blocking');
    expect(result.decision.budget).toEqual({ exhausted: false, reasons: [] });
    expect(result.workflow.state).toBe('incomplete');
    expect(result.summary.blockers).not.toEqual(
      expect.arrayContaining([expect.stringContaining('Budget exhausted')]),
    );
    expect(result.summary.incomplete).not.toEqual(
      expect.arrayContaining([expect.stringContaining('Budget exhausted')]),
    );
    expect(result.afterSnapshot).toEqual(result.beforeSnapshot);
  });
});
