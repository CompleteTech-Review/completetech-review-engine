import type { DeliveryAlert } from './delivery-sweep.js';

export const DEFAULT_MAX_DRAIN_BATCH_SIZE = 50;

/**
 * Injected store for unacknowledged delivery alert snapshots.
 *
 * Implementations own durability across restarts, atomic acknowledgement, and
 * safe concurrent access across callers or processes. This adapter does not
 * guarantee exactly-once external delivery: if the transport accepts an alert
 * and then rejects, or if `acknowledge` fails after delivery, a later drain may
 * send the same alert again.
 */
export interface PendingDeliveryAlertStore {
  /** Durably retain the alert snapshot until acknowledged. */
  enqueue(alert: DeliveryAlert): Promise<void>;
  /** Return up to `limit` currently pending alert snapshots. */
  list(limit: number): Promise<readonly DeliveryAlert[]>;
  /** Remove or mark the given pending alert snapshot as acknowledged. */
  acknowledge(alert: DeliveryAlert): Promise<void>;
}

export interface DeliveryAlertRetryOptions {
  /** Underlying alert notification callback, matching `DeliverySweepInput.notifyAlert`. */
  notifyAlert: (alert: DeliveryAlert) => Promise<void> | void;
  /** Injected pending-alert store used to retain failed notifications. */
  store: PendingDeliveryAlertStore;
  /** Maximum pending alerts attempted per `drainPending()` call when no override is passed. */
  maxDrainBatchSize?: number;
}

export interface PendingAlertDrainResult {
  attempted: number;
  acknowledged: number;
  failed: number;
  skippedOverlap: boolean;
}

export interface DeliveryAlertRetryAdapter {
  /**
   * Drop-in wrapper for `DeliverySweepInput.notifyAlert`.
   * Preserves recurring notifications and lets `sweepDeliveries` keep its own
   * `alertConditions` counter. When the underlying callback fails, the original
   * `{ app, deliveryId, failureCount }` snapshot is retained in the store before
   * rethrowing so the caller's failure handling still applies.
   */
  notifyAlert(alert: DeliveryAlert): Promise<void>;
  /**
   * Retries up to `maxAttempts` (or `maxDrainBatchSize`) retained alerts without
   * triggering a delivery listing or redelivery sender. Overlapping calls on the
   * same adapter instance return immediately with `skippedOverlap: true`.
   */
  drainPending(maxAttempts?: number): Promise<PendingAlertDrainResult>;
}

function snapshotAlert(alert: DeliveryAlert): DeliveryAlert {
  if (
    !alert ||
    typeof alert !== 'object' ||
    (alert.app !== 'review' && alert.app !== 'planner') ||
    !Number.isSafeInteger(alert.deliveryId) ||
    alert.deliveryId <= 0 ||
    !Number.isSafeInteger(alert.failureCount) ||
    alert.failureCount <= 0
  ) {
    throw new Error('Invalid delivery alert');
  }
  return {
    app: alert.app,
    deliveryId: alert.deliveryId,
    failureCount: alert.failureCount,
  };
}

function validateLimit(value: number, message: string): number {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(message);
  }
  return value;
}

/**
 * Opt-in internal adapter that retains failed `notifyAlert` calls in an
 * injected store and provides a bounded drain independent of webhook redrives.
 */
export function createDeliveryAlertPendingRetry(
  options: DeliveryAlertRetryOptions,
): DeliveryAlertRetryAdapter {
  const defaultLimit = validateLimit(
    options.maxDrainBatchSize ?? DEFAULT_MAX_DRAIN_BATCH_SIZE,
    'Invalid pending alert drain limit',
  );
  let draining = false;

  async function notifyAlert(alert: DeliveryAlert): Promise<void> {
    const snapshot = snapshotAlert(alert);
    try {
      await options.notifyAlert({ ...snapshot });
    } catch (error) {
      try {
        await options.store.enqueue({ ...snapshot });
      } catch {
        throw new Error('Delivery alert notification failed and could not be retained');
      }
      throw error;
    }
  }

  async function drainPending(maxAttempts?: number): Promise<PendingAlertDrainResult> {
    const limit =
      maxAttempts === undefined
        ? defaultLimit
        : validateLimit(maxAttempts, 'Invalid pending alert drain limit');
    if (draining) {
      return { attempted: 0, acknowledged: 0, failed: 0, skippedOverlap: true };
    }
    draining = true;
    let attempted = 0;
    let acknowledged = 0;
    let failed = 0;
    try {
      const entries = (await options.store.list(limit)).slice(0, limit);
      for (const entry of entries) {
        let snapshot: DeliveryAlert;
        try {
          snapshot = snapshotAlert(entry);
        } catch {
          failed++;
          continue;
        }
        attempted++;
        try {
          await options.notifyAlert({ ...snapshot });
          await options.store.acknowledge({ ...snapshot });
          acknowledged++;
        } catch {
          failed++;
        }
      }
      return { attempted, acknowledged, failed, skippedOverlap: false };
    } finally {
      draining = false;
    }
  }

  return { notifyAlert, drainPending };
}
