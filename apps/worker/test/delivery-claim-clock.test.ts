import { describe, expect, it, vi } from 'vitest';
import {
  createClaimAndRedrive,
  type DeliveryClaimStore,
  type DeliveryRequestSender,
} from '../src/delivery-claim.js';
import type { DeliveryHistory } from '../src/delivery-sweep.js';

describe('claim and redrive clock', () => {
  it('samples time after lock acquisition and uses current time for every claim', async () => {
    let history: DeliveryHistory = {
      attempts: [{ attemptId: 'failure-1', completedAt: 1_000, outcome: 'failed' }],
      unresolvedRequestIds: [],
    };
    let now = 1_099;
    let lockGate: Promise<void> | undefined;
    let unlock!: () => void;
    let reads = 0;
    const order: string[] = [];
    const store: DeliveryClaimStore = {
      async withDeliveryLock(_app, _deliveryId, operation) {
        if (lockGate) await lockGate;
        return operation({
          readHistory: async () => {
            reads += 1;
            return history;
          },
          recordUnresolvedRequest: async (requestId) => {
            order.push(`record:${requestId}`);
            history = {
              ...history,
              unresolvedRequestIds: [...history.unresolvedRequestIds, requestId],
            };
          },
        });
      },
    };
    const sender: DeliveryRequestSender = {
      send: vi.fn(async (_app, _deliveryId, requestId) => {
        order.push(`send:${requestId}`);
        return 'acknowledged' as const;
      }),
    };
    const claim = createClaimAndRedrive({
      store,
      sender,
      clock: () => now,
      baseDelayMs: 100,
      maxDelayMs: 400,
      createRequestId: () => 'request-1',
    });

    expect(await claim('review', 42)).toBe('unavailable');
    expect(sender.send).not.toHaveBeenCalled();

    lockGate = new Promise<void>((resolve) => {
      unlock = resolve;
    });
    const delayedClaim = claim('review', 42);
    await Promise.resolve();
    now = 1_100;
    unlock();
    expect(await delayedClaim).toBe('accepted');
    expect(order).toEqual(['record:request-1', 'send:request-1']);

    lockGate = undefined;
    expect(await claim('review', 42)).toBe('unavailable');
    expect(sender.send).toHaveBeenCalledTimes(1);
    expect(reads).toBe(3);
  });

  it('fails closed when the clock throws under the lock', async () => {
    const history: DeliveryHistory = {
      attempts: [{ attemptId: 'failure-1', completedAt: 1_000, outcome: 'failed' }],
      unresolvedRequestIds: [],
    };
    const store: DeliveryClaimStore = {
      async withDeliveryLock(_app, _deliveryId, operation) {
        return operation({
          readHistory: async () => history,
          recordUnresolvedRequest: async () => {
            throw new Error('must not record');
          },
        });
      },
    };
    const sender: DeliveryRequestSender = { send: vi.fn() };
    const claim = createClaimAndRedrive({
      store,
      sender,
      now: 1_100,
      clock: () => {
        throw new Error('clock unavailable');
      },
      baseDelayMs: 100,
      maxDelayMs: 400,
    });

    expect(await claim('review', 42)).toBe('unavailable');
    expect(sender.send).not.toHaveBeenCalled();
  });
});
