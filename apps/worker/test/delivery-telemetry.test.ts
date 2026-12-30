import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App, Delivery } from '@ctr/github-app';
import { createDeliveryMetrics } from '@ctr/observability';
import { startDeliverySchedule } from '../src/delivery-schedule.js';

const item: Delivery = {
  id: 987654321,
  statusCode: 500,
  deliveredAt: '2026-01-01T00:00:00Z',
  redelivery: false,
};

afterEach(() => vi.useRealTimers());

describe('delivery schedule telemetry', () => {
  it('records separate app totals per interval, including unavailable work and recovery', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(10000);
    const points: { attributes: Record<string, string>; value: number }[] = [];
    const telemetry = createDeliveryMetrics({
      createHistogram: () => ({
        record: (value: number, attributes: Record<string, string>) => {
          points.push({ attributes, value });
        },
      }),
    } as never);
    let failMeasurement = true;
    const metrics = {
      async record(app: string, outcome: string, value: number) {
        if (failMeasurement) {
          failMeasurement = false;
          throw new Error('private measurement exception text');
        }
        await telemetry.record(app, outcome, value);
      },
    };
    let interval = 0;
    const list = vi.fn(async (app: App): Promise<Delivery[]> => {
      if (interval === 0 && app === 'review') return [item];
      if (interval === 0 && app === 'planner') throw new Error('private list exception text');
      return [];
    });
    const stop = startDeliverySchedule({
      clock: {
        now: () => Date.now(),
        setInterval: (callback, milliseconds) => setInterval(callback, milliseconds),
        clearInterval: (handle) => clearInterval(handle),
      },
      metrics,
      list,
      sink: { record: async () => undefined },
      readHistory: async () => ({
        attempts: [1, 2, 3].map((n) => ({
          attemptId: `secret-attempt-${n}`,
          completedAt: n,
          outcome: 'failed' as const,
        })),
        unresolvedRequestIds: [],
      }),
      claimAndRedrive: async () => 'accepted',
      baseDelayMs: 1,
      maxDelayMs: 2,
    });
    try {
      await vi.advanceTimersByTimeAsync(300000);
      interval++;
      await vi.advanceTimersByTimeAsync(300000);
      const labels = (point: (typeof points)[number]) => point.attributes;
      const value = (app: string, outcome: string) =>
        points.find((point) => labels(point).app === app && labels(point).outcome === outcome)
          ?.value;
      expect(value('review', 'observed_failures')).toBe(0);
      expect(value('review', 'accepted_requests')).toBe(1);
      expect(value('review', 'alert_conditions')).toBe(1);
      expect(value('planner', 'unavailable_work')).toBe(1);
      expect(points).toHaveLength(15);
      expect(
        points
          .filter(
            (point) =>
              point.attributes.app === 'planner' && point.attributes.outcome === 'unavailable_work',
          )
          .map((point) => point.value),
      ).toEqual([1, 0]);
      expect(
        points
          .filter(
            (point) =>
              point.attributes.app === 'review' && point.attributes.outcome === 'accepted_requests',
          )
          .map((point) => point.value),
      ).toEqual([1, 0]);
      const serialized = JSON.stringify(points);
      expect(serialized).not.toContain('987654321');
      expect(serialized).not.toContain('secret-attempt');
      expect(serialized).not.toContain('private list exception text');
      expect(serialized).not.toContain('private measurement exception text');
      expect(list).toHaveBeenCalledTimes(4);
    } finally {
      await stop();
    }
  });
});
