import type { App } from '@ctr/github-app';
import {
  sweepDeliveries,
  type DeliverySweepInput,
  type DeliverySweepTotals,
} from './delivery-sweep.js';
import type { DeliveryListingReader } from './delivery-observations.js';

export interface DeliveryScheduleClock {
  now(): number;
  setInterval(callback: () => void, milliseconds: number): ReturnType<typeof setInterval>;
  clearInterval(handle: ReturnType<typeof setInterval>): void;
}

export type DeliveryMetricOutcome =
  'observed_failures' | 'accepted_requests' | 'alert_conditions' | 'unavailable_work';
export interface DeliveryMetricsSink {
  record(app: App, outcome: DeliveryMetricOutcome, value: number): Promise<void>;
}

export interface DeliveryScheduleInput extends Omit<DeliverySweepInput, 'now' | 'readListing'> {
  clock: DeliveryScheduleClock;
  metrics: DeliveryMetricsSink;
  /** Optional completeness-aware listing reader, used instead of `list` when supplied. */
  readListing?: DeliveryListingReader;
}

const fields: ReadonlyArray<readonly [DeliveryMetricOutcome, keyof DeliverySweepTotals]> = [
  ['observed_failures', 'observedFailures'],
  ['accepted_requests', 'acceptedRequests'],
  ['alert_conditions', 'alertConditions'],
  ['unavailable_work', 'unavailableWork'],
];

/** Start after one interval; missed ticks are skipped. Stop drains the active run. */
export function startDeliverySchedule(input: DeliveryScheduleInput): () => Promise<void> {
  let pending: Promise<void> | undefined;
  let stopped = false;
  async function run(): Promise<void> {
    const now = input.clock.now();
    for (const app of ['review', 'planner'] as const) {
      // Restrict the existing sweep to one app to preserve its per-app totals.
      const totals = await sweepDeliveries({
        now,
        list: (requested) => (requested === app ? input.list(requested) : Promise.resolve([])),
        ...(input.readListing
          ? {
              readListing: (requested: App) =>
                requested === app
                  ? input.readListing!(requested)
                  : Promise.resolve({ deliveries: [], complete: true }),
            }
          : {}),
        sink: input.sink,
        readHistory: (requested, deliveryId) => input.readHistory(requested, deliveryId),
        claimAndRedrive: (requested, deliveryId) => input.claimAndRedrive(requested, deliveryId),
        ...(input.notifyAlert ? { notifyAlert: (alert) => input.notifyAlert?.(alert) } : {}),
        baseDelayMs: input.baseDelayMs,
        maxDelayMs: input.maxDelayMs,
      });
      for (const [outcome, field] of fields) {
        try {
          await input.metrics.record(app, outcome, totals[field]);
        } catch {
          // Metrics failures must not prevent the remaining work or future runs.
        }
      }
    }
  }
  const handle = input.clock.setInterval(
    () => {
      if (stopped || pending) return;
      pending = Promise.resolve()
        .then(run)
        .catch(() => {})
        .finally(() => {
          pending = undefined;
        });
    },
    5 * 60 * 1000,
  );
  return async () => {
    if (!stopped) {
      stopped = true;
      input.clock.clearInterval(handle);
    }
    await pending;
  };
}
