import { describe, expect, it } from 'vitest';
import type { App, Delivery } from '@ctr/github-app';
import {
  createClaimAndRedrive,
  type DeliveryClaimStore,
  type DeliveryRequestSender,
} from '../src/delivery-claim.js';
import { startDeliverySchedule, type DeliveryMetricOutcome } from '../src/delivery-schedule.js';
import type { DeliveryHistory } from '../src/delivery-sweep.js';

const deliveryId = 864;
const delivery: Delivery = {
  id: deliveryId,
  statusCode: 500,
  deliveredAt: '2026-01-01T00:00:00Z',
  redelivery: false,
};
const outcomes: DeliveryMetricOutcome[] = [
  'observed_failures',
  'accepted_requests',
  'alert_conditions',
  'unavailable_work',
];
async function settleSchedule() {
  for (let turn = 0; turn < 8; turn++) await Promise.resolve();
}
type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void };
function deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

function fakeClock(now: () => number) {
  let callback: (() => void) | undefined;
  let handle: ReturnType<typeof setInterval> | undefined;
  return {
    clock: {
      now,
      setInterval: (next: () => void, milliseconds: number) => {
        expect(milliseconds).toBe(300_000);
        callback = next;
        return (handle = null as unknown as ReturnType<typeof setInterval>);
      },
      clearInterval: (received: ReturnType<typeof setInterval>) => {
        expect(received).toBe(handle);
        callback = undefined;
      },
    },
    tick: () => callback?.(),
    isRunning: () => callback !== undefined,
  };
}

