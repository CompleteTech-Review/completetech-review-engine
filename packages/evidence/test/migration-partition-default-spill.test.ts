import { describe, expect, it } from 'vitest';
import {
  compareMigrationPartitionDefaultSpill,
  type MigrationDefaultSpillPartition,
  type PartitionChildIdentity,
  type PartitionDefaultSpillInventory,
} from '../src/migration-partition-default-spill.js';

const sourceA = { path: 'migrations/042_partitions.sql', line: 10 };
const sourceB = { path: 'migrations/042_partitions.sql', line: 24 };

const child = (table: string, schema = 'app'): PartitionChildIdentity => ({ schema, table });

const part = (
  table: string,
  lowerInclusive: number,
  upperExclusive: number,
  schema = 'app',
): MigrationDefaultSpillPartition => ({
  child: child(table, schema),
  lowerInclusive,
  upperExclusive,
});

const defaultPart = (table: string, schema = 'app'): MigrationDefaultSpillPartition => ({
  child: child(table, schema),
  default: true,
});

const inventory = (
  partitions: readonly MigrationDefaultSpillPartition[],
  overrides: Partial<Omit<PartitionDefaultSpillInventory, 'partitions'>> = {},
): PartitionDefaultSpillInventory => ({
  complete: true,
  schema: 'app',
  table: 'events',
  partitionKey: 'tenant_id',
  partitions,
  ...overrides,
});

const input = (
  before: PartitionDefaultSpillInventory,
  after: PartitionDefaultSpillInventory,
  sources = [sourceA],
) => ({ before, after, sources });

