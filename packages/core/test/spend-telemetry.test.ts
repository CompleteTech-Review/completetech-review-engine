import { describe, expect, it } from 'vitest';
import {
  SpendAnomalyPolicySchema,
  computeSpendSnapshot,
  detectSpendAnomalies,
  type SpendSnapshot,
} from '../src/index.js';

function snapshot(overrides: Partial<SpendSnapshot> = {}): SpendSnapshot {
  return {
    committedMicros: 1000,
    reservedMicros: 0,
    actualMicros: 0,
    settledMicros: 0,
    overageMicros: 0,
    releasedMicros: 0,
    byModel: {},
    byTool: {},
    unattributedModelMicros: 0,
    unattributedToolMicros: 0,
    ...overrides,
  };
}

describe('spend snapshot', () => {
  it('aggregates committed, reserved and actual spend with model and tool attribution', () => {
    const result = computeSpendSnapshot({
      reservations: [
        { status: 'reserved', requestedCostMicros: 5000, reservedCostMicros: 4000 },
        { status: 'settled', requestedCostMicros: 2000, reservedCostMicros: 2000 },
        { status: 'released', requestedCostMicros: 1000, reservedCostMicros: 0 },
      ],
      usageEvents: [
        {
          kind: 'model',
          units: 10,
          costMicros: 1500,
          details: { model: 'gpt-5', provider: 'openai' },
        },
        { kind: 'model', units: 2, costMicros: 500, details: { model: 'gpt-5' } },
        { kind: 'tool', units: 1, costMicros: 300, details: { tool: 'eslint' } },
        { kind: 'review', units: 0.5, costMicros: 100, details: {} },
        { kind: 'model', units: 1, costMicros: 200, details: {} },
        { kind: 'tool', units: 1, costMicros: 100, details: {} },
      ],
      settlements: [{ settledCostMicros: 2000, overageCostMicros: 50, releasedCostMicros: 1000 }],
    });

    expect(result).toEqual({
      committedMicros: 8000,
      reservedMicros: 4000,
      actualMicros: 2700,
      settledMicros: 2000,
      overageMicros: 50,
      releasedMicros: 1000,
      byModel: {
        'gpt-5': { actualMicros: 2000, units: 12, events: 2 },
      },
      byTool: {
        eslint: { actualMicros: 300, units: 1, events: 1 },
      },
      unattributedModelMicros: 200,
      unattributedToolMicros: 100,
    });
  });

  it('returns an empty snapshot for empty ledger input', () => {
    expect(computeSpendSnapshot({})).toEqual(snapshot({ committedMicros: 0 }));
  });

  it('rejects invalid ledger rows instead of silently normalizing them', () => {
    expect(() =>
      computeSpendSnapshot({
        usageEvents: [{ kind: 'model', units: 1, costMicros: -1, details: { model: 'gpt' } }],
      }),
    ).toThrow();
    expect(() =>
      computeSpendSnapshot({
        usageEvents: [{ kind: 'model', units: 1, costMicros: 1.5, details: { model: 'gpt' } }],
      }),
    ).toThrow();
    expect(() =>
      computeSpendSnapshot({
        usageEvents: [{ kind: 'model', units: 1, costMicros: 1, details: { model: '' } }],
      }),
    ).toThrow();
    expect(() =>
      computeSpendSnapshot({
        usageEvents: [{ kind: 'bogus', units: 1, costMicros: 1, details: {} }] as never,
      }),
    ).toThrow();
  });
});

describe('spend anomalies', () => {
  it('alerts when actual spend exceeds committed spend', () => {
    const anomalies = detectSpendAnomalies(snapshot({ committedMicros: 100, actualMicros: 200 }));
    expect(anomalies).toEqual([
      expect.objectContaining({
        code: 'actual_exceeds_committed',
        severity: 'critical',
        actualMicros: 200,
        committedMicros: 100,
      }),
    ]);
  });

  it('alerts on overage and unattributed model/tool spend', () => {
    const anomalies = detectSpendAnomalies(
      snapshot({
        actualMicros: 1000,
        overageMicros: 50,
        unattributedModelMicros: 10,
        unattributedToolMicros: 5,
      }),
    );
    expect(anomalies).toEqual([
      expect.objectContaining({
        code: 'overage',
        actualMicros: 1000,
        overageMicros: 50,
      }),
      expect.objectContaining({
        code: 'unattributed_model_spend',
        actualMicros: 1000,
        unattributedMicros: 10,
      }),
      expect.objectContaining({
        code: 'unattributed_tool_spend',
        actualMicros: 1000,
        unattributedMicros: 5,
      }),
    ]);
  });

  it('alerts when one model or tool dominates actual spend above the threshold', () => {
    const anomalies = detectSpendAnomalies(
      snapshot({
        committedMicros: 2000,
        actualMicros: 1000,
        byModel: {
          big: { actualMicros: 900, units: 9, events: 9 },
          small: { actualMicros: 100, units: 1, events: 1 },
        },
        byTool: {
          bigtool: { actualMicros: 900, units: 9, events: 9 },
        },
      }),
      { maxModelShare: 0.8, maxToolShare: 0.8, minShareMicros: 0 },
    );

    expect(anomalies).toEqual([
      expect.objectContaining({
        code: 'model_concentration',
        model: 'big',
        actualMicros: 1000,
        attributedMicros: 900,
      }),
      expect.objectContaining({
        code: 'tool_concentration',
        tool: 'bigtool',
        actualMicros: 1000,
        attributedMicros: 900,
      }),
    ]);
    expect(anomalies[0]?.share).toBe(0.9);
  });

  it('does not alert for balanced spend within the thresholds', () => {
    const anomalies = detectSpendAnomalies(
      snapshot({
        actualMicros: 100,
        byModel: {
          a: { actualMicros: 50, units: 1, events: 1 },
          b: { actualMicros: 50, units: 1, events: 1 },
        },
      }),
      { maxModelShare: 0.9, minShareMicros: 0 },
    );
    expect(anomalies).toEqual([]);
  });

  it('sorts alerts deterministically by code and attribution', () => {
    const anomalies = detectSpendAnomalies(
      snapshot({
        committedMicros: 100,
        actualMicros: 200,
        overageMicros: 10,
        unattributedModelMicros: 5,
        unattributedToolMicros: 5,
        byModel: {
          big: { actualMicros: 150, units: 1, events: 1 },
          small: { actualMicros: 50, units: 1, events: 1 },
        },
        byTool: {
          bigtool: { actualMicros: 150, units: 1, events: 1 },
        },
      }),
      { maxModelShare: 0.5, maxToolShare: 0.5, minShareMicros: 0 },
    );

    expect(anomalies.map((anomaly) => anomaly.code)).toEqual([
      'actual_exceeds_committed',
      'model_concentration',
      'overage',
      'tool_concentration',
      'unattributed_model_spend',
      'unattributed_tool_spend',
    ]);
  });

  it('validates thresholds and keeps the share boundaries inclusive', () => {
    expect(() => SpendAnomalyPolicySchema.parse({ maxModelShare: 1.1 })).toThrow();
    expect(() => SpendAnomalyPolicySchema.parse({ minShareMicros: -1 })).toThrow();

    const atBoundary = detectSpendAnomalies(
      snapshot({
        actualMicros: 100,
        byModel: {
          only: { actualMicros: 90, units: 1, events: 1 },
        },
      }),
      { maxModelShare: 0.9, minShareMicros: 0 },
    );
    expect(atBoundary).toEqual([]);
  });
});
