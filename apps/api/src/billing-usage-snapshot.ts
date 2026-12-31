import {
  exportBillingUsageCsv,
  type BillingUsageContext,
  type BillingUsageEvent,
  type BillingUsageCsvResult,
} from './billing-usage-csv.js';

export interface BillingUsageSnapshotPage {
  readonly snapshotId: string;
  readonly events: readonly BillingUsageEvent[];
  readonly nextCursor: string | null;
}

/** Trusted local source of attributed, settled contributions for one tenant. */
export interface BillingUsageSnapshotSource {
  open(tenantId: string): Promise<{
    readonly snapshotId: string;
    readonly count: number;
    readPage(query: {
      readonly snapshotId: string;
      readonly limit: number;
      readonly cursor?: string;
    }): Promise<BillingUsageSnapshotPage>;
    close(): Promise<void>;
  }>;
}

const MAX_SNAPSHOT_ROWS = 10_000;
const validSnapshotId = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 512;

/** Reads and verifies one complete snapshot before exporting any CSV bytes. */
export async function exportBillingUsageSnapshotCsv(
  context: BillingUsageContext,
  range: { readonly from: string; readonly to: string },
  source: BillingUsageSnapshotSource,
): Promise<BillingUsageCsvResult> {
  const tenantId = context?.tenantId;
  if (
    context?.verified !== true ||
    context.billingAdmin !== true ||
    typeof tenantId !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(tenantId)
  )
    throw new Error('Billing usage export unauthorized');

  let openedSnapshot: Awaited<ReturnType<BillingUsageSnapshotSource['open']>>;
  try {
    openedSnapshot = await source.open(tenantId);
  } catch {
    return { status: 'unavailable' };
  }
  const snapshot = openedSnapshot;

  const result = await (async (): Promise<BillingUsageCsvResult> => {
    try {
      if (
        !snapshot ||
        !validSnapshotId(snapshot.snapshotId) ||
        !Number.isSafeInteger(snapshot.count) ||
        snapshot.count < 0 ||
        snapshot.count > MAX_SNAPSHOT_ROWS ||
        typeof snapshot.readPage !== 'function' ||
        typeof snapshot.close !== 'function'
      )
        return { status: 'unavailable' };

      const events: BillingUsageEvent[] = [];
      const cursors = new Set<string>();
      let cursor: string | undefined;
      for (;;) {
        const limit = Math.min(200, snapshot.count - events.length);
        if (limit === 0) {
          if (events.length !== snapshot.count) return { status: 'unavailable' };
          break;
        }
        const page = await snapshot.readPage({
          snapshotId: snapshot.snapshotId,
          limit,
          ...(cursor === undefined ? {} : { cursor }),
        });
        if (
          !page ||
          page.snapshotId !== snapshot.snapshotId ||
          !Array.isArray(page.events) ||
          page.events.length === 0 ||
          page.events.length > limit ||
          (page.nextCursor !== null &&
            (typeof page.nextCursor !== 'string' ||
              page.nextCursor.length === 0 ||
              page.nextCursor.length > 512 ||
              cursors.has(page.nextCursor)))
        )
          return { status: 'unavailable' };
        events.push(...page.events);
        if (events.length > snapshot.count) return { status: 'unavailable' };
        if (page.nextCursor === null) {
          if (events.length !== snapshot.count) return { status: 'unavailable' };
          break;
        }
        if (events.length === snapshot.count) return { status: 'unavailable' };
        cursor = page.nextCursor;
        cursors.add(cursor);
      }

      let offset = 0;
      return await exportBillingUsageCsv(context, range, async (_tenantId, query) => {
        const page = events.slice(offset, offset + query.limit);
        offset += page.length;
        return { events: page, nextCursor: offset < events.length ? `verified-${offset}` : null };
      });
    } catch {
      return { status: 'unavailable' };
    }
  })();
  try {
    await snapshot.close();
  } catch {
    return { status: 'unavailable' };
  }
  return result;
}
