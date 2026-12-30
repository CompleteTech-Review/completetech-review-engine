import { describe, expect, it } from 'vitest';
import {
  compareMigrationForeignKeySetNull,
  type ForeignKeySetNullDefinition,
} from '../src/migration-foreign-key-set-null.js';

const source = { path: 'migrations/009.sql', line: 20 };
const fk = (overrides: Partial<ForeignKeySetNullDefinition> = {}): ForeignKeySetNullDefinition => ({
  schema: 'sales',
  table: 'orders',
  constraint: 'orders_customer_fk',
  columns: ['tenant_id', 'customer_id'],
  referencedSchema: 'crm',
  referencedTable: 'customers',
  referencedColumns: ['tenant_id', 'id'],
  onDelete: 'NO ACTION',
  onUpdate: 'NO ACTION',
  ...overrides,
});
type MutableInventory = {
  complete: boolean;
  columnsComplete: boolean;
  foreignKeys: ForeignKeySetNullDefinition[];
  columns: Array<{ schema: string; table: string; column: string; nullable: boolean | 'unknown' }>;
};
type MutableInput = {
  before: MutableInventory;
  after: MutableInventory;
  sources: (typeof source)[];
};
const base = (): MutableInput => ({
  before: {
    complete: true,
    columnsComplete: true,
    foreignKeys: [fk()],
    columns: [
      { schema: 'sales', table: 'orders', column: 'tenant_id', nullable: true },
      { schema: 'sales', table: 'orders', column: 'customer_id', nullable: true },
    ],
  },
  after: {
    complete: true,
    columnsComplete: true,
    foreignKeys: [fk({ onDelete: 'SET NULL' })],
    columns: [
      { schema: 'sales', table: 'orders', column: 'tenant_id', nullable: true },
      { schema: 'sales', table: 'orders', column: 'customer_id', nullable: false },
    ],
  },
  sources: [source],
});

