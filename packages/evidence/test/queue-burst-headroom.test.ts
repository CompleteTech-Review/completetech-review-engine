import { describe, expect, it } from 'vitest';
import { projectQueueBurstHeadroom } from '../src/queue-burst-headroom.js';

const queue = (name: string, overrides: Record<string, unknown> = {}) => ({
  identity: { scope: 'prod', name },
  capacity: { state: 'finite', value: 10, unit: 'messages' },
  initialBacklog: { value: 2, unit: 'messages' },
  timeUnit: 'seconds',
  intervals: [
    { start: 0, end: 1, arrivals: 3, completedRemovals: 2 },
    { start: 2, end: 3, arrivals: 1, completedRemovals: 3 },
  ],
  ...overrides,
});

describe('offline queue burst headroom projection', () => {
  it('reports transient peak demand and recovers without carrying unused service forward', () => {
    const result = projectQueueBurstHeadroom({ queues: [queue('jobs')] });
    expect(result.observations[0]).toMatchObject({
      code: 'capacity-safe',
      peakDemand: 5,
      finalBacklog: 1,
      evidenceLevel: 'model_inferred',
    });
    expect(result.observations[0]?.firstCrossing).toBeUndefined();
  });

  it('reports the first crossing even when later removals recover backlog', () => {
    const result = projectQueueBurstHeadroom({
      queues: [
        queue('jobs', {
          capacity: { state: 'finite', value: 4, unit: 'messages' },
          initialBacklog: { value: 3, unit: 'messages' },
          intervals: [{ start: 4, end: 5, arrivals: 2, completedRemovals: 5 }],
        }),
      ],
    });
    expect(result.observations[0]).toMatchObject({
      code: 'capacity-exceeded',
      peakDemand: 5,
      firstCrossing: { interval: 0, phase: 'arrivals', demand: 5, capacity: 4 },
      finalBacklog: 0,
    });
  });

  it('accepts exact capacity and keeps same names in separate scopes independent', () => {
    const result = projectQueueBurstHeadroom({
      queues: [
        queue('jobs', {
          capacity: { state: 'finite', value: 5, unit: 'messages' },
          initialBacklog: { value: 2, unit: 'messages' },
          intervals: [{ start: 0, end: 1, arrivals: 3, completedRemovals: 0 }],
        }),
        queue('jobs', {
          identity: { scope: 'staging', name: 'jobs' },
          initialBacklog: { value: 0, unit: 'messages' },
          intervals: [],
        }),
      ],
    });
    expect(result.observations.map((item) => item.code)).toEqual([
      'capacity-safe',
      'capacity-safe',
    ]);
    expect(result.observations.map((item) => item.queue.scope)).toEqual(['prod', 'staging']);
  });

  it('preserves unknown capacity as incomparable without guessing', () => {
    expect(
      projectQueueBurstHeadroom({
        queues: [queue('jobs', { capacity: { state: 'unknown' } })],
      }).observations[0],
    ).toMatchObject({ code: 'limit-unknown', peakDemand: 5 });
  });

  it('rejects wrong units, overlapping or boundary-conflicting intervals, and duplicate queues', () => {
    expect(() =>
      projectQueueBurstHeadroom({
        queues: [queue('jobs', { capacity: { state: 'finite', value: 10, unit: 'bytes' } })],
      }),
    ).toThrow('units must match');
    for (const intervals of [
      [
        { start: 0, end: 2, arrivals: 1, completedRemovals: 0 },
        { start: 2, end: 3, arrivals: 1, completedRemovals: 0 },
      ],
      [
        { start: 0, end: 3, arrivals: 1, completedRemovals: 0 },
        { start: 2, end: 4, arrivals: 1, completedRemovals: 0 },
      ],
    ]) {
      expect(() => projectQueueBurstHeadroom({ queues: [queue('jobs', { intervals })] })).toThrow(
        'intervals must have unambiguous gaps',
      );
    }
    expect(() => projectQueueBurstHeadroom({ queues: [queue('jobs'), queue('jobs')] })).toThrow(
      'duplicate queue identity',
    );
  });

  it('rejects unsafe counts and arithmetic overflow', () => {
    expect(() =>
      projectQueueBurstHeadroom({
        queues: [
          queue('jobs', {
            initialBacklog: { value: Number.MAX_SAFE_INTEGER + 1, unit: 'messages' },
          }),
        ],
      }),
    ).toThrow('safe integer');
    expect(() =>
      projectQueueBurstHeadroom({
        queues: [
          queue('jobs', {
            initialBacklog: { value: Number.MAX_SAFE_INTEGER, unit: 'messages' },
            intervals: [{ start: 0, end: 1, arrivals: 1, completedRemovals: 0 }],
          }),
        ],
      }),
    ).toThrow('safe arithmetic');
  });
});
