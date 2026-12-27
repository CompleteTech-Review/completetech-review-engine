import { describe, expect, it, vi } from 'vitest';
import type { App, Delivery } from '@ctr/github-app';
import { sweepDeliveries, type DeliveryHistory } from '../src/delivery-sweep.js';
import type { ConfirmedDeliveryAttempt } from '../src/delivery-redrive-policy.js';

const delivery = (id: number): Delivery => ({
  id,
  statusCode: 500,
  deliveredAt: '2026-01-01T00:00:00Z',
  redelivery: false,
});
const failure = (attemptId: string, completedAt = 1000) => ({
  attemptId,
  completedAt,
  outcome: 'failed' as const,
});
const history = (
  attempts: ConfirmedDeliveryAttempt[] = [failure('a')],
  unresolvedRequestIds: string[] = [],
): DeliveryHistory => ({ attempts, unresolvedRequestIds });

function setup(now = 1100) {
  const list = vi.fn(async (app: App) => (app === 'review' ? [delivery(1)] : []));
  const sink = { record: vi.fn(async () => {}) };
  const readHistory = vi.fn(async (_app: App, _id: number): Promise<DeliveryHistory | null> =>
    history(),
  );
  const claimAndRedrive = vi.fn(
    async (_app: App, _id: number): Promise<'accepted' | 'unavailable'> => 'accepted',
  );
  const run = () =>
    sweepDeliveries({
      list,
      sink,
      readHistory,
      claimAndRedrive,
      now,
      baseDelayMs: 100,
      maxDelayMs: 400,
    });
  return { list, sink, readHistory, claimAndRedrive, run };
}

describe('delivery sweep', () => {
  it('waits until the exact backoff threshold', async () => {
    const early = setup(1099);
    expect(await early.run()).toEqual({
      observedFailures: 1,
      acceptedRequests: 0,
      alertConditions: 0,
      unavailableWork: 0,
    });
    expect(early.claimAndRedrive).not.toHaveBeenCalled();
    const due = setup();
    expect(await due.run()).toEqual({
      observedFailures: 1,
      acceptedRequests: 1,
      alertConditions: 0,
      unavailableWork: 0,
    });
    expect(due.claimAndRedrive).toHaveBeenCalledWith('review', 1);
  });

  it('deduplicates observations by app and delivery and counts confirmed failures for alerts', async () => {
    const s = setup(2000);
    s.list.mockImplementation(async () => [delivery(1), delivery(1), delivery(1)]);
    s.readHistory.mockResolvedValue(
      history([failure('a', 1000), failure('b', 1100), failure('c', 1200)]),
    );
    expect(await s.run()).toEqual({
      observedFailures: 2,
      acceptedRequests: 2,
      alertConditions: 2,
      unavailableWork: 0,
    });
    expect(s.readHistory.mock.calls).toEqual([
      ['review', 1],
      ['planner', 1],
    ]);
    expect(s.claimAndRedrive).toHaveBeenCalledTimes(2);
  });

  it('suppresses success, missing or invalid history and unresolved requests', async () => {
    const s = setup(2000);
    s.list.mockImplementation(async (app) =>
      app === 'review' ? [delivery(1), delivery(2), delivery(3), delivery(4)] : [],
    );
    s.readHistory.mockImplementation(async (_app, id) => {
      if (id === 1)
        return history([failure('a'), { attemptId: 'b', completedAt: 1100, outcome: 'succeeded' }]);
      if (id === 2) return null;
      if (id === 3) return history([failure('a')], ['pending']);
      return history([]);
    });
    expect(await s.run()).toEqual({
      observedFailures: 4,
      acceptedRequests: 0,
      alertConditions: 0,
      unavailableWork: 3,
    });
    expect(s.claimAndRedrive).not.toHaveBeenCalled();
  });

  it('isolates failed reads, history errors and ambiguous submissions', async () => {
    const s = setup(2000);
    s.list.mockImplementation(async (app) => {
      if (app === 'review') throw Error('read');
      return [delivery(1), delivery(2), delivery(3)];
    });
    s.readHistory.mockImplementation(async (_app, id) => {
      if (id === 1) throw Error('history');
      return history();
    });
    s.claimAndRedrive.mockImplementation(async (_app, id) => {
      if (id === 2) throw Error('ambiguous');
      return 'accepted';
    });
    expect(await s.run()).toEqual({
      observedFailures: 3,
      acceptedRequests: 1,
      alertConditions: 0,
      unavailableWork: 3,
    });
    expect(s.claimAndRedrive.mock.calls).toEqual([
      ['planner', 2],
      ['planner', 3],
    ]);
  });

  it('leaves a concurrent or unresolved claim to the atomic operation', async () => {
    const s = setup(2000);
    s.claimAndRedrive.mockResolvedValue('unavailable');
    expect(await s.run()).toEqual({
      observedFailures: 1,
      acceptedRequests: 0,
      alertConditions: 0,
      unavailableWork: 1,
    });
  });

  it('uses a durable fake claim to prevent concurrent and ambiguous repeats', async () => {
    const s = setup(2000);
    let claimed = false;
    let dispatches = 0;
    s.readHistory.mockImplementation(async () =>
      history([failure('a')], claimed ? ['request'] : []),
    );
    s.claimAndRedrive.mockImplementation(async () => {
      if (claimed) return 'unavailable';
      claimed = true;
      dispatches++;
      throw Error('reply lost');
    });
    const results = await Promise.all([s.run(), s.run()]);
    expect(dispatches).toBe(1);
    expect(results.reduce((sum, result) => sum + result.acceptedRequests, 0)).toBe(0);
    expect((await s.run()).unavailableWork).toBe(1);
    expect(dispatches).toBe(1);
  });

  it('counts sink failures and continues processing', async () => {
    const s = setup();
    s.sink.record.mockRejectedValueOnce(Error('sink'));
    expect(await s.run()).toEqual({
      observedFailures: 1,
      acceptedRequests: 1,
      alertConditions: 0,
      unavailableWork: 1,
    });
  });
});
