import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App, Delivery } from '@ctr/github-app';
import {
  createClaimAndRedrive,
  type DeliveryClaimStore,
  type DeliveryRequestSender,
} from '../src/delivery-claim.js';
import { startDeliverySchedule, type DeliveryMetricOutcome } from '../src/delivery-schedule.js';
import type { DeliveryAlert, DeliveryHistory } from '../src/delivery-sweep.js';

const sharedDeliveryId = 731;
const fiveMinutesMs = 5 * 60 * 1000;
const delivery: Delivery = {
  id: sharedDeliveryId,
  statusCode: 500,
  deliveredAt: '2026-01-01T00:00:00Z',
  redelivery: false,
};

function createSharedStore(initial: Record<App, Map<number, DeliveryHistory>>) {
  const histories: Record<App, Map<number, DeliveryHistory>> = {
    review: new Map(initial.review),
    planner: new Map(initial.planner),
  };
  const locks = new Map<string, Promise<void>>();
  const store: DeliveryClaimStore = {
    async withDeliveryLock(app, id, operation) {
      const key = `${app}:${id}`;
      const previous = locks.get(key) ?? Promise.resolve();
      let release!: () => void;
      const current = new Promise<void>((resolve) => {
        release = resolve;
      });
      locks.set(key, current);
      await previous;
      try {
        return await operation({
          readHistory: async () => histories[app].get(id) ?? null,
          recordUnresolvedRequest: async (requestId) => {
            const history = histories[app].get(id);
            if (!history) throw new Error('missing history');
            histories[app].set(id, {
              ...history,
              unresolvedRequestIds: [...history.unresolvedRequestIds, requestId],
            });
          },
        });
      } finally {
        release();
        if (locks.get(key) === current) locks.delete(key);
      }
    },
  };
  return { histories, store };
}

