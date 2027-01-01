import { describe, expect, it } from 'vitest';
import type { App, Delivery } from '@ctr/github-app';
import { resolveDeliveryAttempt } from '../src/delivery-attempt-resolution.js';
import {
  createClaimAndRedrive,
  type DeliveryClaimStore,
  type DeliveryRequestSender,
} from '../src/delivery-claim.js';
import {
  startDeliverySchedule,
  type DeliveryMetricOutcome,
  type DeliveryScheduleClock,
} from '../src/delivery-schedule.js';
import type { DeliveryAlert, DeliveryHistory } from '../src/delivery-sweep.js';

const FIVE_MINUTES_MS = 5 * 60 * 1000;
const BASE_DELAY_MS = 300_000;
const MAX_DELAY_MS = 1_200_000;
const SHARED_DELIVERY_ID = 9101;

const METRIC_OUTCOMES: readonly DeliveryMetricOutcome[] = [
  'observed_failures',
  'accepted_requests',
  'alert_conditions',
  'unavailable_work',
];

const deliveryWithStatus = (id: number, statusCode: number): Delivery => ({
  id,
  statusCode,
  deliveredAt: '2026-01-01T00:00:00Z',
  redelivery: false,
});

function historyKey(app: App, deliveryId: number): string {
  return `${app}:${deliveryId}`;
}

function cloneHistory(history: DeliveryHistory): DeliveryHistory {
  return {
    attempts: history.attempts.map((attempt) => ({ ...attempt })),
    unresolvedRequestIds: [...history.unresolvedRequestIds],
  };
}

function createManualClock(initialNow: number) {
  let now = initialNow;
  let nextHandleId = 1;
  let clearedHandleId: number | undefined;
  let scheduledCallback: (() => void) | undefined;
  let scheduledIntervalMs: number | undefined;
  let activeHandleId: number | undefined;

  const clock: DeliveryScheduleClock = {
    now: () => now,
    setInterval: (callback, milliseconds) => {
      scheduledCallback = callback;
      scheduledIntervalMs = milliseconds;
      activeHandleId = nextHandleId++;
      return activeHandleId as unknown as ReturnType<typeof setInterval>;
    },
    clearInterval: (handle) => {
      clearedHandleId = handle as unknown as number;
      if (clearedHandleId === activeHandleId) {
        activeHandleId = undefined;
        scheduledCallback = undefined;
      }
    },
  };

  async function tick(): Promise<void> {
    scheduledCallback?.();
    await new Promise<void>((resolve) => setImmediate(resolve));
  }

  return {
    clock,
    setNow: (value: number) => {
      now = value;
    },
    getScheduledIntervalMs: () => scheduledIntervalMs,
    getClearedHandleId: () => clearedHandleId,
    isActive: () => activeHandleId !== undefined,
    tick,
  };
}

function createReplayHarness(initialNow: number) {
  const manualClock = createManualClock(initialNow);
  const requestSequences: Record<App, number> = { review: 0, planner: 0 };

  const listings = new Map<App, Delivery[]>([
    ['review', [deliveryWithStatus(SHARED_DELIVERY_ID, 500)]],
    ['planner', [deliveryWithStatus(SHARED_DELIVERY_ID, 500)]],
  ]);

  const histories = new Map<string, DeliveryHistory>([
    [
      historyKey('review', SHARED_DELIVERY_ID),
      {
        attempts: [
          { attemptId: 'review-attempt-1', completedAt: 100_000, outcome: 'failed' },
          { attemptId: 'review-attempt-2', completedAt: 400_000, outcome: 'failed' },
        ],
        unresolvedRequestIds: [],
      },
    ],
    [
      historyKey('planner', SHARED_DELIVERY_ID),
      {
        attempts: [
          { attemptId: 'planner-attempt-1', completedAt: 100_000, outcome: 'failed' },
          { attemptId: 'planner-attempt-2', completedAt: 600_000, outcome: 'failed' },
        ],
        unresolvedRequestIds: [],
      },
    ],
  ]);

  const locks = new Map<string, Promise<void>>();
  const sent: Array<{ app: App; deliveryId: number; requestId: string }> = [];
  const alerts: DeliveryAlert[] = [];
  const metricRows: Array<[App, DeliveryMetricOutcome, number]> = [];
  const observations: Array<{ app: App; id: number; statusCode: number }> = [];

  const store: DeliveryClaimStore = {
    async withDeliveryLock(app, deliveryId, operation) {
      const key = historyKey(app, deliveryId);
      const previous = locks.get(key) ?? Promise.resolve();
      let release!: () => void;
      const current = new Promise<void>((resolve) => {
        release = resolve;
      });
      locks.set(
        key,
        previous.then(() => current),
      );
      await previous;
      try {
        return await operation({
          readHistory: async () => {
            const entry = histories.get(key);
            return entry ? cloneHistory(entry) : null;
          },
          recordUnresolvedRequest: async (requestId) => {
            const entry = histories.get(key);
            if (!entry) throw new Error(`Missing history for ${key}`);
            histories.set(key, {
              attempts: entry.attempts.map((attempt) => ({ ...attempt })),
              unresolvedRequestIds: [...entry.unresolvedRequestIds, requestId],
            });
          },
        });
      } finally {
        release();
        if (locks.get(key) === current) locks.delete(key);
      }
    },
  };

  const sender: DeliveryRequestSender = {
    async send(app, deliveryId, requestId) {
      sent.push({ app, deliveryId, requestId });
      return 'acknowledged';
    },
  };

  const claimers: Record<
    App,
    (app: App, deliveryId: number) => Promise<'accepted' | 'unavailable'>
  > = {
    review: createClaimAndRedrive({
      store,
      sender,
      clock: manualClock.clock.now,
      baseDelayMs: BASE_DELAY_MS,
      maxDelayMs: MAX_DELAY_MS,
      createRequestId: () => `review-req-${++requestSequences.review}`,
    }),
    planner: createClaimAndRedrive({
      store,
      sender,
      clock: manualClock.clock.now,
      baseDelayMs: BASE_DELAY_MS,
      maxDelayMs: MAX_DELAY_MS,
      createRequestId: () => `planner-req-${++requestSequences.planner}`,
    }),
  };

  function expectTickMetrics(expected: Record<App, readonly [number, number, number, number]>) {
    expect(metricRows.splice(0)).toEqual(
      (['review', 'planner'] as const).flatMap((app) =>
        METRIC_OUTCOMES.map((outcome, index) => [app, outcome, expected[app][index]!] as const),
      ),
    );
  }

  return {
    manualClock,
    listings,
    histories,
    sent,
    alerts,
    metricRows,
    observations,
    claimAndRedrive: (app: App, deliveryId: number) => claimers[app](app, deliveryId),
    expectTickMetrics,
  };
}

