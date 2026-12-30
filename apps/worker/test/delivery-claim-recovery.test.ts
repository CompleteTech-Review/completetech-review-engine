import { describe, expect, it, vi } from 'vitest';
import type { App, Delivery } from '@ctr/github-app';
import {
  createClaimAndRedrive,
  type DeliveryClaimStore,
  type DeliveryRequestSender,
} from '../src/delivery-claim.js';
import { startDeliverySchedule, type DeliveryMetricOutcome } from '../src/delivery-schedule.js';
import type { DeliveryHistory } from '../src/delivery-sweep.js';

const deliveryId = 731;
const delivery: Delivery = {
  id: deliveryId,
  statusCode: 500,
  deliveredAt: '2026-01-01T00:00:00Z',
  redelivery: false,
};
const metricOutcomes: DeliveryMetricOutcome[] = [
  'observed_failures',
  'accepted_requests',
  'alert_conditions',
  'unavailable_work',
];

function createSharedStore() {
  const histories: Record<App, Map<number, DeliveryHistory>> = {
    review: new Map([
      [
        deliveryId,
        {
          attempts: [{ attemptId: 'review-initial', completedAt: 0, outcome: 'failed' }],
          unresolvedRequestIds: [],
        },
      ],
    ]),
    planner: new Map([
      [
        deliveryId,
        {
          attempts: [{ attemptId: 'planner-initial', completedAt: 0, outcome: 'failed' }],
          unresolvedRequestIds: [],
        },
      ],
    ]),
  };
  const locks = new Map<string, Promise<void>>();
  const store: DeliveryClaimStore = {
    async withDeliveryLock(app, id, operation) {
      const key = `${app}:${id}`;
      const previous = locks.get(key) ?? Promise.resolve();
      let release!: () => void;
      const current = new Promise<void>((resolve) => (release = resolve));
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

describe('scheduled delivery claim recovery', () => {
  it('survives lost acknowledgment and worker replacement with shared atomic state', async () => {
    let now = 0;
    let tick: (() => void) | undefined;
    const clock = {
      now: () => now,
      setInterval: (callback: () => void, milliseconds: number) => {
        expect(milliseconds).toBe(300_000);
        tick = callback;
        return null as unknown as ReturnType<typeof setInterval>;
      },
      clearInterval: () => {
        tick = undefined;
      },
    };
    const shared = createSharedStore();
    const sends: Array<{ app: App; deliveryId: number; requestId: string }> = [];
    const sender: DeliveryRequestSender = {
      send: vi.fn(async (app: App, id: number, requestId: string) => {
        sends.push({ app, deliveryId: id, requestId });
        if (app === 'review' && requestId === 'request-1') throw new Error('ack lost');
        return 'acknowledged' as const;
      }),
    };
    let nextRequestId = 0;
    const claim = createClaimAndRedrive({
      store: shared.store,
      sender,
      clock: () => now,
      baseDelayMs: 100,
      maxDelayMs: 400,
      createRequestId: () => `request-${++nextRequestId}`,
    });
    const metrics: Array<[App, DeliveryMetricOutcome, number]> = [];
    const alerts: Array<{ app: App; deliveryId: number; failureCount: number }> = [];
    let scheduleClaim = claim;

    async function startAndTick(at: number) {
      now = at;
      let completed!: () => void;
      const done = new Promise<void>((resolve) => (completed = resolve));
      const stop = startDeliverySchedule({
        clock,
        metrics: {
          record: async (app, outcome, value) => {
            metrics.push([app, outcome, value]);
            if (app === 'planner' && outcome === 'unavailable_work') completed();
          },
        },
        list: async () => [delivery],
        sink: { record: async () => {} },
        readHistory: async (app, id) => shared.histories[app].get(id) ?? null,
        claimAndRedrive: scheduleClaim,
        notifyAlert: (alert) => {
          alerts.push(alert);
        },
        baseDelayMs: 100,
        maxDelayMs: 400,
      });
      tick?.();
      await done;
      await stop();
      // The next worker gets a fresh schedule and callback, but the same durable store.
      scheduleClaim = createClaimAndRedrive({
        store: shared.store,
        sender,
        clock: () => now,
        baseDelayMs: 100,
        maxDelayMs: 400,
        createRequestId: () => `request-${++nextRequestId}`,
      });
      return metrics.splice(0);
    }

    const firstMetrics = await startAndTick(100);
    expect(sends).toEqual([
      { app: 'review', deliveryId, requestId: 'request-1' },
      { app: 'planner', deliveryId, requestId: 'request-2' },
    ]);
    expect(shared.histories.review.get(deliveryId)?.unresolvedRequestIds).toEqual(['request-1']);
    expect(shared.histories.planner.get(deliveryId)?.unresolvedRequestIds).toEqual(['request-2']);
    expect(firstMetrics).toEqual(
      (['review', 'planner'] as const).flatMap((app) =>
        metricOutcomes.map(
          (outcome, index) =>
            [
              app,
              outcome,
              [1, app === 'review' ? 0 : 1, 0, app === 'review' ? 1 : 0][index]!,
            ] as const,
        ),
      ),
    );

    // Replacement worker sees the unresolved identity; neither app sends again.
    await startAndTick(200);
    expect(sends).toHaveLength(2);

    // Matching request IDs in confirmed history resolve the ambiguity for each app.
    for (const app of ['review', 'planner'] as const) {
      const requestId = shared.histories[app].get(deliveryId)!.unresolvedRequestIds[0]!;
      shared.histories[app].set(deliveryId, {
        attempts: [
          { attemptId: `${app}-initial`, completedAt: 0, outcome: 'failed' },
          { attemptId: requestId, completedAt: 200, outcome: 'failed' },
        ],
        unresolvedRequestIds: [],
      });
    }
    await startAndTick(399);
    expect(sends).toHaveLength(2); // second failure waits until 200 + (100 * 2)
    await startAndTick(400);
    expect(sends).toHaveLength(4);
    expect(sends.slice(2).map(({ app, requestId }) => [app, requestId])).toEqual([
      ['review', 'request-3'],
      ['planner', 'request-4'],
    ]);

    for (const app of ['review', 'planner'] as const) {
      const history = shared.histories[app].get(deliveryId)!;
      const requestId = history.unresolvedRequestIds[0]!;
      shared.histories[app].set(deliveryId, {
        attempts: [
          ...history.attempts,
          { attemptId: requestId, completedAt: 400, outcome: 'failed' },
        ],
        unresolvedRequestIds: [],
      });
    }
    const thirdFailureMetrics = await startAndTick(800);
    expect(alerts).toEqual([
      { app: 'review', deliveryId, failureCount: 3 },
      { app: 'planner', deliveryId, failureCount: 3 },
    ]);
    expect(sends).toHaveLength(6); // third failure is eligible after the 400ms backoff
    expect(thirdFailureMetrics).toContainEqual(['review', 'alert_conditions', 1]);
    expect(thirdFailureMetrics).toContainEqual(['planner', 'alert_conditions', 1]);
    expect(thirdFailureMetrics).toContainEqual(['review', 'accepted_requests', 1]);
    expect(thirdFailureMetrics).toContainEqual(['planner', 'accepted_requests', 1]);
    expect(JSON.stringify(thirdFailureMetrics)).not.toContain(String(deliveryId));
  });
});
