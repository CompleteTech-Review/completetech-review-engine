import { describe, expect, it } from 'vitest';
import {
  compareMigrationForeignKeyActions,
  type ForeignKeyDefinition,
  type MigrationSource,
} from '../src/migration-foreign-key-actions.js';

const fk = (
  schema: string,
  table: string,
  constraint: string,
  columns: readonly string[],
  referencedSchema: string,
  referencedTable: string,
  referencedColumns: readonly string[],
  onDelete: ForeignKeyDefinition['onDelete'] = 'NO ACTION',
  onUpdate: ForeignKeyDefinition['onUpdate'] = 'NO ACTION',
): ForeignKeyDefinition => ({
  schema,
  table,
  constraint,
  columns,
  referencedSchema,
  referencedTable,
  referencedColumns,
  onDelete,
  onUpdate,
});

const ref: MigrationSource = { path: 'migrations/002.sql', line: 12 };

const base = () => ({
  before: {
    complete: true,
    foreignKeys: [
      fk('a', 'orders', 'fk_user', ['user_id'], 'a', 'users', ['id'], 'RESTRICT', 'NO ACTION'),
      fk('b', 'orders', 'fk_user', ['user_id'], 'b', 'users', ['id'], 'RESTRICT', 'NO ACTION'),
      fk('a', 'items', 'fk_dropped', ['order_id'], 'a', 'orders', ['id'], 'CASCADE', 'NO ACTION'),
    ],
  },
  after: {
    complete: true,
    foreignKeys: [
      fk('a', 'orders', 'fk_user', ['user_id'], 'a', 'users', ['id'], 'CASCADE', 'NO ACTION'),
      fk('b', 'orders', 'fk_user', ['user_id'], 'b', 'users', ['id'], 'RESTRICT', 'NO ACTION'),
      fk('a', 'items', 'fk_added', ['tag_id'], 'a', 'tags', ['id'], 'SET NULL', 'NO ACTION'),
    ],
  },
  sources: [ref],
});

