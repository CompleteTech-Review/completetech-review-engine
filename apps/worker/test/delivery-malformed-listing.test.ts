import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App, Delivery } from '@ctr/github-app';
import { startDeliverySchedule } from '../src/delivery-schedule.js';
import {
  observeDeliveries,
  observeDeliveriesWithCompleteness,
  type DeliveryListingReader,
  type DeliveryObservation,
} from '../src/delivery-observations.js';

const delivery = (id: number, statusCode = 200): Delivery => ({
  id,
  deliveredAt: '2026-01-01T00:00:00Z',
  statusCode,
  redelivery: false,
});

const failed = {
  read: 'failed',
  observed: 0,
  recorded: 0,
  sinkFailed: 0,
  unsuccessful: [],
};

describe('malformed delivery listing isolation', () => {
  afterEach(() => vi.useRealTimers());

  it('rejects malformed envelopes, completeness, sparse arrays and late rows before writing', async () => {
    const sparse: Delivery[] = [];
    sparse.length = 2;
    sparse[0] = delivery(1);
    const malformed = [
      null,
      { deliveries: [], complete: 1 },
      { deliveries: sparse, complete: true },
      { deliveries: [delivery(1), { ...delivery(2), statusCode: 600 }], complete: true },
    ];

    for (const value of malformed) {
      const record = vi.fn(async (_item: DeliveryObservation) => {});
      const result = await observeDeliveriesWithCompleteness(
        (async (app: App) =>
          app === 'review' ? value : { deliveries: [], complete: true }) as DeliveryListingReader,
        { record },
      );

      expect(result.review).toEqual(failed);
      expect(result.planner.read).toBe('ok');
      expect(record).not.toHaveBeenCalled();
    }
  });

  it('isolates throwing array readers and preserves valid truncated rows and sink failure counts', async () => {
    const record = vi.fn(async (item: DeliveryObservation) => {
      if (item.id === 3) throw new Error('sink failure');
    });
    const result = await observeDeliveries(
      (async (app: App) => {
        if (app === 'review') throw new Error('reader failure');
        return [delivery(2, 503), delivery(3, 204)];
      }) as (app: App) => Promise<Delivery[]>,
      { record },
    );

    expect(result.review).toEqual(failed);
    expect(result.planner).toEqual({
      read: 'ok',
      observed: 2,
      recorded: 1,
      sinkFailed: 1,
      unsuccessful: [{ app: 'planner', ...delivery(2, 503) }],
    });
    expect(record.mock.calls.map(([item]) => item.id)).toEqual([2, 3]);
  });

  it('rejects a malformed late row from the array reader without recording earlier rows', async () => {
    const record = vi.fn(async (_item: DeliveryObservation) => {});
    const result = await observeDeliveries(
      (async (app: App) =>
        app === 'review'
          ? [delivery(4), { ...delivery(5), redelivery: 'false' }]
          : [delivery(6)]) as unknown as (app: App) => Promise<Delivery[]>,
      { record },
    );

    expect(result.review).toEqual(failed);
    expect(result.planner).toEqual({
      read: 'ok',
      observed: 1,
      recorded: 1,
      sinkFailed: 0,
      unsuccessful: [],
    });
    expect(record.mock.calls.map(([item]) => [item.app, item.id])).toEqual([['planner', 6]]);
  });

  it('keeps the five-minute schedule running, reports per-app unavailable totals and recovers next tick', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
    const firstBad: Delivery[] = [delivery(11), { ...delivery(12), deliveredAt: 'bad' }];
    const readListing = vi.fn(async (app: App) => {
      if (readListing.mock.calls.length <= 2) {
        return app === 'review'
          ? ({ deliveries: firstBad, complete: true } as unknown as {
              deliveries: Delivery[];
              complete: boolean;
            })
          : { deliveries: [delivery(21, 503)], complete: true };
      }
      return { deliveries: [], complete: true };
    });
    const record = vi.fn(async (_item: DeliveryObservation) => {});
    const readHistory = vi.fn(async () => ({
      attempts: [{ attemptId: 'planner-failure', completedAt: 0, outcome: 'failed' as const }],
      unresolvedRequestIds: [],
    }));
    const claimAndRedrive = vi.fn(async (): Promise<'accepted'> => 'accepted');
    const metrics = { record: vi.fn(async (_app: App, _outcome: string, _value: number) => {}) };
    const clock = {
      now: () => 10_000,
      setInterval: (callback: () => void, milliseconds: number) =>
        setInterval(callback, milliseconds),
      clearInterval: (handle: ReturnType<typeof setInterval>) => clearInterval(handle),
    };
    const stop = startDeliverySchedule({
      clock,
      metrics,
      list: async () => [],
      readListing,
      sink: { record },
      readHistory,
      claimAndRedrive,
      baseDelayMs: 100,
      maxDelayMs: 400,
    });

    await vi.advanceTimersByTimeAsync(300_000);
    expect(metrics.record.mock.calls).toContainEqual(['review', 'unavailable_work', 1]);
    expect(metrics.record.mock.calls).toContainEqual(['planner', 'unavailable_work', 0]);
    expect(record.mock.calls.map(([item]) => [item.app, item.id])).toEqual([['planner', 21]]);
    expect(claimAndRedrive.mock.calls).toEqual([['planner', 21]]);

    await vi.advanceTimersByTimeAsync(300_000);
    expect(metrics.record.mock.calls).toContainEqual(['review', 'unavailable_work', 0]);
    expect(metrics.record.mock.calls).toContainEqual(['planner', 'unavailable_work', 0]);
    expect(readListing).toHaveBeenCalledTimes(4);
    await stop();
  });
});
