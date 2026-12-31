import { describe, expect, it, vi } from 'vitest';
import {
  exportBillingUsageSnapshotCsv,
  type BillingUsageSnapshotSource,
} from '../src/billing-usage-snapshot.js';

const tenantId = '11111111-1111-1111-1111-111111111111';
const context = { verified: true as const, billingAdmin: true as const, tenantId };
const range = { from: '2026-01-01T00:00:00.000Z', to: '2026-02-01T00:00:00.000Z' };
const contribution = (id: string, units: string) => ({
  id,
  tenantId,
  repository: 'repo',
  preset: 'standard',
  units,
  settledAt: range.from,
});
const csv = (result: Awaited<ReturnType<typeof exportBillingUsageSnapshotCsv>>) => {
  if (result.status !== 'complete') throw new Error('Expected complete export');
  return new TextDecoder().decode(result.csv);
};

function memorySource(initial: ReturnType<typeof contribution>[], pageSize: number) {
  const current = [...initial];
  let generation = 0;
  const opened: string[] = [];
  const closed = vi.fn();
  const source: BillingUsageSnapshotSource = {
    async open(id) {
      opened.push(id);
      const snapshotId = `snapshot-${++generation}`;
      const rows = [...current];
      return {
        snapshotId,
        count: rows.length,
        async readPage(query) {
          const offset = query.cursor ? Number(query.cursor) : 0;
          const page = rows.slice(offset, offset + Math.min(pageSize, query.limit));
          const next = offset + page.length;
          return {
            snapshotId: query.snapshotId,
            events: page,
            nextCursor: next < rows.length ? String(next) : null,
          };
        },
        async close() {
          closed();
        },
      };
    },
  };
  return {
    source,
    add: (row: ReturnType<typeof contribution>) => {
      current.push(row);
    },
    opened,
    closed,
  };
}

describe('billing usage snapshot export', () => {
  it('holds one snapshot while a settlement arrives and includes it on the next export', async () => {
    const memory = memorySource([contribution('one', '5'), contribution('two', '7')], 1);
    const originalOpen = memory.source.open.bind(memory.source);
    let added = false;
    memory.source.open = async (id) => {
      const snapshot = await originalOpen(id);
      const readPage = snapshot.readPage.bind(snapshot);
      snapshot.readPage = async (query) => {
        const page = await readPage(query);
        if (!added && query.cursor === undefined) {
          memory.add(contribution('late', '11'));
          added = true;
        }
        return page;
      };
      return snapshot;
    };

    expect(csv(await exportBillingUsageSnapshotCsv(context, range, memory.source))).toBe(
      'repository,preset,settled_units\r\n"repo","standard",12\r\n',
    );
    expect(csv(await exportBillingUsageSnapshotCsv(context, range, memory.source))).toBe(
      'repository,preset,settled_units\r\n"repo","standard",23\r\n',
    );
    expect(memory.opened).toEqual([tenantId, tenantId]);
    expect(memory.closed).toHaveBeenCalledTimes(2);
  });

  it('preserves exact totals across source page sizes', async () => {
    const rows = [
      contribution('a', '9007199254740993'),
      contribution('b', '9'),
      contribution('c', '2'),
    ];
    const one = memorySource(rows, 1);
    const two = memorySource(rows, 2);
    const expected = 'repository,preset,settled_units\r\n"repo","standard",9007199254741004\r\n';
    expect(csv(await exportBillingUsageSnapshotCsv(context, range, one.source))).toBe(expected);
    expect(csv(await exportBillingUsageSnapshotCsv(context, range, two.source))).toBe(expected);
  });

  it('denies before opening and closes an opened source on read and close failures', async () => {
    const open = vi.fn();
    const source = { open } as unknown as BillingUsageSnapshotSource;
    await expect(
      exportBillingUsageSnapshotCsv({ ...context, billingAdmin: false } as never, range, source),
    ).rejects.toThrow('unauthorized');
    expect(open).not.toHaveBeenCalled();

    const readFailure: BillingUsageSnapshotSource = {
      async open() {
        return {
          snapshotId: 's',
          count: 1,
          async readPage() {
            throw new Error('failed');
          },
          async close() {},
        };
      },
    };
    expect(await exportBillingUsageSnapshotCsv(context, range, readFailure)).toEqual({
      status: 'unavailable',
    });

    const closeFailure: BillingUsageSnapshotSource = {
      async open() {
        return {
          snapshotId: 's',
          count: 0,
          async readPage() {
            throw new Error('unused');
          },
          async close() {
            throw new Error('failed');
          },
        };
      },
    };
    expect(await exportBillingUsageSnapshotCsv(context, range, closeFailure)).toEqual({
      status: 'unavailable',
    });
  });

  it('rejects snapshot drift, early termination, repeated positions and count mismatches without bytes', async () => {
    const broken = [
      { snapshotId: 'changed', events: [contribution('a', '1')], nextCursor: null },
      { snapshotId: 's', events: [], nextCursor: null },
      { snapshotId: 's', events: [contribution('a', '1')], nextCursor: 'again' },
    ];
    for (const [index, first] of broken.entries()) {
      const source: BillingUsageSnapshotSource = {
        async open() {
          let calls = 0;
          return {
            snapshotId: 's',
            count: index === 1 ? 2 : index === 2 ? 3 : 1,
            async readPage() {
              calls++;
              return calls === 1
                ? first
                : { snapshotId: 's', events: [contribution('b', '1')], nextCursor: 'again' };
            },
            async close() {},
          };
        },
      };
      expect(await exportBillingUsageSnapshotCsv(context, range, source)).toEqual({
        status: 'unavailable',
      });
    }
  });
});