describe('delivery threshold and retry clock interleaving', () => {
  it('keeps retry eligibility, alert thresholds, metrics, and histories independent across apps sharing a delivery ID', async () => {
    const h = createReplayHarness(999_999);

    const stop = startDeliverySchedule({
      clock: h.manualClock.clock,
      metrics: {
        record: async (app, outcome, value) => {
          h.metricRows.push([app, outcome, value]);
        },
      },
      list: async (app) => h.listings.get(app) ?? [],
      sink: {
        record: async (observation) => {
          h.observations.push({
            app: observation.app,
            id: observation.id,
            statusCode: observation.statusCode,
          });
        },
      },
      readHistory: async (app, deliveryId) => {
        const entry = h.histories.get(historyKey(app, deliveryId));
        return entry ? cloneHistory(entry) : null;
      },
      claimAndRedrive: h.claimAndRedrive,
      notifyAlert: async (alert) => {
        h.alerts.push(alert);
      },
      baseDelayMs: BASE_DELAY_MS,
      maxDelayMs: MAX_DELAY_MS,
    });

    expect(h.manualClock.getScheduledIntervalMs()).toBe(FIVE_MINUTES_MS);

    // Tick 1 (999,999 ms): 1 ms before review's due time (1,000,000 ms); planner is due at 1,200,000 ms.
    await h.manualClock.tick();
    h.expectTickMetrics({
      review: [1, 0, 0, 0],
      planner: [1, 0, 0, 0],
    });
    expect(h.sent).toEqual([]);
    expect(h.alerts).toEqual([]);

    // Tick 2 (1,000,000 ms): review becomes eligible and receives an acknowledgment without confirmed outcome.
    // Planner is still backing off until 1,200,000 ms.
    h.manualClock.setNow(1_000_000);
    await h.manualClock.tick();
    h.expectTickMetrics({
      review: [1, 1, 0, 0],
      planner: [1, 0, 0, 0],
    });
    expect(h.sent).toEqual([
      { app: 'review', deliveryId: SHARED_DELIVERY_ID, requestId: 'review-req-1' },
    ]);
    expect(h.alerts).toEqual([]);

    // Tick 3 (1,199,999 ms): review's acknowledged request is still unresolved (no alert, no duplicate send).
    // Planner is 1 ms before its due time.
    h.manualClock.setNow(1_199_999);
    await h.manualClock.tick();
    h.expectTickMetrics({
      review: [1, 0, 0, 1],
      planner: [1, 0, 0, 0],
    });
    expect(h.sent).toEqual([
      { app: 'review', deliveryId: SHARED_DELIVERY_ID, requestId: 'review-req-1' },
    ]);
    expect(h.alerts).toEqual([]);

    // Tick 4 (1,200,000 ms): planner becomes eligible independently while review remains unresolved.
    h.manualClock.setNow(1_200_000);
    await h.manualClock.tick();
    h.expectTickMetrics({
      review: [1, 0, 0, 1],
      planner: [1, 1, 0, 0],
    });
    expect(h.sent).toEqual([
      { app: 'review', deliveryId: SHARED_DELIVERY_ID, requestId: 'review-req-1' },
      { app: 'planner', deliveryId: SHARED_DELIVERY_ID, requestId: 'planner-req-1' },
    ]);
    expect(h.alerts).toEqual([]);

    // Confirm a third failure for review only at 1,250,000 ms.
    // With three failures, review's next delay is 1,200,000 ms -> due at 2,450,000 ms.
    const reviewKey = historyKey('review', SHARED_DELIVERY_ID);
    const plannerKey = historyKey('planner', SHARED_DELIVERY_ID);
    const plannerBeforeObservation = cloneHistory(h.histories.get(plannerKey)!);

    h.histories.set(
      reviewKey,
      resolveDeliveryAttempt({
        app: 'review',
        deliveryId: SHARED_DELIVERY_ID,
        history: h.histories.get(reviewKey)!,
        confirmation: {
          app: 'review',
          deliveryId: SHARED_DELIVERY_ID,
          requestId: 'review-req-1',
          attempt: { attemptId: 'review-attempt-3', completedAt: 1_250_000, outcome: 'failed' },
        },
        now: 1_500_000,
      }),
    );

    // Tick 5 (1,500,000 ms): planner now reports a successful observation (status 200).
    // Review still alerts on its three confirmed failures and backs off until 2,450,000 ms.
    h.listings.set('planner', [deliveryWithStatus(SHARED_DELIVERY_ID, 200)]);
    h.manualClock.setNow(1_500_000);
    await h.manualClock.tick();
    h.expectTickMetrics({
      review: [1, 0, 1, 0],
      planner: [0, 0, 0, 0],
    });
    expect(h.sent).toEqual([
      { app: 'review', deliveryId: SHARED_DELIVERY_ID, requestId: 'review-req-1' },
      { app: 'planner', deliveryId: SHARED_DELIVERY_ID, requestId: 'planner-req-1' },
    ]);
    expect(h.alerts).toEqual([{ app: 'review', deliveryId: SHARED_DELIVERY_ID, failureCount: 3 }]);
    expect(h.histories.get(plannerKey)).toEqual(plannerBeforeObservation);
    expect(h.histories.get(reviewKey)).toEqual({
      attempts: [
        { attemptId: 'review-attempt-1', completedAt: 100_000, outcome: 'failed' },
        { attemptId: 'review-attempt-2', completedAt: 400_000, outcome: 'failed' },
        { attemptId: 'review-attempt-3', completedAt: 1_250_000, outcome: 'failed' },
      ],
      unresolvedRequestIds: [],
    });

    // Tick 6 (2,449,999 ms): 1 ms before review's third-failure backoff boundary.
    h.manualClock.setNow(2_449_999);
    await h.manualClock.tick();
    h.expectTickMetrics({
      review: [1, 0, 1, 0],
      planner: [0, 0, 0, 0],
    });
    expect(h.sent).toHaveLength(2);
    expect(h.alerts).toEqual([
      { app: 'review', deliveryId: SHARED_DELIVERY_ID, failureCount: 3 },
      { app: 'review', deliveryId: SHARED_DELIVERY_ID, failureCount: 3 },
    ]);

    // Tick 7 (2,450,000 ms): review becomes eligible at its exact backoff boundary and sends a second request.
    // Planner's successful observation still cannot suppress review's retry or alert.
    h.manualClock.setNow(2_450_000);
    await h.manualClock.tick();
    h.expectTickMetrics({
      review: [1, 1, 1, 0],
      planner: [0, 0, 0, 0],
    });
    expect(h.sent).toEqual([
      { app: 'review', deliveryId: SHARED_DELIVERY_ID, requestId: 'review-req-1' },
      { app: 'planner', deliveryId: SHARED_DELIVERY_ID, requestId: 'planner-req-1' },
      { app: 'review', deliveryId: SHARED_DELIVERY_ID, requestId: 'review-req-2' },
    ]);
    expect(h.alerts).toEqual([
      { app: 'review', deliveryId: SHARED_DELIVERY_ID, failureCount: 3 },
      { app: 'review', deliveryId: SHARED_DELIVERY_ID, failureCount: 3 },
      { app: 'review', deliveryId: SHARED_DELIVERY_ID, failureCount: 3 },
    ]);
    expect(h.observations).toContainEqual({
      app: 'planner',
      id: SHARED_DELIVERY_ID,
      statusCode: 200,
    });

    await stop();
    expect(h.manualClock.isActive()).toBe(false);
    expect(h.manualClock.getClearedHandleId()).toBeDefined();
    await h.manualClock.tick();
    expect(h.metricRows).toEqual([]);
    expect(h.sent).toHaveLength(3);
  });
});
