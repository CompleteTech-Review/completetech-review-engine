import { describe, expect, it, vi } from 'vitest';
import type { Attributes } from '@opentelemetry/api';
import { computeSpendSnapshot, type SpendSnapshot } from '@ctr/core';
import { recordSpendTelemetry, type ReviewLogRecord, type ReviewTelemetry } from '../src/index.js';

interface RecordedHistogram {
  readonly name: string;
  readonly value: number;
  readonly attributes: Attributes;
}

function recordingTelemetry(): {
  telemetry: ReviewTelemetry;
  histograms: RecordedHistogram[];
  logs: ReviewLogRecord[];
} {
  const histograms: RecordedHistogram[] = [];
  const logs: ReviewLogRecord[] = [];
  const telemetry = {
    startSpan: vi.fn(),
    recordCounter: vi.fn(),
    recordHistogram: (name: string, value: number, attributes: Attributes = {}) => {
      histograms.push({ name, value, attributes });
    },
    log: (record: ReviewLogRecord) => {
      logs.push(record);
    },
  } as ReviewTelemetry;
  return { telemetry, histograms, logs };
}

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

describe('spend telemetry adapter', () => {
  it('records committed/reserved/actual metrics, model/tool attribution and anomaly logs', () => {
    const { telemetry, histograms, logs } = recordingTelemetry();
    const spend = computeSpendSnapshot({
      reservations: [{ status: 'reserved', requestedCostMicros: 1000, reservedCostMicros: 1000 }],
      usageEvents: [
        { kind: 'model', units: 10, costMicros: 900, details: { model: 'gpt' } },
        { kind: 'model', units: 1, costMicros: 100, details: { model: 'claude' } },
        { kind: 'tool', units: 1, costMicros: 100, details: { tool: 'eslint' } },
      ],
    });

    const anomalies = recordSpendTelemetry(
      telemetry,
      { runId: 'run-1', tenantId: 'tenant-1' },
      spend,
      { maxModelShare: 0.8, minShareMicros: 0 },
    );

    expect(anomalies.map((anomaly) => anomaly.code)).toEqual([
      'actual_exceeds_committed',
      'model_concentration',
    ]);
    expect(histograms.map((histogram) => histogram.name)).toEqual(
      expect.arrayContaining([
        'ctr.spend.committed_micros',
        'ctr.spend.reserved_micros',
        'ctr.spend.actual_micros',
        'ctr.spend.settled_micros',
        'ctr.spend.overage_micros',
        'ctr.spend.released_micros',
        'ctr.spend.unattributed_model_micros',
        'ctr.spend.unattributed_tool_micros',
        'ctr.spend.model_micros',
        'ctr.spend.model_units',
        'ctr.spend.tool_micros',
        'ctr.spend.tool_units',
      ]),
    );
    expect(
      histograms.find((histogram) => histogram.name === 'ctr.spend.actual_micros')?.value,
    ).toBe(1100);
    expect(histograms.filter((histogram) => histogram.name === 'ctr.spend.model_micros')).toEqual([
      expect.objectContaining({
        value: 100,
        attributes: expect.objectContaining({ model: 'claude' }),
      }),
      expect.objectContaining({
        value: 900,
        attributes: expect.objectContaining({ model: 'gpt' }),
      }),
    ]);
    expect(
      histograms.find((histogram) => histogram.name === 'ctr.spend.tool_micros')?.attributes,
    ).toMatchObject({ tool: 'eslint', 'ctr.tenant_id': 'tenant-1' });

    expect(logs).toHaveLength(2);
    expect(logs[0]).toMatchObject({
      level: 'error',
      event: 'spend.anomaly',
      runId: 'run-1',
      tenantId: 'tenant-1',
      attributes: {
        code: 'actual_exceeds_committed',
        actual_micros: 1100,
        committed_micros: 1000,
      },
    });
    expect(logs[1]).toMatchObject({
      level: 'warn',
      event: 'spend.anomaly',
      attributes: {
        code: 'model_concentration',
        model: 'gpt',
        actual_micros: 1100,
        attributed_micros: 900,
      },
    });
    expect(logs[1]?.attributes?.['share']).toBeCloseTo(900 / 1100);
  });

  it('records metrics without logs when there is no anomaly', () => {
    const { telemetry, histograms, logs } = recordingTelemetry();
    const spend = snapshot({
      actualMicros: 100,
      byModel: {
        a: { actualMicros: 50, units: 1, events: 1 },
        b: { actualMicros: 50, units: 1, events: 1 },
      },
    });

    const anomalies = recordSpendTelemetry(
      telemetry,
      { runId: 'run-2', tenantId: 'tenant-2' },
      spend,
      { maxModelShare: 0.9, minShareMicros: 0 },
    );

    expect(anomalies).toEqual([]);
    expect(logs).toEqual([]);
    expect(
      histograms.find((histogram) => histogram.name === 'ctr.spend.actual_micros')?.value,
    ).toBe(100);
  });
});
