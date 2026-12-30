import { describe, expect, it, vi } from 'vitest';
import type { App } from '@ctr/github-app';
import { createClaimAndRedrive } from '../src/delivery-claim.js';
import {
  commitDeliveryConfirmation,
  type DeliveryConfirmationStore,
  type DeliveryConfirmationTransaction,
} from '../src/delivery-confirmation-commit.js';
import type { ConfirmedDeliveryAttempt } from '../src/delivery-redrive-policy.js';
import { sweepDeliveries, type DeliveryHistory } from '../src/delivery-sweep.js';

const failed = { attemptId: 'old', completedAt: 1_000, outcome: 'failed' as const };

function sharedStore(seed: Partial<Record<App, Map<number, DeliveryHistory>>> = {}) {
  const histories: Record<App, Map<number, DeliveryHistory>> = {
    review: seed.review ?? new Map(),
    planner: seed.planner ?? new Map(),
  };
  const attemptOwners: Record<App, Map<number, Map<string, string>>> = {
    review: new Map(),
    planner: new Map(),
  };
  const requestAttempts: Record<App, Map<number, Map<string, string>>> = {
    review: new Map(),
    planner: new Map(),
  };
  const locks = new Map<string, Promise<void>>();
  const store: DeliveryConfirmationStore = {
    async withDeliveryLock(app, id, operation) {
      const key = `${app}:${id}`;
      const previous = locks.get(key) ?? Promise.resolve();
      let release!: () => void;
      const current = new Promise<void>((resolve) => (release = resolve));
      locks.set(key, current);
      await previous;
      try {
        const getMap = (record: typeof attemptOwners) => {
          let map = record[app].get(id);
          if (!map) record[app].set(id, (map = new Map()));
          return map;
        };
        const transaction: DeliveryConfirmationTransaction = {
          readHistory: async () => histories[app].get(id) ?? null,
          readAttemptAssociation: async (attemptId) => getMap(attemptOwners).get(attemptId) ?? null,
          readRequestAssociation: async (requestId) =>
            getMap(requestAttempts).get(requestId) ?? null,
          saveConfirmation: async (requestId, attempt, history) => {
            // Build all writes before publishing either map, modeling an atomic commit.
            const attemptMap = getMap(attemptOwners);
            const requestMap = getMap(requestAttempts);
            attemptMap.set(attempt.attemptId, requestId);
            requestMap.set(requestId, attempt.attemptId);
            histories[app].set(id, history);
          },
          recordUnresolvedRequest: async (requestId) => {
            const currentHistory = histories[app].get(id);
            if (!currentHistory) throw new Error('missing history');
            histories[app].set(id, {
              ...currentHistory,
              unresolvedRequestIds: [...currentHistory.unresolvedRequestIds, requestId],
            });
          },
        };
        return await operation(transaction);
      } finally {
        release();
        if (locks.get(key) === current) locks.delete(key);
      }
    },
  };
  return { store, histories };
}

function confirmation(
  store: DeliveryConfirmationStore,
  values: {
    app?: App;
    deliveryId?: number;
    requestId?: string;
    attempt?: ConfirmedDeliveryAttempt;
  } = {},
) {
  return commitDeliveryConfirmation({
    store,
    app: values.app ?? 'review',
    deliveryId: values.deliveryId ?? 12,
    requestId: values.requestId ?? 'request-1',
    attempt: values.attempt ?? { attemptId: 'attempt-1', completedAt: 1_200, outcome: 'failed' },
    clock: () => 2_000,
  });
}

