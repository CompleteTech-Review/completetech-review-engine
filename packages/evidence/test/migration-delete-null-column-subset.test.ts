import { describe, expect, it } from 'vitest';
import {
  compareMigrationDeleteNullColumnSubset,
  type ForeignKeyDeleteNullDefinition,
  type MigrationSource,
} from '../src/migration-delete-null-column-subset.js';

const fk = (
  schema: string,
  table: string,
  constraint: string,
  columns: readonly string[],
  referencedSchema: string,
  referencedTable: string,
  referencedColumns: readonly string[],
  options: {
    readonly onDelete?: ForeignKeyDeleteNullDefinition['onDelete'];
    readonly onUpdate?: ForeignKeyDeleteNullDefinition['onUpdate'];
    readonly onDeleteSetNullColumns?: readonly string[];
  } = {},
): ForeignKeyDeleteNullDefinition => {
  const { onDelete = 'SET NULL', onUpdate = 'NO ACTION', onDeleteSetNullColumns } = options;
  return {
    schema,
    table,
    constraint,
    columns,
    referencedSchema,
    referencedTable,
    referencedColumns,
    onDelete,
    onUpdate,
    ...(onDeleteSetNullColumns !== undefined ? { onDeleteSetNullColumns } : {}),
  };
};

const ref: MigrationSource = { path: 'migrations/004.sql', line: 18 };
const otherRef: MigrationSource = { path: 'migrations/004.sql', line: 27 };

