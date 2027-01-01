import type { App } from '@ctr/github-app';
import {
  observeDeliveries,
  observeDeliveriesWithCompleteness,
  type DeliveryLister,
  type DeliveryListingReader,
  type DeliveryStatusSink,
} from './delivery-observations.js';
import { decideDeliveryRedrive, type ConfirmedDeliveryAttempt } from './delivery-redrive-policy.js';

export interface DeliveryHistory {
  attempts: readonly ConfirmedDeliveryAttempt[];
  unresolvedRequestIds: readonly string[];
}

export interface DeliveryAlert {
  app: App;
  deliveryId: number;
  failureCount: number;
}

export interface DeliverySweepInput {
  list: DeliveryLister;
  /** Optional completeness-aware listing reader; when supplied, it is used instead of `list`. */
  readListing?: DeliveryListingReader;
  sink: DeliveryStatusSink;
  /** Returns complete authoritative evidence, or null when it is unavailable. */
  readHistory(app: App, deliveryId: number): Promise<DeliveryHistory | null>;
  /** Atomically revalidate eligibility, record a claim before dispatch, and deduplicate concurrent requests. */
  claimAndRedrive(app: App, deliveryId: number): Promise<'accepted' | 'unavailable'>;
  /** Receives bounded facts for an alert condition; failures do not change alert counts. */
  notifyAlert?(alert: DeliveryAlert): Promise<void> | void;
  now: number;
  baseDelayMs: number;
  maxDelayMs: number;
}

export interface DeliverySweepTotals {
  observedFailures: number;
  acceptedRequests: number;
  alertConditions: number;
  unavailableWork: number;
}

/** Processes only the bounded snapshot; no observation is treated as attempt history. */
export async function sweepDeliveries(input: DeliverySweepInput): Promise<DeliverySweepTotals> {
  const observations = input.readListing
    ? await observeDeliveriesWithCompleteness(input.readListing, input.sink)
    : await observeDeliveries(input.list, input.sink);
  const totals: DeliverySweepTotals = {
    observedFailures: 0,
    acceptedRequests: 0,
    alertConditions: 0,
    unavailableWork: 0,
  };
  for (const app of ['review', 'planner'] as const) {
    const result = observations[app];
    if (result.read === 'failed' || result.read === 'truncated') totals.unavailableWork++;
    totals.unavailableWork += result.sinkFailed;
    totals.unavailableWork += result.ambiguous ?? 0;
    const ids = new Set(result.unsuccessful.map((observation) => observation.id));
    totals.observedFailures += ids.size;
    for (const deliveryId of ids) {
      try {
        const history = await input.readHistory(app, deliveryId);
        if (!history) {
          totals.unavailableWork++;
          continue;
        }
        const decision = decideDeliveryRedrive({
          app,
          deliveryId,
          attempts: history.attempts,
          unresolvedRequestIds: history.unresolvedRequestIds,
          now: input.now,
          baseDelayMs: input.baseDelayMs,
          maxDelayMs: input.maxDelayMs,
        });
        if (decision.alert) {
          totals.alertConditions++;
          try {
            await input.notifyAlert?.({
              app: decision.app,
              deliveryId: decision.deliveryId,
              failureCount: decision.failureCount,
            });
          } catch {
            // Notification failure must not suppress redrive or later deliveries.
          }
        }
        if (decision.kind === 'unresolved') totals.unavailableWork++;
        if (decision.kind === 'retry') {
          const result = await input.claimAndRedrive(app, deliveryId);
          if (result === 'accepted') totals.acceptedRequests++;
          else totals.unavailableWork++;
        }
      } catch {
        totals.unavailableWork++;
      }
    }
  }
  return totals;
}
