import {
  reconcileStripeSubscriptions,
  type LocalSubscriptionState,
  type ProcessorSubscriptionClient,
  type ReconciliationSink,
  type ReconciliationSummary,
} from './billing-reconciliation.js';

/** Hard limits keep a faulty or hostile source from creating an unbounded read. */
export const MAX_SUBSCRIPTION_INVENTORY_PAGES = 1_000;
export const MAX_SUBSCRIPTION_INVENTORY_ROWS = 100_000;

export interface SubscriptionInventoryPage {
  /** Stable identity of the source's consistent snapshot, repeated on every page. */
  readonly snapshotId: string;
  readonly subscriptions: readonly LocalSubscriptionState[];
  /** Null marks the end of pagination. */
  readonly nextCursor: string | null;
  /** True only when the source guarantees the complete requested inventory was read. */
  readonly complete: boolean;
}

export interface SubscriptionInventorySource {
  readPage(cursor: string | undefined, signal?: AbortSignal): Promise<SubscriptionInventoryPage>;
}

/**
 * Reads and validates one complete source snapshot before starting reconciliation. The
 * source is responsible for authorization and for supplying already attributed rows.
 */
export async function reconcileStripeSubscriptionInventory(options: {
  readonly runId: string;
  readonly source: SubscriptionInventorySource;
  readonly processor: ProcessorSubscriptionClient;
  readonly sink: ReconciliationSink;
  readonly signal?: AbortSignal;
}): Promise<ReconciliationSummary> {
  const subscriptions: LocalSubscriptionState[] = [];
  const seenCursors = new Set<string>();
  let cursor: string | undefined;
  let snapshotId: string | undefined;

  for (let pageNumber = 0; pageNumber < MAX_SUBSCRIPTION_INVENTORY_PAGES; pageNumber += 1) {
    options.signal?.throwIfAborted();
    const page = await options.source.readPage(cursor, options.signal);
    options.signal?.throwIfAborted();
    if (
      !page ||
      typeof page.snapshotId !== 'string' ||
      page.snapshotId.length === 0 ||
      page.snapshotId.length > 256 ||
      typeof page.complete !== 'boolean' ||
      !Array.isArray(page.subscriptions) ||
      (page.nextCursor !== null &&
        (typeof page.nextCursor !== 'string' ||
          page.nextCursor.length === 0 ||
          page.nextCursor.length > 2_048))
    )
      throw new Error('Invalid subscription inventory page');
    if (snapshotId === undefined) snapshotId = page.snapshotId;
    else if (page.snapshotId !== snapshotId)
      throw new Error('Subscription inventory snapshot changed');
    if (subscriptions.length + page.subscriptions.length > MAX_SUBSCRIPTION_INVENTORY_ROWS)
      throw new Error('Subscription inventory exceeds row limit');
    subscriptions.push(...page.subscriptions);

    if (page.nextCursor === null) {
      if (!page.complete) throw new Error('Subscription inventory is incomplete');
      options.signal?.throwIfAborted();
      return reconcileStripeSubscriptions({
        runId: options.runId,
        subscriptions,
        processor: options.processor,
        sink: options.sink,
        ...(options.signal ? { signal: options.signal } : {}),
      });
    }
    if (page.complete) throw new Error('Complete subscription inventory has a next cursor');
    if (seenCursors.has(page.nextCursor)) throw new Error('Subscription inventory cursor cycle');
    seenCursors.add(page.nextCursor);
    cursor = page.nextCursor;
  }
  throw new Error('Subscription inventory exceeds page limit');
}