describe('migration partition default spill', () => {
  it('detects newly spilled intervals when an explicit partition shrinks into a default', () => {
    const result = compareMigrationPartitionDefaultSpill(
      input(
        inventory([part('events_p1', 0, 100), defaultPart('events_default')]),
        inventory([part('events_p1', 0, 60), defaultPart('events_default')]),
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
        code: 'partition-default-spill',
        schema: 'app',
        table: 'events',
        partitionKey: 'tenant_id',
        interval: { lowerInclusive: '60', upperExclusive: '100' },
        previousChild: child('events_p1'),
        defaultChild: child('events_default'),
        defaultReplaced: false,
        sources: [sourceA, sourceB],
      },
    ]);
  });

  it('detects spill when an explicit partition disappears and a default is added', () => {
    const result = compareMigrationPartitionDefaultSpill(
      input(
        inventory([part('p1', 0, 10), part('p2', 10, 20)]),
        inventory([part('p1', 0, 10), defaultPart('p_default')]),
      ),
    );
    expect(result.inconclusive).toEqual([]);
    expect(result.diagnostics).toEqual([
      {
        code: 'partition-default-spill',
        schema: 'app',
        table: 'events',
        partitionKey: 'tenant_id',
        interval: { lowerInclusive: '10', upperExclusive: '20' },
        previousChild: child('p2'),
        defaultChild: child('p_default'),
        defaultReplaced: false,
        sources: [sourceA],
      },
    ]);
  });

  it('distinguishes a true gap with no default from a default spill', () => {
    const result = compareMigrationPartitionDefaultSpill(
      input(inventory([part('p1', 0, 20)]), inventory([part('p1', 0, 10)])),
    );
    expect(result.inconclusive).toEqual([]);
    expect(result.diagnostics).toEqual([
      {
        code: 'partition-gap',
        schema: 'app',
        table: 'events',
        partitionKey: 'tenant_id',
        interval: { lowerInclusive: '10', upperExclusive: '20' },
        previousChild: child('p1'),
        sources: [sourceA],
      },
    ]);
  });

  it('emits partition-gap when a prior default is removed and explicit coverage shrinks', () => {
    const result = compareMigrationPartitionDefaultSpill(
      input(inventory([part('p1', 0, 20), defaultPart('d_old')]), inventory([part('p1', 5, 15)])),
    );
    expect(result.inconclusive).toEqual([]);
    expect(result.diagnostics).toEqual([
      {
        code: 'partition-gap',
        schema: 'app',
        table: 'events',
        partitionKey: 'tenant_id',
        interval: { lowerInclusive: '0', upperExclusive: '5' },
        previousChild: child('p1'),
        sources: [sourceA],
      },
      {
        code: 'partition-gap',
        schema: 'app',
        table: 'events',
        partitionKey: 'tenant_id',
        interval: { lowerInclusive: '15', upperExclusive: '20' },
        previousChild: child('p1'),
        sources: [sourceA],
      },
    ]);
  });

  it('emits no diagnostics for a split fully covered by replacement partitions', () => {
    const result = compareMigrationPartitionDefaultSpill(
      input(
        inventory([part('p1', 0, 20), defaultPart('d')]),
        inventory([part('p1_a', 0, 10), part('p1_b', 10, 20), defaultPart('d')]),
      ),
    );
    expect(result.inconclusive).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('handles touching bounds without overlaps or spurious spills', () => {
    const result = compareMigrationPartitionDefaultSpill(
      input(
        inventory([part('p1', 0, 10), part('p2', 10, 20), part('p3', 20, 30), defaultPart('d')]),
        inventory([part('p_merged', 0, 30), defaultPart('d')]),
      ),
    );
    expect(result.inconclusive).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('keeps distinct former partitions separate when touching ranges both spill', () => {
    const result = compareMigrationPartitionDefaultSpill(
      input(
        inventory([part('p1', 0, 10), part('p2', 10, 20), defaultPart('d')]),
        inventory([defaultPart('d')]),
      ),
    );
    expect(result.inconclusive).toEqual([]);
    expect(result.diagnostics).toEqual([
      {
        code: 'partition-default-spill',
        schema: 'app',
        table: 'events',
        partitionKey: 'tenant_id',
        interval: { lowerInclusive: '0', upperExclusive: '10' },
        previousChild: child('p1'),
        defaultChild: child('d'),
        defaultReplaced: false,
        sources: [sourceA],
      },
      {
        code: 'partition-default-spill',
        schema: 'app',
        table: 'events',
        partitionKey: 'tenant_id',
        interval: { lowerInclusive: '10', upperExclusive: '20' },
        previousChild: child('p2'),
        defaultChild: child('d'),
        defaultReplaced: false,
        sources: [sourceA],
      },
    ]);
  });

  it('handles negative keys and full safe-integer spans without enumerating keys', () => {
    const result = compareMigrationPartitionDefaultSpill(
      input(
        inventory([part('all_keys', Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER)]),
        inventory([part('zero_only', 0, 1), defaultPart('d')]),
      ),
    );
    expect(result.inconclusive).toEqual([]);
    expect(result.diagnostics).toEqual([
      {
        code: 'partition-default-spill',
        schema: 'app',
        table: 'events',
        partitionKey: 'tenant_id',
        interval: {
          lowerInclusive: String(Number.MIN_SAFE_INTEGER),
          upperExclusive: '0',
        },
        previousChild: child('all_keys'),
        defaultChild: child('d'),
        defaultReplaced: false,
        sources: [sourceA],
      },
      {
        code: 'partition-default-spill',
        schema: 'app',
        table: 'events',
        partitionKey: 'tenant_id',
        interval: {
          lowerInclusive: '1',
          upperExclusive: String(Number.MAX_SAFE_INTEGER),
        },
        previousChild: child('all_keys'),
        defaultChild: child('d'),
        defaultReplaced: false,
        sources: [sourceA],
      },
    ]);
  });

  it('reports several disjoint holes within one shrunken partition', () => {
    const result = compareMigrationPartitionDefaultSpill(
      input(
        inventory([part('wide', -50, 50), defaultPart('d')]),
        inventory([part('a', -40, -20), part('b', -10, 10), part('c', 30, 40), defaultPart('d')]),
      ),
    );
    expect(result.inconclusive).toEqual([]);
    expect(result.diagnostics.map((d) => d.interval)).toEqual([
      { lowerInclusive: '-50', upperExclusive: '-40' },
      { lowerInclusive: '-20', upperExclusive: '-10' },
      { lowerInclusive: '10', upperExclusive: '30' },
      { lowerInclusive: '40', upperExclusive: '50' },
    ]);
  });

  it('marks default replacement when displaced ranges spill into a different default partition', () => {
    const result = compareMigrationPartitionDefaultSpill(
      input(
        inventory([part('p1', 0, 20), defaultPart('d_old')]),
        inventory([part('p1', 0, 12), defaultPart('d_new')]),
      ),
    );
    expect(result.inconclusive).toEqual([]);
    expect(result.diagnostics).toEqual([
      {
        code: 'partition-default-spill',
        schema: 'app',
        table: 'events',
        partitionKey: 'tenant_id',
        interval: { lowerInclusive: '12', upperExclusive: '20' },
        previousChild: child('p1'),
        defaultChild: child('d_new'),
        defaultReplaced: true,
        sources: [sourceA],
      },
    ]);
  });

  it('emits no spill when only the default partition is replaced and explicit bounds stay identical', () => {
    const result = compareMigrationPartitionDefaultSpill(
      input(
        inventory([part('p1', 0, 20), defaultPart('d_old')]),
        inventory([part('p1', 0, 20), defaultPart('d_new')]),
      ),
    );
    expect(result.inconclusive).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('produces identical results for reordered partitions and sources without mutating inputs', () => {
    const beforeParts = [
      part('p3', 20, 30),
      part('p1', 0, 10),
      defaultPart('d'),
      part('p2', 10, 20),
    ];
    const afterParts = [defaultPart('d'), part('p3', 22, 30), part('p1', 0, 8)];
    const sources = [sourceB, sourceA];
    const beforeSnapshot = structuredClone(beforeParts);
    const afterSnapshot = structuredClone(afterParts);
    const sourcesSnapshot = structuredClone(sources);

    const first = compareMigrationPartitionDefaultSpill(
      input(inventory(beforeParts), inventory(afterParts), sources),
    );
    const second = compareMigrationPartitionDefaultSpill(
      input(
        inventory([...beforeParts].reverse()),
        inventory([...afterParts].reverse()),
        [...sources].reverse(),
      ),
    );
    expect(first).toEqual(second);
    expect(beforeParts).toEqual(beforeSnapshot);
    expect(afterParts).toEqual(afterSnapshot);
    expect(sources).toEqual(sourcesSnapshot);
  });

  it('handles an after partition that spans multiple before partitions', () => {
    const result = compareMigrationPartitionDefaultSpill(
      input(
        inventory([part('p1', 0, 10), part('p2', 10, 20), part('p3', 20, 30), defaultPart('d')]),
        inventory([part('big', 5, 25), defaultPart('d')]),
      ),
    );
    expect(result.inconclusive).toEqual([]);
    expect(result.diagnostics).toEqual([
      {
        code: 'partition-default-spill',
        schema: 'app',
        table: 'events',
        partitionKey: 'tenant_id',
        interval: { lowerInclusive: '0', upperExclusive: '5' },
        previousChild: child('p1'),
        defaultChild: child('d'),
        defaultReplaced: false,
        sources: [sourceA],
      },
      {
        code: 'partition-default-spill',
        schema: 'app',
        table: 'events',
        partitionKey: 'tenant_id',
        interval: { lowerInclusive: '25', upperExclusive: '30' },
        previousChild: child('p3'),
        defaultChild: child('d'),
        defaultReplaced: false,
        sources: [sourceA],
      },
    ]);
  });

  it('returns inconclusive for incomplete inventories', () => {
    const result = compareMigrationPartitionDefaultSpill(
      input(inventory([part('p1', 0, 10)], { complete: false }), inventory([defaultPart('d')])),
    );
    expect(result.diagnostics).toEqual([]);
    expect(result.inconclusive).toEqual([{ code: 'inconclusive', reason: 'incomplete-inventory' }]);
  });

  it('returns inconclusive for changed parent table or partition key', () => {
    const changedParent = compareMigrationPartitionDefaultSpill(
      input(inventory([part('p1', 0, 10)]), inventory([defaultPart('d')], { table: 'events_v2' })),
    );
    expect(changedParent.diagnostics).toEqual([]);
    expect(changedParent.inconclusive).toEqual([
      {
        code: 'inconclusive',
        reason: 'changed-parent-table',
        schema: 'app',
        table: 'events',
      },
    ]);

    const changedKey = compareMigrationPartitionDefaultSpill(
      input(
        inventory([part('p1', 0, 10)]),
        inventory([defaultPart('d')], { partitionKey: 'org_id' }),
      ),
    );
    expect(changedKey.diagnostics).toEqual([]);
    expect(changedKey.inconclusive).toEqual([
      {
        code: 'inconclusive',
        reason: 'changed-partition-key',
        schema: 'app',
        table: 'events',
      },
    ]);
  });

  it('returns inconclusive for overlapping partitions', () => {
    const result = compareMigrationPartitionDefaultSpill(
      input(inventory([part('p1', 0, 15), part('p2', 10, 20)]), inventory([defaultPart('d')])),
    );
    expect(result.diagnostics).toEqual([]);
    expect(result.inconclusive).toEqual([
      {
        code: 'inconclusive',
        reason: 'overlapping-partitions',
        side: 'before',
        schema: 'app',
        table: 'events',
        interval: { lowerInclusive: '10', upperExclusive: '15' },
        children: [child('p1'), child('p2')],
      },
    ]);
  });

  it('returns inconclusive for duplicate child identities and multiple default partitions', () => {
    const duplicateChild = compareMigrationPartitionDefaultSpill(
      input(inventory([part('p1', 0, 10)]), inventory([part('p1', 0, 5), defaultPart('p1')])),
    );
    expect(duplicateChild.diagnostics).toEqual([]);
    expect(duplicateChild.inconclusive).toEqual([
      {
        code: 'inconclusive',
        reason: 'ambiguous-child-identity',
        side: 'after',
        schema: 'app',
        table: 'events',
        child: child('p1'),
      },
    ]);

    const multiDefault = compareMigrationPartitionDefaultSpill(
      input(inventory([part('p1', 0, 10)]), inventory([defaultPart('d1'), defaultPart('d2')])),
    );
    expect(multiDefault.diagnostics).toEqual([]);
    expect(multiDefault.inconclusive).toEqual([
      {
        code: 'inconclusive',
        reason: 'multiple-default-partitions',
        side: 'after',
        schema: 'app',
        table: 'events',
        children: [child('d1'), child('d2')],
      },
    ]);
  });

  it('rejects malformed bounds, default bounds, and invalid sources', () => {
    expect(() =>
      compareMigrationPartitionDefaultSpill(
        input(inventory([part('p1', 10, 10)]), inventory([defaultPart('d')])),
      ),
    ).toThrow('invalid range');

    expect(() =>
      compareMigrationPartitionDefaultSpill(
        input(
          inventory([
            {
              child: child('d'),
              default: true,
              lowerInclusive: 0,
            },
          ]),
          inventory([]),
        ),
      ),
    ).toThrow('invalid default partition');

    expect(() =>
      compareMigrationPartitionDefaultSpill(
        input(inventory([part('p1', 0, 10)]), inventory([]), [{ path: '../secret.sql', line: 1 }]),
      ),
    ).toThrow('invalid source');

    expect(() =>
      compareMigrationPartitionDefaultSpill(
        input(inventory([part('p1', 0, 10)]), inventory([]), []),
      ),
    ).toThrow('invalid sources');
  });
});
