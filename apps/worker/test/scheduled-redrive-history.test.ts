import { describe, expect, it } from 'vitest';
import type { App, Delivery } from '@ctr/github-app';
import { startDeliverySchedule, type DeliveryMetricOutcome } from '../src/delivery-schedule.js';
import type { ConfirmedDeliveryAttempt } from '../src/delivery-redrive-policy.js';

const delivery: Delivery = {
  id: 481,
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

describe('scheduled redrive across confirmed history', () => {
  it('applies backoff, respects unresolved work, alerts on the third failure, then stops after success', async () => {
    let now = 0;
    let intervalCallback: (() => void) | undefined;
    let intervalMs = 0;
    let intervalHandle: ReturnType<typeof setInterval> | undefined;
    const clock = {
      now: () => now,
      setInterval: (callback: () => void, milliseconds: number) => {
        intervalCallback = callback;
        intervalMs = milliseconds;
        return (intervalHandle = null as unknown as ReturnType<typeof setInterval>);
      },
      clearInterval: (handle: ReturnType<typeof setInterval>) => {
        expect(handle).toBe(intervalHandle);
        intervalCallback = undefined;
      },
    };

    const history = new Map<App, ConfirmedDeliveryAttempt[]>([
      ['review', [{ attemptId: 'initial', completedAt: 0, outcome: 'failed' }]],
      ['planner', [{ attemptId: 'planner-success', completedAt: 0, outcome: 'succeeded' }]],
    ]);
    let unresolved: string[] = [];
    const accepted: string[] = [];
    const metricRows: Array<[App, DeliveryMetricOutcome, number]> = [];
    let completeStep: (() => void) | undefined;
    const metrics = {
      record: async (app: App, outcome: DeliveryMetricOutcome, value: number) => {
        metricRows.push([app, outcome, value]);
        if (app === 'planner' && outcome === 'unavailable_work') completeStep?.();
      },
    };
    const notifyAlert = async () => {};
    const stop = startDeliverySchedule({
      clock,
      metrics,
      list: async () => [delivery],
      sink: { record: async () => {} },
      readHistory: async (app, id) => {
        expect(id).toBe(delivery.id);
        return {
          attempts: history.get(app) ?? [],
          unresolvedRequestIds: app === 'review' ? unresolved : [],
        };
      },
      claimAndRedrive: async (app, id) => {
        expect(id).toBe(delivery.id);
        const requestId = `request-${accepted.length + 1}`;
        accepted.push(`${app}:${requestId}`);
        if (app === 'review') unresolved = [requestId];
        return 'accepted';
      },
      notifyAlert,
      baseDelayMs: 600_000,
      maxDelayMs: 2_400_000,
    });

    async function tick(at: number, expected: Record<App, number[]>) {
      expect(intervalMs).toBe(300_000);
      now = at;
      const done = new Promise<void>((resolve) => {
        completeStep = resolve;
      });
      intervalCallback?.();
      await done;
      // Let the scheduler clear its in-flight guard before the next fake tick.
      for (let turn = 0; turn < 8; turn++) await Promise.resolve();
      const current = metricRows.splice(0);
      expect(current).toEqual([
        ...(['review', 'planner'] as const).flatMap((app) =>
          outcomes.map((outcome, index) => [app, outcome, expected[app][index]!] as const),
        ),
      ]);
      completeStep = undefined;
    }

    try {
      await tick(300_000, { review: [1, 0, 0, 0], planner: [1, 0, 0, 0] });
      await tick(600_000, { review: [1, 1, 0, 0], planner: [1, 0, 0, 0] });

      // The accepted request remains unresolved, so this observation cannot dispatch again.
      await tick(900_000, { review: [1, 0, 0, 1], planner: [1, 0, 0, 0] });
      expect(accepted).toEqual(['review:request-1']);

      unresolved = [];
      history.set('review', [
        { attemptId: 'initial', completedAt: 0, outcome: 'failed' },
        { attemptId: 'request-1', completedAt: 600_000, outcome: 'failed' },
      ]);
      await tick(1_500_000, { review: [1, 0, 0, 0], planner: [1, 0, 0, 0] });
      await tick(1_800_000, { review: [1, 1, 0, 0], planner: [1, 0, 0, 0] });
      await tick(2_100_000, { review: [1, 0, 0, 1], planner: [1, 0, 0, 0] });
      expect(accepted).toEqual(['review:request-1', 'review:request-2']);

      unresolved = [];
      history.set('review', [
        { attemptId: 'initial', completedAt: 0, outcome: 'failed' },
        { attemptId: 'request-1', completedAt: 600_000, outcome: 'failed' },
        { attemptId: 'request-2', completedAt: 1_800_000, outcome: 'failed' },
      ]);
      await tick(3_000_000, { review: [1, 0, 1, 0], planner: [1, 0, 0, 0] });
      expect(accepted).toHaveLength(2);

      history.set('review', [
        ...(history.get('review') ?? []),
        { attemptId: 'recovered', completedAt: 3_000_000, outcome: 'succeeded' },
      ]);
      await tick(4_200_000, { review: [1, 0, 1, 0], planner: [1, 0, 0, 0] });
      await tick(4_500_000, { review: [1, 0, 1, 0], planner: [1, 0, 0, 0] });
      expect(accepted).toHaveLength(2);
    } finally {
      await stop();
    }
    expect(intervalCallback).toBeUndefined();
  });
});
