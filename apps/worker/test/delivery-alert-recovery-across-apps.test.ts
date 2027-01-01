import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App, Delivery } from '@ctr/github-app';
import { startDeliverySchedule, type DeliveryMetricOutcome } from '../src/delivery-schedule.js';
import type { DeliveryAlert, DeliveryHistory } from '../src/delivery-sweep.js';

const FIVE_MINUTES_MS = 5 * 60 * 1000;
const SHARED_DELIVERY_ID = 8401;
const RECOVERED_DELIVERY_ID = 8402;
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

function failures(count: number, lastAt: number) {
  return Array.from({ length: count }, (_, index) => ({
    attemptId: `attempt-${index + 1}`,
    completedAt: index === count - 1 ? lastAt : 0,
    outcome: 'failed' as const,
  }));
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

afterEach(() => vi.useRealTimers());

describe('delivery alert recovery across apps', () => {
  it('replays separate alert boundaries across a failed handoff, busy tick, and scheduler rebuild', async () => {
    vi.useFakeTimers();
    let now = FIVE_MINUTES_MS;
    let requestNumber = 0;
    const listings = new Map<App, Delivery[]>([
      ['review', [failedDelivery(SHARED_DELIVERY_ID), failedDelivery(RECOVERED_DELIVERY_ID)]],
      ['planner', [failedDelivery(SHARED_DELIVERY_ID)]],
    ]);
    const histories = new Map<string, DeliveryHistory>([
      [keyOf('review', SHARED_DELIVERY_ID), { attempts: failures(2, 0), unresolvedRequestIds: [] }],
      [
        keyOf('planner', SHARED_DELIVERY_ID),
        { attempts: failures(1, 0), unresolvedRequestIds: ['planner-pending'] },
      ],
      [
        keyOf('review', RECOVERED_DELIVERY_ID),
        {
          attempts: [
            { attemptId: 'recovered-failure', completedAt: 0, outcome: 'failed' },
            { attemptId: 'recovered-success', completedAt: 100_000, outcome: 'succeeded' },
          ],
          unresolvedRequestIds: [],
        },
      ],
    ]);
    const sent: Array<{ app: App; deliveryId: number; requestId: string }> = [];
    const attemptedAlerts: DeliveryAlert[] = [];
    const acknowledgedAlerts: DeliveryAlert[] = [];
    const metricRows: Array<[App, DeliveryMetricOutcome, number]> = [];
    const alertEntered = deferred();
    const releaseAlert = deferred();
    let failReviewAlert = true;
    let blockFirstReviewAlert = true;

    const clock = {
      now: () => now,
      setInterval: (callback: () => void, milliseconds: number) => {
        expect(milliseconds).toBe(FIVE_MINUTES_MS);
        return setInterval(callback, milliseconds);
      },
      clearInterval: (handle: ReturnType<typeof setInterval>) => clearInterval(handle),
    };
    const metrics = {
      record: async (app: App, outcome: DeliveryMetricOutcome, value: number) => {
        metricRows.push([app, outcome, value]);
      },
    };

    function start() {
      return startDeliverySchedule({
        clock,
        metrics,
        list: async (app) => listings.get(app) ?? [],
        sink: { record: async () => {} },
        readHistory: async (app, deliveryId) => histories.get(keyOf(app, deliveryId)) ?? null,
        claimAndRedrive: async (app, deliveryId) => {
          const requestId = `request-${++requestNumber}`;
          sent.push({ app, deliveryId, requestId });
          const key = keyOf(app, deliveryId);
          const history = histories.get(key)!;
          histories.set(key, {
            attempts: history.attempts,
            unresolvedRequestIds: [...history.unresolvedRequestIds, requestId],
          });
          return 'accepted';
        },
        notifyAlert: async (alert) => {
          attemptedAlerts.push(alert);
          if (alert.app === 'review' && blockFirstReviewAlert) {
            blockFirstReviewAlert = false;
            alertEntered.resolve();
            await releaseAlert.promise;
          }
          if (alert.app === 'review' && failReviewAlert) {
            failReviewAlert = false;
            throw new Error('alert sink unavailable');
          }
          acknowledgedAlerts.push(alert);
        },
        baseDelayMs: 300_000,
        maxDelayMs: 600_000,
      });
    }

    function expectMetrics(expected: Record<App, readonly [number, number, number, number]>) {
      expect(metricRows.splice(0)).toEqual(
        (['review', 'planner'] as const).flatMap((app) =>
          outcomes.map((outcome, index) => [app, outcome, expected[app][index]!] as const),
        ),
      );
    }

    const stopFirst = start();
    now = 600_000;
    await vi.advanceTimersByTimeAsync(FIVE_MINUTES_MS);
    expectMetrics({
      review: [2, 1, 0, 0],
      planner: [1, 0, 0, 1],
    });
    expect(sent).toEqual([
      { app: 'review', deliveryId: SHARED_DELIVERY_ID, requestId: 'request-1' },
    ]);
    expect(attemptedAlerts).toEqual([]);
    expect(acknowledgedAlerts).toEqual([]);

    // Review reaches its alert boundary on tick 2. The blocked callback makes
    // concurrent five-minute callbacks skip; the retained ledger is rebuilt later.
    now = 900_000;
    histories.set(keyOf('review', SHARED_DELIVERY_ID), {
      attempts: failures(3, 300_000),
      unresolvedRequestIds: ['request-1'],
    });
    await vi.advanceTimersByTimeAsync(FIVE_MINUTES_MS);
    await alertEntered.promise;
    now = 1_200_000;
    await vi.advanceTimersByTimeAsync(FIVE_MINUTES_MS * 2);
    expect(attemptedAlerts).toEqual([
      { app: 'review', deliveryId: SHARED_DELIVERY_ID, failureCount: 3 },
    ]);
    expect(acknowledgedAlerts).toEqual([]);
    releaseAlert.resolve();
    await stopFirst();
    expectMetrics({
      review: [2, 0, 1, 1],
      planner: [1, 0, 0, 1],
    });

    // Planner crosses the boundary on tick 3. The rebuilt scheduler sees the
    // same review state and retries its unacknowledged alert as the contract allows.
    now = 1_200_000;
    histories.set(keyOf('review', SHARED_DELIVERY_ID), {
      attempts: failures(3, 300_000),
      unresolvedRequestIds: [],
    });
    histories.set(keyOf('planner', SHARED_DELIVERY_ID), {
      attempts: failures(3, 0),
      unresolvedRequestIds: [],
    });
    const stopSecond = start();
    await vi.advanceTimersByTimeAsync(FIVE_MINUTES_MS);
    expectMetrics({
      review: [2, 1, 1, 0],
      planner: [1, 1, 1, 0],
    });
    expect(sent).toEqual([
      { app: 'review', deliveryId: SHARED_DELIVERY_ID, requestId: 'request-1' },
      { app: 'review', deliveryId: SHARED_DELIVERY_ID, requestId: 'request-2' },
      { app: 'planner', deliveryId: SHARED_DELIVERY_ID, requestId: 'request-3' },
    ]);
    expect(attemptedAlerts).toEqual([
      { app: 'review', deliveryId: SHARED_DELIVERY_ID, failureCount: 3 },
      { app: 'review', deliveryId: SHARED_DELIVERY_ID, failureCount: 3 },
      { app: 'planner', deliveryId: SHARED_DELIVERY_ID, failureCount: 3 },
    ]);
    expect(acknowledgedAlerts).toEqual([
      { app: 'review', deliveryId: SHARED_DELIVERY_ID, failureCount: 3 },
      { app: 'planner', deliveryId: SHARED_DELIVERY_ID, failureCount: 3 },
    ]);
    await stopSecond();

    expect(histories.get(keyOf('review', RECOVERED_DELIVERY_ID))?.attempts).toHaveLength(2);
    expect(attemptedAlerts.some((alert) => alert.deliveryId === RECOVERED_DELIVERY_ID)).toBe(false);
    expect(acknowledgedAlerts).toHaveLength(2);
    expect(sent).toHaveLength(3);
  });
});
