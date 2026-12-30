import { describe, expect, it, vi } from 'vitest';
import type { App } from '@ctr/github-app';
import {
  createClaimAndRedrive,
  type DeliveryClaimStore,
  type DeliveryRequestSender,
} from '../src/delivery-claim.js';
import type { DeliveryHistory } from '../src/delivery-sweep.js';

const deliveryId = 41;
const settledHistory: DeliveryHistory = {
  attempts: [
    { attemptId: 'initial', completedAt: 0, outcome: 'failed' },
    { attemptId: 'settled-request', completedAt: 100, outcome: 'failed' },
  ],
  unresolvedRequestIds: [],
};

function createStore(seed: Partial<Record<App, Map<number, DeliveryHistory>>>) {
  const histories: Record<App, Map<number, DeliveryHistory>> = {
    review: seed.review ?? new Map(),
    planner: seed.planner ?? new Map(),
  };
  const store: DeliveryClaimStore = {
    async withDeliveryLock(app, id, operation) {
      return operation({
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
    },
  };
  return { histories, store };
}

function createClaim(
  store: DeliveryClaimStore,
  sender: DeliveryRequestSender,
  createRequestId: () => string,
) {
  return createClaimAndRedrive({
    store,
    sender,
    now: 500,
    baseDelayMs: 100,
    maxDelayMs: 400,
    createRequestId,
  });
}

describe('delivery claim request identity collisions', () => {
  it('rejects an ID already used by a settled attempt without recording or sending', async () => {
    const { histories, store } = createStore({ review: new Map([[deliveryId, settledHistory]]) });
    const sender: DeliveryRequestSender = { send: vi.fn(async () => 'acknowledged' as const) };
    const claim = createClaim(store, sender, () => 'settled-request');

    expect(await claim('review', deliveryId)).toBe('unavailable');
    expect(histories.review.get(deliveryId)).toEqual(settledHistory);
    expect(sender.send).not.toHaveBeenCalled();
  });

  it.each(['', ' padded ', 'two words', 'bad\nidentity'])(
    'rejects malformed generated identity %j without side effects',
    async (requestId) => {
      const { histories, store } = createStore({ review: new Map([[deliveryId, settledHistory]]) });
      const sender: DeliveryRequestSender = { send: vi.fn(async () => 'acknowledged' as const) };
      const claim = createClaim(store, sender, () => requestId);

      expect(await claim('review', deliveryId)).toBe('unavailable');
      expect(histories.review.get(deliveryId)).toEqual(settledHistory);
      expect(sender.send).not.toHaveBeenCalled();
    },
  );

  it('records and sends a fresh ID, then leaves a lost acknowledgment unresolved across a sweep', async () => {
    const { histories, store } = createStore({ review: new Map([[deliveryId, settledHistory]]) });
    const sender: DeliveryRequestSender = {
      send: vi.fn(async () => {
        throw new Error('acknowledgment lost');
      }),
    };
    const createRequestId = vi.fn(() => 'fresh-request');
    const claim = createClaim(store, sender, createRequestId);

    expect(await claim('review', deliveryId)).toBe('unavailable');
    expect(histories.review.get(deliveryId)?.unresolvedRequestIds).toEqual(['fresh-request']);
    expect(sender.send).toHaveBeenCalledWith('review', deliveryId, 'fresh-request');
    expect(await claim('review', deliveryId)).toBe('unavailable');
    expect(createRequestId).toHaveBeenCalledTimes(1);
    expect(sender.send).toHaveBeenCalledTimes(1);
  });

  it('checks collisions only within the requested App and delivery', async () => {
    const { histories, store } = createStore({
      review: new Map([[deliveryId, settledHistory]]),
      planner: new Map([
        [
          deliveryId,
          {
            ...settledHistory,
            attempts: [
              ...settledHistory.attempts,
              { attemptId: 'review-only-new-id', completedAt: 100, outcome: 'failed' },
            ],
          },
        ],
      ]),
    });
    const sender: DeliveryRequestSender = { send: vi.fn(async () => 'acknowledged' as const) };
    const claim = createClaim(store, sender, () => 'review-only-new-id');

    expect(await claim('review', deliveryId)).toBe('accepted');
    expect(await claim('planner', deliveryId)).toBe('unavailable');
    expect(histories.review.get(deliveryId)?.unresolvedRequestIds).toEqual(['review-only-new-id']);
    expect(histories.planner.get(deliveryId)?.unresolvedRequestIds).toEqual([]);
    expect(sender.send).toHaveBeenCalledTimes(1);
  });
});
