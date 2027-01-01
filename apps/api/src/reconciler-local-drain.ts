import type { ReconcilerEnqueueOncePort } from './reconciler-intake.js';
import { ReconcilerPersistenceError } from './reconciler-local-outbox.js';
import type { LocalReconcilerOutbox } from './reconciler-local-outbox.js';

export interface LocalReconcilerDrainOptions {
  readonly outbox: LocalReconcilerOutbox;
  readonly destination: ReconcilerEnqueueOncePort;
  /** Maximum rows claimed during this invocation. */
  readonly limit: number;
  /** Total destination attempts per row, including earlier persisted attempts. */
  readonly maxAttempts: number;
}

export interface LocalReconcilerDrainResult {
  readonly examined: number;
  readonly delivered: number;
  readonly retried: number;
  readonly deadLettered: number;
}

/** Explicitly forward a bounded batch of exact stored bytes to an enqueue-once destination. */
export async function drainLocalReconcilerOutbox(
  options: LocalReconcilerDrainOptions,
): Promise<LocalReconcilerDrainResult> {
  const { outbox, destination, limit, maxAttempts } = options;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    throw new Error('Local reconciler drain limit must be an integer from 1 through 100');
  }
  if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 16) {
    throw new Error('Local reconciler drain maxAttempts must be an integer from 1 through 16');
  }

  const result = { examined: 0, delivered: 0, retried: 0, deadLettered: 0 };
  while (result.examined < limit) {
    const intent = outbox.claimNext(maxAttempts);
    if (!intent) break;
    result.examined += 1;
    try {
      const acknowledgment = await destination.enqueueOnce(
        intent.appIdentity,
        intent.deliveryId,
        Buffer.from(intent.body),
      );
      if (acknowledgment !== 'enqueued' && acknowledgment !== 'duplicate') {
        throw new Error('Invalid reconciler enqueue acknowledgment');
      }
      outbox.finishClaim(intent, 'complete');
      result.delivered += 1;
    } catch (error) {
      if (error instanceof ReconcilerPersistenceError) throw error;
      const exhausted = intent.attempts >= maxAttempts;
      outbox.finishClaim(intent, exhausted ? 'dead-letter' : 'pending');
      if (exhausted) result.deadLettered += 1;
      else result.retried += 1;
    }
  }
  return result;
}
