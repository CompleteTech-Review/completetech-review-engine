import { describe, expect, it, vi } from 'vitest';
import { exportBillingUsageCsv, type BillingUsageEvent } from '../src/billing-usage-csv.js';
import {
  exportBillingUsageSnapshotCsv,
  type BillingUsageSnapshotSource,
} from '../src/billing-usage-snapshot.js';

const tenantId = '11111111-1111-1111-1111-111111111111';
const context = { verified: true as const, billingAdmin: true as const, tenantId };
const validRange = { from: '2026-01-01T00:00:00.000Z', to: '2026-02-01T00:00:00.000Z' };

const contribution = (
  id: string,
  settledAt: string,
  repository = 'repo',
  preset = 'standard',
  units = '1',
): BillingUsageEvent => ({
  id,
  tenantId,
  repository,
  preset,
  units,
  settledAt,
});

function createSpySource(rows: readonly BillingUsageEvent[], pageSize = 2) {
  const close = vi.fn(async () => {});
  const readPage = vi.fn(
    async (query: {
      readonly snapshotId: string;
      readonly limit: number;
      readonly cursor?: string;
    }) => {
      const offset = query.cursor ? Number(query.cursor) : 0;
      const page = rows.slice(offset, offset + Math.min(pageSize, query.limit));
      const next = offset + page.length;
      return {
        snapshotId: query.snapshotId,
        events: page,
        nextCursor: next < rows.length ? String(next) : null,
      };
    },
  );
  const open = vi.fn(async () => ({
    snapshotId: 'snapshot-preflight-1',
    count: rows.length,
    readPage,
    close,
  }));
  const source: BillingUsageSnapshotSource = { open };
  return { source, open, readPage, close };
}

function createDirectReader(rows: readonly BillingUsageEvent[], pageSize = 2) {
  return vi.fn(
    async (_tenant: string, query: { readonly limit: number; readonly cursor?: string }) => {
      const offset = query.cursor ? Number(query.cursor) : 0;
      const page = rows.slice(offset, offset + Math.min(pageSize, query.limit));
      const next = offset + page.length;
      return {
        events: page,
        nextCursor: next < rows.length ? String(next) : null,
      };
    },
  );
}

