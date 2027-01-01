import { describe, expect, it } from 'vitest';
import {
  compareMigrationForeignKeyDeferralFit,
  type MigrationForeignKeyCycleConstraint,
  type MigrationForeignKeyCycleTable,
} from '../src/migration-foreign-key-deferral-fit.js';

const sources = [{ path: 'migrations/020.sql', line: 7 }];
const table = (name: string): MigrationForeignKeyCycleTable => ({ schema: 'app', table: name });
const fk = (
  from: string,
  name: string,
  to: string,
  opts: Partial<MigrationForeignKeyCycleConstraint> = {},
): MigrationForeignKeyCycleConstraint => ({
  schema: 'app',
  table: from,
  name,
  columns: ['parent_id'],
  columnNullability: ['nonnullable'],
  referencedSchema: 'app',
  referencedTable: to,
  referencedColumns: ['id'],
  deferral: 'not-deferrable',
  columnMapping: 'verified',
  ...opts,
});
const snapshot = (
  tables: string[],
  foreignKeys: MigrationForeignKeyCycleConstraint[],
  complete = true,
) => ({ complete, tables: tables.map(table), foreignKeys });
const compare = (before: ReturnType<typeof snapshot>, after: ReturnType<typeof snapshot>) =>
  compareMigrationForeignKeyDeferralFit({ before, after, sources });

describe('migration foreign key deferral fit', () => {
  it('finds a formerly deferrable edge that makes two separate inserts cyclic', () => {
    const before = snapshot(
      ['a', 'b'],
      [fk('a', 'fk_b', 'b', { deferral: 'deferrable' }), fk('b', 'fk_a', 'a')],
    );
    const after = snapshot(['a', 'b'], [fk('a', 'fk_b', 'b'), fk('b', 'fk_a', 'a')]);
    const result = compare(before, after);
    expect(result.conclusive).toBe(true);
    expect(result.diagnostics).toEqual([
      {
        code: 'immediate-insert-cycle-introduced',
        tables: [table('a'), table('b')],
        witness: [
          {
            schema: 'app',
            table: 'a',
            constraint: 'fk_b',
            referencedSchema: 'app',
            referencedTable: 'b',
          },
          {
            schema: 'app',
            table: 'b',
            constraint: 'fk_a',
            referencedSchema: 'app',
            referencedTable: 'a',
          },
        ],
        sources,
      },
    ]);
  });

  it('does not make a cycle when a nullable foreign key is an insert escape', () => {
    const result = compare(
      snapshot(
        ['a', 'b'],
        [fk('a', 'fk_b', 'b', { deferral: 'deferrable' }), fk('b', 'fk_a', 'a')],
      ),
      snapshot(
        ['a', 'b'],
        [fk('a', 'fk_b', 'b', { columnNullability: ['nullable'] }), fk('b', 'fk_a', 'a')],
      ),
    );
    expect(result.diagnostics).toEqual([]);
  });

  it('keeps parallel constraints distinct and chooses the lexically first unavoidable witness', () => {
    const result = compare(
      snapshot(['a', 'b'], [fk('a', 'old', 'b', { deferral: 'deferrable' }), fk('b', 'back', 'a')]),
      snapshot(
        ['a', 'b'],
        [
          fk('a', 'z_optional', 'b', { deferral: 'deferrable' }),
          fk('a', 'a_required', 'b'),
          fk('b', 'back', 'a'),
        ],
      ),
    );
    expect(result.diagnostics[0]?.witness[0]?.constraint).toBe('a_required');
  });

  it('returns a deterministic closed witness for a three-table cycle', () => {
    const result = compare(
      snapshot(
        ['a', 'b', 'c'],
        [fk('a', 'ab', 'b', { deferral: 'deferrable' }), fk('b', 'bc', 'c'), fk('c', 'ca', 'a')],
      ),
      snapshot(['c', 'a', 'b'], [fk('c', 'ca', 'a'), fk('b', 'bc', 'c'), fk('a', 'ab', 'b')]),
    );
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]?.tables).toEqual([table('a'), table('b'), table('c')]);
    expect(result.diagnostics[0]?.witness.map((edge) => edge.table)).toEqual(['a', 'b', 'c']);
  });

  it('ignores a pre-existing unrelated cycle', () => {
    const common = [fk('x', 'xy', 'y'), fk('y', 'yx', 'x')];
    const result = compare(
      snapshot(
        ['a', 'b', 'x', 'y'],
        [...common, fk('a', 'ab', 'b', { deferral: 'deferrable' }), fk('b', 'ba', 'a')],
      ),
      snapshot(['a', 'b', 'x', 'y'], [...common, fk('a', 'ab', 'b'), fk('b', 'ba', 'a')]),
    );
    expect(result.diagnostics.map((d) => d.tables.map((t) => t.table))).toEqual([['a', 'b']]);
  });

  it('does not infer cycles from incomplete inventories or ambiguous column mappings', () => {
    const complete = snapshot(['a', 'b'], [fk('a', 'ab', 'b'), fk('b', 'ba', 'a')]);
    const incomplete = snapshot(['a', 'b'], complete.foreignKeys, false);
    const ambiguous = snapshot(
      ['a', 'b'],
      [fk('a', 'ab', 'b', { columnMapping: 'ambiguous' }), fk('b', 'ba', 'a')],
    );
    expect(compare(incomplete, complete)).toMatchObject({
      conclusive: false,
      diagnostics: [],
      inconclusive: [{ code: 'incomplete-inventory' }],
    });
    expect(
      compare(
        snapshot(['a', 'b'], [fk('a', 'ab', 'b', { deferral: 'deferrable' }), fk('b', 'ba', 'a')]),
        ambiguous,
      ),
    ).toMatchObject({
      conclusive: false,
      diagnostics: [],
      inconclusive: [{ code: 'ambiguous-column-mapping', side: 'after' }],
    });
  });
});