describe('migration ON DELETE SET NULL column subset', () => {
  it('detects dropping an explicit column list so all referencing columns are cleared', () => {
    const input = {
      before: {
        complete: true,
        foreignKeys: [
          fk(
            'public',
            'order_items',
            'fk_order_tenant',
            ['tenant_id', 'order_id', 'region_id'],
            'public',
            'orders',
            ['tenant_id', 'id', 'region_id'],
            { onDeleteSetNullColumns: ['order_id'] },
          ),
        ],
      },
      after: {
        complete: true,
        foreignKeys: [
          fk(
            'public',
            'order_items',
            'fk_order_tenant',
            ['tenant_id', 'order_id', 'region_id'],
            'public',
            'orders',
            ['tenant_id', 'id', 'region_id'],
          ),
        ],
      },
      sources: [otherRef, ref],
    };
    const copy = structuredClone(input);
    const result = compareMigrationDeleteNullColumnSubset(input);
    expect(result).toEqual({
      provenance: {
        validatorVersion: '1.0.0',
        maxEvidenceLevel: 'static_tool',
      },
      diagnostics: [
        {
          code: 'changed-on-delete-set-null-columns',
          foreignKey: {
            schema: 'public',
            table: 'order_items',
            constraint: 'fk_order_tenant',
            columns: ['tenant_id', 'order_id', 'region_id'],
            referencedSchema: 'public',
            referencedTable: 'orders',
            referencedColumns: ['tenant_id', 'id', 'region_id'],
          },
          beforeColumns: ['order_id'],
          afterColumns: ['tenant_id', 'order_id', 'region_id'],
          beforeExplicit: true,
          afterExplicit: false,
          newlyClearedColumns: ['tenant_id', 'region_id'],
          preservedColumns: [],
          sources: [ref, otherRef],
        },
      ],
    });
    expect(input).toEqual(copy);
  });

  it('detects narrowing an omitted list to an explicit subset and reports preserved columns in constraint order', () => {
    const result = compareMigrationDeleteNullColumnSubset({
      before: {
        complete: true,
        foreignKeys: [
          fk(
            'public',
            'invoices',
            'fk_account',
            ['tenant_id', 'account_id', 'branch_id'],
            'public',
            'accounts',
            ['tenant_id', 'id', 'branch_id'],
          ),
        ],
      },
      after: {
        complete: true,
        foreignKeys: [
          fk(
            'public',
            'invoices',
            'fk_account',
            ['tenant_id', 'account_id', 'branch_id'],
            'public',
            'accounts',
            ['tenant_id', 'id', 'branch_id'],
            { onDeleteSetNullColumns: ['branch_id', 'account_id'] },
          ),
        ],
      },
      sources: [ref],
    });
    expect(result.diagnostics).toEqual([
      {
        code: 'changed-on-delete-set-null-columns',
        foreignKey: {
          schema: 'public',
          table: 'invoices',
          constraint: 'fk_account',
          columns: ['tenant_id', 'account_id', 'branch_id'],
          referencedSchema: 'public',
          referencedTable: 'accounts',
          referencedColumns: ['tenant_id', 'id', 'branch_id'],
        },
        beforeColumns: ['tenant_id', 'account_id', 'branch_id'],
        afterColumns: ['account_id', 'branch_id'],
        beforeExplicit: false,
        afterExplicit: true,
        newlyClearedColumns: [],
        preservedColumns: ['tenant_id'],
        sources: [ref],
      },
    ]);
  });

  it('reports swapped members with newly cleared and preserved columns separated in constraint order', () => {
    const result = compareMigrationDeleteNullColumnSubset({
      before: {
        complete: true,
        foreignKeys: [
          fk(
            'public',
            'allocations',
            'fk_budget',
            ['tenant_id', 'budget_id', 'cost_center_id'],
            'public',
            'budgets',
            ['tenant_id', 'id', 'cost_center_id'],
            { onDeleteSetNullColumns: ['cost_center_id', 'tenant_id'] },
          ),
        ],
      },
      after: {
        complete: true,
        foreignKeys: [
          fk(
            'public',
            'allocations',
            'fk_budget',
            ['tenant_id', 'budget_id', 'cost_center_id'],
            'public',
            'budgets',
            ['tenant_id', 'id', 'cost_center_id'],
            { onDeleteSetNullColumns: ['budget_id', 'tenant_id'] },
          ),
        ],
      },
      sources: [ref],
    });
    expect(result.diagnostics).toEqual([
      {
        code: 'changed-on-delete-set-null-columns',
        foreignKey: {
          schema: 'public',
          table: 'allocations',
          constraint: 'fk_budget',
          columns: ['tenant_id', 'budget_id', 'cost_center_id'],
          referencedSchema: 'public',
          referencedTable: 'budgets',
          referencedColumns: ['tenant_id', 'id', 'cost_center_id'],
        },
        beforeColumns: ['tenant_id', 'cost_center_id'],
        afterColumns: ['tenant_id', 'budget_id'],
        beforeExplicit: true,
        afterExplicit: true,
        newlyClearedColumns: ['budget_id'],
        preservedColumns: ['cost_center_id'],
        sources: [ref],
      },
    ]);
  });

  it('ignores reordering the same explicit column list and equivalence with an omitted list', () => {
    const reordered = compareMigrationDeleteNullColumnSubset({
      before: {
        complete: true,
        foreignKeys: [
          fk(
            'public',
            'items',
            'fk_parent',
            ['tenant_id', 'parent_id', 'region_id'],
            'public',
            'parents',
            ['tenant_id', 'id', 'region_id'],
            { onDeleteSetNullColumns: ['region_id', 'tenant_id'] },
          ),
        ],
      },
      after: {
        complete: true,
        foreignKeys: [
          fk(
            'public',
            'items',
            'fk_parent',
            ['tenant_id', 'parent_id', 'region_id'],
            'public',
            'parents',
            ['tenant_id', 'id', 'region_id'],
            { onDeleteSetNullColumns: ['tenant_id', 'region_id'] },
          ),
        ],
      },
      sources: [ref],
    });
    expect(reordered.diagnostics).toEqual([]);

    const explicitFull = compareMigrationDeleteNullColumnSubset({
      before: {
        complete: true,
        foreignKeys: [
          fk('public', 'items', 'fk_parent', ['tenant_id', 'parent_id'], 'public', 'parents', [
            'tenant_id',
            'id',
          ]),
        ],
      },
      after: {
        complete: true,
        foreignKeys: [
          fk(
            'public',
            'items',
            'fk_parent',
            ['tenant_id', 'parent_id'],
            'public',
            'parents',
            ['tenant_id', 'id'],
            { onDeleteSetNullColumns: ['parent_id', 'tenant_id'] },
          ),
        ],
      },
      sources: [ref],
    });
    expect(explicitFull.diagnostics).toEqual([]);
  });

  it('reports schema homonyms independently in deterministic order regardless of input order', () => {
    const input = {
      before: {
        complete: true,
        foreignKeys: [
          fk(
            'b',
            'orders',
            'fk_user',
            ['tenant_id', 'user_id'],
            'b',
            'users',
            ['tenant_id', 'id'],
            {
              onDeleteSetNullColumns: ['user_id'],
            },
          ),
          fk(
            'a',
            'orders',
            'fk_user',
            ['tenant_id', 'user_id'],
            'a',
            'users',
            ['tenant_id', 'id'],
            {
              onDeleteSetNullColumns: ['user_id'],
            },
          ),
        ],
      },
      after: {
        complete: true,
        foreignKeys: [
          fk('a', 'orders', 'fk_user', ['tenant_id', 'user_id'], 'a', 'users', ['tenant_id', 'id']),
          fk(
            'b',
            'orders',
            'fk_user',
            ['tenant_id', 'user_id'],
            'b',
            'users',
            ['tenant_id', 'id'],
            {
              onDeleteSetNullColumns: ['user_id'],
            },
          ),
        ],
      },
      sources: [ref],
    };
    const result = compareMigrationDeleteNullColumnSubset(input);
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]?.foreignKey.schema).toBe('a');
    expect(result.diagnostics[0]?.newlyClearedColumns).toEqual(['tenant_id']);
    expect(result.diagnostics[0]?.preservedColumns).toEqual([]);

    const reversed = compareMigrationDeleteNullColumnSubset({
      ...input,
      before: { ...input.before, foreignKeys: [...input.before.foreignKeys].reverse() },
      after: { ...input.after, foreignKeys: [...input.after.foreignKeys].reverse() },
    });
    expect(reversed).toEqual(result);
  });

  it('ignores dropped, added, and constraints whose ON DELETE action changed or is not SET NULL', () => {
    const result = compareMigrationDeleteNullColumnSubset({
      before: {
        complete: true,
        foreignKeys: [
          fk(
            'public',
            't',
            'fk_dropped',
            ['tenant_id', 'user_id'],
            'public',
            'users',
            ['tenant_id', 'id'],
            { onDeleteSetNullColumns: ['user_id'] },
          ),
          fk(
            'public',
            't',
            'fk_to_cascade',
            ['tenant_id', 'user_id'],
            'public',
            'users',
            ['tenant_id', 'id'],
            { onDeleteSetNullColumns: ['user_id'] },
          ),
          fk(
            'public',
            't',
            'fk_from_restrict',
            ['tenant_id', 'user_id'],
            'public',
            'users',
            ['tenant_id', 'id'],
            { onDelete: 'RESTRICT' },
          ),
          fk(
            'public',
            't',
            'fk_stays_restrict',
            ['tenant_id', 'user_id'],
            'public',
            'users',
            ['tenant_id', 'id'],
            { onDelete: 'RESTRICT' },
          ),
        ],
      },
      after: {
        complete: true,
        foreignKeys: [
          fk(
            'public',
            't',
            'fk_added',
            ['tenant_id', 'tag_id'],
            'public',
            'tags',
            ['tenant_id', 'id'],
            { onDeleteSetNullColumns: ['tag_id'] },
          ),
          fk(
            'public',
            't',
            'fk_to_cascade',
            ['tenant_id', 'user_id'],
            'public',
            'users',
            ['tenant_id', 'id'],
            { onDelete: 'CASCADE' },
          ),
          fk(
            'public',
            't',
            'fk_from_restrict',
            ['tenant_id', 'user_id'],
            'public',
            'users',
            ['tenant_id', 'id'],
            { onDelete: 'SET NULL', onDeleteSetNullColumns: ['user_id'] },
          ),
          fk(
            'public',
            't',
            'fk_stays_restrict',
            ['tenant_id', 'user_id'],
            'public',
            'users',
            ['tenant_id', 'id'],
            { onDelete: 'RESTRICT' },
          ),
        ],
      },
      sources: [ref],
    });
    expect(result.diagnostics).toEqual([]);
  });

  it('still reports subset changes when ON UPDATE action changes while ON DELETE stays SET NULL', () => {
    const result = compareMigrationDeleteNullColumnSubset({
      before: {
        complete: true,
        foreignKeys: [
          fk(
            'public',
            'orders',
            'fk_account',
            ['tenant_id', 'account_id'],
            'public',
            'accounts',
            ['tenant_id', 'id'],
            { onDelete: 'SET NULL', onUpdate: 'NO ACTION', onDeleteSetNullColumns: ['account_id'] },
          ),
        ],
      },
      after: {
        complete: true,
        foreignKeys: [
          fk(
            'public',
            'orders',
            'fk_account',
            ['tenant_id', 'account_id'],
            'public',
            'accounts',
            ['tenant_id', 'id'],
            { onDelete: 'SET NULL', onUpdate: 'CASCADE' },
          ),
        ],
      },
      sources: [ref],
    });
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]?.newlyClearedColumns).toEqual(['tenant_id']);
  });

  it('rejects retargeted or reordered constraints as conflicting identities', () => {
    const original = fk(
      'public',
      'order_items',
      'fk_order',
      ['tenant_id', 'order_id'],
      'public',
      'orders',
      ['tenant_id', 'id'],
      { onDeleteSetNullColumns: ['order_id'] },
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
        { onDeleteSetNullColumns: ['order_id'] },
      ),
      fk(
        'public',
        'order_items',
        'fk_order',
        ['tenant_id', 'order_id'],
        'public',
        'archived_orders',
        ['tenant_id', 'id'],
        { onDeleteSetNullColumns: ['order_id'] },
      ),
      fk(
        'public',
        'order_items',
        'fk_order',
        ['tenant_id', 'order_id'],
        'public',
        'orders',
        ['tenant_id', 'legacy_id'],
        { onDeleteSetNullColumns: ['order_id'] },
      ),
      fk(
        'public',
        'order_items',
        'fk_order',
        ['tenant_id', 'customer_id'],
        'public',
        'orders',
        ['tenant_id', 'id'],
        { onDeleteSetNullColumns: ['customer_id'] },
      ),
    ]) {
      expect(() =>
        compareMigrationDeleteNullColumnSubset({
          before: { complete: true, foreignKeys: [original] },
          after: { complete: true, foreignKeys: [afterFk] },
          sources: [ref],
        }),
      ).toThrow('conflicting identity');
    }
  });

  it('rejects duplicate columns, nonmember columns, empty lists, and lists on non-SET NULL actions', () => {
    const baseKey = fk(
      'public',
      'items',
      'fk_order',
      ['tenant_id', 'order_id'],
      'public',
      'orders',
      ['tenant_id', 'id'],
    );
    expect(() =>
      compareMigrationDeleteNullColumnSubset({
        before: {
          complete: true,
          foreignKeys: [{ ...baseKey, onDeleteSetNullColumns: ['order_id', 'order_id'] }],
        },
        after: { complete: true, foreignKeys: [baseKey] },
        sources: [ref],
      }),
    ).toThrow('duplicate set null column');

    expect(() =>
      compareMigrationDeleteNullColumnSubset({
        before: {
          complete: true,
          foreignKeys: [{ ...baseKey, onDeleteSetNullColumns: ['other_id'] }],
        },
        after: { complete: true, foreignKeys: [baseKey] },
        sources: [ref],
      }),
    ).toThrow('nonmember set null column');

    expect(() =>
      compareMigrationDeleteNullColumnSubset({
        before: {
          complete: true,
          foreignKeys: [{ ...baseKey, onDeleteSetNullColumns: [] }],
        },
        after: { complete: true, foreignKeys: [baseKey] },
        sources: [ref],
      }),
    ).toThrow('invalid set null columns');

    expect(() =>
      compareMigrationDeleteNullColumnSubset({
        before: {
          complete: true,
          foreignKeys: [
            {
              ...baseKey,
              onDelete: 'RESTRICT',
              onDeleteSetNullColumns: ['order_id'],
            },
          ],
        },
        after: { complete: true, foreignKeys: [baseKey] },
        sources: [ref],
      }),
    ).toThrow('invalid set null columns');

    expect(() =>
      compareMigrationDeleteNullColumnSubset({
        before: {
          complete: true,
          foreignKeys: [
            {
              ...baseKey,
              onDeleteSetNullColumns: new Array<string>(1),
            },
          ],
        },
        after: { complete: true, foreignKeys: [baseKey] },
        sources: [ref],
      }),
    ).toThrow('invalid set null columns');
  });

  it('rejects incomplete inventories, duplicate names, malformed sources, and bounded input or output overflows', () => {
    const sample = fk(
      'public',
      'orders',
      'fk_user',
      ['tenant_id', 'user_id'],
      'public',
      'users',
      ['tenant_id', 'id'],
      { onDeleteSetNullColumns: ['user_id'] },
    );
    expect(() =>
      compareMigrationDeleteNullColumnSubset({
        before: { complete: false, foreignKeys: [sample] },
        after: { complete: true, foreignKeys: [sample] },
        sources: [ref],
      }),
    ).toThrow('incomplete inventory');

    expect(() =>
      compareMigrationDeleteNullColumnSubset({
        before: { complete: true, foreignKeys: [sample] },
        after: { complete: false, foreignKeys: [sample] },
        sources: [ref],
      }),
    ).toThrow('incomplete inventory');

    expect(() =>
      compareMigrationDeleteNullColumnSubset({
        before: { complete: true, foreignKeys: [sample, sample] },
        after: { complete: true, foreignKeys: [sample] },
        sources: [ref],
      }),
    ).toThrow('conflicting identity');

    expect(() =>
      compareMigrationDeleteNullColumnSubset({
        before: { complete: true, foreignKeys: [sample] },
        after: { complete: true, foreignKeys: [sample] },
        sources: [ref, { ...ref }],
      }),
    ).toThrow('invalid source');

    expect(() =>
      compareMigrationDeleteNullColumnSubset({
        before: { complete: true, foreignKeys: [sample] },
        after: { complete: true, foreignKeys: [sample] },
        sources: [{ path: '../migrations/004.sql', line: 1 }],
      }),
    ).toThrow('invalid source');

    expect(() =>
      compareMigrationDeleteNullColumnSubset({
        before: { complete: true, foreignKeys: Array(10001).fill(sample) },
        after: { complete: true, foreignKeys: [] },
        sources: [ref],
      }),
    ).toThrow('invalid inventory');

    expect(() =>
      compareMigrationDeleteNullColumnSubset({
        before: { complete: true, foreignKeys: [sample] },
        after: { complete: true, foreignKeys: [sample] },
        sources: Array.from({ length: 101 }, (_, i) => ({
          path: 'migrations/004.sql',
          line: i + 1,
        })),
      }),
    ).toThrow('invalid input');

    expect(() =>
      compareMigrationDeleteNullColumnSubset({
        before: {
          complete: true,
          foreignKeys: [
            fk(
              'public',
              'orders',
              'fk_bad_action',
              ['tenant_id', 'user_id'],
              'public',
              'users',
              ['tenant_id', 'id'],
              { onDelete: 'DEFAULT' as never },
            ),
          ],
        },
        after: { complete: true, foreignKeys: [] },
        sources: [ref],
      }),
    ).toThrow('invalid referential action');
  });
});
