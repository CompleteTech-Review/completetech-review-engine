import { describe, expect, it } from 'vitest';
import {
  budgetStateFromGate,
  BudgetStateSchema,
  computeAgentDecision,
  deriveWorkflowState,
  evaluateSpendGate,
  mapWorkflowStateToCheck,
  type Finding,
  type SpendHeadroom,
} from '../src/index.js';

function headroom(overrides: Partial<SpendHeadroom> = {}): SpendHeadroom {
  return {
    status: 'reserved',
    reservationRemainingMicros: 1000,
    runRemainingMicros: null,
    dailyRemainingMicros: null,
    monthlyRemainingMicros: null,
    ...overrides,
  };
}

const advisory: Finding = {
  id: 'f1',
  fingerprint: 'fp1',
  agentId: 'dataguard',
  title: 'Consider an index',
  body: 'A lookup on this column scans the table.',
  severity: 'low',
  evidenceLevel: 'model_inferred',
  confidence: 0.6,
  file: 'db/query.sql',
  line: 3,
  status: 'open',
  headSha: 'a'.repeat(40),
};

describe('stop-before-overspend gate', () => {
  it('allows a call that fits every configured bound', () => {
    const decision = evaluateSpendGate(
      headroom({
        runRemainingMicros: 800,
        dailyRemainingMicros: 900,
        monthlyRemainingMicros: 5000,
      }),
      800,
    );
    expect(decision).toEqual({ allowed: true, remainingMicros: 800, reasons: [] });
  });

  it('treats unset caps as unbounded but still honours the reservation', () => {
    expect(evaluateSpendGate(headroom(), 1000).allowed).toBe(true);
    expect(evaluateSpendGate(headroom(), 1001)).toEqual({
      allowed: false,
      remainingMicros: 1000,
      reasons: ['reservation_exhausted'],
    });
  });

  it('stops before a call that would cross a cap and names every crossed bound in order', () => {
    const decision = evaluateSpendGate(
      headroom({ runRemainingMicros: 100, dailyRemainingMicros: 0, monthlyRemainingMicros: 50 }),
      200,
    );
    expect(decision).toEqual({
      allowed: false,
      remainingMicros: 0,
      reasons: ['run_cap', 'daily_cap', 'monthly_cap'],
    });
  });

  it('lets a zero-cost call through an exhausted cap but stops any positive cost', () => {
    expect(evaluateSpendGate(headroom({ dailyRemainingMicros: 0 }), 0).allowed).toBe(true);
    expect(evaluateSpendGate(headroom({ dailyRemainingMicros: 0 }), 1).reasons).toEqual([
      'daily_cap',
    ]);
  });

  it('never allows spend on a closed reservation', () => {
    for (const status of ['settled', 'released', 'expired'] as const) {
      expect(evaluateSpendGate(headroom({ status }), 0)).toEqual({
        allowed: false,
        remainingMicros: 0,
        reasons: ['reservation_closed'],
      });
    }
  });

  it('rejects malformed headroom and cost estimates', () => {
    expect(() => evaluateSpendGate(headroom(), -1)).toThrow();
    expect(() => evaluateSpendGate(headroom(), 1.5)).toThrow();
    expect(() => evaluateSpendGate({ ...headroom(), dailyRemainingMicros: -5 }, 1)).toThrow();
    expect(() => evaluateSpendGate({ ...headroom(), extra: true }, 1)).toThrow();
    expect(() => evaluateSpendGate({ status: 'reserved' }, 1)).toThrow();
  });

  it('keeps every monetary bound within exact JavaScript integer precision', () => {
    const max = Number.MAX_SAFE_INTEGER;
    expect(evaluateSpendGate(headroom({ reservationRemainingMicros: max }), max)).toEqual({
      allowed: true,
      remainingMicros: max,
      reasons: [],
    });
    for (const field of [
      'reservationRemainingMicros',
      'runRemainingMicros',
      'dailyRemainingMicros',
      'monthlyRemainingMicros',
    ]) {
      expect(() => evaluateSpendGate({ ...headroom(), [field]: max + 1 }, 0)).toThrow();
    }
    for (const cost of [max + 1, NaN, Infinity, -Infinity]) {
      expect(() => evaluateSpendGate(headroom(), cost)).toThrow();
    }
  });

  it('rejects contradictory gate results instead of erasing their stop reasons', () => {
    expect(() =>
      budgetStateFromGate({
        allowed: true,
        remainingMicros: 0,
        reasons: ['daily_cap'],
      }),
    ).toThrow();
    expect(() =>
      budgetStateFromGate({
        allowed: false,
        remainingMicros: 0,
        reasons: [],
      }),
    ).toThrow();
    expect(() =>
      budgetStateFromGate({
        allowed: true,
        remainingMicros: -1,
        reasons: [],
      }),
    ).toThrow();
  });

  it('derives a consistent budget state', () => {
    expect(budgetStateFromGate(evaluateSpendGate(headroom(), 1))).toEqual({
      exhausted: false,
      reasons: [],
    });
    expect(
      budgetStateFromGate(evaluateSpendGate(headroom({ monthlyRemainingMicros: 0 }), 1)),
    ).toEqual({ exhausted: true, reasons: ['monthly_cap'] });
    expect(() => BudgetStateSchema.parse({ exhausted: true, reasons: [] })).toThrow();
    expect(() => BudgetStateSchema.parse({ exhausted: false, reasons: ['run_cap'] })).toThrow();
  });
});

