import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App, Delivery } from '@ctr/github-app';
import {
  observeDeliveries,
  observeDeliveriesWithCompleteness,
  type DeliveryObservation,
} from '../src/delivery-observations.js';
import { startDeliverySchedule } from '../src/delivery-schedule.js';

const item = (
  id: number,
  statusCode: number,
  deliveredAt = '2026-01-01T00:00:00Z',
  redelivery = false,
): Delivery => ({ id, statusCode, deliveredAt, redelivery });

describe('delivery listing conflicts', () => {
  it.each(['array', 'completeness'] as const)(
    'drops contradictory identities in either row order through the %s observer',
    async (shape) => {
      const records: DeliveryObservation[] = [];
      const rows = [
        item(1, 500),
        item(1, 204),
        item(2, 500, '2026-01-01T00:00:01Z'),
        item(2, 500),
        item(3, 500, '2026-01-01T00:00:00Z', true),
        item(3, 500),
        item(4, 503),
        item(4, 503),
      ];
      const reversed = shape === 'array' ? rows : [...rows].reverse();
      const result =
        shape === 'array'
          ? await observeDeliveries(async (app) => (app === 'review' ? reversed : []), {
              record: async (observation) => {
                records.push(observation);
              },
            })
          : await observeDeliveriesWithCompleteness(
              async (app) => ({
                deliveries: app === 'review' ? reversed : [],
                complete: app !== 'review',
              }),
              {
                record: async (observation) => {
                  records.push(observation);
                },
              },
            );

      expect(result.review.observed).toBe(8);
      expect(result.review.ambiguous).toBe(3);
      expect(records.map(({ id }) => id)).toEqual([4, 4]);
      expect(result.review.unsuccessful.map(({ id }) => id)).toEqual([4, 4]);
      expect(result.review.read).toBe(shape === 'array' ? 'ok' : 'truncated');
      expect(result.planner.read).toBe('ok');
    },
  );

  it('keeps an ambiguous ID out of history, alerts and redrive, then recovers on a consistent scheduled tick', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
    const ambiguousId = 41;
    const siblingId = 42;
    let consistent = false;
    const listedApps: App[] = [];
    const historyIds: number[] = [];
    const claimedIds: number[] = [];
    const alerts: number[] = [];
    const metrics: Array<[App, string, number]> = [];
    const stop = startDeliverySchedule({
      clock: {
        now: () => Date.now(),
        setInterval: (callback, milliseconds) => setInterval(callback, milliseconds),
        clearInterval: (handle) => clearInterval(handle),
      },
      metrics: {
        record: async (app, outcome, value) => {
          metrics.push([app, outcome, value]);
        },
      },
      list: async () => [],
      readListing: async (app) => {
        listedApps.push(app);
        if (app !== 'review') return { deliveries: [], complete: true };
        return {
          deliveries: consistent
            ? [item(ambiguousId, 500), item(siblingId, 500)]
            : [item(ambiguousId, 500), item(ambiguousId, 204), item(siblingId, 500)],
          complete: consistent,
        };
      },
      sink: { record: async () => {} },
      readHistory: async (_app, id) => {
        historyIds.push(id);
        return {
          attempts: [1, 2, 3].map((n) => ({
            attemptId: String(n),
            completedAt: n,
            outcome: 'failed' as const,
          })),
          unresolvedRequestIds: [],
        };
      },
      claimAndRedrive: async (_app, id) => {
        claimedIds.push(id);
        return 'accepted';
      },
      notifyAlert: (alert) => {
        alerts.push(alert.deliveryId);
      },
      baseDelayMs: 1,
      maxDelayMs: 2,
    });

    await vi.advanceTimersByTimeAsync(300_000);
    expect(listedApps).toEqual(['review', 'planner']);
    expect(historyIds).toEqual([siblingId]);
    expect(claimedIds).toEqual([siblingId]);
    expect(alerts).toEqual([siblingId]);
    expect(metrics).toContainEqual(['review', 'unavailable_work', 2]);

    consistent = true;
    await vi.advanceTimersByTimeAsync(300_000);
    expect(historyIds).toEqual([siblingId, ambiguousId, siblingId]);
    expect(claimedIds).toEqual([siblingId, ambiguousId, siblingId]);
    expect(alerts).toEqual([siblingId, ambiguousId, siblingId]);
    await stop();
  });
});

afterEach(() => vi.useRealTimers());
