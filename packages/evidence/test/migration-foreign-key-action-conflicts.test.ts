import { describe, expect, it } from 'vitest';
import {
  compareMigrationForeignKeyActionConflicts,
  type ForeignKeyDefinition,
  type MigrationSource,
} from '../src/migration-foreign-key-action-conflicts.js';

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

const ref: MigrationSource = { path: 'migrations/003.sql', line: 14 };

describe('migration foreign key action conflicts', () => {
  it('detects newly introduced CASCADE vs SET NULL and SET DEFAULT conflicts with sorted sources and does not mutate input', () => {
    const later: MigrationSource = { path: 'migrations/003.sql', line: 22 };
    const input = {
      before: {
        complete: true,
        foreignKeys: [
          fk(
            'public',
            'orders',
            'fk_user_cascade',
            ['user_id'],
            'public',
            'users',
            ['id'],
            'CASCADE',
          ),
        ],
      },
      after: {
        complete: true,
        foreignKeys: [
          fk(
            'public',
            'orders',
            'fk_user_set_default',
            ['user_id'],
            'public',
            'users',
            ['id'],
            'SET DEFAULT',
          ),
          fk(
            'public',
            'orders',
            'fk_user_set_null',
            ['user_id'],
            'public',
            'users',
            ['id'],
            'SET NULL',
          ),
          fk(
            'public',
            'orders',
            'fk_user_cascade',
            ['user_id'],
            'public',
            'users',
            ['id'],
            'CASCADE',
          ),
        ],
      },
      sources: [later, ref],
    };
    const copy = structuredClone(input);
    const result = compareMigrationForeignKeyActionConflicts(input);
    const mapping = {
      schema: 'public',
      table: 'orders',
      columns: ['user_id'],
      referencedSchema: 'public',
      referencedTable: 'users',
      referencedColumns: ['id'],
    };
    expect(result).toEqual({
      conclusive: true,
      provenance: {
        validatorVersion: '1.0.0',
        maxEvidenceLevel: 'static_tool',
      },
      diagnostics: [
        {
          code: 'conflicting-on-delete-actions',
          mapping,
          foreignKeys: [
            { ...mapping, constraint: 'fk_user_cascade', onDelete: 'CASCADE' },
            { ...mapping, constraint: 'fk_user_set_default', onDelete: 'SET DEFAULT' },
          ],
          sources: [ref, later],
        },
        {
          code: 'conflicting-on-delete-actions',
          mapping,
          foreignKeys: [
            { ...mapping, constraint: 'fk_user_cascade', onDelete: 'CASCADE' },
            { ...mapping, constraint: 'fk_user_set_null', onDelete: 'SET NULL' },
          ],
          sources: [ref, later],
        },
      ],
    });
    expect(input).toEqual(copy);
    expect(
      compareMigrationForeignKeyActionConflicts({
        ...input,
        before: { ...input.before, foreignKeys: [...input.before.foreignKeys].reverse() },
        after: { ...input.after, foreignKeys: [...input.after.foreignKeys].reverse() },
      }),
    ).toEqual(result);
  });

  it('suppresses pre-existing conflict pairs including when constraints are renamed', () => {
    const unchanged = compareMigrationForeignKeyActionConflicts({
      before: {
        complete: true,
        foreignKeys: [
          fk('public', 'orders', 'fk_a', ['user_id'], 'public', 'users', ['id'], 'CASCADE'),
          fk('public', 'orders', 'fk_b', ['user_id'], 'public', 'users', ['id'], 'SET NULL'),
        ],
      },
      after: {
        complete: true,
        foreignKeys: [
          fk('public', 'orders', 'fk_a', ['user_id'], 'public', 'users', ['id'], 'CASCADE'),
          fk('public', 'orders', 'fk_b', ['user_id'], 'public', 'users', ['id'], 'SET NULL'),
        ],
      },
      sources: [ref],
    });
    expect(unchanged).toEqual({
      conclusive: true,
      provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
      diagnostics: [],
    });

    const renamed = compareMigrationForeignKeyActionConflicts({
      before: {
        complete: true,
        foreignKeys: [
          fk(
            'public',
            'orders',
            'fk_old_cascade',
            ['user_id'],
            'public',
            'users',
            ['id'],
            'CASCADE',
          ),
          fk(
            'public',
            'orders',
            'fk_old_set_null',
            ['user_id'],
            'public',
            'users',
            ['id'],
            'SET NULL',
          ),
        ],
      },
      after: {
        complete: true,
        foreignKeys: [
          fk(
            'public',
            'orders',
            'fk_new_cascade',
            ['user_id'],
            'public',
            'users',
            ['id'],
            'CASCADE',
          ),
          fk(
            'public',
            'orders',
            'fk_new_set_null',
            ['user_id'],
            'public',
            'users',
            ['id'],
            'SET NULL',
          ),
        ],
      },
      sources: [ref],
    });
    expect(renamed.conclusive).toBe(true);
    expect(renamed.diagnostics).toEqual([]);
  });

  it('reports only newly added conflicting declarations when a pair already exists', () => {
    const result = compareMigrationForeignKeyActionConflicts({
      before: {
        complete: true,
        foreignKeys: [
          fk('public', 'orders', 'fk_a', ['user_id'], 'public', 'users', ['id'], 'CASCADE'),
          fk('public', 'orders', 'fk_b', ['user_id'], 'public', 'users', ['id'], 'SET NULL'),
        ],
      },
      after: {
        complete: true,
        foreignKeys: [
          fk('public', 'orders', 'fk_a', ['user_id'], 'public', 'users', ['id'], 'CASCADE'),
          fk('public', 'orders', 'fk_b', ['user_id'], 'public', 'users', ['id'], 'SET NULL'),
          fk('public', 'orders', 'fk_c', ['user_id'], 'public', 'users', ['id'], 'CASCADE'),
          fk('public', 'orders', 'fk_d', ['user_id'], 'public', 'users', ['id'], 'SET DEFAULT'),
        ],
      },
      sources: [ref],
    });
    expect(result.conclusive).toBe(true);
    expect(result.diagnostics).toHaveLength(3);
    expect(
      result.diagnostics.map((d) =>
        d.code === 'conflicting-on-delete-actions'
          ? d.foreignKeys.map((entry) => entry.constraint)
          : [],
      ),
    ).toEqual([
      ['fk_a', 'fk_d'],
      ['fk_c', 'fk_b'],
      ['fk_c', 'fk_d'],
    ]);
  });

  it('distinguishes different schemas and swapped column mappings', () => {
    const result = compareMigrationForeignKeyActionConflicts({
      before: { complete: true, foreignKeys: [] },
      after: {
        complete: true,
        foreignKeys: [
          fk(
            'a',
            'order_items',
            'fk_1',
            ['tenant_id', 'order_id'],
            'a',
            'orders',
            ['tenant_id', 'id'],
            'CASCADE',
          ),
          fk(
            'b',
            'order_items',
            'fk_2',
            ['tenant_id', 'order_id'],
            'b',
            'orders',
            ['tenant_id', 'id'],
            'SET NULL',
          ),
          fk(
            'a',
            'order_items',
            'fk_3',
            ['order_id', 'tenant_id'],
            'a',
            'orders',
            ['id', 'tenant_id'],
            'SET NULL',
          ),
          fk(
            'a',
            'order_items',
            'fk_4',
            ['tenant_id', 'order_id'],
            'b',
            'orders',
            ['tenant_id', 'id'],
            'SET DEFAULT',
          ),
        ],
      },
      sources: [ref],
    });
    expect(result.conclusive).toBe(true);
    expect(result.diagnostics).toEqual([]);
  });

  it('ignores equivalent actions and non-CASCADE pairs', () => {
    const result = compareMigrationForeignKeyActionConflicts({
      before: { complete: true, foreignKeys: [] },
      after: {
        complete: true,
        foreignKeys: [
          fk('public', 'orders', 'fk_c1', ['user_id'], 'public', 'users', ['id'], 'CASCADE'),
          fk('public', 'orders', 'fk_c2', ['user_id'], 'public', 'users', ['id'], 'CASCADE'),
          fk('public', 'items', 'fk_n1', ['user_id'], 'public', 'users', ['id'], 'SET NULL'),
          fk('public', 'items', 'fk_n2', ['user_id'], 'public', 'users', ['id'], 'SET NULL'),
          fk('public', 'tags', 'fk_d1', ['user_id'], 'public', 'users', ['id'], 'SET NULL'),
          fk('public', 'tags', 'fk_d2', ['user_id'], 'public', 'users', ['id'], 'SET DEFAULT'),
          fk('public', 'logs', 'fk_r1', ['user_id'], 'public', 'users', ['id'], 'CASCADE'),
          fk('public', 'logs', 'fk_r2', ['user_id'], 'public', 'users', ['id'], 'RESTRICT'),
          fk('public', 'logs', 'fk_r3', ['user_id'], 'public', 'users', ['id'], 'NO ACTION'),
          fk(
            'public',
            'audit',
            'fk_u1',
            ['user_id'],
            'public',
            'users',
            ['id'],
            'NO ACTION',
            'CASCADE',
          ),
          fk(
            'public',
            'audit',
            'fk_u2',
            ['user_id'],
            'public',
            'users',
            ['id'],
            'NO ACTION',
            'SET NULL',
          ),
        ],
      },
      sources: [ref],
    });
    expect(result.conclusive).toBe(true);
    expect(result.diagnostics).toEqual([]);
  });

  it('detects conflicts on self-referencing foreign keys', () => {
    const result = compareMigrationForeignKeyActionConflicts({
      before: { complete: true, foreignKeys: [] },
      after: {
        complete: true,
        foreignKeys: [
          fk(
            'public',
            'nodes',
            'fk_parent_cascade',
            ['parent_id'],
            'public',
            'nodes',
            ['id'],
            'CASCADE',
          ),
          fk(
            'public',
            'nodes',
            'fk_parent_null',
            ['parent_id'],
            'public',
            'nodes',
            ['id'],
            'SET NULL',
          ),
        ],
      },
      sources: [ref],
    });
    expect(result.conclusive).toBe(true);
    expect(result.diagnostics).toEqual([
      {
        code: 'conflicting-on-delete-actions',
        mapping: {
          schema: 'public',
          table: 'nodes',
          columns: ['parent_id'],
          referencedSchema: 'public',
          referencedTable: 'nodes',
          referencedColumns: ['id'],
        },
        foreignKeys: [
          {
            schema: 'public',
            table: 'nodes',
            constraint: 'fk_parent_cascade',
            columns: ['parent_id'],
            referencedSchema: 'public',
            referencedTable: 'nodes',
            referencedColumns: ['id'],
            onDelete: 'CASCADE',
          },
          {
            schema: 'public',
            table: 'nodes',
            constraint: 'fk_parent_null',
            columns: ['parent_id'],
            referencedSchema: 'public',
            referencedTable: 'nodes',
            referencedColumns: ['id'],
            onDelete: 'SET NULL',
          },
        ],
        sources: [ref],
      },
    ]);
  });

  it('returns inconclusive diagnostics for incomplete inventories', () => {
    for (const [beforeComplete, afterComplete, expectedSide] of [
      [false, true, 'before'],
      [true, false, 'after'],
      [false, false, 'both'],
    ] as const) {
      const result = compareMigrationForeignKeyActionConflicts({
        before: { complete: beforeComplete, foreignKeys: [] },
        after: {
          complete: afterComplete,
          foreignKeys: [
            fk('public', 'orders', 'fk_1', ['user_id'], 'public', 'users', ['id'], 'CASCADE'),
            fk('public', 'orders', 'fk_2', ['user_id'], 'public', 'users', ['id'], 'SET NULL'),
          ],
        },
        sources: [ref],
      });
      expect(result).toEqual({
        conclusive: false,
        provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
        diagnostics: [
          {
            code: 'foreign-key-action-conflict-inventory-incomplete',
            side: expectedSide,
            sources: [ref],
          },
        ],
      });
    }
  });

  it('rejects duplicate names, invalid actions, malformed sources and unbounded inputs or outputs', () => {
    const sample = fk(
      'public',
      'orders',
      'fk_1',
      ['user_id'],
      'public',
      'users',
      ['id'],
      'CASCADE',
    );
    expect(() =>
      compareMigrationForeignKeyActionConflicts({
        before: { complete: true, foreignKeys: [sample, sample] },
        after: { complete: true, foreignKeys: [] },
        sources: [ref],
      }),
    ).toThrow('conflicting identity');

    expect(() =>
      compareMigrationForeignKeyActionConflicts({
        before: { complete: true, foreignKeys: [] },
        after: {
          complete: true,
          foreignKeys: [{ ...sample, onDelete: 'INVALID' as never }],
        },
        sources: [ref],
      }),
    ).toThrow('invalid referential action');

    expect(() =>
      compareMigrationForeignKeyActionConflicts({
        before: { complete: true, foreignKeys: [] },
        after: { complete: true, foreignKeys: [] },
        sources: [{ path: '../003.sql', line: 1 }],
      }),
    ).toThrow('invalid source');

    expect(() =>
      compareMigrationForeignKeyActionConflicts({
        before: { complete: true, foreignKeys: [] },
        after: {
          complete: true,
          foreignKeys: Array(10001).fill(sample),
        },
        sources: [ref],
      }),
    ).toThrow('invalid inventory');

    const manyCascades = Array.from({ length: 101 }, (_, i) =>
      fk('public', 'orders', `fk_c_${i}`, ['user_id'], 'public', 'users', ['id'], 'CASCADE'),
    );
    const manySetNulls = Array.from({ length: 100 }, (_, i) =>
      fk('public', 'orders', `fk_n_${i}`, ['user_id'], 'public', 'users', ['id'], 'SET NULL'),
    );
    expect(() =>
      compareMigrationForeignKeyActionConflicts({
        before: { complete: true, foreignKeys: [] },
        after: { complete: true, foreignKeys: [...manyCascades, ...manySetNulls] },
        sources: [ref],
      }),
    ).toThrow('output limit exceeded');
  });
});
