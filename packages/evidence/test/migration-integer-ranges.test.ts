import { describe, expect, it } from 'vitest';
import {
  compareMigrationIntegerRanges,
  type IntegerColumn,
  type IntegerColumnIdentity,
} from '../src/migration-integer-ranges.js';

const integer = (
  schema: string,
  table: string,
  column: string,
  signed: boolean,
  bits: number,
): IntegerColumn => ({ schema, table, column, type: 'integer', signed, bits });
const unknown = (schema: string, table: string, column: string): IntegerColumn => ({
  schema,
  table,
  column,
  type: 'unknown',
});
const source = { path: 'migrations/010.sql', line: 8 };
const input = (
  before: readonly IntegerColumn[],
  after: readonly IntegerColumn[],
  renames: readonly { from: IntegerColumnIdentity; to: IntegerColumnIdentity }[] = [],
) => ({
  before: { complete: true, columns: before },
  after: { complete: true, columns: after },
  renames,
  sources: [source],
});

describe('migration integer ranges', () => {
  it('reports signed to unsigned at equal width with exact endpoint strings', () => {
    const column = { schema: 'app', table: 'items', column: 'count' };
    expect(
      compareMigrationIntegerRanges(
        input(
          [integer('app', 'items', 'count', true, 8)],
          [integer('app', 'items', 'count', false, 8)],
        ),
      ).diagnostics,
    ).toEqual([
      {
        code: 'integer-range-loss',
        column,
        before: { min: '-128', max: '127' },
        after: { min: '0', max: '255' },
        sources: [source],
      },
    ]);
  });

  it('uses exact arithmetic for 64-bit ranges and accepts unsigned to wider signed', () => {
    const result = compareMigrationIntegerRanges(
      input(
        [integer('app', 'items', 'safe', false, 32), integer('app', 'items', 'loss', false, 64)],
        [integer('app', 'items', 'safe', true, 64), integer('app', 'items', 'loss', true, 64)],
      ),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'integer-range-loss',
        column: { schema: 'app', table: 'items', column: 'loss' },
        before: { min: '0', max: '18446744073709551615' },
        after: { min: '-9223372036854775808', max: '9223372036854775807' },
        sources: [source],
      },
    ]);
    expect(result.diagnostics.some((item) => item.column.column === 'safe')).toBe(false);
  });

  it('reports narrowing and leaves safe widening and equal ranges quiet', () => {
    const result = compareMigrationIntegerRanges(
      input(
        [
          integer('app', 'items', 'narrow', true, 32),
          integer('app', 'items', 'wide', true, 8),
          integer('app', 'items', 'same', false, 16),
        ],
        [
          integer('app', 'items', 'narrow', true, 16),
          integer('app', 'items', 'wide', true, 32),
          integer('app', 'items', 'same', false, 16),
        ],
      ),
    );
    expect(result.diagnostics.map((item) => item.column.column)).toEqual(['narrow']);
    expect(result.diagnostics[0]?.before).toEqual({ min: '-2147483648', max: '2147483647' });
    expect(result.diagnostics[0]?.after).toEqual({ min: '-32768', max: '32767' });
  });

  it('uses only unambiguous explicit same-table renames', () => {
    const from = integer('app', 'items', 'old_count', true, 32);
    const to = integer('app', 'items', 'count', true, 16);
    expect(
      compareMigrationIntegerRanges(
        input(
          [from],
          [to],
          [
            {
              from: { schema: 'app', table: 'items', column: 'old_count' },
              to: { schema: 'app', table: 'items', column: 'count' },
            },
          ],
        ),
      ).diagnostics[0],
    ).toMatchObject({
      code: 'integer-range-loss',
      column: { schema: 'app', table: 'items', column: 'old_count' },
      renamedTo: { schema: 'app', table: 'items', column: 'count' },
    });
    const oldA = integer('app', 'items', 'a', true, 32);
    const oldB = integer('app', 'items', 'b', true, 32);
    const target = integer('app', 'items', 'target', true, 16);
    expect(() =>
      compareMigrationIntegerRanges(
        input(
          [oldA, oldB],
          [target],
          [
            {
              from: { schema: 'app', table: 'items', column: 'a' },
              to: { schema: 'app', table: 'items', column: 'target' },
            },
            {
              from: { schema: 'app', table: 'items', column: 'b' },
              to: { schema: 'app', table: 'items', column: 'target' },
            },
          ],
        ),
      ),
    ).toThrow('conflicting rename');
  });

  it('marks incomplete snapshots and uncertain retained types inconclusive', () => {
    const uncertain = compareMigrationIntegerRanges(
      input([integer('app', 'items', 'count', true, 32)], [unknown('app', 'items', 'count')]),
    );
    expect(uncertain.diagnostics).toEqual([]);
    expect(uncertain.inconclusive).toEqual([
      {
        code: 'inconclusive',
        reason: 'uncertain-integer-type',
        column: { schema: 'app', table: 'items', column: 'count' },
      },
    ]);
    const incomplete = compareMigrationIntegerRanges({
      ...input([integer('app', 'items', 'count', true, 32)], []),
      after: { complete: false, columns: [] },
    });
    expect(incomplete.diagnostics).toEqual([]);
    expect(incomplete.inconclusive).toEqual([
      { code: 'inconclusive', reason: 'incomplete-inventory' },
    ]);
  });

  it('rejects invalid widths, duplicate identities and incomplete rename endpoints', () => {
    const good = integer('app', 'items', 'count', true, 32);
    expect(() =>
      compareMigrationIntegerRanges(input([{ ...good, bits: 128 } as IntegerColumn], [good])),
    ).toThrow('invalid integer metadata');
    expect(() => compareMigrationIntegerRanges(input([good, good], [good]))).toThrow(
      'invalid inventory',
    );
    expect(() =>
      compareMigrationIntegerRanges(
        input(
          [good],
          [good],
          [
            {
              from: { schema: 'app', table: 'items', column: 'missing' },
              to: { schema: 'app', table: 'items', column: 'count' },
            },
          ],
        ),
      ),
    ).toThrow('conflicting rename');
  });
});
