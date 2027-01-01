import { describe, expect, it } from 'vitest';
import type { App, Delivery } from '@ctr/github-app';
import { startDeliverySchedule, type DeliveryMetricOutcome } from '../src/delivery-schedule.js';
import type { DeliveryHistory } from '../src/delivery-sweep.js';
import type { ConfirmedDeliveryAttempt } from '../src/delivery-redrive-policy.js';

const ids = [5101, 5102, 5103, 5104, 5105] as const;
const outcomes: DeliveryMetricOutcome[] = [
  'observed_failures',
  'accepted_requests',
  'alert_conditions',
  'unavailable_work',
];
const delivery = (id: number): Delivery => ({
  id,
  statusCode: 503,
  deliveredAt: '2026-01-01T00:00:00Z',
  redelivery: false,
});
const failures = (count: number, completedAt: number): ConfirmedDeliveryAttempt[] =>
  Array.from({ length: count }, (_, index) => ({
    attemptId: `failure-${index + 1}`,
    completedAt,
    outcome: 'failed' as const,
  }));
const history = (
  attempts: ConfirmedDeliveryAttempt[],
  unresolvedRequestIds: string[] = [],
): DeliveryHistory => ({ attempts, unresolvedRequestIds });

function appHistories(app: App): Map<number, DeliveryHistory | 'reject'> {
  return new Map<number, DeliveryHistory | 'reject'>([
    [ids[0], history(failures(2, app === 'review' ? 0 : 10_000))], // Due, and overdue at the first tick.
    [ids[1], history(failures(2, app === 'review' ? 400_000 : 450_000))], // Still waiting.
    [ids[2], history(failures(3, app === 'review' ? 0 : 20_000), [`${app}-pending`])],
    [
      ids[3],
      history([
        ...failures(3, app === 'review' ? 0 : 30_000),
        { attemptId: 'confirmed-success', completedAt: 40_000, outcome: 'succeeded' },
      ]),
    ],
    [ids[4], 'reject'],
  ]);
}

describe('mixed histories across a scheduled delivery tick', () => {
  it('processes both listing orders, keeps app histories separate, and drains', async () => {
    for (const reverse of [false, true]) {
      let now = 0;
      let intervalCallback: (() => void) | undefined;
      let intervalMs = 0;
      const clock = {
        now: () => now,
        setInterval: (callback: () => void, milliseconds: number) => {
          intervalCallback = callback;
          intervalMs = milliseconds;
          return null as unknown as ReturnType<typeof setInterval>;
        },
        clearInterval: () => {
          intervalCallback = undefined;
        },
      };
      const histories = new Map<App, Map<number, DeliveryHistory | 'reject'>>([
        ['review', appHistories('review')],
        ['planner', appHistories('planner')],
      ]);
      const claims: Array<[App, number]> = [];
      const alerts: Array<[App, number, number]> = [];
      const metrics: Array<[App, DeliveryMetricOutcome, number]> = [];
      let completeTick: (() => void) | undefined;
      const stop = startDeliverySchedule({
        clock,
        metrics: {
          record: async (app, outcome, value) => {
            metrics.push([app, outcome, value]);
            if (app === 'planner' && outcome === 'unavailable_work') completeTick?.();
          },
        },
        list: async () => (reverse ? [...ids].reverse() : [...ids]).map(delivery),
        sink: { record: async () => {} },
        readHistory: async (app, id) => {
          const found = histories.get(app)?.get(id);
          if (found === 'reject') throw new Error('in-memory history read failed');
          return found ?? null;
        },
        claimAndRedrive: async (app, id) => {
          claims.push([app, id]);
          return 'accepted';
        },
        notifyAlert: async ({ app, deliveryId, failureCount }) => {
          alerts.push([app, deliveryId, failureCount]);
        },
        baseDelayMs: 300_000,
        maxDelayMs: 900_000,
      });

      async function tick(at: number, expected: Record<App, number[]>) {
        now = at;
        const finished = new Promise<void>((resolve) => {
          completeTick = resolve;
        });
        intervalCallback?.();
        await finished;
        for (let turn = 0; turn < 8; turn++) await Promise.resolve();
        expect(metrics).toEqual(
          (['review', 'planner'] as const).flatMap((app) =>
            outcomes.map((outcome, index) => [app, outcome, expected[app][index]!] as const),
          ),
        );
        metrics.length = 0;
        completeTick = undefined;
      }

      expect(intervalMs).toBe(300_000);
      await tick(900_000, {
        review: [5, 1, 2, 2],
        planner: [5, 1, 2, 2],
      });
      const ordered = (values: number[]) => (reverse ? [...values].reverse() : values);
      expect(claims).toEqual([
        ['review', ordered([ids[0]])[0]!],
        ['planner', ordered([ids[0]])[0]!],
      ]);
      expect(alerts).toEqual(
        (['review', 'planner'] as const).flatMap((app) =>
          ordered([ids[2], ids[3]]).map((id) => [app, id, 3] as const),
        ),
      );

      // Only the pending and unreadable histories change before the next tick.
      for (const app of ['review', 'planner'] as const) {
        histories.get(app)!.set(ids[2], history(failures(3, 0)));
        histories.get(app)!.set(ids[4], history(failures(2, 0)));
      }
      await tick(1_200_000, {
        review: [5, 4, 2, 0],
        planner: [5, 4, 2, 0],
      });
      expect(claims.slice(2)).toEqual(
        (['review', 'planner'] as const).flatMap((app) =>
          ordered([ids[0], ids[1], ids[2], ids[4]]).map((id) => [app, id] as const),
        ),
      );
      expect(alerts.slice(4)).toEqual(
        (['review', 'planner'] as const).flatMap((app) =>
          ordered([ids[2], ids[3]]).map((id) => [app, id, 3] as const),
        ),
      );

      await stop();
      expect(intervalCallback).toBeUndefined();
      intervalCallback?.();
      expect(metrics).toEqual([]);
    }
  });
});
