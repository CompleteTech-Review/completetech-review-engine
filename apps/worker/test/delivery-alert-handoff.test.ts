import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App, Delivery } from '@ctr/github-app';
import { startDeliverySchedule } from '../src/delivery-schedule.js';

const delivery = (id: number): Delivery => ({
  id,
  statusCode: 500,
  deliveredAt: '2026-01-01T00:00:00Z',
  redelivery: false,
});
const clock = {
  now: () => Date.now(),
  setInterval: (fn: () => void, ms: number) => setInterval(fn, ms),
  clearInterval: (id: ReturnType<typeof setInterval>) => clearInterval(id),
};

afterEach(() => vi.useRealTimers());

describe('scheduled delivery alert handoff', () => {
  it('uses app-scoped identities, deduplicates a sweep, isolates rejection, and repeats on later sweeps', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
    const list = vi.fn(async (_app: App) => [delivery(7), delivery(7), delivery(8)]);
    const readHistory = vi.fn(async (app: App, id: number) => {
      if (app === 'review' && id === 8) {
        return {
          attempts: [1, 2, 3].map((n) => ({
            attemptId: String(n),
            completedAt: n,
            outcome: 'failed' as const,
          })),
          unresolvedRequestIds: ['pending'],
        };
      }
      return {
        attempts: [1, 2, 3].map((n) => ({
          attemptId: String(n),
          completedAt: n,
          outcome: 'failed' as const,
        })),
        unresolvedRequestIds: [],
      };
    });
    const notifyAlert = vi.fn(async ({ app, deliveryId }: { app: App; deliveryId: number }) => {
      if (app === 'review' && deliveryId === 7) throw Error('transport unavailable');
    });
    const metrics = {
      record: vi.fn(async (_app: App, _outcome: string, _value: number) => {}),
    };
    const stop = startDeliverySchedule({
      clock,
      metrics,
      list,
      sink: { record: vi.fn(async () => {}) },
      readHistory,
      claimAndRedrive: vi.fn(async (): Promise<'accepted'> => 'accepted'),
      notifyAlert,
      baseDelayMs: 1,
      maxDelayMs: 2,
    });

    await vi.advanceTimersByTimeAsync(300_000);
    expect(notifyAlert.mock.calls.map(([value]) => value)).toEqual([
      { app: 'review', deliveryId: 7, failureCount: 3 },
      { app: 'review', deliveryId: 8, failureCount: 3 },
      { app: 'planner', deliveryId: 7, failureCount: 3 },
      { app: 'planner', deliveryId: 8, failureCount: 3 },
    ]);
    expect(metrics.record.mock.calls).toContainEqual(['review', 'alert_conditions', 2]);
    expect(metrics.record.mock.calls).toContainEqual(['planner', 'alert_conditions', 2]);
    expect(metrics.record.mock.calls).toContainEqual(['review', 'unavailable_work', 1]);
    expect(metrics.record.mock.calls).toContainEqual(['planner', 'unavailable_work', 0]);

    await vi.advanceTimersByTimeAsync(300_000);
    expect(notifyAlert).toHaveBeenCalledTimes(8);
    expect(
      metrics.record.mock.calls.filter(([, outcome]) => outcome === 'alert_conditions'),
    ).toEqual([
      ['review', 'alert_conditions', 2],
      ['planner', 'alert_conditions', 2],
      ['review', 'alert_conditions', 2],
      ['planner', 'alert_conditions', 2],
    ]);
    await stop();
  });

  it('does not alert when confirmed history recovers', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
    const notifyAlert = vi.fn();
    const stop = startDeliverySchedule({
      clock,
      metrics: { record: vi.fn(async (_app: App, _outcome: string, _value: number) => {}) },
      list: async (app) => (app === 'review' ? [delivery(9)] : []),
      sink: { record: vi.fn(async () => {}) },
      readHistory: async () => ({
        attempts: [
          { attemptId: 'a', completedAt: 1, outcome: 'failed' as const },
          { attemptId: 'b', completedAt: 2, outcome: 'succeeded' as const },
        ],
        unresolvedRequestIds: [],
      }),
      claimAndRedrive: vi.fn(async (): Promise<'accepted'> => 'accepted'),
      notifyAlert,
      baseDelayMs: 1,
      maxDelayMs: 2,
    });
    await vi.advanceTimersByTimeAsync(300_000);
    expect(notifyAlert).not.toHaveBeenCalled();
    await stop();
  });
});
