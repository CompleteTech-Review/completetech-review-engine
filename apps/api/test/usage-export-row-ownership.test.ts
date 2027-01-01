import { describe, expect, it, vi } from 'vitest';
import { exportBillingUsageCsv, type BillingUsageEvent } from '../src/billing-usage-csv.js';
import {
  exportBillingUsageSnapshotCsv,
  type BillingUsageSnapshotSource,
} from '../src/billing-usage-snapshot.js';

const tenantId = '11111111-1111-1111-1111-111111111111';
const otherTenant = '22222222-2222-2222-2222-222222222222';
const context = { verified: true, billingAdmin: true, tenantId } as const;
const range = { from: '2026-01-01T00:00:00.000Z', to: '2026-02-01T00:00:00.000Z' };
const row = (id: string, units = '1', settledAt = range.from) => ({
  id,
  tenantId,
  repository: 'repo',
  preset: 'standard',
  units,
  settledAt,
});
const snapshotId = 'original';
type Snapshot = Awaited<ReturnType<BillingUsageSnapshotSource['open']>>;

function snapshot(count: number, readPage: Snapshot['readPage']) {
  const close = vi.fn(async () => {});
  const handle = { snapshotId, count, readPage, close };
  const open = vi.fn(async () => handle);
  return { open, handle, close };
}

describe('billing usage row ownership', () => {
  it.each([1, 2, 3, 200])(
    'matches stable CSV bytes with recycled buffers of size %i',
    async (size) => {
      const labels = { repository: '雪,"x"', preset: '=SUM(1)' };
      const rows = [
        row('before', '99', '2025-12-31T23:59:59.999Z'),
        { ...row('start', '9007199254740993'), ...labels },
        row('middle', '7'),
        { ...row('last', '9', '2026-01-31T23:59:59.999Z'), ...labels },
        row('end', '99', range.to),
      ];
      const stable = await exportBillingUsageCsv(context, range, async () => ({
        events: rows,
        nextCursor: null,
      }));
      expect(stable).toStrictEqual({
        status: 'complete',
        csv: new TextEncoder().encode(
          'repository,preset,settled_units\r\n"repo","standard",7\r\n"雪,""x""","\'=SUM(1)",9007199254741002\r\n',
        ),
      });

      const buffer: BillingUsageEvent[] = [];
      const source = snapshot(rows.length, async ({ cursor, limit }) => {
        const offset = Number(cursor ?? 0);
        const page = rows.slice(offset, offset + Math.min(size, limit));
        const events = page.map((event, i) => Object.assign((buffer[i] ??= row('')), event));
        const next = offset + events.length;
        return { snapshotId, events, nextCursor: next < rows.length ? String(next) : null };
      });
      expect(await exportBillingUsageSnapshotCsv(context, range, source)).toStrictEqual(stable);
      expect(source.close).toHaveBeenCalledTimes(1);
    },
  );

  it.each(['direct', 'snapshot'])(
    'reads only the six permitted fields once per %s row',
    async (path) => {
      const original = row('a', '15');
      const reads: string[] = [];
      const event = new Proxy(original, {
        get(target, key) {
          if (typeof key !== 'string' || reads.includes(key)) throw new Error('repeated field');
          reads.push(key);
          return Reflect.get(target, key);
        },
        ownKeys() {
          throw new Error('unexpected enumeration');
        },
      });
      const read = async () => ({ snapshotId, events: [event], nextCursor: null });
      const result =
        path === 'snapshot'
          ? await exportBillingUsageSnapshotCsv(context, range, snapshot(1, read))
          : await exportBillingUsageCsv(context, range, read);
      expect(result).toStrictEqual({
        status: 'complete',
        csv: new TextEncoder().encode(
          'repository,preset,settled_units\r\n"repo","standard",15\r\n',
        ),
      });
      expect(reads.sort()).toEqual(Object.keys(original).sort());
    },
  );

  it.each(['grant', 'period'])('keeps the original %s while open is pending', async (input) => {
    const grant = { ...context };
    const period = { ...range };
    const source = snapshot(1, async () => ({ snapshotId, events: [row('a')], nextCursor: null }));
    const pending = exportBillingUsageSnapshotCsv(grant, period, source);
    if (input === 'grant')
      Object.assign(grant, { tenantId: otherTenant, billingAdmin: false, verified: false });
    else {
      period.from = range.to;
      period.to = '2026-03-01T00:00:00.000Z';
    }
    expect(await pending).toStrictEqual({
      status: 'complete',
      csv: new TextEncoder().encode('repository,preset,settled_units\r\n"repo","standard",1\r\n'),
    });
    expect(source.open).toHaveBeenCalledWith(tenantId);
  });

  it('denies invalid grants before opening a snapshot', async () => {
    const open = vi.fn();
    for (const grant of [
      { ...context, billingAdmin: false },
      { ...context, verified: false },
      { ...context, tenantId: 'invalid' },
    ]) {
      await expect(exportBillingUsageSnapshotCsv(grant as never, range, { open })).rejects.toThrow(
        'unauthorized',
      );
    }
    expect(open).not.toHaveBeenCalled();
  });

  it('continues with the opening identity and count when the handle changes', async () => {
    const first = row('a', '8');
    const source = snapshot(2, async (query) => {
      if (!query.cursor) {
        source.handle.snapshotId = 'changed';
        source.handle.count = 9;
        return { snapshotId, events: [first], nextCursor: 'next' };
      }
      first.units = '1000';
      return { snapshotId: query.snapshotId, events: [row('b')], nextCursor: null };
    });
    expect(await exportBillingUsageSnapshotCsv(context, range, source)).toStrictEqual({
      status: 'complete',
      csv: new TextEncoder().encode('repository,preset,settled_units\r\n"repo","standard",9\r\n'),
    });
    expect(source.close).toHaveBeenCalledTimes(1);
  });

  it.each(['identity', 'count'])(
    'rejects a page that matches only a changed snapshot %s',
    async (field) => {
      const source = snapshot(2, async ({ cursor }) => {
        if (field === 'count') source.handle.count = 1;
        else source.handle.snapshotId = 'replacement';
        return {
          snapshotId: source.handle.snapshotId,
          events: [row(cursor ?? 'a')],
          nextCursor: field === 'count' || cursor ? null : 'b',
        };
      });
      expect(await exportBillingUsageSnapshotCsv(context, range, source)).toStrictEqual({
        status: 'unavailable',
      });
      expect(source.close).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    ['duplicate', row('b', '2', range.to)],
    ['foreign', { ...row('a'), tenantId: otherTenant }],
    ['invalid', row('a', '-1')],
  ] as const)('rejects %s data even if the next read overwrites it', async (_, first) => {
    const source = snapshot(2, async ({ cursor }) => {
      if (!cursor) return { snapshotId, events: [first], nextCursor: 'next' };
      Object.assign(first, row('a'));
      return { snapshotId, events: [row('b')], nextCursor: null };
    });
    expect(await exportBillingUsageSnapshotCsv(context, range, source)).toStrictEqual({
      status: 'unavailable',
    });
    expect(source.close).toHaveBeenCalledTimes(1);
  });

  it('withholds the complete CSV when the final close fails', async () => {
    const read = vi.fn(async () => ({ snapshotId, events: [row('a')], nextCursor: null }));
    const source = snapshot(1, read);
    source.close.mockRejectedValueOnce(new Error('close failed'));
    expect(await exportBillingUsageSnapshotCsv(context, range, source)).toStrictEqual({
      status: 'unavailable',
    });
    expect(read).toHaveBeenCalledTimes(1);
    expect(source.close).toHaveBeenCalledTimes(1);
  });
});