describe('budget exhaustion never produces an approval', () => {
  const exhausted = { exhausted: true, reasons: ['daily_cap' as const] };

  it.each(['settled', 'released', 'expired'] as const)(
    'carries a %s reservation refusal to a non-approval',
    (status) => {
      const gate = evaluateSpendGate(headroom({ status }), 0);
      const decision = computeAgentDecision({ findings: [], budget: budgetStateFromGate(gate) });
      const workflow = deriveWorkflowState({ decision });
      expect(workflow.state).toBe('incomplete');
      expect(workflow.reasons).toContain('budget exhausted: reservation_closed');
      for (const failureMode of ['fail_closed', 'fail_open'] as const) {
        expect(
          mapWorkflowStateToCheck({
            state: workflow.state,
            failureMode,
            mandatoryAgentAffected: false,
          }).reviewEvent,
        ).not.toBe('APPROVE');
      }
    },
  );

  it.each([
    ['reservationRemainingMicros', 'reservation_exhausted'],
    ['runRemainingMicros', 'run_cap'],
    ['dailyRemainingMicros', 'daily_cap'],
    ['monthlyRemainingMicros', 'monthly_cap'],
  ] as const)(
    'carries a denied %s through completed findings to a non-approval',
    (field, reason) => {
      const gate = evaluateSpendGate(headroom({ [field]: 0 }), 1);
      expect(gate.allowed).toBe(false);
      expect(gate.reasons).toEqual([reason]);
      const decision = computeAgentDecision({
        findings: [advisory],
        budget: budgetStateFromGate(gate),
      });
      expect(decision.findingEvaluations).toHaveLength(1);
      const workflow = deriveWorkflowState({ decision });
      expect(workflow.state).toBe('incomplete');
      expect(workflow.reasons).toContain(`budget exhausted: ${reason}`);
      for (const failureMode of ['fail_closed', 'fail_open'] as const) {
        expect(
          mapWorkflowStateToCheck({
            state: workflow.state,
            failureMode,
            mandatoryAgentAffected: false,
          }).reviewEvent,
        ).not.toBe('APPROVE');
      }
    },
  );

  it('makes an otherwise clean decision incomplete', () => {
    const clean = computeAgentDecision({ findings: [] });
    expect(clean.outcome).toBe('non_blocking');
    expect(clean.budget).toBeUndefined();

    const decision = computeAgentDecision({ findings: [], budget: exhausted });
    expect(decision.outcome).toBe('incomplete');
    expect(decision.blocking).toBe(true);
    expect(decision.reasons).toEqual(['budget exhausted: daily_cap']);
    expect(decision.budget).toEqual(exhausted);
  });

  it('keeps a healthy budget state non-blocking', () => {
    const decision = computeAgentDecision({
      findings: [],
      budget: { exhausted: false, reasons: [] },
    });
    expect(decision.outcome).toBe('non_blocking');
  });

  it('keeps completed blocking findings blocking', () => {
    const decision = computeAgentDecision({
      findings: [{ ...advisory, severity: 'blocker', evidenceLevel: 'static_tool', confidence: 1 }],
      budget: exhausted,
    });
    expect(decision.outcome).toBe('blocking');
    expect(decision.reasons[0]).toBe('budget exhausted: daily_cap');
  });

  it('rejects an inconsistent budget state on the decision input', () => {
    expect(() =>
      computeAgentDecision({ findings: [], budget: { exhausted: true, reasons: [] } }),
    ).toThrow();
  });

  it('maps to an incomplete workflow state and never to an APPROVE review event', () => {
    for (const findings of [[], [advisory]]) {
      const decision = computeAgentDecision({ findings, budget: exhausted });
      const state = deriveWorkflowState({ decision, hasNotes: true });
      expect(state.state).toBe('incomplete');
      expect(state.reasons).toContain('budget exhausted: daily_cap');
      for (const failureMode of ['fail_closed', 'fail_open'] as const) {
        const mapping = mapWorkflowStateToCheck({
          state: state.state,
          failureMode,
          mandatoryAgentAffected: false,
        });
        expect(mapping.reviewEvent).not.toBe('APPROVE');
      }
    }
  });

  it('retains completed findings and exhaustion through workflow and check mapping', () => {
    const blocking = {
      ...advisory,
      severity: 'blocker',
      evidenceLevel: 'static_tool',
      confidence: 1,
    };
    const decision = computeAgentDecision({ findings: [blocking], budget: exhausted });
    expect(decision.findingEvaluations).toHaveLength(1);
    expect(decision.findingEvaluations[0]?.blocking).toBe(true);
    for (const humanReviewRequested of [false, true]) {
      const workflow = deriveWorkflowState({ decision, humanReviewRequested });
      expect(workflow.state).toBe('incomplete');
      expect(workflow.blocking).toBe(true);
      expect(workflow.requiresHuman).toBe(true);
      expect(
        mapWorkflowStateToCheck({
          state: workflow.state,
          failureMode: 'fail_closed',
          mandatoryAgentAffected: true,
        }).reviewEvent,
      ).not.toBe('APPROVE');
    }
  });

  it('fails closed on a decision whose budget is exhausted even if its outcome claims a pass', () => {
    const tampered = { ...computeAgentDecision({ findings: [] }), budget: exhausted };
    expect(deriveWorkflowState({ decision: tampered }).state).toBe('incomplete');
  });
});
