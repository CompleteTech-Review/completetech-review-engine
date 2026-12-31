import type { App } from '@ctr/github-app';
import {
  sweepDeliveries,
  type DeliverySweepInput,
  type DeliverySweepTotals,
} from './delivery-sweep.js';
import type { DeliveryListingReader, DeliveryStatusSink } from './delivery-observations.js';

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
  const {
    clock,
    metrics,
    sink,
    list,
    readListing,
    readHistory,
    claimAndRedrive,
    notifyAlert,
    baseDelayMs,
    maxDelayMs,
  } = input;
  const now = clock.now.bind(clock);
  const setScheduleInterval = clock.setInterval.bind(clock);
  const clearScheduleInterval = clock.clearInterval.bind(clock);
  const recordMetric = metrics.record.bind(metrics);
  const boundSink: DeliveryStatusSink = { record: sink.record.bind(sink) };
  const boundList = list.bind(input);
  const boundReadListing = readListing ? readListing.bind(input) : undefined;
  const boundReadHistory = readHistory.bind(input);
  const boundClaimAndRedrive = claimAndRedrive.bind(input);
  const boundNotifyAlert = notifyAlert ? notifyAlert.bind(input) : undefined;
  let pending: Promise<void> | undefined;
  let stopped = false;
  async function run(): Promise<void> {
    const timestamp = now();
    for (const app of ['review', 'planner'] as const) {
      // Restrict the existing sweep to one app to preserve its per-app totals.
      const totals = await sweepDeliveries({
        now: timestamp,
        list: (requested) => (requested === app ? boundList(requested) : Promise.resolve([])),
        ...(boundReadListing
          ? {
              readListing: (requested: App) =>
                requested === app
                  ? boundReadListing(requested)
                  : Promise.resolve({ deliveries: [], complete: true }),
            }
          : {}),
        sink: boundSink,
        readHistory: (requested, deliveryId) => boundReadHistory(requested, deliveryId),
        claimAndRedrive: (requested, deliveryId) => boundClaimAndRedrive(requested, deliveryId),
        ...(boundNotifyAlert ? { notifyAlert: (alert) => boundNotifyAlert(alert) } : {}),
        baseDelayMs,
        maxDelayMs,
      });
      for (const [outcome, field] of fields) {
        try {
          await recordMetric(app, outcome, totals[field]);
        } catch {
          // Metrics failures must not prevent the remaining work or future runs.
        }
      }
    }
  }
  const handle = setScheduleInterval(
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
      clearScheduleInterval(handle);
    }
    await pending;
  };
}
