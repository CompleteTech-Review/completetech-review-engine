import { describe, expect, it } from 'vitest';
import type { App, Delivery } from '@ctr/github-app';
import { startDeliverySchedule, type DeliveryMetricOutcome } from '../src/delivery-schedule.js';
import type { ConfirmedDeliveryAttempt } from '../src/delivery-redrive-policy.js';

const delivery: Delivery = {
  id: 7301,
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
const deferred = <T = void>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
const failures = (count: number, lastAt: number): ConfirmedDeliveryAttempt[] =>
  Array.from({ length: count }, (_, index) => ({
    attemptId: `attempt-${index + 1}`,
    completedAt: index === count - 1 ? lastAt : 0,
    outcome: 'failed' as const,
  }));

describe('five-minute delivery schedule drain replay', () => {
  it('skips busy ticks and drains alert and final metric callbacks for both stop callers', async () => {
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
    const history = new Map<App, ConfirmedDeliveryAttempt[]>([
      ['review', failures(2, 0)],
      ['planner', failures(1, 0)],
    ]);
    const unresolved = new Map<App, string[]>([
      ['review', []],
      ['planner', []],
    ]);
    const accepted: Array<[App, number]> = [];
    const alertEntered = deferred();
    const releaseAlert = deferred();
    const metricEntered = deferred();
    const releaseMetric = deferred();
    const rows: Array<[App, DeliveryMetricOutcome, number]> = [];
    let alertCalls = 0;
    const completedTicks: Array<() => void> = [];

    const stop = startDeliverySchedule({
      clock,
      metrics: {
        record: async (app, outcome, value) => {
          rows.push([app, outcome, value]);
          if (app === 'planner' && outcome === 'unavailable_work') {
            const done = completedTicks.shift();
            done?.();
            if (value === 0 && history.get('review')?.length === 4) {
              metricEntered.resolve();
              await releaseMetric.promise;
            }
          }
        },
      },
      list: async () => [delivery],
      sink: { record: async () => {} },
      readHistory: async (app, id) => {
        expect(id).toBe(delivery.id);
        return {
          attempts: history.get(app) ?? [],
          unresolvedRequestIds: unresolved.get(app) ?? [],
        };
      },
      claimAndRedrive: async (app, id) => {
        expect(id).toBe(delivery.id);
        accepted.push([app, id]);
        const requestId = `${app}-request-${accepted.length}`;
        unresolved.set(app, [requestId]);
        return 'accepted';
      },
      notifyAlert: async ({ app }) => {
        alertCalls++;
        if (alertCalls === 1) {
          alertEntered.resolve();
          await releaseAlert.promise;
        } else if (app === 'review' && alertCalls > 1) {
          throw Error('notification rejected');
        }
      },
      baseDelayMs: 300_000,
      maxDelayMs: 600_000,
    });

    async function tick(at: number, expected: Record<App, number[]>) {
      expect(intervalMs).toBe(300_000);
      now = at;
      const done = deferred();
      completedTicks.push(done.resolve);
      intervalCallback?.();
      await done.promise;
      for (let turn = 0; turn < 8; turn++) await Promise.resolve();
      const actual = rows.splice(0);
      expect(actual).toEqual(
        (['review', 'planner'] as const).flatMap((app) =>
          outcomes.map((outcome, index) => [app, outcome, expected[app][index]!] as const),
        ),
      );
    }

    // Both apps share ID 7301 but their independent histories produce different
    // retry eligibility. Review's second failure is still waiting at 300,000 ms.
    await tick(300_000, { review: [1, 0, 0, 0], planner: [1, 1, 0, 0] });
    expect(accepted).toEqual([['planner', delivery.id]]);

    // The third confirmed failure crosses the alert threshold at the capped
    // 600,000 ms retry boundary. Its alert blocks the sweep, and ticks skip.
    history.set('review', failures(3, 0));
    now = 600_000;
    const alertTick = deferred();
    completedTicks.push(alertTick.resolve);
    intervalCallback?.();
    await alertEntered.promise;
    now = 900_000;
    intervalCallback?.();
    now = 1_200_000;
    intervalCallback?.();
    expect(accepted).toEqual([['planner', delivery.id]]);
    releaseAlert.resolve();
    await alertTick.promise;
    for (let turn = 0; turn < 8; turn++) await Promise.resolve();
    expect(rows.splice(0)).toEqual([
      ['review', 'observed_failures', 1],
      ['review', 'accepted_requests', 1],
      ['review', 'alert_conditions', 1],
      ['review', 'unavailable_work', 0],
      ['planner', 'observed_failures', 1],
      ['planner', 'accepted_requests', 0],
      ['planner', 'alert_conditions', 0],
      ['planner', 'unavailable_work', 1],
    ]);
    expect(accepted).toEqual([
      ['planner', delivery.id],
      ['review', delivery.id],
    ]);

    // Confirmed history still excludes accepted requests. Unresolved request IDs
    // prevent duplicate dispatches even when notification delivery rejects.
    await tick(1_500_000, { review: [1, 0, 1, 1], planner: [1, 0, 0, 1] });
    expect(accepted).toHaveLength(2);

    // Add confirmed failures independently. The capped boundary now permits one
    // request per app, while the last planner metric write is held across ticks.
    history.set('review', failures(4, 600_000));
    history.set('planner', failures(3, 600_000));
    unresolved.set('review', []);
    unresolved.set('planner', []);
    now = 1_800_000;
    intervalCallback?.();
    await metricEntered.promise;
    now = 2_100_000;
    intervalCallback?.();
    now = 2_400_000;
    intervalCallback?.();
    let firstStopped = false;
    let secondStopped = false;
    const firstStop = stop().then(() => {
      firstStopped = true;
    });
    const secondStop = stop().then(() => {
      secondStopped = true;
    });
    await Promise.resolve();
    expect(firstStopped).toBe(false);
    expect(secondStopped).toBe(false);
    expect(intervalCallback).toBeUndefined();
    releaseMetric.resolve();
    await Promise.all([firstStop, secondStop]);
    expect(firstStopped).toBe(true);
    expect(secondStopped).toBe(true);
    expect(rows.splice(0)).toEqual([
      ['review', 'observed_failures', 1],
      ['review', 'accepted_requests', 1],
      ['review', 'alert_conditions', 1],
      ['review', 'unavailable_work', 0],
      ['planner', 'observed_failures', 1],
      ['planner', 'accepted_requests', 1],
      ['planner', 'alert_conditions', 1],
      ['planner', 'unavailable_work', 0],
    ]);
    expect(accepted).toEqual([
      ['planner', delivery.id],
      ['review', delivery.id],
      ['review', delivery.id],
      ['planner', delivery.id],
    ]);
    const callbacksAtStop = alertCalls;
    intervalCallback?.();
    expect(alertCalls).toBe(callbacksAtStop);
    expect(rows).toEqual([]);
  });
});
