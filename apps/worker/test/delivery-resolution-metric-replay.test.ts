import { describe, expect, it } from 'vitest';
import type { App, Delivery } from '@ctr/github-app';
import { createDeliveryMetrics } from '@ctr/observability';
import {
  resolveDeliveryAttempt,
  type DeliveryAttemptConfirmation,
} from '../src/delivery-attempt-resolution.js';
import { startDeliverySchedule, type DeliveryMetricOutcome } from '../src/delivery-schedule.js';
import type { DeliveryAlert, DeliveryHistory } from '../src/delivery-sweep.js';

const DELIVERY_ID = 731;
const FIVE_MINUTES_MS = 5 * 60 * 1000;
const BASE_DELAY_MS = 100;
const MAX_DELAY_MS = 400;

const LISTED_DELIVERY: Delivery = {
  id: DELIVERY_ID,
  statusCode: 500,
  deliveredAt: '2026-01-01T00:00:00Z',
  redelivery: false,
};

const OUTCOMES: readonly DeliveryMetricOutcome[] = [
  'observed_failures',
  'accepted_requests',
  'alert_conditions',
  'unavailable_work',
];

interface HistogramPoint {
  app: string;
  outcome: string;
  value: number;
}

function appPoints(points: readonly HistogramPoint[], app: App): Record<string, number>[] {
  const byApp = points.filter((point) => point.app === app);
  const ticks: Record<string, number>[] = [];
  for (let i = 0; i < byApp.length; i += OUTCOMES.length) {
    const slice = byApp.slice(i, i + OUTCOMES.length);
    ticks.push(Object.fromEntries(slice.map((point) => [point.outcome, point.value])));
  }
  return ticks;
}

function tuple(
  observedFailures: number,
  acceptedRequests: number,
  alertConditions: number,
  unavailableWork: number,
): Record<DeliveryMetricOutcome, number> {
  return {
    observed_failures: observedFailures,
    accepted_requests: acceptedRequests,
    alert_conditions: alertConditions,
    unavailable_work: unavailableWork,
  };
}

