import { describe, expect, it } from 'vitest';
import {
  compareMigrationPartitionGaps,
  type PartitionTable,
} from '../src/migration-partition-gaps.js';

const source = { path: 'migrations/020.sql', line: 14 };
const table = (key: string, partitions: PartitionTable['partitions']): PartitionTable => ({
  schema: 'app',
  table: 'events',
  partitionKey: key,
  partitions,
});
const partition = (name: string, lowerInclusive: number, upperExclusive: number) => ({
  name,
  lowerInclusive,
  upperExclusive,
});
const input = (before: PartitionTable[], after: PartitionTable[]) => ({
  before: { complete: true, tables: before },
  after: { complete: true, tables: after },
  sources: [source],
});

describe('migration partition gaps', () => {
  it('reports a one-value hole across contiguous and renamed partitions', () => {
    const result = compareMigrationPartitionGaps(
      input(
        [table('id', [partition('old', -3, 5)])],
        [table('id', [partition('left', -3, 1), partition('right', 2, 5)])],
      ),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'partition-gap',
        schema: 'app',
        table: 'events',
        partitionKey: 'id',
        lostRange: { lowerInclusive: '1', upperExclusive: '2' },
        sources: [source],
      },
    ]);
  });

  it('reports removed outer ranges and merges destinations across partition splits', () => {
    const result = compareMigrationPartitionGaps(
      input(
        [table('id', [partition('all', -10, 11)])],
        [table('id', [partition('a', -5, 0), partition('b', 0, 11)])],
      ),
    );
    expect(result.diagnostics).toEqual([
      expect.objectContaining({ lostRange: { lowerInclusive: '-10', upperExclusive: '-5' } }),
    ]);
  });

  it('treats an explicit default destination as covering all values', () => {
    const result = compareMigrationPartitionGaps(
      input(
        [table('id', [partition('old', -10, 11)])],
        [table('id', [{ name: 'fallback', default: true }])],
      ),
    );
    expect(result.diagnostics).toEqual([]);
    expect(result.inconclusive).toEqual([]);
  });

  it('marks changed partition keys inconclusive', () => {
    const result = compareMigrationPartitionGaps(
      input(
        [table('id', [partition('old', 0, 10)])],
        [table('event_id', [partition('new', 0, 10)])],
      ),
    );
    expect(result.diagnostics).toEqual([]);
    expect(result.inconclusive).toEqual([
      { code: 'inconclusive', reason: 'changed-partition-key', schema: 'app', table: 'events' },
    ]);
  });

  it('uses exact safe integer endpoints at both extremes', () => {
    const low = Number.MIN_SAFE_INTEGER;
    const high = Number.MAX_SAFE_INTEGER;
    const result = compareMigrationPartitionGaps(
      input(
        [table('id', [partition('old', low, high)])],
        [table('id', [partition('left', low, -1), partition('right', 0, high)])],
      ),
    );
    expect(result.diagnostics[0]?.lostRange).toEqual({
      lowerInclusive: '-1',
      upperExclusive: '0',
    });
  });

  it('rejects overlaps, invalid bounds, and duplicate defaults', () => {
    expect(() =>
      compareMigrationPartitionGaps(
        input([table('id', [partition('a', 0, 4), partition('b', 3, 5)])], []),
      ),
    ).toThrow('overlapping ranges');
    expect(() =>
      compareMigrationPartitionGaps(input([table('id', [partition('bad', 2, 2)])], [])),
    ).toThrow('invalid range');
    expect(() =>
      compareMigrationPartitionGaps(
        input(
          [
            table('id', [
              { name: 'a', default: true },
              { name: 'b', default: true },
            ]),
          ],
          [],
        ),
      ),
    ).toThrow('invalid default partition');
  });
});
