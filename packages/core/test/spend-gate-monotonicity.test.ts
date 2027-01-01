import { describe, expect, it } from 'vitest';
import {
  budgetStateFromGate,
  computeAgentDecision,
  deriveWorkflowState,
  evaluateSpendGate,
  mapWorkflowStateToCheck,
  type SpendHeadroom,
} from '../src/index.js';

const max = Number.MAX_SAFE_INTEGER;
const amounts = [0, 1, 3, max - 1, max] as const;
const optionalAmounts = [null, ...amounts] as const;
const statuses = ['reserved', 'settled', 'released', 'expired'] as const;
const dimensions = [
  ['reservationRemainingMicros', 'reservation_exhausted'],
  ['runRemainingMicros', 'run_cap'],
  ['dailyRemainingMicros', 'daily_cap'],
  ['monthlyRemainingMicros', 'monthly_cap'],
] as const;

type Input = {
  status: SpendHeadroom['status'];
  reservationRemainingMicros: number;
  runRemainingMicros: number | null;
  dailyRemainingMicros: number | null;
  monthlyRemainingMicros: number | null;
  cost: number;
};

function expected(input: Input) {
  if (input.status !== 'reserved') {
    return { allowed: false, remainingMicros: 0, reasons: ['reservation_closed'] };
  }
  const bounds: [string, number | null][] = [
    ['reservation_exhausted', input.reservationRemainingMicros],
    ['run_cap', input.runRemainingMicros],
    ['daily_cap', input.dailyRemainingMicros],
    ['monthly_cap', input.monthlyRemainingMicros],
  ] as const;
  const active = bounds.flatMap(([reason, remaining]) =>
    remaining === null ? [] : [[reason, remaining] as const],
  );
  const permitted = active.map(([, remaining]) => remaining);
  return {
    allowed: active.every(([, remaining]) => input.cost <= remaining),
    remainingMicros: Math.min(...permitted),
    reasons: active.filter(([, remaining]) => input.cost > remaining).map(([reason]) => reason),
  };
}

function headroom(input: Input): SpendHeadroom {
  return {
    status: input.status,
    reservationRemainingMicros: input.reservationRemainingMicros,
    runRemainingMicros: input.runRemainingMicros,
    dailyRemainingMicros: input.dailyRemainingMicros,
    monthlyRemainingMicros: input.monthlyRemainingMicros,
  };
}

describe('spend gate bounded combinations', () => {
  it('matches the independently calculated intersection for the deterministic matrix', () => {
    for (const status of statuses) {
      for (const reservationRemainingMicros of amounts) {
        for (const runRemainingMicros of optionalAmounts) {
          for (const dailyRemainingMicros of optionalAmounts) {
            for (const monthlyRemainingMicros of optionalAmounts) {
              for (const cost of amounts) {
                const input = {
                  status,
                  reservationRemainingMicros,
                  runRemainingMicros,
                  dailyRemainingMicros,
                  monthlyRemainingMicros,
                  cost,
                } satisfies Input;
                expect(evaluateSpendGate(headroom(input), cost)).toEqual(expected(input));
              }
            }
          }
        }
      }
    }
  });

  it('keeps denial and unrelated stop reasons when individual bounds move', () => {
    const base: Input = {
      status: 'reserved',
      reservationRemainingMicros: 2,
      runRemainingMicros: 1,
      dailyRemainingMicros: 0,
      monthlyRemainingMicros: 1,
      cost: 2,
    };
    const baseDecision = evaluateSpendGate(headroom(base), base.cost);
    expect(baseDecision.allowed).toBe(false);

    for (const [field, reason] of dimensions) {
      const lowered = { ...base, [field]: 0 } as Input;
      expect(evaluateSpendGate(headroom(lowered), lowered.cost).allowed).toBe(false);

      const raised = { ...base, [field]: max } as Input;
      const raisedReasons = evaluateSpendGate(headroom(raised), raised.cost).reasons;
      for (const otherReason of baseDecision.reasons) {
        if (otherReason !== reason) expect(raisedReasons).toContain(otherReason);
      }
    }
  });

  it('passes representative denials through agent and workflow decisions without approval', () => {
    for (const [field] of dimensions) {
      const input: Input = {
        status: 'reserved',
        reservationRemainingMicros: 4,
        runRemainingMicros: 4,
        dailyRemainingMicros: 4,
        monthlyRemainingMicros: 4,
        cost: 5,
      };
      if (field === 'reservationRemainingMicros') input.reservationRemainingMicros = 0;
      else input[field] = 0;

      const gate = evaluateSpendGate(headroom(input), input.cost);
      expect(gate.allowed).toBe(false);
      const agent = computeAgentDecision({ findings: [], budget: budgetStateFromGate(gate) });
      expect(agent.outcome).toBe('incomplete');
      const workflow = deriveWorkflowState({ decision: agent });
      expect(workflow.state).toBe('incomplete');
      for (const failureMode of ['fail_closed', 'fail_open'] as const) {
        expect(
          mapWorkflowStateToCheck({
            state: workflow.state,
            failureMode,
            mandatoryAgentAffected: false,
          }).reviewEvent,
        ).not.toBe('APPROVE');
      }
    }
  });
});
