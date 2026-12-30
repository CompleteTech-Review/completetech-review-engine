import type { App, Delivery } from '@ctr/github-app';

/** Compatible with the bounded GitHub App listDeliveries operation. */
export type DeliveryLister = (app: App) => Promise<Delivery[]>;
export type DeliveryObservation = Delivery & { app: App };

/** Implementations must make repeated writes idempotent by (app, id). */
export interface DeliveryStatusSink {
  record(observation: DeliveryObservation): Promise<void>;
}

export interface AppObservationResult {
  read: 'ok' | 'failed';
  observed: number;
  recorded: number;
  sinkFailed: number;
  unsuccessful: DeliveryObservation[];
}

/** Reads each app independently. Results describe only the bounded observations returned. */
export async function observeDeliveries(
  list: DeliveryLister,
  sink: DeliveryStatusSink,
): Promise<Record<App, AppObservationResult>> {
  async function observe(app: App): Promise<AppObservationResult> {
    const result: AppObservationResult = {
      read: 'ok',
      observed: 0,
      recorded: 0,
      sinkFailed: 0,
      unsuccessful: [],
    };
    let deliveries: Delivery[];
    try {
      deliveries = await list(app);
    } catch {
      result.read = 'failed';
      return result;
    }

    const observations = deliveries.map(({ id, deliveredAt, statusCode, redelivery }) => ({
      app,
      id,
      deliveredAt,
      statusCode,
      redelivery,
    }));
    result.observed = observations.length;
    result.unsuccessful = observations.filter(
      ({ statusCode }) => statusCode < 200 || statusCode >= 300,
    );

    for (const observation of observations) {
      try {
        await sink.record({ ...observation });
        result.recorded++;
      } catch {
        result.sinkFailed++;
      }
    }
    return result;
  }

  // The existing GitHub client permits only one active listing per process.
  const review = await observe('review');
  const planner = await observe('planner');
  return { review, planner };
}
