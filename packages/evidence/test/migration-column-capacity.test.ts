import { describe, expect, it } from 'vitest';
import {
  compareMigrationColumnCapacity,
  type BoundedCharacterColumn,
} from '../src/migration-column-capacity.js';

const col = (
  schema: string,
  table: string,
  column: string,
  length: number | null,
  unit = 'characters',
  family = 'character',
): BoundedCharacterColumn => ({ schema, table, column, length, unit, family });
const source = { path: 'migrations/002.sql', line: 8 };
const input = (before: BoundedCharacterColumn[], after: BoundedCharacterColumn[]) => ({
  before: { complete: true, columns: before },
  after: { complete: true, columns: after },
  sources: [source],
});

describe('migration column capacity', () => {
  it('reports narrowing, while widening and exact equality produce no diagnostic', () => {
    const result = compareMigrationColumnCapacity(
      input(
        [
          col('app', 'users', 'name', 32),
          col('app', 'users', 'bio', 64),
          col('app', 'users', 'tag', 8),
        ],
        [
          col('app', 'users', 'name', 12),
          col('app', 'users', 'bio', 128),
          col('app', 'users', 'tag', 8),
        ],
      ),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'reduced-column-capacity',
        column: { schema: 'app', table: 'users', column: 'name' },
        family: 'character',
        before: { length: 32, unit: 'characters' },
        after: { length: 12, unit: 'characters' },
        sources: [source],
      },
    ]);
    expect(result.provenance.maxEvidenceLevel).toBe('static_tool');
  });

  it('matches schema, table and column identity independently', () => {
    const result = compareMigrationColumnCapacity(
      input(
        [col('one', 'users', 'name', 40), col('two', 'users', 'name', 40)],
        [col('one', 'users', 'name', 20), col('two', 'users', 'name', 60)],
      ),
    );
    expect(result.diagnostics.map((item) => item.column.schema)).toEqual(['one']);
  });

  it('does not compare byte and character limits or different families', () => {
    const result = compareMigrationColumnCapacity(
      input(
        [col('app', 'users', 'bytes', 32, 'bytes'), col('app', 'users', 'national', 32)],
        [
          col('app', 'users', 'bytes', 8),
          col('app', 'users', 'national', 8, 'characters', 'national-character'),
        ],
      ),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'column-capacity-incomparable',
        column: { schema: 'app', table: 'users', column: 'bytes' },
        before: { family: 'character', unit: 'bytes' },
        after: { family: 'character', unit: 'characters' },
        sources: [source],
      },
      {
        code: 'column-capacity-incomparable',
        column: { schema: 'app', table: 'users', column: 'national' },
        before: { family: 'character', unit: 'characters' },
        after: { family: 'national-character', unit: 'characters' },
        sources: [source],
      },
    ]);
  });

  it('exposes unknown limits without guessing', () => {
    expect(
      compareMigrationColumnCapacity(
        input(
          [col('app', 'users', 'a', null), col('app', 'users', 'b', 20)],
          [col('app', 'users', 'a', 5), col('app', 'users', 'b', null)],
        ),
      ).diagnostics,
    ).toEqual([
      {
        code: 'column-capacity-unknown',
        column: { schema: 'app', table: 'users', column: 'a' },
        side: 'before',
        sources: [source],
      },
      {
        code: 'column-capacity-unknown',
        column: { schema: 'app', table: 'users', column: 'b' },
        side: 'after',
        sources: [source],
      },
    ]);
  });

  it('rejects duplicate identities, incomplete inventories and malformed bounds', () => {
    const value = input([col('app', 'users', 'name', 32)], [col('app', 'users', 'name', 16)]);
    expect(() =>
      compareMigrationColumnCapacity(
        input(
          [col('app', 'users', 'name', 32), col('app', 'users', 'name', 64)],
          value.after.columns,
        ),
      ),
    ).toThrow('invalid inventory');
    expect(() =>
      compareMigrationColumnCapacity({ ...value, after: { ...value.after, complete: false } }),
    ).toThrow('incomplete inventory');
    expect(() =>
      compareMigrationColumnCapacity(input([col('app', 'users', 'name', -1)], value.after.columns)),
    ).toThrow('invalid inventory');
  });
});
