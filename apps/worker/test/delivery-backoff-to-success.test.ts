import { describe, expect, it, vi } from 'vitest';
import type { App, Delivery } from '@ctr/github-app';
import {
  resolveDeliveryAttempt,
  type DeliveryAttemptConfirmation,
} from '../src/delivery-attempt-resolution.js';
import { createClaimAndRedrive, type DeliveryClaimStore } from '../src/delivery-claim.js';
import type { DeliveryObservation } from '../src/delivery-observations.js';
import { decideDeliveryRedrive } from '../src/delivery-redrive-policy.js';
import { startDeliverySchedule, type DeliveryMetricOutcome } from '../src/delivery-schedule.js';
import type { DeliveryAlert, DeliveryHistory } from '../src/delivery-sweep.js';

const DELIVERY_ID = 481;
const FIVE_MINUTES_MS = 5 * 60 * 1000;
const BASE_DELAY_MS = FIVE_MINUTES_MS;
const MAX_DELAY_MS = 4 * FIVE_MINUTES_MS;
const METRIC_OUTCOMES: readonly DeliveryMetricOutcome[] = [
  'observed_failures',
  'accepted_requests',
  'alert_conditions',
  'unavailable_work',
];

function createDeliveryStore(seed: Record<App, Map<number, DeliveryHistory>>) {
  const histories: Record<App, Map<number, DeliveryHistory>> = {
    review: new Map(
      [...seed.review.entries()].map(([id, h]) => [
        id,
        {
          attempts: h.attempts.map((a) => ({ ...a })),
          unresolvedRequestIds: [...h.unresolvedRequestIds],
        },
      ]),
    ),
    planner: new Map(
      [...seed.planner.entries()].map(([id, h]) => [
        id,
        {
          attempts: h.attempts.map((a) => ({ ...a })),
          unresolvedRequestIds: [...h.unresolvedRequestIds],
        },
      ]),
    ),
  };
  const locks = new Map<string, Promise<void>>();

  const cloneHistory = (history: DeliveryHistory | undefined): DeliveryHistory | null =>
    history
      ? {
          attempts: history.attempts.map((attempt) => ({ ...attempt })),
          unresolvedRequestIds: [...history.unresolvedRequestIds],
        }
      : null;

  const store: DeliveryClaimStore = {
    async withDeliveryLock(app, deliveryId, operation) {
      const key = `${app}:${deliveryId}`;
      const previous = locks.get(key) ?? Promise.resolve();
      let release!: () => void;
      const current = new Promise<void>((resolve) => {
        release = resolve;
      });
      locks.set(key, current);
      await previous;
      try {
        return await operation({
          readHistory: async () => cloneHistory(histories[app].get(deliveryId)),
          recordUnresolvedRequest: async (requestId) => {
            const history = histories[app].get(deliveryId);
            if (!history) throw new Error(`Missing history for ${key}`);
            histories[app].set(deliveryId, {
              attempts: history.attempts.map((attempt) => ({ ...attempt })),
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

  async function readHistory(app: App, deliveryId: number): Promise<DeliveryHistory | null> {
    return cloneHistory(histories[app].get(deliveryId));
  }

  async function confirmUnderLock(
    app: App,
    deliveryId: number,
    confirmation: DeliveryAttemptConfirmation,
    now: number,
  ): Promise<DeliveryHistory> {
    return store.withDeliveryLock(app, deliveryId, async (tx) => {
      const current = await tx.readHistory();
      if (!current) throw new Error(`Missing history for ${app}:${deliveryId}`);
      const next = resolveDeliveryAttempt({
        app,
        deliveryId,
        history: current,
        confirmation,
        now,
      });
      histories[app].set(deliveryId, next);
      return next;
    });
  }

  return { store, histories, readHistory, confirmUnderLock };
}

function createFakeClock() {
  let now = 0;
  let intervalCallback: (() => void) | undefined;
  let intervalMs = 0;
  let nextHandleId = 1;
  let activeHandle: ReturnType<typeof setInterval> | undefined;
  const clearedHandles: Array<ReturnType<typeof setInterval>> = [];

  return {
    now: () => now,
    getIntervalMs: () => intervalMs,
    hasActiveInterval: () => intervalCallback !== undefined,
    getClearedCount: () => clearedHandles.length,
    clock: {
      now: () => now,
      setInterval: (callback: () => void, milliseconds: number) => {
        intervalCallback = callback;
        intervalMs = milliseconds;
        activeHandle = nextHandleId++ as unknown as ReturnType<typeof setInterval>;
        return activeHandle;
      },
      clearInterval: (handle: ReturnType<typeof setInterval>) => {
        expect(handle).toBe(activeHandle);
        clearedHandles.push(handle);
        intervalCallback = undefined;
      },
    },
    fire(at: number) {
      now = at;
      intervalCallback?.();
    },
  };
}

describe('delivery backoff to confirmed recovery across schedule ticks', () => {
  it('progresses one delivery from three confirmed failures through an accepted redrive to recovery while the same numeric ID keeps failing in the other App', async () => {
    const fakeClock = createFakeClock();
    const { store, histories, readHistory, confirmUnderLock } = createDeliveryStore({
      review: new Map([
        [
          DELIVERY_ID,
          {
            attempts: [{ attemptId: 'review-initial', completedAt: 0, outcome: 'failed' }],
            unresolvedRequestIds: [],
          },
        ],
      ]),
      planner: new Map([
        [
          DELIVERY_ID,
          {
            attempts: [
              { attemptId: 'planner-initial', completedAt: 0, outcome: 'failed' },
              { attemptId: 'planner-attempt-2', completedAt: 0, outcome: 'failed' },
              { attemptId: 'planner-attempt-3', completedAt: 0, outcome: 'failed' },
            ],
            unresolvedRequestIds: [],
          },
        ],
      ]),
    });

    const listings: Record<App, Delivery> = {
      review: {
        id: DELIVERY_ID,
        statusCode: 500,
        deliveredAt: '2026-01-01T00:00:00Z',
        redelivery: false,
      },
      planner: {
        id: DELIVERY_ID,
        statusCode: 500,
        deliveredAt: '2026-01-01T00:00:00Z',
        redelivery: false,
      },
    };

    const requestCounters: Record<App, number> = { review: 0, planner: 0 };
    const sentRequests: Array<{ app: App; deliveryId: number; requestId: string }> = [];
    const historyReads: Array<{ app: App; deliveryId: number }> = [];
    const alerts: DeliveryAlert[] = [];
    const statusWrites: DeliveryObservation[] = [];
    const metricRows: Array<[App, DeliveryMetricOutcome, number]> = [];
    let onTickComplete: (() => void) | undefined;

    const claimAndRedrive = createClaimAndRedrive({
      store,
      sender: {
        send: vi.fn(async (app, deliveryId, requestId) => {
          sentRequests.push({ app, deliveryId, requestId });
          return 'acknowledged' as const;
        }),
      },
      clock: () => fakeClock.now(),
      baseDelayMs: BASE_DELAY_MS,
      maxDelayMs: MAX_DELAY_MS,
      createRequestId: () => {
        // Assign deterministic per-App request IDs matching the order in which claims run.
        // Because review is always swept before planner and we know the current tick state,
        // derive the prefix from the delivery whose lock is currently executing.
        const reviewPending = histories.review.get(DELIVERY_ID)!;
        const plannerPending = histories.planner.get(DELIVERY_ID)!;
        const reviewDecision = decideDeliveryRedrive({
          app: 'review',
          deliveryId: DELIVERY_ID,
          ...reviewPending,
          now: fakeClock.now(),
          baseDelayMs: BASE_DELAY_MS,
          maxDelayMs: MAX_DELAY_MS,
        });
        const targetApp: App =
          listings.review.statusCode >= 400 && reviewDecision.kind === 'retry'
            ? 'review'
            : plannerPending.attempts.length > 0
              ? 'planner'
              : 'review';
        requestCounters[targetApp] += 1;
        return `${targetApp}-req-${requestCounters[targetApp]}`;
      },
    });

    function startScheduler() {
      return startDeliverySchedule({
        clock: fakeClock.clock,
        list: async (app) => [{ ...listings[app] }],
        sink: {
          record: async (observation) => {
            statusWrites.push(observation);
          },
        },
        readHistory: async (app, deliveryId) => {
          historyReads.push({ app, deliveryId });
          return readHistory(app, deliveryId);
        },
        claimAndRedrive,
        notifyAlert: async (alert) => {
          alerts.push(alert);
        },
        metrics: {
          record: async (app, outcome, value) => {
            metricRows.push([app, outcome, value]);
            if (app === 'planner' && outcome === 'unavailable_work') {
              onTickComplete?.();
            }
          },
        },
        baseDelayMs: BASE_DELAY_MS,
        maxDelayMs: MAX_DELAY_MS,
      });
    }

    async function runTick(
      at: number,
      expectedMetrics: Record<App, readonly [number, number, number, number]>,
      expectedStatusCodes: Record<App, number> = {
        review: listings.review.statusCode,
        planner: listings.planner.statusCode,
      },
    ) {
      expect(fakeClock.getIntervalMs()).toBe(FIVE_MINUTES_MS);
      const done = new Promise<void>((resolve) => {
        onTickComplete = resolve;
      });
      fakeClock.fire(at);
      await done;
      // Allow the scheduler's finally() handler to clear its in-flight guard.
      for (let turn = 0; turn < 8; turn++) await Promise.resolve();
      onTickComplete = undefined;

      expect(metricRows.splice(0)).toEqual(
        (['review', 'planner'] as const).flatMap((app) =>
          METRIC_OUTCOMES.map(
            (outcome, index) => [app, outcome, expectedMetrics[app][index]] as const,
          ),
        ),
      );
      expect(statusWrites.splice(0)).toEqual([
        {
          app: 'review',
          id: DELIVERY_ID,
          statusCode: expectedStatusCodes.review,
          deliveredAt: listings.review.deliveredAt,
          redelivery: listings.review.redelivery,
        },
        {
          app: 'planner',
          id: DELIVERY_ID,
          statusCode: expectedStatusCodes.planner,
          deliveredAt: listings.planner.deliveredAt,
          redelivery: listings.planner.redelivery,
        },
      ]);
    }

    let stop = startScheduler();

    try {
      // Tick 1 (5m): review retries after its 1st failure (delay 5m); planner alerts and waits (delay 20m).
      await runTick(300_000, { review: [1, 1, 0, 0], planner: [1, 0, 1, 0] });
      expect(sentRequests).toEqual([
        { app: 'review', deliveryId: DELIVERY_ID, requestId: 'review-req-1' },
      ]);
      // Accepted dispatch is not confirmed success: attempt history still has 1 failure and 1 pending request.
      expect(histories.review.get(DELIVERY_ID)).toEqual({
        attempts: [{ attemptId: 'review-initial', completedAt: 0, outcome: 'failed' }],
        unresolvedRequestIds: ['review-req-1'],
      });
      expect(
        decideDeliveryRedrive({
          app: 'review',
          deliveryId: DELIVERY_ID,
          ...histories.review.get(DELIVERY_ID)!,
          now: fakeClock.now(),
          baseDelayMs: BASE_DELAY_MS,
          maxDelayMs: MAX_DELAY_MS,
        }),
      ).toEqual({
        app: 'review',
        deliveryId: DELIVERY_ID,
        failureCount: 1,
        alert: false,
        kind: 'unresolved',
      });

      // Confirm failure #2 for review at 5m; next retry shifts to 5m + 10m = 15m.
      await confirmUnderLock(
        'review',
        DELIVERY_ID,
        {
          app: 'review',
          deliveryId: DELIVERY_ID,
          requestId: 'review-req-1',
          attempt: { attemptId: 'review-attempt-2', completedAt: 300_000, outcome: 'failed' },
        },
        300_000,
      );

      // Tick 2 (10m): review waits; planner continues alerting and waiting.
      await runTick(600_000, { review: [1, 0, 0, 0], planner: [1, 0, 1, 0] });

      // Tick 3 (15m): review dispatches its 2nd retry; planner continues waiting.
      await runTick(900_000, { review: [1, 1, 0, 0], planner: [1, 0, 1, 0] });
      expect(sentRequests.at(-1)).toEqual({
        app: 'review',
        deliveryId: DELIVERY_ID,
        requestId: 'review-req-2',
      });

      // Confirm failure #3 for review at 15m; alert threshold is reached and delay doubles to 20m (retryAt 35m).
      await confirmUnderLock(
        'review',
        DELIVERY_ID,
        {
          app: 'review',
          deliveryId: DELIVERY_ID,
          requestId: 'review-req-2',
          attempt: { attemptId: 'review-attempt-3', completedAt: 900_000, outcome: 'failed' },
        },
        900_000,
      );

      // Tick 4 (20m): review alerts for the 1st time (failureCount=3) and waits; planner dispatches its 1st retry.
      await runTick(1_200_000, { review: [1, 0, 1, 0], planner: [1, 1, 1, 0] });
      expect(sentRequests.at(-1)).toEqual({
        app: 'planner',
        deliveryId: DELIVERY_ID,
        requestId: 'planner-req-1',
      });

      // Confirm failure #4 for planner at 20m; planner backoff stays capped at 20m (retryAt 40m).
      await confirmUnderLock(
        'planner',
        DELIVERY_ID,
        {
          app: 'planner',
          deliveryId: DELIVERY_ID,
          requestId: 'planner-req-1',
          attempt: { attemptId: 'planner-attempt-4', completedAt: 1_200_000, outcome: 'failed' },
        },
        1_200_000,
      );

      // Ticks 5 and 6 (25m, 30m): both apps alert and wait.
      await runTick(1_500_000, { review: [1, 0, 1, 0], planner: [1, 0, 1, 0] });
      await runTick(1_800_000, { review: [1, 0, 1, 0], planner: [1, 0, 1, 0] });

      // Tick 7 (35m): review dispatches accepted redrive #3 while still alerting; planner waits.
      await runTick(2_100_000, { review: [1, 1, 1, 0], planner: [1, 0, 1, 0] });
      expect(sentRequests).toEqual([
        { app: 'review', deliveryId: DELIVERY_ID, requestId: 'review-req-1' },
        { app: 'review', deliveryId: DELIVERY_ID, requestId: 'review-req-2' },
        { app: 'planner', deliveryId: DELIVERY_ID, requestId: 'planner-req-1' },
        { app: 'review', deliveryId: DELIVERY_ID, requestId: 'review-req-3' },
      ]);
      // Accepted dispatch is still unresolved and NOT confirmed success.
      expect(histories.review.get(DELIVERY_ID)).toEqual({
        attempts: [
          { attemptId: 'review-initial', completedAt: 0, outcome: 'failed' },
          { attemptId: 'review-attempt-2', completedAt: 300_000, outcome: 'failed' },
          { attemptId: 'review-attempt-3', completedAt: 900_000, outcome: 'failed' },
        ],
        unresolvedRequestIds: ['review-req-3'],
      });
      expect(
        decideDeliveryRedrive({
          app: 'review',
          deliveryId: DELIVERY_ID,
          ...histories.review.get(DELIVERY_ID)!,
          now: fakeClock.now(),
          baseDelayMs: BASE_DELAY_MS,
          maxDelayMs: MAX_DELAY_MS,
        }),
      ).toEqual({
        app: 'review',
        deliveryId: DELIVERY_ID,
        failureCount: 3,
        alert: true,
        kind: 'unresolved',
      });

      // Ticks 8, 9, and 10 (40m, 45m, 50m): review-req-3 stays pending across three 5-minute ticks.
      // At 40m, planner dispatches its 2nd retry and remains pending on ticks 9 and 10.
      await runTick(2_400_000, { review: [1, 0, 1, 1], planner: [1, 1, 1, 0] });
      await runTick(2_700_000, { review: [1, 0, 1, 1], planner: [1, 0, 1, 1] });
      await runTick(3_000_000, { review: [1, 0, 1, 1], planner: [1, 0, 1, 1] });
      expect(sentRequests).toHaveLength(5);
      expect(sentRequests.at(-1)).toEqual({
        app: 'planner',
        deliveryId: DELIVERY_ID,
        requestId: 'planner-req-2',
      });

      // Confirm recovery for review-req-3 at 50m while retaining all three prior failures in the store.
      const recoveredHistory = await confirmUnderLock(
        'review',
        DELIVERY_ID,
        {
          app: 'review',
          deliveryId: DELIVERY_ID,
          requestId: 'review-req-3',
          attempt: { attemptId: 'review-recovered', completedAt: 3_000_000, outcome: 'succeeded' },
        },
        3_000_000,
      );
      expect(recoveredHistory).toEqual({
        attempts: [
          { attemptId: 'review-initial', completedAt: 0, outcome: 'failed' },
          { attemptId: 'review-attempt-2', completedAt: 300_000, outcome: 'failed' },
          { attemptId: 'review-attempt-3', completedAt: 900_000, outcome: 'failed' },
          { attemptId: 'review-recovered', completedAt: 3_000_000, outcome: 'succeeded' },
        ],
        unresolvedRequestIds: [],
      });
      expect(
        decideDeliveryRedrive({
          app: 'review',
          deliveryId: DELIVERY_ID,
          ...recoveredHistory,
          now: 3_300_000,
          baseDelayMs: BASE_DELAY_MS,
          maxDelayMs: MAX_DELAY_MS,
        }),
      ).toEqual({
        app: 'review',
        deliveryId: DELIVERY_ID,
        failureCount: 3,
        alert: true,
        kind: 'succeeded',
      });

      // Tick 11 (55m): before the listing updates, review still sees 500, reads history, alerts on the
      // three historical failures, and does NOT retry or report unavailable work.
      await runTick(3_300_000, { review: [1, 0, 1, 0], planner: [1, 0, 1, 1] });
      expect(sentRequests).toHaveLength(5);

      const reviewHistoryReadsBeforeSuccess = historyReads.filter(
        (entry) => entry.app === 'review',
      ).length;
      const reviewAlertsBeforeSuccess = alerts.filter((entry) => entry.app === 'review').length;
      const reviewRetriesBeforeSuccess = sentRequests.filter(
        (entry) => entry.app === 'review',
      ).length;
      const plannerHistoryReadsBeforeSuccess = historyReads.filter(
        (entry) => entry.app === 'planner',
      ).length;
      const plannerAlertsBeforeSuccess = alerts.filter((entry) => entry.app === 'planner').length;

      // Update only the review listing to 200 while retaining historical failures in the store
      // and keeping the same numeric ID failing in planner.
      listings.review = {
        id: DELIVERY_ID,
        statusCode: 200,
        deliveredAt: '2026-01-01T00:50:00Z',
        redelivery: true,
      };

      // Tick 12 (60m): review stops history reads, alerts, and retries; planner continues failing.
      await runTick(3_600_000, { review: [0, 0, 0, 0], planner: [1, 0, 1, 1] });
      expect(historyReads.filter((entry) => entry.app === 'review')).toHaveLength(
        reviewHistoryReadsBeforeSuccess,
      );
      expect(alerts.filter((entry) => entry.app === 'review')).toHaveLength(
        reviewAlertsBeforeSuccess,
      );
      expect(sentRequests.filter((entry) => entry.app === 'review')).toHaveLength(
        reviewRetriesBeforeSuccess,
      );
      expect(historyReads.filter((entry) => entry.app === 'planner')).toHaveLength(
        plannerHistoryReadsBeforeSuccess + 1,
      );
      expect(alerts.filter((entry) => entry.app === 'planner')).toHaveLength(
        plannerAlertsBeforeSuccess + 1,
      );

      // Restart the scheduler backed by the same store and fake listing.
      await stop();
      expect(fakeClock.hasActiveInterval()).toBe(false);
      expect(fakeClock.getClearedCount()).toBe(1);
      stop = startScheduler();

      // Ticks 13 and 14 (65m, 70m): after restart, review stays quiet while planner still reads and alerts.
      await runTick(3_900_000, { review: [0, 0, 0, 0], planner: [1, 0, 1, 1] });
      await runTick(4_200_000, { review: [0, 0, 0, 0], planner: [1, 0, 1, 1] });

      expect(historyReads.filter((entry) => entry.app === 'review')).toHaveLength(
        reviewHistoryReadsBeforeSuccess,
      );
      expect(alerts.filter((entry) => entry.app === 'review')).toHaveLength(
        reviewAlertsBeforeSuccess,
      );
      expect(sentRequests.filter((entry) => entry.app === 'review')).toHaveLength(
        reviewRetriesBeforeSuccess,
      );
      expect(historyReads.filter((entry) => entry.app === 'planner')).toHaveLength(
        plannerHistoryReadsBeforeSuccess + 3,
      );
      expect(alerts.filter((entry) => entry.app === 'planner')).toHaveLength(
        plannerAlertsBeforeSuccess + 3,
      );

      // Historical failures remain intact in the store for review alongside the confirmed success.
      expect(histories.review.get(DELIVERY_ID)).toEqual({
        attempts: [
          { attemptId: 'review-initial', completedAt: 0, outcome: 'failed' },
          { attemptId: 'review-attempt-2', completedAt: 300_000, outcome: 'failed' },
          { attemptId: 'review-attempt-3', completedAt: 900_000, outcome: 'failed' },
          { attemptId: 'review-recovered', completedAt: 3_000_000, outcome: 'succeeded' },
        ],
        unresolvedRequestIds: [],
      });
    } finally {
      await stop();
    }

    expect(fakeClock.hasActiveInterval()).toBe(false);
    expect(fakeClock.getClearedCount()).toBe(2);
  });
});