describe('delivery confirmation commit', () => {
  it('commits association and history, then recognizes an exact replay after restart', async () => {
    const s = sharedStore({
      review: new Map([[12, { attempts: [failed], unresolvedRequestIds: ['request-1'] }]]),
    });
    expect(await confirmation(s.store)).toBe('confirmed');
    expect(await confirmation(s.store)).toBe('replay');
    expect(s.histories.review.get(12)).toEqual({
      attempts: [failed, { attemptId: 'attempt-1', completedAt: 1_200, outcome: 'failed' }],
      unresolvedRequestIds: [],
    });
  });

  it('rejects an attempt reused by another request, including against persisted association', async () => {
    const s = sharedStore({
      review: new Map([
        [12, { attempts: [failed], unresolvedRequestIds: ['request-1', 'request-2'] }],
      ]),
    });
    await confirmation(s.store);
    await expect(confirmation(s.store, { requestId: 'request-2' })).rejects.toThrow(
      'another request',
    );
    expect(s.histories.review.get(12)?.unresolvedRequestIds).toEqual(['request-2']);
  });

  it('keeps retries blocked if the atomic commit fails', async () => {
    const s = sharedStore({
      review: new Map([[12, { attempts: [failed], unresolvedRequestIds: ['request-1'] }]]),
    });
    const original = s.store.withDeliveryLock.bind(s.store);
    s.store.withDeliveryLock = (app, id, operation) =>
      original(app, id, (tx) =>
        operation({
          ...tx,
          saveConfirmation: async () => {
            throw new Error('write failed');
          },
        }),
      );
    await expect(confirmation(s.store)).rejects.toThrow('write failed');
    expect(s.histories.review.get(12)?.unresolvedRequestIds).toEqual(['request-1']);
  });

  it('serializes confirmation against the next sweep using the claim lock', async () => {
    const s = sharedStore({
      review: new Map([[12, { attempts: [failed], unresolvedRequestIds: ['request-1'] }]]),
    });
    const sender = { send: vi.fn(async () => 'acknowledged' as const) };
    const claim = createClaimAndRedrive({
      store: s.store,
      sender,
      clock: () => 1_300,
      baseDelayMs: 100,
      maxDelayMs: 400,
      createRequestId: () => 'next-request',
    });
    const sweep = () =>
      sweepDeliveries({
        list: async (app) =>
          app === 'review'
            ? [{ id: 12, statusCode: 500, deliveredAt: '2026-01-01T00:00:00Z', redelivery: false }]
            : [],
        sink: { record: async () => {} },
        readHistory: async (app, id) => s.histories[app].get(id) ?? null,
        claimAndRedrive: claim,
        now: 1_300,
        baseDelayMs: 100,
        maxDelayMs: 400,
      });
    const [, totals] = await Promise.all([confirmation(s.store), sweep()]);
    expect(sender.send).not.toHaveBeenCalled();
    expect(totals.acceptedRequests).toBe(0);
    expect(s.histories.review.get(12)?.unresolvedRequestIds).toEqual([]);
  });

  it('applies backoff after confirmed failure and stops after confirmed success', async () => {
    const s = sharedStore({
      review: new Map([[12, { attempts: [failed], unresolvedRequestIds: ['request-1'] }]]),
    });
    await confirmation(s.store);
    const laterFailure = { attemptId: 'attempt-2', completedAt: 1_400, outcome: 'failed' as const };
    s.histories.review.set(12, {
      ...s.histories.review.get(12)!,
      unresolvedRequestIds: ['request-2'],
    });
    expect(await confirmation(s.store, { requestId: 'request-2', attempt: laterFailure })).toBe(
      'confirmed',
    );
    // Two failures require the doubled delay after the latest completion.
    const claimSender = { send: vi.fn(async () => 'acknowledged' as const) };
    const claim = createClaimAndRedrive({
      store: s.store,
      sender: claimSender,
      now: 1_550,
      baseDelayMs: 100,
      maxDelayMs: 400,
    });
    expect(await claim('review', 12)).toBe('unavailable');
    expect(claimSender.send).not.toHaveBeenCalled();
    const successRequest = 'request-3';
    const current = s.histories.review.get(12)!;
    s.histories.review.set(12, { ...current, unresolvedRequestIds: [successRequest] });
    await confirmation(s.store, {
      requestId: successRequest,
      attempt: { attemptId: 'success', completedAt: 1_500, outcome: 'succeeded' },
    });
    const afterSuccess = createClaimAndRedrive({
      store: s.store,
      sender: { send: vi.fn(async () => 'acknowledged' as const) },
      now: 5_000,
      baseDelayMs: 100,
      maxDelayMs: 400,
    });
    expect(await afterSuccess('review', 12)).toBe('unavailable');
  });

  it('isolates identical delivery IDs across apps', async () => {
    const seeded = { attempts: [failed], unresolvedRequestIds: ['request-1'] };
    const s = sharedStore({ review: new Map([[12, seeded]]), planner: new Map([[12, seeded]]) });
    await confirmation(s.store);
    expect(s.histories.planner.get(12)).toEqual(seeded);
  });
});