function createFakeClock() {
  return {
    now: () => Date.now(),
    setInterval: (callback: () => void, milliseconds: number) => {
      expect(milliseconds).toBe(fiveMinutesMs);
      return setInterval(callback, milliseconds);
    },
    clearInterval: (handle: ReturnType<typeof setInterval>) => clearInterval(handle),
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('delivery alert replay across worker restart', () => {
  it('blocks duplicate sends, alerts per sweep despite rejection, deduplicates listing rows, and isolates app metrics', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);

    const shared = createSharedStore({
      review: new Map([
        [
          sharedDeliveryId,
          {
            attempts: [
              { attemptId: 'review-1', completedAt: 1_000, outcome: 'failed' },
              { attemptId: 'review-2', completedAt: 2_000, outcome: 'failed' },
              { attemptId: 'review-3', completedAt: 3_000, outcome: 'failed' },
            ],
            unresolvedRequestIds: [],
          },
        ],
      ]),
      planner: new Map([
        [
          sharedDeliveryId,
          {
            attempts: [{ attemptId: 'planner-1', completedAt: 1_000, outcome: 'failed' }],
            unresolvedRequestIds: [],
          },
        ],
      ]),
    });

    const sends: Array<{ app: App; deliveryId: number; requestId: string }> = [];
    const sender: DeliveryRequestSender = {
      send: vi.fn(async (app: App, id: number, requestId: string) => {
        sends.push({ app, deliveryId: id, requestId });
        if (app === 'review' && requestId === 'request-1') {
          throw new Error('ambiguous send: acknowledgment lost');
        }
        return 'acknowledged' as const;
      }),
    };

    let nextRequestId = 0;
    const makeClaim = () =>
      createClaimAndRedrive({
        store: shared.store,
        sender,
        clock: () => Date.now(),
        baseDelayMs: 100,
        maxDelayMs: 400,
        createRequestId: () => `request-${++nextRequestId}`,
      });

    const metrics: Array<[App, DeliveryMetricOutcome, number]> = [];
    const metricSink = {
      record: async (app: App, outcome: DeliveryMetricOutcome, value: number) => {
        metrics.push([app, outcome, value]);
      },
    };
    const alerts: DeliveryAlert[] = [];
    let failNextAlert = true;
    const notifyAlert = vi.fn(async (alert: DeliveryAlert) => {
      alerts.push(alert);
      if (failNextAlert) {
        throw new Error('local alert transport rejected');
      }
    });

    // Repeated listing rows for both apps must not inflate observed or alert counts.
    const list = vi.fn(async (_app: App) => [delivery, delivery, delivery]);
    const sink = { record: vi.fn(async () => {}) };
    const clock = createFakeClock();

    const stopFirst = startDeliverySchedule({
      clock,
      metrics: metricSink,
      list,
      sink,
      readHistory: async (app, id) => shared.histories[app].get(id) ?? null,
      claimAndRedrive: makeClaim(),
      notifyAlert,
      baseDelayMs: 100,
      maxDelayMs: 400,
    });

    // First worker tick: review alerts (and rejects), sends ambiguously; planner sends cleanly.
    await vi.advanceTimersByTimeAsync(fiveMinutesMs);
    await stopFirst();

    expect(sends).toEqual([
      { app: 'review', deliveryId: sharedDeliveryId, requestId: 'request-1' },
      { app: 'planner', deliveryId: sharedDeliveryId, requestId: 'request-2' },
    ]);
    expect(shared.histories.review.get(sharedDeliveryId)?.unresolvedRequestIds).toEqual([
      'request-1',
    ]);
    expect(shared.histories.planner.get(sharedDeliveryId)?.unresolvedRequestIds).toEqual([
      'request-2',
    ]);
    expect(alerts).toEqual([{ app: 'review', deliveryId: sharedDeliveryId, failureCount: 3 }]);
    expect(metrics.splice(0)).toEqual([
      ['review', 'observed_failures', 1],
      ['review', 'accepted_requests', 0],
      ['review', 'alert_conditions', 1],
      ['review', 'unavailable_work', 1],
      ['planner', 'observed_failures', 1],
      ['planner', 'accepted_requests', 1],
      ['planner', 'alert_conditions', 0],
      ['planner', 'unavailable_work', 0],
    ]);

    // Restarted worker attaches a new schedule and claim callback to the same unresolved store.
    const stopSecond = startDeliverySchedule({
      clock,
      metrics: metricSink,
      list,
      sink,
      readHistory: async (app, id) => shared.histories[app].get(id) ?? null,
      claimAndRedrive: makeClaim(),
      notifyAlert,
      baseDelayMs: 100,
      maxDelayMs: 400,
    });

    // Second tick: still unresolved so neither app sends again, yet review alerts again
    // and the earlier rejection does not suppress this tick.
    await vi.advanceTimersByTimeAsync(fiveMinutesMs);
    expect(sends).toHaveLength(2);
    expect(alerts).toEqual([
      { app: 'review', deliveryId: sharedDeliveryId, failureCount: 3 },
      { app: 'review', deliveryId: sharedDeliveryId, failureCount: 3 },
    ]);
    expect(metrics.splice(0)).toEqual([
      ['review', 'observed_failures', 1],
      ['review', 'accepted_requests', 0],
      ['review', 'alert_conditions', 1],
      ['review', 'unavailable_work', 1],
      ['planner', 'observed_failures', 1],
      ['planner', 'accepted_requests', 0],
      ['planner', 'alert_conditions', 0],
      ['planner', 'unavailable_work', 1],
    ]);

    // Third tick: subsequent rejection still preserves later ticks and per-sweep alerting.
    failNextAlert = false;
    await vi.advanceTimersByTimeAsync(fiveMinutesMs);
    await stopSecond();

    expect(sends).toHaveLength(2);
    expect(alerts).toEqual([
      { app: 'review', deliveryId: sharedDeliveryId, failureCount: 3 },
      { app: 'review', deliveryId: sharedDeliveryId, failureCount: 3 },
      { app: 'review', deliveryId: sharedDeliveryId, failureCount: 3 },
    ]);
    expect(metrics).toEqual([
      ['review', 'observed_failures', 1],
      ['review', 'accepted_requests', 0],
      ['review', 'alert_conditions', 1],
      ['review', 'unavailable_work', 1],
      ['planner', 'observed_failures', 1],
      ['planner', 'accepted_requests', 0],
      ['planner', 'alert_conditions', 0],
      ['planner', 'unavailable_work', 1],
    ]);
    expect(JSON.stringify(metrics)).not.toContain(String(sharedDeliveryId));
  });

  it('waits for three distinct confirmed failures before alerting after restart', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);

    const shared = createSharedStore({
      review: new Map([
        [
          sharedDeliveryId,
          {
            attempts: [
              { attemptId: 'review-1', completedAt: 1_000, outcome: 'failed' },
              { attemptId: 'review-1', completedAt: 1_000, outcome: 'failed' },
              { attemptId: 'review-2', completedAt: 2_000, outcome: 'failed' },
            ],
            unresolvedRequestIds: [],
          },
        ],
      ]),
      planner: new Map([
        [
          sharedDeliveryId,
          {
            attempts: [{ attemptId: 'planner-1', completedAt: 1_000, outcome: 'failed' }],
            unresolvedRequestIds: [],
          },
        ],
      ]),
    });

    const sends: Array<{ app: App; deliveryId: number; requestId: string }> = [];
    const sender: DeliveryRequestSender = {
      send: vi.fn(async (app: App, id: number, requestId: string) => {
        sends.push({ app, deliveryId: id, requestId });
        if (app === 'review' && requestId === 'request-1') {
          throw new Error('ambiguous send: acknowledgment lost');
        }
        return 'acknowledged' as const;
      }),
    };

    let nextRequestId = 0;
    const makeClaim = () =>
      createClaimAndRedrive({
        store: shared.store,
        sender,
        clock: () => Date.now(),
        baseDelayMs: 100,
        maxDelayMs: 400,
        createRequestId: () => `request-${++nextRequestId}`,
      });

    const alerts: DeliveryAlert[] = [];
    const metrics: Array<[App, DeliveryMetricOutcome, number]> = [];
    const metricSink = {
      record: async (app: App, outcome: DeliveryMetricOutcome, value: number) => {
        metrics.push([app, outcome, value]);
      },
    };
    const clock = createFakeClock();
    const list = vi.fn(async (_app: App) => [delivery, delivery]);
    const sink = { record: vi.fn(async () => {}) };

    const stopFirst = startDeliverySchedule({
      clock,
      metrics: metricSink,
      list,
      sink,
      readHistory: async (app, id) => shared.histories[app].get(id) ?? null,
      claimAndRedrive: makeClaim(),
      notifyAlert: (alert) => {
        alerts.push(alert);
      },
      baseDelayMs: 100,
      maxDelayMs: 400,
    });

    // Only two distinct confirmed failures exist, so no alert is raised yet.
    await vi.advanceTimersByTimeAsync(fiveMinutesMs);
    await stopFirst();
    expect(alerts).toEqual([]);
    expect(sends).toHaveLength(2);
    expect(metrics.splice(0)).toContainEqual(['review', 'alert_conditions', 0]);

    // Restarted worker sees the unresolved request: still no alert and no resend.
    const stopSecond = startDeliverySchedule({
      clock,
      metrics: metricSink,
      list,
      sink,
      readHistory: async (app, id) => shared.histories[app].get(id) ?? null,
      claimAndRedrive: makeClaim(),
      notifyAlert: (alert) => {
        alerts.push(alert);
      },
      baseDelayMs: 100,
      maxDelayMs: 400,
    });

    await vi.advanceTimersByTimeAsync(fiveMinutesMs);
    expect(alerts).toEqual([]);
    expect(sends).toHaveLength(2);
    metrics.splice(0);

    // Confirming the ambiguous review request as a third distinct failure triggers the alert.
    shared.histories.review.set(sharedDeliveryId, {
      attempts: [
        { attemptId: 'review-1', completedAt: 1_000, outcome: 'failed' },
        { attemptId: 'review-2', completedAt: 2_000, outcome: 'failed' },
        { attemptId: 'request-1', completedAt: 3_000, outcome: 'failed' },
      ],
      unresolvedRequestIds: [],
    });

    await vi.advanceTimersByTimeAsync(fiveMinutesMs);
    await stopSecond();

    expect(alerts).toEqual([{ app: 'review', deliveryId: sharedDeliveryId, failureCount: 3 }]);
    expect(metrics).toEqual([
      ['review', 'observed_failures', 1],
      ['review', 'accepted_requests', 1],
      ['review', 'alert_conditions', 1],
      ['review', 'unavailable_work', 0],
      ['planner', 'observed_failures', 1],
      ['planner', 'accepted_requests', 0],
      ['planner', 'alert_conditions', 0],
      ['planner', 'unavailable_work', 1],
    ]);
    expect(sends).toEqual([
      { app: 'review', deliveryId: sharedDeliveryId, requestId: 'request-1' },
      { app: 'planner', deliveryId: sharedDeliveryId, requestId: 'request-2' },
      { app: 'review', deliveryId: sharedDeliveryId, requestId: 'request-3' },
    ]);
  });
});
