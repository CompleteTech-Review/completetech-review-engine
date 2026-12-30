import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App, Delivery } from '@ctr/github-app';
import { startDeliverySchedule, type DeliveryScheduleInput } from '../src/delivery-schedule.js';

type ScheduleExposesReadListing = 'readListing' extends keyof DeliveryScheduleInput ? true : false;
const scheduleDoesNotExposeReadListing: ScheduleExposesReadListing extends false ? true : never =
  true;
void scheduleDoesNotExposeReadListing;

const item: Delivery = {
  id: 12345,
  statusCode: 500,
  deliveredAt: '2026-01-01T00:00:00Z',
  redelivery: false,
};
const clock = {
  now: () => Date.now(),
  setInterval: (fn: () => void, ms: number) => setInterval(fn, ms),
  clearInterval: (id: ReturnType<typeof setInterval>) => clearInterval(id),
};
function setup() {
  const list = vi.fn(async (app: App): Promise<Delivery[]> => (app === 'review' ? [item] : []));
  const record = vi.fn(async () => {});
  const readHistory = vi.fn(async () => ({
    attempts: [1, 2, 3].map((n) => ({
      attemptId: String(n),
      completedAt: n,
      outcome: 'failed' as const,
    })),
    unresolvedRequestIds: [],
  }));
  const claimAndRedrive = vi.fn(async (): Promise<'accepted' | 'unavailable'> => 'accepted');
  const metrics = { record: vi.fn(async (_app: App, _outcome: string, _value: number) => {}) };
  const stop = startDeliverySchedule({
    clock,
    metrics,
    list,
    sink: { record },
    readHistory,
    claimAndRedrive,
    baseDelayMs: 1,
    maxDelayMs: 2,
  });
  return { list, record, readHistory, claimAndRedrive, metrics, stop };
}
afterEach(() => vi.useRealTimers());
describe('delivery schedule', () => {
  it('preserves the receiver of class-based input methods', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(10000);
    class ScheduleInput {
      clock = clock;
      metrics = { record: vi.fn(async (_app: App, _outcome: string, _value: number) => {}) };
      sink = { record: vi.fn(async () => {}) };
      baseDelayMs = 1;
      maxDelayMs = 2;
      calls: string[] = [];

      notifyAlert(alert: { app: App; deliveryId: number; failureCount: number }): void {
        this.calls.push(`alert:${alert.app}:${alert.deliveryId}:${alert.failureCount}`);
      }

      async list(app: App): Promise<Delivery[]> {
        this.calls.push(`list:${app}`);
        return app === 'review' ? [item] : [];
      }
      async readHistory(app: App, id: number) {
        this.calls.push(`history:${app}:${id}`);
        return {
          attempts: [1, 2, 3].map((n) => ({
            attemptId: String(n),
            completedAt: n,
            outcome: 'failed' as const,
          })),
          unresolvedRequestIds: [],
        };
      }
      async claimAndRedrive(app: App, id: number): Promise<'accepted'> {
        this.calls.push(`claim:${app}:${id}`);
        return 'accepted';
      }
    }
    const input = new ScheduleInput();
    const stop = startDeliverySchedule(input);
    await vi.advanceTimersByTimeAsync(300000);
    expect(input.calls).toEqual([
      'list:review',
      'history:review:12345',
      'alert:review:12345:3',
      'claim:review:12345',
      'list:planner',
    ]);
    expect(input.metrics.record.mock.calls).toContainEqual(['review', 'alert_conditions', 1]);
    expect(input.metrics.record.mock.calls).toContainEqual(['review', 'accepted_requests', 1]);
    expect(input.metrics.record.mock.calls).toContainEqual(['review', 'unavailable_work', 0]);
    await stop();
  });
  it('runs every five minutes, exports bounded per-app totals and counts conditions, not notifications', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(10000);
    const s = setup();
    await vi.advanceTimersByTimeAsync(299999);
    expect(s.list).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(s.list.mock.calls).toEqual([['review'], ['planner']]);
    expect(s.metrics.record.mock.calls).toContainEqual(['review', 'observed_failures', 1]);
    expect(s.metrics.record.mock.calls).toContainEqual(['review', 'accepted_requests', 1]);
    expect(s.metrics.record.mock.calls).toContainEqual(['review', 'alert_conditions', 1]);
    expect(s.metrics.record.mock.calls).toContainEqual(['planner', 'observed_failures', 0]);
    await vi.advanceTimersByTimeAsync(300000);
    expect(
      s.metrics.record.mock.calls.filter(
        ([app, outcome]) => app === 'review' && outcome === 'alert_conditions',
      ),
    ).toHaveLength(2);
    expect(JSON.stringify(s.metrics.record.mock.calls)).not.toContain('12345');
    await s.stop();
  });
  it('skips intervals while work is pending and stop waits without starting more work', async () => {
    vi.useFakeTimers();
    const s = setup();
    let release!: (value: Delivery[]) => void;
    s.list.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    await vi.advanceTimersByTimeAsync(900000);
    expect(s.list).toHaveBeenCalledTimes(1);
    let stopped = false;
    const stopping = s.stop().then(() => {
      stopped = true;
    });
    await vi.advanceTimersByTimeAsync(600000);
    expect(stopped).toBe(false);
    release([]);
    await stopping;
    expect(stopped).toBe(true);
    expect(s.list).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(600000);
    expect(s.list).toHaveBeenCalledTimes(2);
    await s.stop();
  });
  it('isolates rejected reads, rejected requests and metrics failures and recovers', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(10000);
    const s = setup();
    s.list.mockRejectedValueOnce(Error('secret read failure'));
    s.metrics.record.mockRejectedValueOnce(Error('secret metrics failure'));
    await vi.advanceTimersByTimeAsync(300000);
    expect(s.list.mock.calls).toEqual([['review'], ['planner']]);
    expect(s.claimAndRedrive).not.toHaveBeenCalled();
    expect(s.metrics.record.mock.calls).toContainEqual(['review', 'unavailable_work', 1]);
    s.claimAndRedrive.mockRejectedValueOnce(Error('secret rejected request'));
    await vi.advanceTimersByTimeAsync(300000);
    expect(s.metrics.record.mock.calls).toContainEqual(['review', 'accepted_requests', 0]);
    expect(s.metrics.record.mock.calls).toContainEqual(['review', 'unavailable_work', 1]);
    await vi.advanceTimersByTimeAsync(300000);
    expect(s.metrics.record.mock.calls).toContainEqual(['review', 'accepted_requests', 1]);
    expect(JSON.stringify(s.metrics.record.mock.calls)).not.toContain('secret');
    await s.stop();
  });
});
