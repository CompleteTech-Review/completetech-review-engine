import { describe, expect, it, vi } from 'vitest';
import type { App } from '@ctr/github-app';
import {
  createClaimAndRedrive,
  type DeliveryClaimStore,
  type DeliveryRequestSender,
} from '../src/delivery-claim.js';
import { sweepDeliveries, type DeliveryHistory } from '../src/delivery-sweep.js';

const failed = { attemptId: 'attempt-1', completedAt: 1_000, outcome: 'failed' as const };
const succeeded = { attemptId: 'attempt-2', completedAt: 2_000, outcome: 'succeeded' as const };
const initial: DeliveryHistory = { attempts: [failed], unresolvedRequestIds: [] };

function inMemoryStore(seed: Partial<Record<App, Map<number, DeliveryHistory>>> = {}) {
  const histories: Record<App, Map<number, DeliveryHistory>> = {
    review: seed.review ?? new Map(),
    planner: seed.planner ?? new Map(),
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
  return { store, histories };
}

function setup(histories: Partial<Record<App, Map<number, DeliveryHistory>>>, now = 1_100) {
  const store = inMemoryStore(histories);
  const sender: DeliveryRequestSender = { send: vi.fn(async () => 'acknowledged' as const) };
  let nextId = 0;
  const claimAndRedrive = createClaimAndRedrive({
    store: store.store,
    sender,
    now,
    baseDelayMs: 100,
    maxDelayMs: 400,
    createRequestId: () => `request-${++nextId}`,
  });
  return { ...store, sender, claimAndRedrive };
}

describe('claim and redrive adapter', () => {
  it('allows only the winning concurrent claimant to send and preserves ambiguity', async () => {
    const s = setup({ review: new Map([[7, initial]]) });
    const runSweep = () =>
      sweepDeliveries({
        list: async (app) =>
          app === 'review'
            ? [{ id: 7, statusCode: 500, deliveredAt: '2026-01-01T00:00:00Z', redelivery: false }]
            : [],
        sink: { record: async () => {} },
        readHistory: async (app, id) => s.histories[app].get(id) ?? null,
        claimAndRedrive: s.claimAndRedrive,
        now: 1_100,
        baseDelayMs: 100,
        maxDelayMs: 400,
      });
    const results = await Promise.all([runSweep(), runSweep()]);
    expect(results.reduce((sum, result) => sum + result.acceptedRequests, 0)).toBe(1);
    expect(results.reduce((sum, result) => sum + result.unavailableWork, 0)).toBe(1);
    expect(s.sender.send).toHaveBeenCalledTimes(1);
    expect(s.histories.review.get(7)?.unresolvedRequestIds).toEqual(['request-1']);
    expect(await s.claimAndRedrive('review', 7)).toBe('unavailable');
    expect(s.sender.send).toHaveBeenCalledTimes(1);
  });

  it('rechecks fresh evidence and suppresses a stale retry after success', async () => {
    const histories: Record<App, Map<number, DeliveryHistory>> = {
      review: new Map([[8, initial]]),
      planner: new Map(),
    };
    const s = setup(histories, 2_500);
    const original = s.store.withDeliveryLock.bind(s.store);
    let injected = false;
    s.store.withDeliveryLock = (app, id, operation) =>
      original(app, id, async (tx) => {
        if (!injected) {
          injected = true;
          s.histories[app].set(id, { attempts: [failed, succeeded], unresolvedRequestIds: [] });
        }
        return operation(tx);
      });
    const runSweep = () =>
      sweepDeliveries({
        list: async (app) =>
          app === 'review'
            ? [{ id: 8, statusCode: 500, deliveredAt: '2026-01-01T00:00:00Z', redelivery: false }]
            : [],
        sink: { record: async () => {} },
        readHistory: async () => initial,
        claimAndRedrive: s.claimAndRedrive,
        now: 5_000,
        baseDelayMs: 100,
        maxDelayMs: 400,
      });
    expect((await runSweep()).acceptedRequests).toBe(0);
    expect(s.sender.send).not.toHaveBeenCalled();
  });

  it('isolates equal delivery IDs across Apps and records before sending', async () => {
    const s = setup({ review: new Map([[9, initial]]), planner: new Map([[9, initial]]) });
    const order: string[] = [];
    const record = s.store.withDeliveryLock.bind(s.store);
    s.store.withDeliveryLock = (app, id, operation) =>
      record(app, id, (tx) =>
        operation({
          ...tx,
          recordUnresolvedRequest: async (requestId) => {
            order.push(`record:${app}:${id}`);
            await tx.recordUnresolvedRequest(requestId);
          },
        }),
      );
    vi.mocked(s.sender.send).mockImplementation(async (app) => {
      order.push(`send:${app}:9`);
      return 'acknowledged';
    });
    expect(
      await Promise.all([s.claimAndRedrive('review', 9), s.claimAndRedrive('planner', 9)]),
    ).toEqual(['accepted', 'accepted']);
    expect(order).toEqual([
      'record:review:9',
      'record:planner:9',
      'send:review:9',
      'send:planner:9',
    ]);
    expect(s.histories.review.get(9)?.unresolvedRequestIds).toEqual(['request-1']);
    expect(s.histories.planner.get(9)?.unresolvedRequestIds).toEqual(['request-2']);
  });

  it('keeps a request unresolved when acknowledgment is lost', async () => {
    const s = setup({ review: new Map([[10, initial]]) });
    vi.mocked(s.sender.send).mockRejectedValueOnce(new Error('ack lost'));
    expect(await s.claimAndRedrive('review', 10)).toBe('unavailable');
    expect(s.histories.review.get(10)?.unresolvedRequestIds).toEqual(['request-1']);
    expect(await s.claimAndRedrive('review', 10)).toBe('unavailable');
    expect(s.sender.send).toHaveBeenCalledTimes(1);
  });
});
