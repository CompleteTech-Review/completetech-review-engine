import { describe, expect, it } from 'vitest';
import {
  compareMigrationPartitionBoundaryOwnership,
  type MigrationOwnershipTable,
} from '../src/migration-partition-boundary-ownership.js';

const source = { path: 'migrations/040_repartition.sql', line: 18 };
const part = (id: string, lowerInclusive: number, upperExclusive: number, name?: string) => ({
  id,
  ...(name === undefined ? {} : { name }),
  lowerInclusive,
  upperExclusive,
});
const table = (
  partitions: MigrationOwnershipTable['partitions'],
  partitionKey = 'tenant_id',
): MigrationOwnershipTable => ({
  schema: 'app',
  table: 'events',
  partitionKey,
  partitions,
});
const input = (before: MigrationOwnershipTable[], after: MigrationOwnershipTable[]) => ({
  before: { complete: true, tables: before },
  after: { complete: true, tables: after },
  sources: [source],
});

describe('migration partition boundary ownership', () => {
  it('reports maximal reassigned spans across split and merge layouts', () => {
    const result = compareMigrationPartitionBoundaryOwnership(
      input(
        [table([part('left', -10, 0), part('center', 0, 10), part('right', 10, 20)])],
        [table([part('left', -10, 0), part('merged-a', 0, 5), part('merged-b', 5, 20)])],
      ),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'partition-owner-changed',
        parent: { schema: 'app', table: 'events', partitionKey: 'tenant_id' },
        interval: { lowerInclusive: '0', upperExclusive: '10' },
        previousOwner: 'center',
        nextOwner: 'merged-a',
        sources: [source],
      },
      {
        code: 'partition-owner-changed',
        parent: { schema: 'app', table: 'events', partitionKey: 'tenant_id' },
        interval: { lowerInclusive: '10', upperExclusive: '20' },
        previousOwner: 'right',
        nextOwner: 'merged-b',
        sources: [source],
      },
    ]);
    expect(result.inconclusive).toEqual([]);
  });

  it('does not report untouched adjacent ranges or a display rename with stable identity', () => {
    const result = compareMigrationPartitionBoundaryOwnership(
      input(
        [table([part('a', -10, 0, 'old label'), part('b', 0, 10), part('c', 10, 20)])],
        [table([part('a', -10, 0, 'new label'), part('b', 0, 6), part('c', 6, 20)])],
      ),
    );
    expect(result.diagnostics.map((d) => [d.interval, d.previousOwner, d.nextOwner])).toEqual([
      [{ lowerInclusive: '6', upperExclusive: '10' }, 'b', 'c'],
    ]);
  });

  it('uses exact half-open arithmetic for negative and very large safe endpoints', () => {
    const low = Number.MIN_SAFE_INTEGER,
      high = Number.MAX_SAFE_INTEGER;
    const result = compareMigrationPartitionBoundaryOwnership(
      input(
        [table([part('negative', low, 0), part('positive', 0, high)])],
        [table([part('negative', low, -1234567890123), part('positive', -1234567890123, high)])],
      ),
    );
    expect(result.diagnostics[0]?.interval).toEqual({
      lowerInclusive: '-1234567890123',
      upperExclusive: '0',
    });
  });

  it('normalizes reordered inventories and tables deterministically', () => {
    const before = [table([part('a', 0, 10), part('b', 10, 20)])];
    const after = [table([part('b', 8, 20), part('a', 0, 8)])];
    const first = compareMigrationPartitionBoundaryOwnership(input(before, after));
    const second = compareMigrationPartitionBoundaryOwnership(
      input([...before].reverse(), [...after].reverse()),
    );
    expect(second).toEqual(first);
    expect(first.diagnostics[0]?.interval).toEqual({ lowerInclusive: '8', upperExclusive: '10' });
  });

  it('keeps holes and overlaps inconclusive instead of calling them ownership changes', () => {
    const hole = compareMigrationPartitionBoundaryOwnership(
      input(
        [table([part('a', 0, 10), part('b', 10, 20)])],
        [table([part('a', 0, 8), part('b', 12, 20)])],
      ),
    );
    expect(hole.diagnostics).toEqual([]);
    expect(hole.inconclusive[0]).toMatchObject({
      code: 'inconclusive',
      reason: 'changed-coverage',
    });

    const overlap = compareMigrationPartitionBoundaryOwnership(
      input(
        [table([part('a', 0, 10), part('b', 10, 20)])],
        [table([part('a', 0, 12), part('b', 8, 20)])],
      ),
    );
    expect(overlap.diagnostics).toEqual([]);
    expect(overlap.inconclusive[0]).toMatchObject({
      code: 'inconclusive',
      reason: 'overlapping-ranges',
      side: 'after',
      intervals: [{ lowerInclusive: '8', upperExclusive: '12' }],
    });
  });

  it('rejects ambiguous duplicate stable identities and invalid ranges', () => {
    expect(() =>
      compareMigrationPartitionBoundaryOwnership(
        input([table([part('same', 0, 5), part('same', 5, 10)])], [table([part('same', 0, 10)])]),
      ),
    ).toThrow('invalid partition');
    expect(() =>
      compareMigrationPartitionBoundaryOwnership(input([table([part('bad', 2, 2)])], [table([])])),
    ).toThrow('invalid partition');
  });

  it('returns static_tool provenance and does not mutate caller arrays', () => {
    const beforeParts = [part('a', 0, 10), part('b', 10, 20)];
    const afterParts = [part('a', 0, 8), part('b', 8, 20)];
    const beforeSnapshot = JSON.stringify(beforeParts),
      afterSnapshot = JSON.stringify(afterParts);
    const result = compareMigrationPartitionBoundaryOwnership(
      input([table(beforeParts)], [table(afterParts)]),
    );
    expect(result.provenance).toEqual({
      validatorVersion: '1.0.0',
      maxEvidenceLevel: 'static_tool',
    });
    expect(JSON.stringify(beforeParts)).toBe(beforeSnapshot);
    expect(JSON.stringify(afterParts)).toBe(afterSnapshot);
  });
});
