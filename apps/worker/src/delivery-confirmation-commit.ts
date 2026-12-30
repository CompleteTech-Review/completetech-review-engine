import type { App } from '@ctr/github-app';
import type { ConfirmedDeliveryAttempt } from './delivery-redrive-policy.js';
import type { DeliveryHistory } from './delivery-sweep.js';
import { resolveDeliveryAttempt } from './delivery-attempt-resolution.js';

export interface DeliveryConfirmationTransaction {
  readHistory(): Promise<DeliveryHistory | null>;
  recordUnresolvedRequest(requestId: string): Promise<void>;
  /** Durable request-to-attempt identity, including confirmations from prior processes. */
  readAttemptAssociation(attemptId: string): Promise<string | null>;
  readRequestAssociation(requestId: string): Promise<string | null>;
  /** Atomically persists request association and revised history, or persists neither. */
  saveConfirmation(
    requestId: string,
    attempt: ConfirmedDeliveryAttempt,
    history: DeliveryHistory,
  ): Promise<void>;
}

export interface DeliveryConfirmationStore {
  /** Must share the claim store's serialization key: (app, deliveryId). */
  withDeliveryLock<T>(
    app: App,
    deliveryId: number,
    operation: (transaction: DeliveryConfirmationTransaction) => Promise<T>,
  ): Promise<T>;
}

export interface CommitDeliveryConfirmationInput {
  store: DeliveryConfirmationStore;
  app: App;
  deliveryId: number;
  requestId: string;
  attempt: ConfirmedDeliveryAttempt;
  /** Read under the lock, so reuse across sweeps observes current time. */
  clock: () => number;
}

/** Confirms completed evidence under the claim lock; sender acknowledgements are not evidence. */
export async function commitDeliveryConfirmation(
  input: CommitDeliveryConfirmationInput,
): Promise<'confirmed' | 'replay'> {
  return input.store.withDeliveryLock(input.app, input.deliveryId, async (transaction) => {
    const history = await transaction.readHistory();
    if (!history) throw new Error('Delivery history is unavailable');
    const now = input.clock();
    const priorRequest = await transaction.readAttemptAssociation(input.attempt.attemptId);
    const priorAttempt = await transaction.readRequestAssociation(input.requestId);
    if (priorRequest !== null && priorRequest !== input.requestId) {
      throw new Error('Attempt identity is already associated with another request');
    }
    if (priorAttempt !== null && priorAttempt !== input.attempt.attemptId) {
      throw new Error('Request identity is already associated with another attempt');
    }

    const alreadyConfirmed =
      priorRequest === input.requestId && priorAttempt === input.attempt.attemptId;
    const revised = resolveDeliveryAttempt({
      app: input.app,
      deliveryId: input.deliveryId,
      history,
      confirmation: {
        app: input.app,
        deliveryId: input.deliveryId,
        requestId: input.requestId,
        attempt: input.attempt,
      },
      now,
    });
    if (alreadyConfirmed) return 'replay';

    await transaction.saveConfirmation(input.requestId, input.attempt, revised);
    return 'confirmed';
  });
}
