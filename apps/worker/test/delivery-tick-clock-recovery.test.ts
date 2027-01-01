import { afterEach, describe, expect, it, vi } from 'vitest';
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
const MAX_DELAY_MS = 600_000;
const SHARED_DELIVERY_ID = 8401;
const PLANNER_ELIGIBLE_ID = 8402;

const outcomes: DeliveryMetricOutcome[] = [
  'observed_failures',
  'accepted_requests',
  'alert_conditions',
  'unavailable_work',
];

const failedDelivery = (id: number): Delivery => ({
  id,
  statusCode: 500,
  deliveredAt: '2026-01-01T00:00:00Z',
  redelivery: false,
});

function keyOf(app: App, deliveryId: number): string {
  return `${app}:${deliveryId}`;
}

function createHarness(initialNow: number) {
  let now = initialNow;
  let requestSequence = 0;

  const listings = new Map<App, Delivery[]>([
    ['review', [failedDelivery(SHARED_DELIVERY_ID)]],
    ['planner', [failedDelivery(SHARED_DELIVERY_ID)]],
  ]);

  const histories = new Map<string, DeliveryHistory>([
    [
      keyOf('review', SHARED_DELIVERY_ID),
      {
        attempts: [
          { attemptId: 'review-attempt-1', completedAt: 100_000, outcome: 'failed' },
          { attemptId: 'review-attempt-2', completedAt: 400_000, outcome: 'failed' },
        ],
        unresolvedRequestIds: [],
      },
    ],
    [
      keyOf('planner', SHARED_DELIVERY_ID),
      {
        attempts: [{ attemptId: 'planner-attempt-1', completedAt: 100_000, outcome: 'failed' }],
        unresolvedRequestIds: ['planner-pending-0'],
      },
    ],
  ]);

  const locks = new Map<string, Promise<void>>();
  const sent: Array<{ app: App; deliveryId: number; requestId: string }> = [];
  const alerts: DeliveryAlert[] = [];
  const metricRows: Array<[App, DeliveryMetricOutcome, number]> = [];
  const observedRecords: Array<{ app: App; id: number; statusCode: number }> = [];

  const clock: DeliveryScheduleClock = {
    now: () => now,
    setInterval: (callback, milliseconds) => setInterval(callback, milliseconds),
    clearInterval: (handle) => clearInterval(handle),
  };

  const store: DeliveryClaimStore = {
    async withDeliveryLock(app, deliveryId, operation) {
      const key = keyOf(app, deliveryId);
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
            return entry
              ? {
                  attempts: entry.attempts.map((attempt) => ({ ...attempt })),
                  unresolvedRequestIds: [...entry.unresolvedRequestIds],
                }
              : null;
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

  const claimAndRedrive = createClaimAndRedrive({
    store,
    sender,
    clock: () => now,
    baseDelayMs: BASE_DELAY_MS,
    maxDelayMs: MAX_DELAY_MS,
    createRequestId: () => `request-${++requestSequence}`,
  });

  function expectTickMetrics(expected: Record<App, readonly [number, number, number, number]>) {
    expect(metricRows.splice(0)).toEqual(
      (['review', 'planner'] as const).flatMap((app) =>
        outcomes.map((outcome, index) => [app, outcome, expected[app][index]!] as const),
      ),
    );
  }

  return {
    getNow: () => now,
    setNow: (value: number) => {
      now = value;
    },
    listings,
    histories,
    sent,
    alerts,
    metricRows,
    observedRecords,
    clock,
    claimAndRedrive,
    expectTickMetrics,
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('delivery tick clock recovery', () => {
  it('recovers across accept, confirmed failure, clock rollback, and catch-up while isolating apps', async () => {
    vi.useFakeTimers();
    const h = createHarness(1_000_000);

    const stop = startDeliverySchedule({
      clock: h.clock,
      metrics: {
        record: async (app, outcome, value) => {
          h.metricRows.push([app, outcome, value]);
        },
      },
      list: async (app) => h.listings.get(app) ?? [],
      sink: {
        record: async (observation) => {
          h.observedRecords.push({
            app: observation.app,
            id: observation.id,
            statusCode: observation.statusCode,
          });
        },
      },
      readHistory: async (app, deliveryId) => {
        const entry = h.histories.get(keyOf(app, deliveryId));
        return entry
          ? {
              attempts: entry.attempts.map((attempt) => ({ ...attempt })),
              unresolvedRequestIds: [...entry.unresolvedRequestIds],
            }
          : null;
      },
      claimAndRedrive: h.claimAndRedrive,
      notifyAlert: async (alert) => {
        h.alerts.push(alert);
      },
      baseDelayMs: BASE_DELAY_MS,
      maxDelayMs: MAX_DELAY_MS,
    });

    // Tick 1 (1,000,000 ms): review #8401 has 2 failures (last at 400,000, delay 600,000 -> due now).
    // Planner shares #8401 but has an unresolved request, so it is suppressed independently.
    await vi.advanceTimersByTimeAsync(FIVE_MINUTES_MS);
    h.expectTickMetrics({
      review: [1, 1, 0, 0],
      planner: [1, 0, 0, 1],
    });
    expect(h.sent).toEqual([
      { app: 'review', deliveryId: SHARED_DELIVERY_ID, requestId: 'request-1' },
    ]);
    expect(h.alerts).toEqual([]);

    // Confirm review's accepted request as a third failure at 1,200,000 ms.
    // Its capped backoff (600,000 ms) places the next due time at 1,800,000 ms.
    const reviewKey = keyOf('review', SHARED_DELIVERY_ID);
    const confirmedHistory = resolveDeliveryAttempt({
      app: 'review',
      deliveryId: SHARED_DELIVERY_ID,
      history: h.histories.get(reviewKey)!,
      confirmation: {
        app: 'review',
        deliveryId: SHARED_DELIVERY_ID,
        requestId: 'request-1',
        attempt: { attemptId: 'review-attempt-3', completedAt: 1_200_000, outcome: 'failed' },
      },
      now: 1_300_000,
    });
    h.histories.set(reviewKey, confirmedHistory);

    // Tick 2 (1,300,000 ms): third confirmed failure triggers alert, but next retry is not due.
    h.setNow(1_300_000);
    await vi.advanceTimersByTimeAsync(FIVE_MINUTES_MS);
    h.expectTickMetrics({
      review: [1, 0, 1, 0],
      planner: [1, 0, 0, 1],
    });
    expect(h.sent).toHaveLength(1);
    expect(h.alerts).toEqual([{ app: 'review', deliveryId: SHARED_DELIVERY_ID, failureCount: 3 }]);

    // Introduce an unrelated eligible failure on planner, then roll the clock back to 1,100,000 ms
    // (before review's confirmed completion at 1,200,000 ms).
    h.listings.set('planner', [
      failedDelivery(SHARED_DELIVERY_ID),
      failedDelivery(PLANNER_ELIGIBLE_ID),
    ]);
    h.histories.set(keyOf('planner', PLANNER_ELIGIBLE_ID), {
      attempts: [{ attemptId: 'planner-other-1', completedAt: 100_000, outcome: 'failed' }],
      unresolvedRequestIds: [],
    });
    h.setNow(1_100_000);

    // Tick 3 (1,100,000 ms): review's future evidence fails closed as unavailable without
    // triggering a request or alert. Planner #8401 stays suppressed; planner #8402 progresses.
    await vi.advanceTimersByTimeAsync(FIVE_MINUTES_MS);
    h.expectTickMetrics({
      review: [1, 0, 0, 1],
      planner: [2, 1, 0, 1],
    });
    expect(h.sent).toEqual([
      { app: 'review', deliveryId: SHARED_DELIVERY_ID, requestId: 'request-1' },
      { app: 'planner', deliveryId: PLANNER_ELIGIBLE_ID, requestId: 'request-2' },
    ]);
    expect(h.alerts).toEqual([{ app: 'review', deliveryId: SHARED_DELIVERY_ID, failureCount: 3 }]);

    // Tick 4 (1,799,999 ms): clock catches up to 1 ms before review's next due time.
    // Review reports the alert condition without retrying; both planner deliveries are unresolved.
    h.setNow(1_799_999);
    await vi.advanceTimersByTimeAsync(FIVE_MINUTES_MS);
    h.expectTickMetrics({
      review: [1, 0, 1, 0],
      planner: [2, 0, 0, 2],
    });
    expect(h.sent).toHaveLength(2);
    expect(h.alerts).toEqual([
      { app: 'review', deliveryId: SHARED_DELIVERY_ID, failureCount: 3 },
      { app: 'review', deliveryId: SHARED_DELIVERY_ID, failureCount: 3 },
    ]);

    // Tick 5 (1,800,000 ms): clock reaches review's capped due time and accepts the next request.
    h.setNow(1_800_000);
    await vi.advanceTimersByTimeAsync(FIVE_MINUTES_MS);
    h.expectTickMetrics({
      review: [1, 1, 1, 0],
      planner: [2, 0, 0, 2],
    });
    expect(h.sent).toEqual([
      { app: 'review', deliveryId: SHARED_DELIVERY_ID, requestId: 'request-1' },
      { app: 'planner', deliveryId: PLANNER_ELIGIBLE_ID, requestId: 'request-2' },
      { app: 'review', deliveryId: SHARED_DELIVERY_ID, requestId: 'request-3' },
    ]);
    expect(h.alerts).toEqual([
      { app: 'review', deliveryId: SHARED_DELIVERY_ID, failureCount: 3 },
      { app: 'review', deliveryId: SHARED_DELIVERY_ID, failureCount: 3 },
      { app: 'review', deliveryId: SHARED_DELIVERY_ID, failureCount: 3 },
    ]);

    await stop();
    await vi.advanceTimersByTimeAsync(FIVE_MINUTES_MS);
    expect(h.metricRows).toEqual([]);
    expect(h.sent).toHaveLength(3);
  });

  it('refuses direct claims when the injected clock rolls back before confirmed completion', async () => {
    const h = createHarness(1_100_000);
    h.histories.set(keyOf('review', SHARED_DELIVERY_ID), {
      attempts: [{ attemptId: 'future-attempt', completedAt: 1_200_000, outcome: 'failed' }],
      unresolvedRequestIds: [],
    });

    expect(await h.claimAndRedrive('review', SHARED_DELIVERY_ID)).toBe('unavailable');
    expect(h.sent).toEqual([]);
    expect(h.histories.get(keyOf('review', SHARED_DELIVERY_ID))?.unresolvedRequestIds).toEqual([]);
  });
});
