import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App, Delivery } from '@ctr/github-app';
import {
  observeDeliveries,
  observeDeliveriesWithCompleteness,
  type DeliveryObservation,
} from '../src/delivery-observations.js';
import { startDeliverySchedule } from '../src/delivery-schedule.js';

const delivery = (id: number, statusCode: number, redelivery = false): Delivery => ({
  id,
  statusCode,
  deliveredAt: '2026-01-01T00:00:00Z',
  redelivery,
});

const clock = {
  now: () => Date.now(),
  setInterval: (fn: () => void, ms: number) => setInterval(fn, ms),
  clearInterval: (id: ReturnType<typeof setInterval>) => clearInterval(id),
};

function sparseListing(): Delivery[] {
  const rows = [delivery(1, 503), delivery(2, 200), delivery(3, 500)];
  delete rows[1];
  return rows;
}

function throwingFieldDelivery(): Delivery {
  return Object.defineProperty({ ...delivery(2, 500) }, 'statusCode', {
    enumerable: true,
    get() {
      throw new Error('unreadable secret status');
    },
  }) as Delivery;
}

function throwingCompleteListing() {
  return {
    deliveries: [delivery(1, 500)],
    get complete(): boolean {
      throw new Error('unreadable complete flag');
    },
  };
}

function throwingDeliveriesListing() {
  return {
    complete: true,
    get deliveries(): Delivery[] {
      throw new Error('unreadable deliveries list');
    },
  };
}

afterEach(() => vi.useRealTimers());