describe('competing delivery schedules', () => {
  it('serializes shared claims, preserves per-app history, and drains one schedule independently', async () => {
    let now = 300_000;
    const histories: Record<App, Map<number, DeliveryHistory>> = {
      review: new Map([
        [
          deliveryId,
          {
            attempts: [{ attemptId: 'review-first', completedAt: 0, outcome: 'failed' }],
            unresolvedRequestIds: [],
          },
        ],
      ]),
      planner: new Map([
        [
          deliveryId,
          {
            attempts: [{ attemptId: 'planner-first', completedAt: 0, outcome: 'failed' }],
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
              if (!history) throw new Error('missing fixture history');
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
    const sends: Array<{ app: App; id: number; requestId: string }> = [];
    const sender: DeliveryRequestSender = {
      send: async (app, id, requestId) => {
        sends.push({ app, id, requestId });
        return 'acknowledged';
      },
    };
    let requestSequence = 0;
    const makeClaim = () =>
      createClaimAndRedrive({
        store,
        sender,
        clock: () => now,
        baseDelayMs: 100,
        maxDelayMs: 400,
        createRequestId: () => `request-${++requestSequence}`,
      });

    const bothSawReview = deferred();
    let reviewReads = 0;
    const observations = async (app: App, id: number) => {
      expect(id).toBe(deliveryId);
      if (app === 'review' && ++reviewReads === 2) bothSawReview.resolve();
      return histories[app].get(id) ?? null;
    };
    const held = deferred();
    const releaseHeld = deferred();
    const claimA = makeClaim();
    const claimB = makeClaim();
    let aHeldReview = false;
    const scheduleAClaim = async (app: App, id: number) => {
      if (app === 'review' && !aHeldReview) {
        aHeldReview = true;
        held.resolve();
        await releaseHeld.promise;
      }
      return claimA(app, id);
    };
    const ticksA = fakeClock(() => now);
    const ticksB = fakeClock(() => now);
    const metricsA: Array<[App, DeliveryMetricOutcome, number]> = [];
    const metricsB: Array<[App, DeliveryMetricOutcome, number]> = [];
    let runDoneA = deferred();
    let runDoneB = deferred();
    let pauseThirdA = false;
    const thirdMetricReached = deferred();
    const releaseThirdMetric = deferred();
    const makeSchedule = (
      clock: ReturnType<typeof fakeClock>,
      metrics: Array<[App, DeliveryMetricOutcome, number]>,
      claim: typeof claimA,
      pausePlannerAccepted = false,
    ) =>
      startDeliverySchedule({
        clock: clock.clock,
        metrics: {
          record: async (app, outcome, value) => {
            metrics.push([app, outcome, value]);
            if (app === 'planner' && outcome === 'unavailable_work') {
              (clock === ticksA ? runDoneA : runDoneB).resolve();
            }
            if (
              pausePlannerAccepted &&
              pauseThirdA &&
              app === 'planner' &&
              outcome === 'accepted_requests'
            ) {
              thirdMetricReached.resolve();
              await releaseThirdMetric.promise;
            }
          },
        },
        list: async () => [delivery],
        sink: { record: async () => {} },
        readHistory: observations,
        claimAndRedrive: claim,
        baseDelayMs: 100,
        maxDelayMs: 400,
      });
    const stopA = makeSchedule(ticksA, metricsA, scheduleAClaim, true);
    const stopB = makeSchedule(ticksB, metricsB, claimB);

    try {
      ticksA.tick();
      await held.promise;
      ticksB.tick();
      await bothSawReview.promise;
      await runDoneB.promise;
      await settleSchedule();
      expect(sends).toHaveLength(2);
      expect(sends.map(({ app }) => app)).toEqual(['review', 'planner']);
      expect(sends.every(({ id }) => id === deliveryId)).toBe(true);
      releaseHeld.resolve();
      await runDoneA.promise;
      await settleSchedule();
      expect(
        metricsA.filter(([, outcome, count]) => outcome === 'accepted_requests' && count > 0),
      ).toEqual([]);
      expect(
        metricsB.filter(([, outcome, count]) => outcome === 'accepted_requests' && count > 0),
      ).toEqual([
        ['review', 'accepted_requests', 1],
        ['planner', 'accepted_requests', 1],
      ]);
      for (const app of ['review', 'planner'] as const) {
        expect(histories[app].get(deliveryId)?.unresolvedRequestIds).toHaveLength(1);
      }

      // A subsequent five-minute observation sees both unresolved requests and sends nothing.
      now = 600_000;
      runDoneA = deferred();
      runDoneB = deferred();
      ticksA.tick();
      await runDoneA.promise;
      await settleSchedule();
      ticksB.tick();
      await runDoneB.promise;
      await settleSchedule();
      expect(sends).toHaveLength(2);

      // Review confirms success; planner confirms the first retry failed and remains eligible.
      histories.review.set(deliveryId, {
        attempts: [
          ...histories.review.get(deliveryId)!.attempts,
          { attemptId: 'request-1', completedAt: 300_000, outcome: 'succeeded' },
        ],
        unresolvedRequestIds: [],
      });
      histories.planner.set(deliveryId, {
        attempts: [
          ...histories.planner.get(deliveryId)!.attempts,
          { attemptId: 'request-2', completedAt: 300_000, outcome: 'failed' },
        ],
        unresolvedRequestIds: [],
      });
      now = 900_000;
      runDoneA = deferred();
      runDoneB = deferred();
      pauseThirdA = true;
      ticksA.tick();
      await thirdMetricReached.promise;
      const draining = stopA();
      expect(ticksA.isRunning()).toBe(false);
      ticksB.tick();
      await runDoneB.promise;
      await settleSchedule();
      releaseThirdMetric.resolve();
      await Promise.all([draining, stopB()]);
      expect(ticksB.isRunning()).toBe(false);

      expect(sends).toHaveLength(3);
      expect(sends[2]).toMatchObject({ app: 'planner', id: deliveryId, requestId: 'request-3' });
      expect(metricsA).toContainEqual(['planner', 'accepted_requests', 1]);
      expect(metricsB).toContainEqual(['planner', 'accepted_requests', 0]);
      expect(metricsA).toContainEqual(['review', 'accepted_requests', 0]);
      expect(metricsB).toContainEqual(['review', 'accepted_requests', 0]);

      // Confirmed planner success prevents another redrive on the still independent schedule.
      histories.planner.set(deliveryId, {
        attempts: [
          ...histories.planner.get(deliveryId)!.attempts,
          { attemptId: 'request-3', completedAt: 900_000, outcome: 'succeeded' },
        ],
        unresolvedRequestIds: [],
      });
      now = 1_200_000;
      runDoneB = deferred();
      const finalStop = makeSchedule(ticksB, metricsB, claimB);
      ticksB.tick();
      await runDoneB.promise;
      await settleSchedule();
      await finalStop();
      expect(sends).toHaveLength(3);
      expect(outcomes).toHaveLength(4);
    } finally {
      releaseHeld.resolve();
      releaseThirdMetric.resolve();
      await Promise.all([stopA(), stopB()]);
    }
  });
});