describe('billing export period preflight', () => {
  const impossibleCalendarRanges = [
    [
      'non-leap February 29 in from',
      { from: '2026-02-29T00:00:00.000Z', to: '2026-03-01T00:00:00.000Z' },
    ],
    [
      'non-leap February 29 in to',
      { from: '2026-02-01T00:00:00.000Z', to: '2026-02-29T00:00:00.000Z' },
    ],
    ['April 31 in to', { from: '2026-04-01T00:00:00.000Z', to: '2026-04-31T00:00:00.000Z' }],
    ['February 30 in from', { from: '2024-02-30T00:00:00.000Z', to: '2024-03-01T00:00:00.000Z' }],
    ['month 13 in from', { from: '2026-13-01T00:00:00.000Z', to: '2027-01-01T00:00:00.000Z' }],
    ['day 00 in from', { from: '2026-01-00T00:00:00.000Z', to: '2026-02-01T00:00:00.000Z' }],
    ['hour 24 in to', { from: '2026-01-01T00:00:00.000Z', to: '2026-01-01T24:00:00.000Z' }],
    ['leap second 60 in to', { from: '2026-01-01T00:00:00.000Z', to: '2026-01-01T00:00:60.000Z' }],
  ] as const;

  it.each(impossibleCalendarRanges)(
    'rejects impossible calendar date (%s) before opening or reading',
    async (_label, badRange) => {
      const { source, open, readPage, close } = createSpySource([
        contribution('row-1', '2026-02-15T00:00:00.000Z'),
      ]);
      const read = createDirectReader([contribution('row-1', '2026-02-15T00:00:00.000Z')]);

      await expect(exportBillingUsageCsv(context, badRange, read)).rejects.toThrow(
        'Invalid billing usage export',
      );
      await expect(exportBillingUsageSnapshotCsv(context, badRange, source)).rejects.toThrow(
        'Invalid billing usage export',
      );

      expect(read).not.toHaveBeenCalled();
      expect(open).not.toHaveBeenCalled();
      expect(readPage).not.toHaveBeenCalled();
      expect(close).not.toHaveBeenCalled();
    },
  );

  const equalAndInvertedRanges = [
    ['equal endpoints', { from: '2026-01-01T00:00:00.000Z', to: '2026-01-01T00:00:00.000Z' }],
    ['inverted by one month', { from: '2026-02-01T00:00:00.000Z', to: '2026-01-01T00:00:00.000Z' }],
    [
      'inverted by one millisecond',
      { from: '2026-01-01T00:00:00.001Z', to: '2026-01-01T00:00:00.000Z' },
    ],
  ] as const;

  it.each(equalAndInvertedRanges)(
    'rejects %s before opening or reading',
    async (_label, badRange) => {
      const { source, open, readPage, close } = createSpySource([
        contribution('row-1', validRange.from),
      ]);
      const read = createDirectReader([contribution('row-1', validRange.from)]);

      await expect(exportBillingUsageCsv(context, badRange, read)).rejects.toThrow(
        'Invalid billing usage export',
      );
      await expect(exportBillingUsageSnapshotCsv(context, badRange, source)).rejects.toThrow(
        'Invalid billing usage export',
      );

      expect(read).not.toHaveBeenCalled();
      expect(open).not.toHaveBeenCalled();
      expect(readPage).not.toHaveBeenCalled();
      expect(close).not.toHaveBeenCalled();
    },
  );

  const noncanonicalRanges = [
    ['missing milliseconds in from', { from: '2026-01-01T00:00:00Z', to: validRange.to }],
    ['missing milliseconds in to', { from: validRange.from, to: '2026-02-01T00:00:00Z' }],
    ['one-digit fractional seconds', { from: '2026-01-01T00:00:00.0Z', to: validRange.to }],
    ['four-digit fractional seconds', { from: validRange.from, to: '2026-02-01T00:00:00.0000Z' }],
    ['explicit +00:00 offset', { from: '2026-01-01T00:00:00.000+00:00', to: validRange.to }],
    ['explicit -00:00 offset', { from: validRange.from, to: '2026-02-01T00:00:00.000-00:00' }],
    ['non-UTC offset', { from: '2026-01-01T01:00:00.000+01:00', to: validRange.to }],
    ['lowercase t separator', { from: '2026-01-01t00:00:00.000Z', to: validRange.to }],
    ['lowercase z suffix', { from: validRange.from, to: '2026-02-01T00:00:00.000z' }],
    ['space separator', { from: '2026-01-01 00:00:00.000Z', to: validRange.to }],
    ['date-only string', { from: '2026-01-01', to: validRange.to }],
    ['leading whitespace', { from: ' 2026-01-01T00:00:00.000Z', to: validRange.to }],
    ['trailing newline', { from: validRange.from, to: '2026-02-01T00:00:00.000Z\n' }],
    ['expanded six-digit year', { from: '+002026-01-01T00:00:00.000Z', to: validRange.to }],
    ['null range', null as never],
    ['undefined range', undefined as never],
    [
      'numeric endpoints',
      { from: Date.parse(validRange.from), to: Date.parse(validRange.to) } as never,
    ],
  ] as const;

  it.each(noncanonicalRanges)(
    'rejects noncanonical timestamp or malformed range (%s) before opening or reading',
    async (_label, badRange) => {
      const { source, open, readPage, close } = createSpySource([
        contribution('row-1', validRange.from),
      ]);
      const read = createDirectReader([contribution('row-1', validRange.from)]);

      await expect(exportBillingUsageCsv(context, badRange, read)).rejects.toThrow(
        'Invalid billing usage export',
      );
      await expect(exportBillingUsageSnapshotCsv(context, badRange, source)).rejects.toThrow(
        'Invalid billing usage export',
      );

      expect(read).not.toHaveBeenCalled();
      expect(open).not.toHaveBeenCalled();
      expect(readPage).not.toHaveBeenCalled();
      expect(close).not.toHaveBeenCalled();
    },
  );

  it('preserves authorization precedence when both context and range are invalid', async () => {
    const badRange = { from: '2026-02-29T00:00:00.000Z', to: '2026-01-01T00:00:00.000Z' };
    const { source, open, readPage, close } = createSpySource([]);
    const read = vi.fn();

    for (const unauthorized of [
      null,
      { ...context, verified: false },
      { ...context, billingAdmin: false },
      { ...context, tenantId: 'not-a-uuid' },
    ]) {
      await expect(exportBillingUsageCsv(unauthorized as never, badRange, read)).rejects.toThrow(
        'Billing usage export unauthorized',
      );
      await expect(
        exportBillingUsageSnapshotCsv(unauthorized as never, badRange, source),
      ).rejects.toThrow('Billing usage export unauthorized');
    }

    expect(read).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    expect(readPage).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
  });

  it('snapshots the range once and ignores mutations while open is pending', async () => {
    const rows = [
      contribution('in-jan', '2026-01-15T12:00:00.000Z', 'repo-a', 'fast', '4'),
      contribution('in-feb', '2026-02-15T12:00:00.000Z', 'repo-b', 'deep', '9'),
    ];
    const direct = await exportBillingUsageCsv(context, validRange, createDirectReader(rows, 1));

    for (const mutation of [
      { from: '2026-02-01T00:00:00.000Z', to: '2026-03-01T00:00:00.000Z' },
      { from: '2026-02-29T00:00:00.000Z', to: '2026-01-01T00:00:00.000Z' },
    ]) {
      const mutableRange = { ...validRange };
      let releaseOpen!: () => void;
      const openGate = new Promise<void>((resolve) => {
        releaseOpen = resolve;
      });
      const close = vi.fn(async () => {});
      const open = vi.fn(async () => {
        await openGate;
        return {
          snapshotId: 'snap-pending',
          count: rows.length,
          async readPage({
            cursor,
          }: {
            readonly snapshotId: string;
            readonly limit: number;
            readonly cursor?: string;
          }) {
            const index = cursor ? Number(cursor) : 0;
            return {
              snapshotId: 'snap-pending',
              events: [rows[index]!],
              nextCursor: index + 1 < rows.length ? String(index + 1) : null,
            };
          },
          close,
        };
      });

      const pending = exportBillingUsageSnapshotCsv(context, mutableRange, { open });
      expect(open).toHaveBeenCalledTimes(1);
      expect(open).toHaveBeenCalledWith(tenantId);

      // Mutate caller-owned range while open is still pending.
      mutableRange.from = mutation.from;
      mutableRange.to = mutation.to;
      releaseOpen();

      const snapshotResult = await pending;
      expect(snapshotResult).toStrictEqual(direct);
      expect(close).toHaveBeenCalledTimes(1);
    }
  });

  it('reads each range endpoint at most once in both direct and snapshot exports', async () => {
    const rows = [contribution('row-1', validRange.from, 'repo-a', 'standard', '6')];
    const direct = await exportBillingUsageCsv(context, validRange, createDirectReader(rows));

    for (const path of ['direct', 'snapshot'] as const) {
      const counts = { from: 0, to: 0 };
      const singleReadRange = {
        get from() {
          counts.from++;
          if (counts.from > 1) return '2026-02-29T00:00:00.000Z';
          return validRange.from;
        },
        get to() {
          counts.to++;
          if (counts.to > 1) return '2026-01-01T00:00:00.000Z';
          return validRange.to;
        },
      };

      const result =
        path === 'direct'
          ? await exportBillingUsageCsv(context, singleReadRange, createDirectReader(rows))
          : await exportBillingUsageSnapshotCsv(
              context,
              singleReadRange,
              createSpySource(rows, 1).source,
            );

      expect(result).toStrictEqual(direct);
      expect(counts).toEqual({ from: 1, to: 1 });
    }
  });

  it('matches direct CSV export byte-for-byte on valid half-open boundary rows', async () => {
    const leapWindow = {
      from: '2024-02-29T00:00:00.000Z',
      to: '2024-03-01T00:00:00.000Z',
    };
    const rows: BillingUsageEvent[] = [
      contribution('before-by-1ms', '2024-02-28T23:59:59.999Z', 'repo-a', 'standard', '100'),
      contribution(
        'at-from-inclusive',
        '2024-02-29T00:00:00.000Z',
        'repo-a',
        'standard',
        '9007199254740993',
      ),
      contribution('inside-midday', '2024-02-29T12:34:56.789Z', 'repo-b', '=SUM(1)', '5'),
      contribution('before-to-by-1ms', '2024-02-29T23:59:59.999Z', 'repo-a', 'standard', '7'),
      contribution('at-to-exclusive', '2024-03-01T00:00:00.000Z', 'repo-a', 'standard', '200'),
      contribution('after-to-by-1ms', '2024-03-01T00:00:00.001Z', 'repo-b', '=SUM(1)', '300'),
    ];

    const direct = await exportBillingUsageCsv(context, leapWindow, createDirectReader(rows, 2));
    const { source, open, close } = createSpySource(rows, 2);
    const snapshot = await exportBillingUsageSnapshotCsv(context, leapWindow, source);

    expect(snapshot).toStrictEqual(direct);
    expect(snapshot.status).toBe('complete');
    if (snapshot.status === 'complete') {
      expect(new TextDecoder().decode(snapshot.csv)).toBe(
        'repository,preset,settled_units\r\n"repo-a","standard",9007199254741000\r\n"repo-b","\'=SUM(1)",5\r\n',
      );
    }
    expect(open).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('matches direct CSV export on a minimal 1ms half-open window', async () => {
    const oneMsWindow = {
      from: '2026-01-01T00:00:00.000Z',
      to: '2026-01-01T00:00:00.001Z',
    };
    const rows: BillingUsageEvent[] = [
      contribution('before', '2025-12-31T23:59:59.999Z', 'repo', 'standard', '10'),
      contribution('exact-from', '2026-01-01T00:00:00.000Z', 'repo', 'standard', '3'),
      contribution('exact-to', '2026-01-01T00:00:00.001Z', 'repo', 'standard', '20'),
    ];

    const direct = await exportBillingUsageCsv(context, oneMsWindow, createDirectReader(rows, 1));
    const { source, close } = createSpySource(rows, 1);
    const snapshot = await exportBillingUsageSnapshotCsv(context, oneMsWindow, source);

    expect(snapshot).toStrictEqual(direct);
    expect(snapshot.status).toBe('complete');
    if (snapshot.status === 'complete') {
      expect(new TextDecoder().decode(snapshot.csv)).toBe(
        'repository,preset,settled_units\r\n"repo","standard",3\r\n',
      );
    }
    expect(close).toHaveBeenCalledTimes(1);
  });
});
