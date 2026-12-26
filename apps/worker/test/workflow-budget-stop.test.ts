import { describe, expect, it } from 'vitest';
import { evaluateSpendGate } from '@ctr/core';
import { decideWorkflowBudgetStop } from '../src/workflow-budget-stop.js';

const finding = {
  id: 'finding-1',
  fingerprint: 'fingerprint-1',
  agentId: 'reviewer',
  title: 'Finding',
  body: 'Evidence remains available.',
  severity: 'high',
  evidenceLevel: 'static_tool',
  confidence: 1,
  file: 'src/example.ts',
  status: 'open',
  headSha: 'a'.repeat(40),
} as const;
const stages = [
  { id: 'review', required: true, status: 'completed', findings: [finding] },
  { id: 'required-turn', required: true, status: 'pending', findings: [] },
  { id: 'optional-turn', required: false, status: 'pending', findings: [] },
] as const;
const headroom = {
  status: 'reserved',
  reservationRemainingMicros: 10,
  runRemainingMicros: 10,
  dailyRemainingMicros: null,
  monthlyRemainingMicros: null,
} as const;

describe('workflow budget stop', () => {
  it('preserves completed findings and marks remaining required and optional work', () => {
    const gate = evaluateSpendGate(headroom, 11);
    const input = { gate, stages };
    const snapshot = structuredClone(input);
    const result = decideWorkflowBudgetStop(input);
    expect(result).toEqual({
      outcome: 'budget_stopped',
      completeness: 'incomplete',
      budget: { exhausted: true, reasons: ['reservation_exhausted', 'run_cap'] },
      findings: [finding],
      stages: [
        { id: 'review', required: true, status: 'completed' },
        { id: 'required-turn', required: true, status: 'waiting' },
        { id: 'optional-turn', required: false, status: 'stopped_budget' },
      ],
    });
    expect(input).toEqual(snapshot);
    expect(decideWorkflowBudgetStop(input)).toEqual(result);
  });

  it('never presents an optional-only stop as approval', () => {
    const result = decideWorkflowBudgetStop({
      gate: evaluateSpendGate(headroom, 11),
      stages: [stages[0], stages[2]],
    });
    expect(result.outcome).toBe('budget_stopped');
    expect(result.completeness).toBe('complete');
    expect(result.budget.exhausted).toBe(true);
    expect(result.stages[1]?.status).toBe('stopped_budget');
  });

  it('leaves pending work waiting for a healthy gate and does not claim approval', () => {
    const result = decideWorkflowBudgetStop({ gate: evaluateSpendGate(headroom, 10), stages });
    expect(result.outcome).toBe('continue');
    expect(result.completeness).toBe('incomplete');
    expect(result.stages.map((s) => s.status)).toEqual(['completed', 'waiting', 'waiting']);
    expect(result.findings).toEqual([finding]);
    expect(result.budget).toEqual({ exhausted: false, reasons: [] });
  });

  it('rejects inconsistent gates, stage records and findings without changing input', () => {
    const gate = evaluateSpendGate(headroom, 11);
    const badInputs: unknown[] = [
      { gate: { ...gate, reasons: [] }, stages },
      { gate, stages: [stages[0], stages[0]] },
      { gate, stages: [{ ...stages[1], findings: [finding] }] },
      { gate, stages: [{ ...stages[1], required: undefined }] },
      { gate, stages: [{ ...stages[1], status: 'unknown' }] },
    ];
    for (const input of badInputs) {
      const snapshot = structuredClone(input);
      expect(() => decideWorkflowBudgetStop(input)).toThrow();
      expect(input).toEqual(snapshot);
    }
  });
});
