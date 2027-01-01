import type { App, Delivery } from '@ctr/github-app';

/** Compatible with the bounded GitHub App listDeliveries operation. */
export type DeliveryLister = (app: App) => Promise<Delivery[]>;
/** Internal bounded reader shape, matching the GitHub client's completeness seam. */
export type DeliveryListingReader = (
  app: App,
) => Promise<{ deliveries: Delivery[]; complete: boolean }>;
export type DeliveryObservation = Delivery & { app: App };

/** Implementations must make repeated writes idempotent by (app, id). */
export interface DeliveryStatusSink {
  record(observation: DeliveryObservation): Promise<void>;
}

export interface AppObservationResult {
  read: 'ok' | 'truncated' | 'failed';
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
  return observeDeliveryListings(
    async (app) => ({ deliveries: await list(app), complete: true }),
    sink,
  );
}

/** Observes bounded listings while preserving whether each successful read was complete. */
export async function observeDeliveriesWithCompleteness(
  readListing: DeliveryListingReader,
  sink: DeliveryStatusSink,
): Promise<Record<App, AppObservationResult>> {
  return observeDeliveryListings(readListing, sink);
}

const deliveredAtPattern = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/;

function captureListing(
  app: App,
  listing: unknown,
): { complete: boolean; observations: DeliveryObservation[] } {
  if (!listing || typeof listing !== 'object') {
    throw new Error('Invalid delivery listing');
  }
  const { deliveries, complete } = listing as { deliveries: unknown; complete: unknown };
  if (typeof complete !== 'boolean' || !Array.isArray(deliveries)) {
    throw new Error('Invalid delivery listing');
  }
  const observations: DeliveryObservation[] = [];
  for (let i = 0; i < deliveries.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(deliveries, i)) {
      throw new Error('Sparse delivery listing');
    }
    const item: unknown = deliveries[i];
    if (!item || typeof item !== 'object') {
      throw new Error('Invalid delivery metadata');
    }
    const { id, deliveredAt, statusCode, redelivery } = item as {
      id: unknown;
      deliveredAt: unknown;
      statusCode: unknown;
      redelivery: unknown;
    };
    if (
      typeof id !== 'number' ||
      !Number.isSafeInteger(id) ||
      id < 1 ||
      typeof deliveredAt !== 'string' ||
      !deliveredAtPattern.test(deliveredAt) ||
      !Number.isFinite(Date.parse(deliveredAt)) ||
      typeof statusCode !== 'number' ||
      !Number.isInteger(statusCode) ||
      statusCode < 0 ||
      statusCode > 599 ||
      typeof redelivery !== 'boolean'
    ) {
      throw new Error('Invalid delivery metadata');
    }
    observations.push({ app, id, deliveredAt, statusCode, redelivery });
  }
  return { complete, observations };
}

async function observeDeliveryListings(
  readListing: DeliveryListingReader,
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
    let captured: { complete: boolean; observations: DeliveryObservation[] };
    try {
      captured = captureListing(app, await readListing(app));
    } catch {
      result.read = 'failed';
      return result;
    }
    if (!captured.complete) result.read = 'truncated';

    const { observations } = captured;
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