describe('delivery observation invalid listing isolation', () => {
  it('isolates non-boolean completeness, non-array deliveries, and unreadable listing fields', async () => {
    const invalidListings: unknown[] = [
      null,
      undefined,
      'invalid',
      { deliveries: [delivery(1, 500)], complete: 'true' },
      { deliveries: [delivery(1, 500)], complete: 1 },
      { deliveries: [delivery(1, 500)] },
      { deliveries: 'not-an-array', complete: true },
      { deliveries: { 0: delivery(1, 500), length: 1 }, complete: true },
      throwingCompleteListing(),
      throwingDeliveriesListing(),
    ];

    for (const invalid of invalidListings) {
      const record = vi.fn(async (_item: DeliveryObservation) => {});
      const result = await observeDeliveriesWithCompleteness(
        async (app) =>
          app === 'review'
            ? (invalid as { deliveries: Delivery[]; complete: boolean })
            : { deliveries: [delivery(9, 503)], complete: false },
        { record },
      );

      expect(result.review).toEqual({
        read: 'failed',
        observed: 0,
        recorded: 0,
        sinkFailed: 0,
        unsuccessful: [],
      });
      expect(result.planner).toEqual({
        read: 'truncated',
        observed: 1,
        recorded: 1,
        sinkFailed: 0,
        unsuccessful: [{ app: 'planner', ...delivery(9, 503) }],
      });
      expect(record.mock.calls).toEqual([[{ app: 'planner', ...delivery(9, 503) }]]);
    }
  });

  it('rejects sparse lists, unreadable fields, and invalid late rows before recording the first row', async () => {
    const invalidPages: unknown[] = [
      sparseListing(),
      [delivery(1, 500), throwingFieldDelivery()],
      [delivery(1, 500), null],
      [delivery(1, 500), undefined],
      [delivery(1, 500), { ...delivery(2, 500), id: 0 }],
      [delivery(1, 500), { ...delivery(2, 500), id: -1 }],
      [delivery(1, 500), { ...delivery(2, 500), id: 1.5 }],
      [delivery(1, 500), { ...delivery(2, 500), id: Number.MAX_SAFE_INTEGER + 1 }],
      [delivery(1, 500), { ...delivery(2, 500), id: '2' }],
      [delivery(1, 500), { ...delivery(2, 500), deliveredAt: '2026-01-01T00:00:00.000Z' }],
      [delivery(1, 500), { ...delivery(2, 500), deliveredAt: 'not-a-date' }],
      [delivery(1, 500), { ...delivery(2, 500), statusCode: -1 }],
      [delivery(1, 500), { ...delivery(2, 500), statusCode: 600 }],
      [delivery(1, 500), { ...delivery(2, 500), statusCode: 500.5 }],
      [delivery(1, 500), { ...delivery(2, 500), statusCode: '500' }],
      [delivery(1, 500), { ...delivery(2, 500), redelivery: 'false' }],
    ];

    const healthy = [delivery(10, 0), delivery(10, 0, true), delivery(11, 204)];

    for (const invalid of invalidPages) {
      const arrayRecord = vi.fn(async (_item: DeliveryObservation) => {
        if (_item.id === 11) throw new Error('sink down');
      });
      const arrayResult = await observeDeliveries(
        async (app) => (app === 'review' ? (invalid as Delivery[]) : healthy),
        { record: arrayRecord },
      );

      expect(arrayResult.review).toEqual({
        read: 'failed',
        observed: 0,
        recorded: 0,
        sinkFailed: 0,
        unsuccessful: [],
      });
      expect(arrayResult.planner).toEqual({
        read: 'ok',
        observed: 3,
        recorded: 2,
        sinkFailed: 1,
        unsuccessful: [
          { app: 'planner', ...healthy[0]! },
          { app: 'planner', ...healthy[1]! },
        ],
      });
      expect(arrayRecord.mock.calls.map(([obs]) => [obs.app, obs.id, obs.redelivery])).toEqual([
        ['planner', 10, false],
        ['planner', 10, true],
        ['planner', 11, false],
      ]);

      const listingRecord = vi.fn(async (_item: DeliveryObservation) => {
        if (_item.id === 11) throw new Error('sink down');
      });
      const listingResult = await observeDeliveriesWithCompleteness(
        async (app) =>
          app === 'review'
            ? { deliveries: invalid as Delivery[], complete: false }
            : { deliveries: healthy, complete: false },
        { record: listingRecord },
      );

      expect(listingResult.review).toEqual({
        read: 'failed',
        observed: 0,
        recorded: 0,
        sinkFailed: 0,
        unsuccessful: [],
      });
      expect(listingResult.planner).toEqual({
        read: 'truncated',
        observed: 3,
        recorded: 2,
        sinkFailed: 1,
        unsuccessful: [
          { app: 'planner', ...healthy[0]! },
          { app: 'planner', ...healthy[1]! },
        ],
      });
      expect(listingRecord.mock.calls.map(([obs]) => [obs.app, obs.id, obs.redelivery])).toEqual([
        ['planner', 10, false],
        ['planner', 10, true],
        ['planner', 11, false],
      ]);
    }
  });

  it('isolates an invalid listing from history, redrive, and healthy app ticks in startDeliverySchedule (list form)', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(10000);
    let tick = 0;
    const list = vi.fn(async (app: App): Promise<Delivery[]> => {
      if (app === 'review') {
        tick++;
        return tick === 1
          ? ([delivery(1, 500), { ...delivery(2, 500), statusCode: 601 }] as Delivery[])
          : [delivery(3, 503)];
      }
      return [delivery(20, 0)];
    });
    const sinkRecord = vi.fn(async (_item: DeliveryObservation) => {});
    const readHistory = vi.fn(async () => ({
      attempts: [1, 2, 3].map((n) => ({
        attemptId: String(n),
        completedAt: n,
        outcome: 'failed' as const,
      })),
      unresolvedRequestIds: [],
    }));
    const claimAndRedrive = vi.fn(async (): Promise<'accepted'> => 'accepted');
    const metrics = {
      record: vi.fn(async (_app: App, _outcome: string, _value: number) => {}),
    };

    const stop = startDeliverySchedule({
      clock,
      metrics,
      list,
      sink: { record: sinkRecord },
      readHistory,
      claimAndRedrive,
      baseDelayMs: 1,
      maxDelayMs: 2,
    });

    await vi.advanceTimersByTimeAsync(300000);
    expect(sinkRecord.mock.calls).toEqual([[{ app: 'planner', ...delivery(20, 0) }]]);
    expect(readHistory.mock.calls).toEqual([['planner', 20]]);
    expect(claimAndRedrive.mock.calls).toEqual([['planner', 20]]);
    expect(metrics.record.mock.calls).toEqual([
      ['review', 'observed_failures', 0],
      ['review', 'accepted_requests', 0],
      ['review', 'alert_conditions', 0],
      ['review', 'unavailable_work', 1],
      ['planner', 'observed_failures', 1],
      ['planner', 'accepted_requests', 1],
      ['planner', 'alert_conditions', 1],
      ['planner', 'unavailable_work', 0],
    ]);

    await vi.advanceTimersByTimeAsync(300000);
    expect(readHistory.mock.calls).toEqual([
      ['planner', 20],
      ['review', 3],
      ['planner', 20],
    ]);
    expect(claimAndRedrive.mock.calls).toEqual([
      ['planner', 20],
      ['review', 3],
      ['planner', 20],
    ]);
    await stop();
  });

  it('isolates an invalid completeness listing from history and redrive while preserving healthy app totals and truncation', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(10000);
    const readListing = vi.fn(async (app: App) => {
      if (app === 'review') {
        return {
          deliveries: sparseListing(),
          complete: false,
        };
      }
      return {
        deliveries: [delivery(30, 502), delivery(30, 502, true)],
        complete: false,
      };
    });
    const list = vi.fn(async (): Promise<Delivery[]> => {
      throw new Error('list should not be used when readListing is supplied');
    });
    const sinkRecord = vi.fn(async (_item: DeliveryObservation) => {});
    const readHistory = vi.fn(async () => ({
      attempts: [1, 2, 3].map((n) => ({
        attemptId: String(n),
        completedAt: n,
        outcome: 'failed' as const,
      })),
      unresolvedRequestIds: [],
    }));
    const claimAndRedrive = vi.fn(async (): Promise<'accepted'> => 'accepted');
    const metrics = {
      record: vi.fn(async (_app: App, _outcome: string, _value: number) => {}),
    };

    const stop = startDeliverySchedule({
      clock,
      metrics,
      list,
      readListing,
      sink: { record: sinkRecord },
      readHistory,
      claimAndRedrive,
      baseDelayMs: 1,
      maxDelayMs: 2,
    });

    await vi.advanceTimersByTimeAsync(300000);
    expect(list).not.toHaveBeenCalled();
    expect(sinkRecord.mock.calls).toEqual([
      [{ app: 'planner', ...delivery(30, 502, false) }],
      [{ app: 'planner', ...delivery(30, 502, true) }],
    ]);
    expect(readHistory.mock.calls).toEqual([['planner', 30]]);
    expect(claimAndRedrive.mock.calls).toEqual([['planner', 30]]);
    expect(metrics.record.mock.calls).toEqual([
      ['review', 'observed_failures', 0],
      ['review', 'accepted_requests', 0],
      ['review', 'alert_conditions', 0],
      ['review', 'unavailable_work', 1],
      ['planner', 'observed_failures', 1],
      ['planner', 'accepted_requests', 1],
      ['planner', 'alert_conditions', 1],
      ['planner', 'unavailable_work', 1],
    ]);

    await vi.advanceTimersByTimeAsync(300000);
    expect(readHistory.mock.calls).toEqual([
      ['planner', 30],
      ['planner', 30],
    ]);
    expect(claimAndRedrive.mock.calls).toEqual([
      ['planner', 30],
      ['planner', 30],
    ]);
    expect(
      metrics.record.mock.calls.filter(
        ([app, outcome]) => app === 'planner' && outcome === 'accepted_requests',
      ),
    ).toEqual([
      ['planner', 'accepted_requests', 1],
      ['planner', 'accepted_requests', 1],
    ]);
    await stop();
  });
});
