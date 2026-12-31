import { describe, expect, it } from 'vitest';
import {
  compareMigrationPartitionOverlaps,
  type PartitionOverlapTable,
} from '../src/migration-partition-overlaps.js';

const source = { path: 'migrations/042_partitions.sql', line: 18 };
const secondSource = { path: 'migrations/043_partitions.sql', line: 7 };

const table = (
  schema: string,
  name: string,
  partitionKeys: readonly string[],
  partitions: PartitionOverlapTable['partitions'],
): PartitionOverlapTable => ({
  schema,
  table: name,
  partitionKeys,
  partitions,
});

const partition = (name: string, lowerInclusive: number, upperExclusive: number) => ({
  name,
  lowerInclusive,
  upperExclusive,
});

const input = (
  before: readonly PartitionOverlapTable[],
  after: readonly PartitionOverlapTable[],
  sources = [source],
) => ({
  before: { complete: true, tables: before },
  after: { complete: true, tables: after },
  sources,
});

describe('migration partition overlaps', () => {
  it('treats adjacent half-open endpoints as non-overlapping', () => {
    const result = compareMigrationPartitionOverlaps(
      input(
        [table('app', 'events', ['id'], [partition('p1', 0, 10), partition('p2', 10, 20)])],
        [
          table(
            'app',
            'events',
            ['id'],
            [partition('p1', 0, 10), partition('p2', 10, 20), partition('p3', 20, 30)],
          ),
        ],
      ),
    );
    expect(result.provenance).toEqual({
      validatorVersion: '1.0.0',
      maxEvidenceLevel: 'static_tool',
    });
    expect(result.diagnostics).toEqual([]);
    expect(result.inconclusive).toEqual([]);
  });

  it('reports a newly nested child partition with exact intersection bounds', () => {
    const result = compareMigrationPartitionOverlaps(
      input(
        [table('app', 'events', ['id'], [partition('outer', -100, 100)])],
        [
          table(
            'app',
            'events',
            ['id'],
            [partition('outer', -100, 100), partition('inner', -5, 5)],
          ),
        ],
      ),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'partition-overlap',
        schema: 'app',
        table: 'events',
        partitionKey: 'id',
        partitions: ['inner', 'outer'],
        intersection: { lowerInclusive: '-5', upperExclusive: '5' },
        sources: [source],
      },
    ]);
    expect(result.inconclusive).toEqual([]);
  });

  it('reports all three newly intersecting pairs for three overlapping children', () => {
    const result = compareMigrationPartitionOverlaps(
      input(
        [table('app', 'events', ['id'], [partition('a', 0, 10)])],
        [
          table(
            'app',
            'events',
            ['id'],
            [partition('c', 5, 15), partition('a', 0, 10), partition('b', 3, 8)],
          ),
        ],
        [secondSource, source],
      ),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'partition-overlap',
        schema: 'app',
        table: 'events',
        partitionKey: 'id',
        partitions: ['a', 'b'],
        intersection: { lowerInclusive: '3', upperExclusive: '8' },
        sources: [source, secondSource],
      },
      {
        code: 'partition-overlap',
        schema: 'app',
        table: 'events',
        partitionKey: 'id',
        partitions: ['b', 'c'],
        intersection: { lowerInclusive: '5', upperExclusive: '8' },
        sources: [source, secondSource],
      },
      {
        code: 'partition-overlap',
        schema: 'app',
        table: 'events',
        partitionKey: 'id',
        partitions: ['a', 'c'],
        intersection: { lowerInclusive: '5', upperExclusive: '10' },
        sources: [source, secondSource],
      },
    ]);
  });

  it('suppresses unchanged historical overlaps and reports only new ones', () => {
    const historical = table(
      'app',
      'events',
      ['id'],
      [partition('a', 0, 10), partition('b', 5, 15)],
    );
    const result = compareMigrationPartitionOverlaps(
      input(
        [historical],
        [
          table(
            'app',
            'events',
            ['id'],
            [partition('a', 0, 10), partition('b', 5, 15), partition('c', 12, 20)],
          ),
        ],
      ),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'partition-overlap',
        schema: 'app',
        table: 'events',
        partitionKey: 'id',
        partitions: ['b', 'c'],
        intersection: { lowerInclusive: '12', upperExclusive: '15' },
        sources: [source],
      },
    ]);
  });

  it('reports changed intersection bounds for an existing overlapping pair', () => {
    const result = compareMigrationPartitionOverlaps(
      input(
        [table('app', 'events', ['id'], [partition('a', 0, 10), partition('b', 8, 15)])],
        [table('app', 'events', ['id'], [partition('a', 0, 10), partition('b', 6, 15)])],
      ),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'partition-overlap',
        schema: 'app',
        table: 'events',
        partitionKey: 'id',
        partitions: ['a', 'b'],
        intersection: { lowerInclusive: '6', upperExclusive: '10' },
        sources: [source],
      },
    ]);
  });

  it('allows equal partition names under different scoped parents without cross-comparing', () => {
    const result = compareMigrationPartitionOverlaps(
      input(
        [],
        [
          table('alpha', 'events', ['id'], [partition('p1', 0, 10)]),
          table('beta', 'events', ['id'], [partition('p1', 0, 10)]),
          table('alpha', 'logs', ['id'], [partition('p1', 0, 10)]),
        ],
      ),
    );
    expect(result.diagnostics).toEqual([]);
    expect(result.inconclusive).toEqual([]);
  });

  it('reports zero diagnostics for a corrected final state', () => {
    const result = compareMigrationPartitionOverlaps(
      input(
        [table('app', 'events', ['id'], [partition('a', 0, 10), partition('b', 5, 15)])],
        [table('app', 'events', ['id'], [partition('a', 0, 10), partition('b', 10, 15)])],
      ),
    );
    expect(result.diagnostics).toEqual([]);
    expect(result.inconclusive).toEqual([]);
  });

  it('reports overlapping siblings on a newly added table', () => {
    const result = compareMigrationPartitionOverlaps(
      input(
        [],
        [table('app', 'new_events', ['id'], [partition('p1', 0, 5), partition('p2', 4, 8)])],
      ),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'partition-overlap',
        schema: 'app',
        table: 'new_events',
        partitionKey: 'id',
        partitions: ['p1', 'p2'],
        intersection: { lowerInclusive: '4', upperExclusive: '5' },
        sources: [source],
      },
    ]);
  });

  it('produces identical output regardless of input ordering', () => {
    const t1 = table('alpha', 'events', ['id'], [partition('z', 2, 6), partition('a', 0, 4)]);
    const t2 = table('beta', 'events', ['id'], [partition('b', 1, 5), partition('a', 0, 3)]);
    const forward = compareMigrationPartitionOverlaps(input([], [t1, t2], [source, secondSource]));
    const reversed = compareMigrationPartitionOverlaps(
      input(
        [],
        [
          { ...t2, partitions: [...t2.partitions].reverse() },
          { ...t1, partitions: [...t1.partitions].reverse() },
        ],
        [secondSource, source],
      ),
    );
    expect(reversed).toEqual(forward);
  });

  it('uses exact safe integer endpoints at both extremes', () => {
    const low = Number.MIN_SAFE_INTEGER;
    const high = Number.MAX_SAFE_INTEGER;
    const result = compareMigrationPartitionOverlaps(
      input(
        [],
        [table('app', 'events', ['id'], [partition('low', low, 0), partition('high', -1, high)])],
      ),
    );
    expect(result.diagnostics[0]?.intersection).toEqual({
      lowerInclusive: '-1',
      upperExclusive: '0',
    });
  });

  it('does not mutate caller input arrays', () => {
    const partitions = [partition('b', 3, 8), partition('a', 0, 5)];
    const tables = [table('app', 'events', ['id'], partitions)];
    const sources = [secondSource, source];
    const snapshot = JSON.stringify({ tables, sources });

    compareMigrationPartitionOverlaps(input([], tables, sources));

    expect(JSON.stringify({ tables, sources })).toBe(snapshot);
  });

  it('handles incomplete inventories conservatively', () => {
    const result = compareMigrationPartitionOverlaps({
      before: { complete: false, tables: [] },
      after: {
        complete: true,
        tables: [table('app', 'events', ['id'], [partition('a', 0, 5), partition('b', 3, 7)])],
      },
      sources: [source],
    });
    expect(result.diagnostics).toEqual([]);
    expect(result.inconclusive).toEqual([{ code: 'inconclusive', reason: 'incomplete-inventory' }]);
  });

  it('handles default, composite, unbounded, and changed partition keys conservatively', () => {
    const result = compareMigrationPartitionOverlaps(
      input(
        [
          table('app', 'key_changed', ['id'], [partition('p1', 0, 10)]),
          table('app', 'had_default', ['id'], [{ name: 'fallback', default: true }]),
        ],
        [
          table('app', 'key_changed', ['event_id'], [partition('p1', 0, 10)]),
          table('app', 'had_default', ['id'], [partition('p1', 0, 10), partition('p2', 5, 15)]),
          table(
            'app',
            'composite',
            ['tenant_id', 'id'],
            [partition('p1', 0, 10), partition('p2', 5, 15)],
          ),
          table(
            'app',
            'unbounded',
            ['id'],
            [{ name: 'p_open', lowerInclusive: null, upperExclusive: 10 }, partition('p2', 5, 15)],
          ),
          table(
            'app',
            'has_default',
            ['id'],
            [partition('p1', 0, 10), { name: 'fallback', default: true }],
          ),
        ],
      ),
    );
    expect(result.diagnostics).toEqual([]);
    expect(result.inconclusive).toEqual([
      {
        code: 'inconclusive',
        reason: 'changed-partition-key',
        schema: 'app',
        table: 'key_changed',
      },
      {
        code: 'inconclusive',
        reason: 'composite-partition-key',
        schema: 'app',
        table: 'composite',
      },
      {
        code: 'inconclusive',
        reason: 'default-partition-unsupported',
        schema: 'app',
        table: 'had_default',
      },
      {
        code: 'inconclusive',
        reason: 'default-partition-unsupported',
        schema: 'app',
        table: 'has_default',
      },
      {
        code: 'inconclusive',
        reason: 'unbounded-partition-unsupported',
        schema: 'app',
        table: 'unbounded',
      },
    ]);
  });

  it('bounds emitted diagnostics when many overlapping pairs exist', () => {
    // 50 mutually overlapping partitions => 1,225 pairs > 1,000 diagnostic limit
    const partitions = Array.from({ length: 50 }, (_, index) =>
      partition(`p${String(index).padStart(2, '0')}`, 0, 100),
    );
    const result = compareMigrationPartitionOverlaps(
      input([], [table('app', 'events', ['id'], partitions)]),
    );
    expect(result.diagnostics).toHaveLength(1000);
    expect(result.inconclusive).toEqual([{ code: 'inconclusive', reason: 'output-limit-reached' }]);
  });

  it('rejects malformed input, invalid intervals, duplicates, and bad sources', () => {
    expect(() => compareMigrationPartitionOverlaps(null as never)).toThrow('invalid input');
    expect(() => compareMigrationPartitionOverlaps(input([], [], []))).toThrow('invalid sources');
    expect(() =>
      compareMigrationPartitionOverlaps(input([], [], [{ path: '../escape.sql', line: 1 }])),
    ).toThrow('invalid source');
    expect(() => compareMigrationPartitionOverlaps(input([], [], [source, source]))).toThrow(
      'invalid source',
    );
    expect(() =>
      compareMigrationPartitionOverlaps(
        input([], [table('app', 'events', [], [partition('p1', 0, 1)])]),
      ),
    ).toThrow('invalid table');
    expect(() =>
      compareMigrationPartitionOverlaps(
        input([], [table('app', 'events', ['id', 'id'], [partition('p1', 0, 1)])]),
      ),
    ).toThrow('invalid table');
    expect(() =>
      compareMigrationPartitionOverlaps(
        input(
          [],
          [table('app', 'events', ['id'], [partition('dup', 0, 1), partition('dup', 1, 2)])],
        ),
      ),
    ).toThrow('invalid partition');
    expect(() =>
      compareMigrationPartitionOverlaps(
        input(
          [],
          [
            table('app', 'events', ['id'], [partition('p1', 0, 1)]),
            table('app', 'events', ['id'], [partition('p2', 1, 2)]),
          ],
        ),
      ),
    ).toThrow('duplicate table');
    expect(() =>
      compareMigrationPartitionOverlaps(
        input([], [table('app', 'events', ['id'], [partition('empty', 5, 5)])]),
      ),
    ).toThrow('invalid range');
    expect(() =>
      compareMigrationPartitionOverlaps(
        input([], [table('app', 'events', ['id'], [partition('reversed', 10, 5)])]),
      ),
    ).toThrow('invalid range');
    expect(() =>
      compareMigrationPartitionOverlaps(
        input([], [table('app', 'events', ['id'], [partition('float', 1.5, 5)])]),
      ),
    ).toThrow('invalid range');
    expect(() =>
      compareMigrationPartitionOverlaps(
        input([], [table('app', 'events', ['id'], [partition('nan', Number.NaN, 5)])]),
      ),
    ).toThrow('invalid range');
    expect(() =>
      compareMigrationPartitionOverlaps(
        input([], [table('app', 'events', ['id'], [{ name: 'missing', upperExclusive: 5 }])]),
      ),
    ).toThrow('invalid range');
    expect(() =>
      compareMigrationPartitionOverlaps(
        input(
          [],
          [
            table(
              'app',
              'events',
              ['id'],
              [{ name: 'bad_unbounded', lowerInclusive: null, upperExclusive: 1.5 }],
            ),
          ],
        ),
      ),
    ).toThrow('invalid range');
    expect(() =>
      compareMigrationPartitionOverlaps(
        input(
          [],
          [
            table(
              'app',
              'events',
              ['id'],
              [
                { name: 'd1', default: true },
                { name: 'd2', default: true },
              ],
            ),
          ],
        ),
      ),
    ).toThrow('invalid default partition');
    expect(() =>
      compareMigrationPartitionOverlaps(
        input(
          [],
          [
            table(
              'app',
              'events',
              ['id'],
              [{ name: 'd1', default: true, lowerInclusive: 0, upperExclusive: 5 }],
            ),
          ],
        ),
      ),
    ).toThrow('invalid default partition');
  });
});
