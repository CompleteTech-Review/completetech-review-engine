import { describe, expect, it } from 'vitest';
import {
  analyzeMigrationForeignKeySetDefault,
  type MigrationForeignKeySetDefaultInput,
  type SetDefaultColumn,
  type SetDefaultForeignKey,
} from '../src/migration-foreign-key-set-default.js';

const fk: SetDefaultForeignKey = {
  schema: 'public',
  table: 'child',
  constraint: 'child_parent_fk',
  columns: ['parent_id', 'tenant_id'],
  referencedSchema: 'public',
  referencedTable: 'parent',
  referencedColumns: ['id', 'tenant_id'],
  onDelete: 'SET DEFAULT',
};
const col = (
  column: string,
  nullable = false,
  effectiveDefault: SetDefaultColumn['effectiveDefault'] = 'null',
): SetDefaultColumn => ({
  schema: 'public',
  table: 'child',
  column,
  nullable,
  effectiveDefault,
});
const parentTable = { schema: 'public', table: 'parent', triggerEffectsKnown: true } as const;
const parentColumns = [
  {
    schema: 'public',
    table: 'parent',
    column: 'id',
    nullable: false,
    effectiveDefault: 'unknown' as const,
  },
  {
    schema: 'public',
    table: 'parent',
    column: 'tenant_id',
    nullable: false,
    effectiveDefault: 'unknown' as const,
  },
];
const base = (): MigrationForeignKeySetDefaultInput => ({
  before: {
    complete: true,
    tables: [{ schema: 'public', table: 'child', triggerEffectsKnown: true }, parentTable],
    columns: [
      ...parentColumns,
      col('parent_id', false, 'non-null'),
      col('tenant_id', false, 'non-null'),
    ],
    foreignKeys: [{ ...fk, onDelete: 'NO ACTION' }],
  },
  after: {
    complete: true,
    tables: [{ schema: 'public', table: 'child', triggerEffectsKnown: true }, parentTable],
    columns: [...parentColumns, col('parent_id'), col('tenant_id', false, 'non-null')],
    foreignKeys: [fk],
  },
  sources: [{ path: 'migrations/004.sql', line: 20 }],
});

describe('migration foreign key SET DEFAULT conflicts', () => {
  it('reports newly conflicting columns for a retained composite key with exact references', () => {
    const input = base();
    const copy = structuredClone(input);
    expect(analyzeMigrationForeignKeySetDefault(input).diagnostics).toEqual([
      {
        code: 'set-default-null-on-non-null-column',
        foreignKey: {
          schema: 'public',
          table: 'child',
          constraint: 'child_parent_fk',
          columns: ['parent_id', 'tenant_id'],
          referencedSchema: 'public',
          referencedTable: 'parent',
          referencedColumns: ['id', 'tenant_id'],
        },
        action: 'ON DELETE SET DEFAULT',
        column: { schema: 'public', table: 'child', column: 'parent_id' },
        before: { nullable: false, effectiveDefault: 'non-null' },
        after: { nullable: false, effectiveDefault: 'null' },
        sources: input.sources,
      },
    ]);
    expect(input).toEqual(copy);
  });

  it('handles changed defaults, changed actions, nullable columns, subset siblings, repairs and reordered input', () => {
    const input = base();
    const defaultChange = analyzeMigrationForeignKeySetDefault(input);
    expect(defaultChange.diagnostics).toHaveLength(1);
    const changedAction = {
      ...input,
      after: { ...input.after, foreignKeys: [{ ...fk, onDelete: 'CASCADE' as const }] },
    };
    expect(analyzeMigrationForeignKeySetDefault(changedAction).diagnostics).toEqual([]);
    const subset = {
      ...input,
      after: { ...input.after, foreignKeys: [{ ...fk, onDeleteColumns: ['tenant_id'] }] },
    };
    expect(analyzeMigrationForeignKeySetDefault(subset).diagnostics).toEqual([]);
    const nullable = {
      ...input,
      after: {
        ...input.after,
        columns: [...parentColumns, col('parent_id', true), col('tenant_id', false, 'non-null')],
      },
    };
    expect(analyzeMigrationForeignKeySetDefault(nullable).diagnostics).toEqual([]);
    const repaired = {
      ...input,
      before: {
        ...input.before,
        foreignKeys: [fk],
        columns: [...parentColumns, col('parent_id'), col('tenant_id', false, 'non-null')],
      },
    };
    expect(analyzeMigrationForeignKeySetDefault(repaired).diagnostics).toEqual([]);
    const reordered = {
      ...input,
      before: { ...input.before, columns: [...input.before.columns].reverse() },
      after: { ...input.after, columns: [...input.after.columns].reverse() },
      sources: [...input.sources].reverse(),
    };
    expect(analyzeMigrationForeignKeySetDefault(reordered)).toEqual(defaultChange);
  });

  it('does not claim definite conflicts for unknown defaults or trigger effects', () => {
    const input = base();
    const unknownDefault = {
      ...input,
      after: {
        ...input.after,
        columns: [
          ...parentColumns,
          col('parent_id', false, 'unknown'),
          col('tenant_id', false, 'non-null'),
        ],
      },
    };
    expect(analyzeMigrationForeignKeySetDefault(unknownDefault).diagnostics).toEqual([]);
    const unknownTriggers = {
      ...input,
      after: {
        ...input.after,
        tables: input.after.tables.map((table) =>
          table.table === 'child' ? { ...table, triggerEffectsKnown: false } : table,
        ),
      },
    };
    expect(analyzeMigrationForeignKeySetDefault(unknownTriggers).diagnostics).toEqual([]);
  });

  it('rejects malformed and incomplete inventories, duplicate identities and invalid subsets', () => {
    const input = base();
    expect(() =>
      analyzeMigrationForeignKeySetDefault({
        ...input,
        after: { ...input.after, complete: false },
      }),
    ).toThrow('incomplete inventory');
    expect(() => analyzeMigrationForeignKeySetDefault({ ...input, sources: [] })).toThrow(
      'invalid input',
    );
    expect(() =>
      analyzeMigrationForeignKeySetDefault({
        ...input,
        after: { ...input.after, columns: [...input.after.columns, input.after.columns[0]!] },
      }),
    ).toThrow('invalid column');
    expect(() =>
      analyzeMigrationForeignKeySetDefault({
        ...input,
        after: {
          ...input.after,
          columns: input.after.columns.filter(
            (entry) => entry.column !== 'tenant_id' || entry.table !== 'parent',
          ),
        },
      }),
    ).toThrow('incomplete foreign key metadata');
    expect(() =>
      analyzeMigrationForeignKeySetDefault({
        ...input,
        after: { ...input.after, foreignKeys: [{ ...fk, onDeleteColumns: ['missing'] }] },
      }),
    ).toThrow('invalid affected columns');
    expect(() =>
      analyzeMigrationForeignKeySetDefault({
        ...input,
        after: { ...input.after, foreignKeys: [{ ...fk, columns: ['x', 'x'] }] },
      }),
    ).toThrow('invalid identity');
  });
});