describe('migration foreign key SET NULL compatibility', () => {
  it('reports action changes and tightened nullability as potential conflicts', () => {
    expect(compareMigrationForeignKeySetNull(base()).diagnostics).toEqual([
      {
        code: 'potential-set-null-conflict',
        operation: 'delete',
        foreignKey: fk({ onDelete: 'SET NULL' }),
        affectedColumns: ['customer_id'],
        sources: [source],
      },
    ]);
    const input = base();
    input.before.foreignKeys = [fk({ onDelete: 'SET NULL' })];
    input.after.foreignKeys = [fk({ onDelete: 'SET NULL' })];
    input.before.columns[1]!.nullable = true;
    input.after.columns[1]!.nullable = false;
    expect(compareMigrationForeignKeySetNull(input).diagnostics[0]).toMatchObject({
      code: 'potential-set-null-conflict',
      operation: 'delete',
      affectedColumns: ['customer_id'],
    });
  });

  it('honors explicit affected subsets and ignores required columns outside the subset', () => {
    const input = base();
    const subset = fk({ onDelete: 'SET NULL', onDeleteColumns: ['customer_id'] });
    input.before.foreignKeys = [fk()];
    input.after.foreignKeys = [subset];
    input.after.columns[0]!.nullable = false;
    expect(compareMigrationForeignKeySetNull(input).diagnostics).toEqual([
      expect.objectContaining({ affectedColumns: ['customer_id'] }),
    ]);
    input.after.columns[1]!.nullable = true;
    expect(compareMigrationForeignKeySetNull(input).diagnostics).toEqual([]);
  });

  it('checks update and delete independently, and keeps nullable controls quiet', () => {
    const input = base();
    input.after.foreignKeys = [fk({ onDelete: 'SET NULL', onUpdate: 'SET NULL' })];
    input.before.columns[1]!.nullable = false;
    input.after.columns[1]!.nullable = false;
    expect(compareMigrationForeignKeySetNull(input).diagnostics.map((d) => d.operation)).toEqual([
      'delete',
      'update',
    ]);
    input.after.columns[1]!.nullable = true;
    expect(compareMigrationForeignKeySetNull(input).diagnostics).toEqual([]);
  });

  it('matches exact schema identities, ignores existing conflicts and added or removed keys', () => {
    const input = base();
    input.before.foreignKeys = [fk({ onDelete: 'SET NULL' }), fk({ schema: 'archive' })];
    input.after.foreignKeys = [
      fk({ onDelete: 'SET NULL' }),
      fk({ schema: 'archive', table: 'orders', onDelete: 'NO ACTION' }),
      fk({ constraint: 'new_fk', onDelete: 'SET NULL' }),
    ];
    input.before.columns[1]!.nullable = false;
    input.after.columns[1]!.nullable = false;
    expect(compareMigrationForeignKeySetNull(input).diagnostics).toEqual([]);
  });

  it('marks unresolved post-change columns inconclusive and does not claim observed data failure', () => {
    const input = base();
    input.after.columns = [{ ...input.after.columns[0]!, nullable: 'unknown' }];
    expect(compareMigrationForeignKeySetNull(input).diagnostics).toEqual([
      expect.objectContaining({ code: 'set-null-nullability-unknown', operation: 'delete' }),
    ]);
  });

  it('sorts deterministically and rejects malformed, duplicate, incomplete, or oversized input', () => {
    const input = base();
    const second = fk({ table: 'invoices', constraint: 'invoices_customer_fk' });
    input.before.foreignKeys.push(second);
    input.after.foreignKeys.push({ ...second, onUpdate: 'SET NULL' });
    input.before.columns.push({
      schema: 'sales',
      table: 'invoices',
      column: 'tenant_id',
      nullable: true,
    });
    input.before.columns.push({
      schema: 'sales',
      table: 'invoices',
      column: 'customer_id',
      nullable: true,
    });
    input.after.columns.push({
      schema: 'sales',
      table: 'invoices',
      column: 'tenant_id',
      nullable: true,
    });
    input.after.columns.push({
      schema: 'sales',
      table: 'invoices',
      column: 'customer_id',
      nullable: false,
    });
    const forward = compareMigrationForeignKeySetNull(input);
    expect(
      compareMigrationForeignKeySetNull({
        ...input,
        before: { ...input.before, foreignKeys: [...input.before.foreignKeys].reverse() },
        after: { ...input.after, foreignKeys: [...input.after.foreignKeys].reverse() },
      }),
    ).toEqual(forward);
    expect(() =>
      compareMigrationForeignKeySetNull({ ...input, before: { ...input.before, complete: false } }),
    ).toThrow();
    expect(() =>
      compareMigrationForeignKeySetNull({
        ...input,
        after: { ...input.after, columnsComplete: false },
      }),
    ).toThrow();
    expect(() =>
      compareMigrationForeignKeySetNull({
        ...input,
        after: { ...input.after, columns: [...input.after.columns, input.after.columns[0]!] },
      }),
    ).toThrow();
    expect(() =>
      compareMigrationForeignKeySetNull({
        ...input,
        after: {
          ...input.after,
          foreignKeys: [fk({ onDeleteColumns: ['missing'], onDelete: 'SET NULL' })],
        },
      }),
    ).toThrow();
    expect(() => compareMigrationForeignKeySetNull({ ...input, sources: [] })).toThrow();
  });

  it('bounds inventories, source references, and diagnostic output', () => {
    const input = base();
    expect(() =>
      compareMigrationForeignKeySetNull({
        ...input,
        before: { ...input.before, foreignKeys: Array(10001).fill(fk()) },
      }),
    ).toThrow();
    expect(() =>
      compareMigrationForeignKeySetNull({
        ...input,
        sources: Array.from({ length: 101 }, (_, i) => ({ path: `migrations/${i}.sql`, line: 1 })),
      }),
    ).toThrow();
    const foreignKeys: ForeignKeySetNullDefinition[] = [];
    const beforeColumns: MutableInventory['columns'] = [];
    const afterColumns: MutableInventory['columns'] = [];
    for (let i = 0; i < 5001; i++) {
      const schema = 's';
      const table = `t${i}`;
      const column = 'ref_id';
      const constraint = `fk${i}`;
      foreignKeys.push(
        fk({
          schema,
          table,
          constraint,
          columns: [column],
          referencedColumns: ['id'],
          onDelete: 'NO ACTION',
          onUpdate: 'NO ACTION',
        }),
      );
      beforeColumns.push({ schema, table, column, nullable: false });
      afterColumns.push({ schema, table, column, nullable: false });
    }
    const changed = foreignKeys.map((key) => ({
      ...key,
      onDelete: 'SET NULL' as const,
      onUpdate: 'SET NULL' as const,
    }));
    expect(() =>
      compareMigrationForeignKeySetNull({
        before: { complete: true, columnsComplete: true, foreignKeys, columns: beforeColumns },
        after: {
          complete: true,
          columnsComplete: true,
          foreignKeys: changed,
          columns: afterColumns,
        },
        sources: [source],
      }),
    ).toThrow('output limit exceeded');
  });
});
