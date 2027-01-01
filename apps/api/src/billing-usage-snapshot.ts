import {
  exportBillingUsageCsv,
  requireBillingUsageContext,
  requireBillingUsageRange,
  type BillingUsageContext,
  type BillingUsageEvent,
  type BillingUsageCsvResult,
  type BillingUsageRange,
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
  range: BillingUsageRange,
  source: BillingUsageSnapshotSource,
): Promise<BillingUsageCsvResult> {
  const authorized = requireBillingUsageContext(context);
  const period = requireBillingUsageRange(range);
  try {
    const snapshot = await source.open(authorized.tenantId);
    try {
      const { snapshotId, count } = snapshot;
      if (
        !validSnapshotId(snapshotId) ||
        !Number.isSafeInteger(count) ||
        count < 0 ||
        count > MAX_SNAPSHOT_ROWS ||
        typeof snapshot.readPage !== 'function' ||
        typeof snapshot.close !== 'function'
      )
        return { status: 'unavailable' };

      const events: BillingUsageEvent[] = [];
      const cursors = new Set<string>();
      let cursor: string | undefined;
      while (events.length < count) {
        const limit = Math.min(200, count - events.length);
        const {
          snapshotId: pageId,
          events: rows,
          nextCursor,
        } = await snapshot.readPage({
          snapshotId,
          limit,
          ...(cursor === undefined ? {} : { cursor }),
        });
        if (
          pageId !== snapshotId ||
          !Array.isArray(rows) ||
          rows.length === 0 ||
          rows.length > limit ||
          (nextCursor !== null &&
            (typeof nextCursor !== 'string' ||
              nextCursor.length === 0 ||
              nextCursor.length > 512 ||
              cursors.has(nextCursor)))
        )
          return { status: 'unavailable' };

        // The reader may overwrite its row buffer on the next call.
        for (const { id, tenantId, repository, preset, units, settledAt } of rows) {
          events.push({ id, tenantId, repository, preset, units, settledAt });
        }
        if (nextCursor === null) {
          if (events.length !== count) return { status: 'unavailable' };
          break;
        }
        if (events.length >= count) return { status: 'unavailable' };
        cursor = nextCursor;
        cursors.add(cursor);
      }

      let offset = 0;
      return await exportBillingUsageCsv(authorized, period, async (_tenantId, query) => {
        const page = events.slice(offset, offset + query.limit);
        offset += page.length;
        return { events: page, nextCursor: offset < events.length ? `verified-${offset}` : null };
      });
    } finally {
      await snapshot.close();
    }
  } catch {
    return { status: 'unavailable' };
  }
}