describe('migration foreign key actions', () => {
  it('reports a switch to CASCADE independently across schemas and ignores dropped or added constraints', () => {
    const input = base();
    const copy = structuredClone(input);
    const result = compareMigrationForeignKeyActions(input);
    expect(result).toEqual({
      provenance: {
        validatorVersion: '1.0.0',
        maxEvidenceLevel: 'static_tool',
      },
      diagnostics: [
        {
          code: 'changed-on-delete-action',
          foreignKey: {
            schema: 'a',
            table: 'orders',
            constraint: 'fk_user',
            columns: ['user_id'],
            referencedSchema: 'a',
            referencedTable: 'users',
            referencedColumns: ['id'],
          },
          before: 'RESTRICT',
          after: 'CASCADE',
          sources: [ref],
        },
      ],
    });
    expect(input).toEqual(copy);
    expect(
      compareMigrationForeignKeyActions({
        ...input,
        before: { ...input.before, foreignKeys: [...input.before.foreignKeys].reverse() },
        after: { ...input.after, foreignKeys: [...input.after.foreignKeys].reverse() },
      }),
    ).toEqual(result);
  });

  it('reports changed ON DELETE and ON UPDATE rules separately with both values and sorted sources', () => {
    const other: MigrationSource = { path: 'migrations/002.sql', line: 18 };
    const result = compareMigrationForeignKeyActions({
      before: {
        complete: true,
        foreignKeys: [
          fk('public', 'orders', 'fk_account', ['account_id'], 'public', 'accounts', ['id']),
        ],
      },
      after: {
        complete: true,
        foreignKeys: [
          fk(
            'public',
            'orders',
            'fk_account',
            ['account_id'],
            'public',
            'accounts',
            ['id'],
            'SET NULL',
            'CASCADE',
          ),
        ],
      },
      sources: [other, ref],
    });
    const foreignKey = {
      schema: 'public',
      table: 'orders',
      constraint: 'fk_account',
      columns: ['account_id'],
      referencedSchema: 'public',
      referencedTable: 'accounts',
      referencedColumns: ['id'],
    };
    expect(result.diagnostics).toEqual([
      {
        code: 'changed-on-delete-action',
        foreignKey,
        before: 'NO ACTION',
        after: 'SET NULL',
        sources: [ref, other],
      },
      {
        code: 'changed-on-update-action',
        foreignKey,
        before: 'NO ACTION',
        after: 'CASCADE',
        sources: [ref, other],
      },
    ]);
  });

  it('reports a changed ON UPDATE rule on a composite key matched by ordered columns', () => {
    const key = fk(
      'public',
      'order_items',
      'fk_order_tenant',
      ['tenant_id', 'order_id'],
      'public',
      'orders',
      ['tenant_id', 'id'],
      'NO ACTION',
      'RESTRICT',
    );
    const result = compareMigrationForeignKeyActions({
      before: { complete: true, foreignKeys: [key] },
      after: { complete: true, foreignKeys: [{ ...key, onUpdate: 'SET DEFAULT' }] },
      sources: [ref],
    });
    expect(result.diagnostics).toEqual([
      {
        code: 'changed-on-update-action',
        foreignKey: {
          schema: 'public',
          table: 'order_items',
          constraint: 'fk_order_tenant',
          columns: ['tenant_id', 'order_id'],
          referencedSchema: 'public',
          referencedTable: 'orders',
          referencedColumns: ['tenant_id', 'id'],
        },
        before: 'RESTRICT',
        after: 'SET DEFAULT',
        sources: [ref],
      },
    ]);
  });

  it('rejects retargeted constraints and column reordering as conflicting identities', () => {
    const original = fk(
      'public',
      'order_items',
      'fk_order',
      ['tenant_id', 'order_id'],
      'public',
      'orders',
      ['tenant_id', 'id'],
    );
    for (const afterFk of [
      fk(
        'public',
        'order_items',
        'fk_order',
        ['order_id', 'tenant_id'],
        'public',
        'orders',
        ['id', 'tenant_id'],
        'CASCADE',
      ),
      fk(
        'public',
        'order_items',
        'fk_order',
        ['tenant_id', 'order_id'],
        'public',
        'archived_orders',
        ['tenant_id', 'id'],
        'CASCADE',
      ),
      fk(
        'public',
        'order_items',
        'fk_order',
        ['tenant_id', 'order_id'],
        'public',
        'orders',
        ['tenant_id', 'legacy_id'],
        'CASCADE',
      ),
      fk(
        'public',
        'order_items',
        'fk_order',
        ['tenant_id', 'customer_id'],
        'public',
        'orders',
        ['tenant_id', 'id'],
        'CASCADE',
      ),
    ]) {
      expect(() =>
        compareMigrationForeignKeyActions({
          before: { complete: true, foreignKeys: [original] },
          after: { complete: true, foreignKeys: [afterFk] },
          sources: [ref],
        }),
      ).toThrow('conflicting identity');
    }
  });

  it('rejects incomplete snapshots, duplicate constraint names and unknown or default actions', () => {
    const input = base();
    expect(() =>
      compareMigrationForeignKeyActions({ ...input, before: { ...input.before, complete: false } }),
    ).toThrow('incomplete inventory');
    expect(() =>
      compareMigrationForeignKeyActions({ ...input, after: { ...input.after, complete: false } }),
    ).toThrow('incomplete inventory');
    expect(() =>
      compareMigrationForeignKeyActions({
        ...input,
        before: {
          complete: true,
          foreignKeys: [
            input.before.foreignKeys[0]!,
            { ...input.before.foreignKeys[0]!, referencedTable: 'other_users' },
          ],
        },
      }),
    ).toThrow('conflicting identity');
    for (const badAction of [undefined, '', 'UNKNOWN', 'DEFAULT', 'cascade', 'SET_NULL']) {
      expect(() =>
        compareMigrationForeignKeyActions({
          ...input,
          after: {
            complete: true,
            foreignKeys: [{ ...input.after.foreignKeys[0]!, onDelete: badAction as never }],
          },
        }),
      ).toThrow('invalid referential action');
    }
  });

  it('rejects malformed sources, sparse arrays, invalid identifiers and unbounded inputs or outputs', () => {
    const input = base();
    expect(() =>
      compareMigrationForeignKeyActions({ ...input, sources: new Array<MigrationSource>(1) }),
    ).toThrow('invalid source');
    expect(() =>
      compareMigrationForeignKeyActions({
        ...input,
        sources: [ref, { ...ref }],
      }),
    ).toThrow('invalid source');
    for (const path of ['.', 'migrations/', 'migrations/.', 'migrations//002.sql', '../002.sql']) {
      expect(() =>
        compareMigrationForeignKeyActions({ ...input, sources: [{ path, line: 1 }] }),
      ).toThrow('invalid source');
    }
    expect(() =>
      compareMigrationForeignKeyActions({
        ...input,
        sources: Array.from({ length: 101 }, (_, i) => ({
          path: 'migrations/002.sql',
          line: i + 1,
        })),
      }),
    ).toThrow('invalid input');
    expect(() =>
      compareMigrationForeignKeyActions({
        ...input,
        before: {
          complete: true,
          foreignKeys: Array(10001).fill(input.before.foreignKeys[0]),
        },
      }),
    ).toThrow('invalid inventory');
    expect(() =>
      compareMigrationForeignKeyActions({
        before: {
          complete: true,
          foreignKeys: [fk('public', 't', 'fk_bad', ['a', 'b'], 'public', 'u', ['id'])],
        },
        after: { complete: true, foreignKeys: [] },
        sources: [ref],
      }),
    ).toThrow('invalid identity');
    expect(() =>
      compareMigrationForeignKeyActions({
        before: {
          complete: true,
          foreignKeys: [fk('public', 't', 'fk_dup_col', ['a', 'a'], 'public', 'u', ['x', 'y'])],
        },
        after: { complete: true, foreignKeys: [] },
        sources: [ref],
      }),
    ).toThrow('invalid identity');
    expect(() =>
      compareMigrationForeignKeyActions({
        before: {
          complete: true,
          foreignKeys: [
            fk(
              'public',
              't',
              'fk_wide',
              Array.from({ length: 65 }, (_, i) => `c${i}`),
              'public',
              'u',
              Array.from({ length: 65 }, (_, i) => `r${i}`),
            ),
          ],
        },
        after: { complete: true, foreignKeys: [] },
        sources: [ref],
      }),
    ).toThrow('invalid identity');
    const manyBefore = Array.from({ length: 5001 }, (_, i) =>
      fk(
        'public',
        'orders',
        `fk_${i}`,
        ['user_id'],
        'public',
        'users',
        ['id'],
        'RESTRICT',
        'RESTRICT',
      ),
    );
    const manyAfter = manyBefore.map((entry) => ({
      ...entry,
      onDelete: 'CASCADE' as const,
      onUpdate: 'CASCADE' as const,
    }));
    expect(() =>
      compareMigrationForeignKeyActions({
        before: { complete: true, foreignKeys: manyBefore },
        after: { complete: true, foreignKeys: manyAfter },
        sources: [ref],
      }),
    ).toThrow('output limit exceeded');
  });
});
