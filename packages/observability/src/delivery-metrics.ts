import type { Meter } from '@opentelemetry/api';

export const DELIVERY_APPS = ['review', 'planner'] as const;
export type DeliveryApp = (typeof DELIVERY_APPS)[number];
export const DELIVERY_OUTCOMES = [
  'observed_failures',
  'accepted_requests',
  'alert_conditions',
  'unavailable_work',
] as const;
export type DeliveryMetricOutcome = (typeof DELIVERY_OUTCOMES)[number];

export interface DeliveryMetricsSink {
  record(app: string, outcome: string, value: number): Promise<void>;
}

/** Records one validated observation per app and outcome without delivery identity. */
export function createDeliveryMetrics(meter: Meter): DeliveryMetricsSink {
  const totals = meter.createHistogram('ctr.delivery.sweep.total', { unit: '{item}' });
  return {
    async record(app, outcome, value) {
      if (
        !DELIVERY_APPS.includes(app as DeliveryApp) ||
        !DELIVERY_OUTCOMES.includes(outcome as DeliveryMetricOutcome) ||
        !Number.isSafeInteger(value) ||
        value < 0
      )
        return;
      try {
        totals.record(value, { app, outcome });
      } catch {
        // Measurement failures must not affect the sweep or expose error text.
      }
    },
  };
}
