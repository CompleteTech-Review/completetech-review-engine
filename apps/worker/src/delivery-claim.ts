import { randomUUID } from 'node:crypto';
import type { App } from '@ctr/github-app';
import { decideDeliveryRedrive } from './delivery-redrive-policy.js';
import type { DeliveryHistory } from './delivery-sweep.js';

export interface DeliveryClaimTransaction {
  /** Reads complete authoritative evidence for the App and delivery locked by the store. */
  readHistory(): Promise<DeliveryHistory | null>;
  /** Durably adds this identity to unresolved evidence before the lock is released. */
  recordUnresolvedRequest(requestId: string): Promise<void>;
}

export interface DeliveryClaimStore {
  /** Must serialize operations for the same (App, delivery ID), across all callers. */
  withDeliveryLock<T>(
    app: App,
    deliveryId: number,
    operation: (transaction: DeliveryClaimTransaction) => Promise<T>,
  ): Promise<T>;
}

export interface DeliveryRequestSender {
  /** Acknowledgment confirms submission only, not the resulting delivery outcome. */
  send(app: App, deliveryId: number, requestId: string): Promise<'acknowledged' | 'unavailable'>;
}

export interface ClaimAndRedriveOptions {
  store: DeliveryClaimStore;
  sender: DeliveryRequestSender;
  now?: number;
  /** Read under the delivery lock; use this for callbacks reused across schedule ticks. */
  clock?: () => number;
  baseDelayMs: number;
  maxDelayMs: number;
  createRequestId?: () => string;
}

/** Creates the sweep callback backed by injected atomic storage and a recording sender. */
export function createClaimAndRedrive(options: ClaimAndRedriveOptions) {
  const createRequestId = options.createRequestId ?? randomUUID;
  return async (app: App, deliveryId: number): Promise<'accepted' | 'unavailable'> => {
    let requestId: string | undefined;
    try {
      requestId = await options.store.withDeliveryLock(app, deliveryId, async (transaction) => {
        const history = await transaction.readHistory();
        if (!history) return undefined;
        const now = options.clock ? options.clock() : options.now;
        if (now === undefined) throw new Error('A delivery claim clock is required');
        const decision = decideDeliveryRedrive({
          app,
          deliveryId,
          attempts: history.attempts,
          unresolvedRequestIds: history.unresolvedRequestIds,
          now,
          baseDelayMs: options.baseDelayMs,
          maxDelayMs: options.maxDelayMs,
        });
        if (decision.kind !== 'retry') return undefined;
        const id = createRequestId();
        if (
          typeof id !== 'string' ||
          !id ||
          id.trim() !== id ||
          /\s/u.test(id) ||
          history.attempts.some((attempt) => attempt.attemptId === id) ||
          history.unresolvedRequestIds.includes(id)
        ) {
          throw new Error('Invalid or reused request identity');
        }
        await transaction.recordUnresolvedRequest(id);
        return id;
      });
    } catch {
      return 'unavailable';
    }
    if (!requestId) return 'unavailable';
    try {
      return (await options.sender.send(app, deliveryId, requestId)) === 'acknowledged'
        ? 'accepted'
        : 'unavailable';
    } catch {
      // The send may have reached its destination; its durable unresolved identity remains.
      return 'unavailable';
    }
  };
}
