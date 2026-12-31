import { describe, expect, it } from 'vitest';
import {
  compareMigrationPartitionRouting,
  type MigrationRoutingPartition,
  type PartitionChildIdentity,
  type PartitionRoutingInventory,
} from '../src/migration-partition-routing.js';

const sourceA = { path: 'migrations/030_split.sql', line: 12 };
const sourceB = { path: 'migrations/030_split.sql', line: 27 };

const child = (table: string, schema = 'app'): PartitionChildIdentity => ({ schema, table });

const part = (
  table: string,
  lowerInclusive: number,
  upperExclusive: number,
  schema = 'app',
): MigrationRoutingPartition => ({
  child: child(table, schema),
  lowerInclusive,
  upperExclusive,
});

const inventory = (
  partitions: readonly MigrationRoutingPartition[],
  overrides: Partial<Omit<PartitionRoutingInventory, 'partitions'>> = {},
): PartitionRoutingInventory => ({
  complete: true,
  schema: 'app',
  table: 'events',
  partitionKey: 'tenant_id',
  partitions,
  ...overrides,
});

const input = (
  before: PartitionRoutingInventory,
  after: PartitionRoutingInventory,
  sources = [sourceA],
) => ({ before, after, sources });

describe('migration partition routing', () => {
  it('detects a left shift of an adjacent boundary while overall coverage stays unchanged', () => {
    const result = compareMigrationPartitionRouting(
      input(
        inventory([part('events_p1', 0, 10), part('events_p2', 10, 20)]),
        inventory([part('events_p1', 0, 8), part('events_p2', 8, 20)]),
        [sourceB, sourceA],
      ),
    );
    expect(result.provenance).toEqual({
      validatorVersion: '1.0.0',
      maxEvidenceLevel: 'static_tool',
    });
    expect(result.inconclusive).toEqual([]);
    expect(result.diagnostics).toEqual([
      {
        code: 'partition-reassigned',
        schema: 'app',
        table: 'events',
        partitionKey: 'tenant_id',
        interval: { lowerInclusive: '8', upperExclusive: '10' },
        previousChild: child('events_p1'),
        nextChild: child('events_p2'),
        sources: [sourceA, sourceB],
      },
    ]);
  });

  it('detects a right shift of an adjacent boundary between surviving children', () => {
    const result = compareMigrationPartitionRouting(
      input(
        inventory([part('events_p1', 0, 10), part('events_p2', 10, 20)]),
        inventory([part('events_p1', 0, 14), part('events_p2', 14, 20)]),
      ),
    );
    expect(result.inconclusive).toEqual([]);
    expect(result.diagnostics).toEqual([
      {
        code: 'partition-reassigned',
        schema: 'app',
        table: 'events',
        partitionKey: 'tenant_id',
        interval: { lowerInclusive: '10', upperExclusive: '14' },
        previousChild: child('events_p2'),
        nextChild: child('events_p1'),
        sources: [sourceA],
      },
    ]);
  });

  it('detects multiple shifted boundaries across three surviving child tables', () => {
    const result = compareMigrationPartitionRouting(
      input(
        inventory([part('p1', 0, 10), part('p2', 10, 20), part('p3', 20, 30)]),
        inventory([part('p1', 0, 5), part('p2', 5, 25), part('p3', 25, 30)]),
      ),
    );
    expect(result.inconclusive).toEqual([]);
    expect(result.diagnostics).toEqual([
      {
        code: 'partition-reassigned',
        schema: 'app',
        table: 'events',
        partitionKey: 'tenant_id',
        interval: { lowerInclusive: '5', upperExclusive: '10' },
        previousChild: child('p1'),
        nextChild: child('p2'),
        sources: [sourceA],
      },
      {
        code: 'partition-reassigned',
        schema: 'app',
        table: 'events',
        partitionKey: 'tenant_id',
        interval: { lowerInclusive: '20', upperExclusive: '25' },
        previousChild: child('p3'),
        nextChild: child('p2'),
        sources: [sourceA],
      },
    ]);
  });

  it('handles negative endpoints and exact safe integer bounds', () => {
    const low = Number.MIN_SAFE_INTEGER;
    const high = Number.MAX_SAFE_INTEGER;
    const result = compareMigrationPartitionRouting(
      input(
        inventory([part('neg', low, 0), part('pos', 0, high)]),
        inventory([part('neg', low, -100), part('pos', -100, high)]),
      ),
    );
    expect(result.inconclusive).toEqual([]);
    expect(result.diagnostics).toEqual([
      {
        code: 'partition-reassigned',
        schema: 'app',
        table: 'events',
        partitionKey: 'tenant_id',
        interval: { lowerInclusive: '-100', upperExclusive: '0' },
        previousChild: child('neg'),
        nextChild: child('pos'),
        sources: [sourceA],
      },
    ]);
  });

  it('produces no diagnostics for identical coverage with touching intervals in different input order', () => {
    const before = inventory([part('p3', 10, 20), part('p1', -10, 0), part('p2', 0, 10)]);
    const after = inventory([part('p2', 0, 10), part('p3', 10, 20), part('p1', -10, 0)]);
    const result = compareMigrationPartitionRouting(input(before, after));
    expect(result.diagnostics).toEqual([]);
    expect(result.inconclusive).toEqual([]);
  });

  it('keeps additions outside the old domain and missing coverage distinct from reassignment', () => {
    const result = compareMigrationPartitionRouting(
      input(
        inventory([part('p1', 0, 10), part('p2', 10, 20)]),
        inventory([part('p1', 2, 12), part('p2', 12, 25)]),
      ),
    );
    expect(result.inconclusive).toEqual([]);
    expect(result.diagnostics).toEqual([
      {
        code: 'partition-gap',
        schema: 'app',
        table: 'events',
        partitionKey: 'tenant_id',
        interval: { lowerInclusive: '0', upperExclusive: '2' },
        previousChild: child('p1'),
        sources: [sourceA],
      },
      {
        code: 'partition-reassigned',
        schema: 'app',
        table: 'events',
        partitionKey: 'tenant_id',
        interval: { lowerInclusive: '10', upperExclusive: '12' },
        previousChild: child('p2'),
        nextChild: child('p1'),
        sources: [sourceA],
      },
      {
        code: 'partition-added',
        schema: 'app',
        table: 'events',
        partitionKey: 'tenant_id',
        interval: { lowerInclusive: '20', upperExclusive: '25' },
        nextChild: child('p2'),
        sources: [sourceA],
      },
    ]);
  });

  it('does not treat overlapping partitions as proven reassignment', () => {
    const result = compareMigrationPartitionRouting(
      input(
        inventory([part('p1', 0, 10), part('p2', 10, 20)]),
        inventory([part('p1', 0, 12), part('p2', 8, 20)]),
      ),
    );
    expect(result.diagnostics).toEqual([]);
    expect(result.inconclusive).toEqual([
      {
        code: 'inconclusive',
        reason: 'overlapping-partitions',
        side: 'after',
        schema: 'app',
        table: 'events',
        interval: { lowerInclusive: '8', upperExclusive: '12' },
        children: [child('p1'), child('p2')],
      },
    ]);
  });

  it('keeps default partitions distinct from proven reassignment', () => {
    const result = compareMigrationPartitionRouting(
      input(
        inventory([part('p1', 0, 10), { child: child('p_default'), default: true }]),
        inventory([part('p1', 0, 5), { child: child('p_default'), default: true }]),
      ),
    );
    expect(result.diagnostics).toEqual([]);
    expect(result.inconclusive).toEqual([
      {
        code: 'inconclusive',
        reason: 'default-partition-present',
        side: 'both',
        schema: 'app',
        table: 'events',
      },
    ]);
  });

  it('reports ambiguous duplicate child identities without emitting reassignment diagnostics', () => {
    const result = compareMigrationPartitionRouting(
      input(inventory([part('p1', 0, 10), part('p1', 10, 20)]), inventory([part('p1', 0, 20)])),
    );
    expect(result.diagnostics).toEqual([]);
    expect(result.inconclusive).toEqual([
      {
        code: 'inconclusive',
        reason: 'ambiguous-child-identity',
        side: 'before',
        schema: 'app',
        table: 'events',
        child: child('p1'),
      },
    ]);
  });

  it('distinguishes non-surviving child replacement from surviving-child reassignment', () => {
    const result = compareMigrationPartitionRouting(
      input(inventory([part('p_old', 0, 10)]), inventory([part('p_new', 0, 10)])),
    );
    expect(result.diagnostics).toEqual([]);
    expect(result.inconclusive).toEqual([
      {
        code: 'inconclusive',
        reason: 'non-surviving-child',
        schema: 'app',
        table: 'events',
        interval: { lowerInclusive: '0', upperExclusive: '10' },
        previousChild: child('p_old'),
        nextChild: child('p_new'),
      },
    ]);
  });

  it('treats case-distinct child names as separate surviving identities', () => {
    const result = compareMigrationPartitionRouting(
      input(
        inventory([part('Events_A', 0, 10), part('events_a', 10, 20)]),
        inventory([part('Events_A', 0, 5), part('events_a', 5, 20)]),
      ),
    );
    expect(result.inconclusive).toEqual([]);
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: 'partition-reassigned',
        interval: { lowerInclusive: '5', upperExclusive: '10' },
        previousChild: child('Events_A'),
        nextChild: child('events_a'),
      }),
    ]);
  });

  it('returns inconclusive for incomplete inventories, changed parent, or changed partition key', () => {
    expect(
      compareMigrationPartitionRouting(input(inventory([], { complete: false }), inventory([])))
        .inconclusive,
    ).toEqual([{ code: 'inconclusive', reason: 'incomplete-inventory' }]);

    expect(
      compareMigrationPartitionRouting(input(inventory([]), inventory([], { table: 'events_v2' })))
        .inconclusive,
    ).toEqual([
      {
        code: 'inconclusive',
        reason: 'changed-parent-table',
        schema: 'app',
        table: 'events',
      },
    ]);

    expect(
      compareMigrationPartitionRouting(
        input(inventory([]), inventory([], { partitionKey: 'account_id' })),
      ).inconclusive,
    ).toEqual([
      {
        code: 'inconclusive',
        reason: 'changed-partition-key',
        schema: 'app',
        table: 'events',
      },
    ]);
  });

  it('rejects malformed bounds, multiple defaults, whitespace-padded names, and invalid sources', () => {
    expect(() =>
      compareMigrationPartitionRouting(input(inventory([part('bad', 5, 5)]), inventory([]))),
    ).toThrow('invalid range');
    expect(() =>
      compareMigrationPartitionRouting(
        input(
          inventory([
            { child: child('d1'), default: true },
            { child: child('d2'), default: true },
          ]),
          inventory([]),
        ),
      ),
    ).toThrow('invalid default partition');
    expect(() =>
      compareMigrationPartitionRouting(input(inventory([part(' p1 ', 0, 5)]), inventory([]))),
    ).toThrow('invalid child identity');
    expect(() => compareMigrationPartitionRouting(input(inventory([]), inventory([]), []))).toThrow(
      'invalid sources',
    );
  });

  it('does not mutate caller input arrays', () => {
    const beforeParts = [part('p2', 10, 20), part('p1', 0, 10)];
    const afterParts = [part('p2', 8, 20), part('p1', 0, 8)];
    const sources = [sourceB, sourceA];
    const beforeSnap = JSON.stringify(beforeParts);
    const afterSnap = JSON.stringify(afterParts);
    const sourcesSnap = JSON.stringify(sources);

    compareMigrationPartitionRouting(input(inventory(beforeParts), inventory(afterParts), sources));

    expect(JSON.stringify(beforeParts)).toBe(beforeSnap);
    expect(JSON.stringify(afterParts)).toBe(afterSnap);
    expect(JSON.stringify(sources)).toBe(sourcesSnap);
  });
});