describe('delivery resolution metric replay', () => {
  it('updates per-app metrics, alerts, and backoff eligibility across confirmations and replays', async () => {
    let now = 0;
    let scheduledIntervalMs: number | undefined;
    let tickCallback: (() => void) | undefined;
    let clearCount = 0;

    const clock = {
      now: () => now,
      setInterval: (callback: () => void, milliseconds: number) => {
        scheduledIntervalMs = milliseconds;
        tickCallback = callback;
        return null as unknown as ReturnType<typeof setInterval>;
      },
      clearInterval: () => {
        clearCount += 1;
        tickCallback = undefined;
      },
    };

    const histories: Record<App, Map<number, DeliveryHistory>> = {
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
            attempts: [{ attemptId: 'planner-initial', completedAt: 0, outcome: 'failed' }],
            unresolvedRequestIds: [],
          },
        ],
      ]),
    };

    const points: HistogramPoint[] = [];
    let tickDone: (() => void) | undefined;
    const telemetry = createDeliveryMetrics({
      createHistogram: (name: string, options: { unit?: string }) => {
        expect(name).toBe('ctr.delivery.sweep.total');
        expect(options).toEqual({ unit: '{item}' });
        return {
          record(value: number, attributes: Record<string, string>) {
            points.push({
              app: attributes.app!,
              outcome: attributes.outcome!,
              value,
            });
            if (attributes.app === 'planner' && attributes.outcome === 'unavailable_work') {
              tickDone?.();
            }
          },
        };
      },
    } as never);

    const claims: Array<{ app: App; deliveryId: number; requestId: string; at: number }> = [];
    const alerts: Array<{ at: number; alert: DeliveryAlert }> = [];
    const sequence: Record<App, number> = { review: 0, planner: 0 };

    function confirm(confirmation: DeliveryAttemptConfirmation, at: number): DeliveryHistory {
      const current = histories[confirmation.app].get(confirmation.deliveryId)!;
      const next = resolveDeliveryAttempt({
        app: confirmation.app,
        deliveryId: confirmation.deliveryId,
        history: current,
        confirmation,
        now: at,
      });
      histories[confirmation.app].set(confirmation.deliveryId, next);
      return next;
    }

    const stop = startDeliverySchedule({
      clock,
      metrics: telemetry,
      list: async () => [LISTED_DELIVERY],
      sink: { record: async () => undefined },
      readHistory: async (app, id) => histories[app].get(id) ?? null,
      claimAndRedrive: async (app, id) => {
        const requestId = `${app}-req-${++sequence[app]}`;
        const current = histories[app].get(id)!;
        histories[app].set(id, {
          attempts: current.attempts.map((attempt) => ({ ...attempt })),
          unresolvedRequestIds: [...current.unresolvedRequestIds, requestId],
        });
        claims.push({ app, deliveryId: id, requestId, at: now });
        return 'accepted';
      },
      notifyAlert: (alert) => {
        alerts.push({ at: now, alert });
      },
      baseDelayMs: BASE_DELAY_MS,
      maxDelayMs: MAX_DELAY_MS,
    });

    async function runTick(at: number): Promise<void> {
      now = at;
      const finished = new Promise<void>((resolve) => {
        tickDone = resolve;
      });
      tickCallback?.();
      await finished;
      // Let startDeliverySchedule's .finally() clear its in-flight guard before the next tick.
      await new Promise<void>((resolve) => setImmediate(resolve));
    }

    try {
      expect(scheduledIntervalMs).toBe(FIVE_MINUTES_MS);

      // Tick 1 (t=99): 1ms before first retry backoff boundary (0 + 100 = 100).
      await runTick(99);
      expect(claims).toHaveLength(0);

      // Tick 2 (t=100): exactly at first retry boundary for both apps.
      await runTick(100);
      expect(claims).toEqual([
        { app: 'review', deliveryId: DELIVERY_ID, requestId: 'review-req-1', at: 100 },
        { app: 'planner', deliveryId: DELIVERY_ID, requestId: 'planner-req-1', at: 100 },
      ]);

      // Both apps receive their second confirmed failure at t=100; next delay is 200ms (retryAt=300).
      confirm(
        {
          app: 'review',
          deliveryId: DELIVERY_ID,
          requestId: 'review-req-1',
          attempt: { attemptId: 'review-req-1', completedAt: 100, outcome: 'failed' },
        },
        100,
      );
      confirm(
        {
          app: 'planner',
          deliveryId: DELIVERY_ID,
          requestId: 'planner-req-1',
          attempt: { attemptId: 'planner-req-1', completedAt: 100, outcome: 'failed' },
        },
        100,
      );

      // Tick 3 (t=299): 1ms before second retry backoff boundary (100 + 200 = 300).
      await runTick(299);
      expect(claims).toHaveLength(2);

      // Tick 4 (t=300): exactly at second retry boundary for both apps.
      await runTick(300);
      expect(claims.slice(2)).toEqual([
        { app: 'review', deliveryId: DELIVERY_ID, requestId: 'review-req-2', at: 300 },
        { app: 'planner', deliveryId: DELIVERY_ID, requestId: 'planner-req-2', at: 300 },
      ]);

      // Tick 5 (t=400): both apps still have an unresolved request; neither retries.
      await runTick(400);
      expect(claims).toHaveLength(4);
      expect(alerts).toHaveLength(0);

      // Async confirmations: review succeeds; planner records its third failure (retryAt = 400 + 400 = 800).
      const reviewSuccessConfirmation: DeliveryAttemptConfirmation = {
        app: 'review',
        deliveryId: DELIVERY_ID,
        requestId: 'review-req-2',
        attempt: { attemptId: 'review-req-2', completedAt: 400, outcome: 'succeeded' },
      };
      const plannerThirdFailureConfirmation: DeliveryAttemptConfirmation = {
        app: 'planner',
        deliveryId: DELIVERY_ID,
        requestId: 'planner-req-2',
        attempt: { attemptId: 'planner-req-2', completedAt: 400, outcome: 'failed' },
      };
      confirm(reviewSuccessConfirmation, 400);
      confirm(plannerThirdFailureConfirmation, 400);

      // Tick 6 (t=799): review is settled as succeeded; planner alerts while 1ms before retry boundary (800).
      await runTick(799);
      expect(claims).toHaveLength(4);
      expect(alerts).toEqual([
        { at: 799, alert: { app: 'planner', deliveryId: DELIVERY_ID, failureCount: 3 } },
      ]);

      // Tick 7 (t=800): planner hits the third retry boundary and claims a new request; review stays quiet.
      await runTick(800);
      expect(claims.slice(4)).toEqual([
        { app: 'planner', deliveryId: DELIVERY_ID, requestId: 'planner-req-3', at: 800 },
      ]);
      expect(alerts).toEqual([
        { at: 799, alert: { app: 'planner', deliveryId: DELIVERY_ID, failureCount: 3 } },
        { at: 800, alert: { app: 'planner', deliveryId: DELIVERY_ID, failureCount: 3 } },
      ]);

      // Cross-app confirmation replay is rejected without mutating the other app's history.
      const plannerBeforeMismatch = structuredClone(histories.planner.get(DELIVERY_ID));
      expect(() =>
        resolveDeliveryAttempt({
          app: 'planner',
          deliveryId: DELIVERY_ID,
          history: histories.planner.get(DELIVERY_ID)!,
          confirmation: reviewSuccessConfirmation,
          now: 800,
        }),
      ).toThrow('Confirmation scope does not match locked delivery');
      expect(histories.planner.get(DELIVERY_ID)).toEqual(plannerBeforeMismatch);

      // Replay both settled confirmations; planner's new unresolved request stays pending.
      const reviewAfterReplay = confirm(reviewSuccessConfirmation, 800);
      const plannerAfterReplay = confirm(plannerThirdFailureConfirmation, 800);
      expect(reviewAfterReplay.attempts).toHaveLength(3);
      expect(reviewAfterReplay.unresolvedRequestIds).toEqual([]);
      expect(plannerAfterReplay.attempts).toHaveLength(3);
      expect(plannerAfterReplay.unresolvedRequestIds).toEqual(['planner-req-3']);

      // Tick 8 (t=900): listed failure stays visible for another tick after replay.
      await runTick(900);
      expect(claims).toHaveLength(5);
      expect(alerts).toEqual([
        { at: 799, alert: { app: 'planner', deliveryId: DELIVERY_ID, failureCount: 3 } },
        { at: 800, alert: { app: 'planner', deliveryId: DELIVERY_ID, failureCount: 3 } },
        { at: 900, alert: { app: 'planner', deliveryId: DELIVERY_ID, failureCount: 3 } },
      ]);

      expect(appPoints(points, 'review')).toEqual([
        tuple(1, 0, 0, 0), // t=99: wait (1 failure)
        tuple(1, 1, 0, 0), // t=100: retry claimed
        tuple(1, 0, 0, 0), // t=299: wait (2 failures)
        tuple(1, 1, 0, 0), // t=300: retry claimed
        tuple(1, 0, 0, 1), // t=400: unresolved request
        tuple(1, 0, 0, 0), // t=799: confirmed success
        tuple(1, 0, 0, 0), // t=800: stays settled
        tuple(1, 0, 0, 0), // t=900: replayed confirmation, listed failure still visible
      ]);
      expect(appPoints(points, 'planner')).toEqual([
        tuple(1, 0, 0, 0), // t=99: wait (1 failure)
        tuple(1, 1, 0, 0), // t=100: retry claimed
        tuple(1, 0, 0, 0), // t=299: wait (2 failures)
        tuple(1, 1, 0, 0), // t=300: retry claimed
        tuple(1, 0, 0, 1), // t=400: unresolved request
        tuple(1, 0, 1, 0), // t=799: 3rd failure alerts, still waiting for backoff
        tuple(1, 1, 1, 0), // t=800: 3rd failure alerts and retries at boundary
        tuple(1, 0, 1, 1), // t=900: replayed confirmation keeps new request unresolved
      ]);
      expect(points).toHaveLength(8 * 2 * OUTCOMES.length);

      const serialized = JSON.stringify(points);
      expect(serialized).not.toContain(String(DELIVERY_ID));
      expect(serialized).not.toContain('review-req');
      expect(serialized).not.toContain('planner-req');
      expect(serialized).not.toContain('review-initial');
      expect(serialized).not.toContain('planner-initial');
    } finally {
      await stop();
      expect(clearCount).toBe(1);
    }
  });
});
