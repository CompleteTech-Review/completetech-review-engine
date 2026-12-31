import { describe, expect, it } from 'vitest';
import {
  findMigrationUpdateCascadePaths,
  type ForeignKeyDefinition,
  type MigrationSource,
} from '../src/migration-update-cascade-paths.js';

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

const ref: MigrationSource = { path: 'migrations/010.sql', line: 14 };
const otherRef: MigrationSource = { path: 'migrations/010.sql', line: 28 };

describe('migration ON UPDATE CASCADE paths', () => {
  it('reports newly reachable indirect column chains beyond a direct edge without mutating input', () => {
    const input = {
      before: {
        complete: true,
        foreignKeys: [
          fk('a', 'orders', 'fk_user', ['user_id'], 'a', 'users', ['id'], 'NO ACTION', 'CASCADE'),
          fk(
            'a',
            'items',
            'fk_order',
            ['order_id'],
            'a',
            'orders',
            ['user_id'],
            'NO ACTION',
            'NO ACTION',
          ),
          fk('b', 'orders', 'fk_user', ['user_id'], 'b', 'users', ['id'], 'NO ACTION', 'CASCADE'),
          fk(
            'b',
            'items',
            'fk_order',
            ['order_id'],
            'b',
            'orders',
            ['user_id'],
            'NO ACTION',
            'NO ACTION',
          ),
        ],
      },
      after: {
        complete: true,
        foreignKeys: [
          fk('a', 'orders', 'fk_user', ['user_id'], 'a', 'users', ['id'], 'NO ACTION', 'CASCADE'),
          fk(
            'a',
            'items',
            'fk_order',
            ['order_id'],
            'a',
            'orders',
            ['user_id'],
            'NO ACTION',
            'CASCADE',
          ),
          fk('b', 'orders', 'fk_user', ['user_id'], 'b', 'users', ['id'], 'NO ACTION', 'CASCADE'),
          fk(
            'b',
            'items',
            'fk_order',
            ['order_id'],
            'b',
            'orders',
            ['user_id'],
            'NO ACTION',
            'NO ACTION',
          ),
        ],
      },
      sources: [otherRef, ref],
    };
    const snapshot = structuredClone(input);

    const result = findMigrationUpdateCascadePaths(input);

    expect(result).toEqual({
      conclusive: true,
      provenance: {
        validatorVersion: '1.0.0',
        maxEvidenceLevel: 'static_tool',
      },
      diagnostics: [
        {
          code: 'new-update-cascade-path',
          source: { schema: 'a', table: 'users', column: 'id' },
          target: { schema: 'a', table: 'items', column: 'order_id' },
          path: [
            {
              from: { schema: 'a', table: 'users', column: 'id' },
              to: { schema: 'a', table: 'orders', column: 'user_id' },
              constraint: {
                schema: 'a',
                table: 'orders',
                constraint: 'fk_user',
                columns: ['user_id'],
                referencedSchema: 'a',
                referencedTable: 'users',
                referencedColumns: ['id'],
              },
            },
            {
              from: { schema: 'a', table: 'orders', column: 'user_id' },
              to: { schema: 'a', table: 'items', column: 'order_id' },
              constraint: {
                schema: 'a',
                table: 'items',
                constraint: 'fk_order',
                columns: ['order_id'],
                referencedSchema: 'a',
                referencedTable: 'orders',
                referencedColumns: ['user_id'],
              },
            },
          ],
          sources: [ref, otherRef],
        },
      ],
    });
    expect(input).toEqual(snapshot);
    expect(
      findMigrationUpdateCascadePaths({
        ...input,
        before: { ...input.before, foreignKeys: [...input.before.foreignKeys].reverse() },
        after: { ...input.after, foreignKeys: [...input.after.foreignKeys].reverse() },
      }),
    ).toEqual(result);
  });

  it('tracks composite keys with crossed column positions', () => {
    const result = findMigrationUpdateCascadePaths({
      before: {
        complete: true,
        foreignKeys: [],
      },
      after: {
        complete: true,
        foreignKeys: [
          fk(
            'public',
            'middle',
            'fk_root',
            ['b_id', 'a_id'],
            'public',
            'root',
            ['first_id', 'second_id'],
            'NO ACTION',
            'CASCADE',
          ),
          fk(
            'public',
            'leaf',
            'fk_middle',
            ['x_id', 'y_id'],
            'public',
            'middle',
            ['a_id', 'b_id'],
            'NO ACTION',
            'CASCADE',
          ),
        ],
      },
      sources: [ref],
    });

    expect(result.conclusive).toBe(true);
    expect(
      result.diagnostics.map((d) => ({
        from: `${d.source.table}.${d.source.column}`,
        via: `${d.path[0]!.to.table}.${d.path[0]!.to.column}`,
        to: `${d.target.table}.${d.target.column}`,
      })),
    ).toEqual([
      { from: 'root.first_id', via: 'middle.b_id', to: 'leaf.y_id' },
      { from: 'root.second_id', via: 'middle.a_id', to: 'leaf.x_id' },
    ]);
  });

  it('does not infer propagation from a table-only connection', () => {
    const result = findMigrationUpdateCascadePaths({
      before: { complete: true, foreignKeys: [] },
      after: {
        complete: true,
        foreignKeys: [
          fk(
            'public',
            'orders',
            'fk_user',
            ['user_id'],
            'public',
            'users',
            ['id'],
            'NO ACTION',
            'CASCADE',
          ),
          fk(
            'public',
            'invoices',
            'fk_order_code',
            ['order_code'],
            'public',
            'orders',
            ['code'],
            'NO ACTION',
            'CASCADE',
          ),
        ],
      },
      sources: [ref],
    });

    expect(result.conclusive).toBe(true);
    expect(result.diagnostics).toEqual([]);
  });

  it('returns one stable shortest witness when multiple paths reach the same target', () => {
    const afterFks = [
      fk(
        'public',
        'mid_z',
        'fk_z_root',
        ['r_id'],
        'public',
        'root',
        ['id'],
        'NO ACTION',
        'CASCADE',
      ),
      fk(
        'public',
        'leaf',
        'fk_leaf_z',
        ['t_id'],
        'public',
        'mid_z',
        ['r_id'],
        'NO ACTION',
        'CASCADE',
      ),
      fk(
        'public',
        'mid_b',
        'fk_b_root',
        ['r_id'],
        'public',
        'root',
        ['id'],
        'NO ACTION',
        'CASCADE',
      ),
      fk(
        'public',
        'extra',
        'fk_extra_b',
        ['e_id'],
        'public',
        'mid_b',
        ['r_id'],
        'NO ACTION',
        'CASCADE',
      ),
      fk(
        'public',
        'leaf',
        'fk_leaf_extra',
        ['t_id'],
        'public',
        'extra',
        ['e_id'],
        'NO ACTION',
        'CASCADE',
      ),
      fk(
        'public',
        'mid_a',
        'fk_a_root',
        ['r_id'],
        'public',
        'root',
        ['id'],
        'NO ACTION',
        'CASCADE',
      ),
      fk(
        'public',
        'leaf',
        'fk_leaf_a',
        ['t_id'],
        'public',
        'mid_a',
        ['r_id'],
        'NO ACTION',
        'CASCADE',
      ),
    ];

    const forward = findMigrationUpdateCascadePaths({
      before: { complete: true, foreignKeys: [] },
      after: { complete: true, foreignKeys: afterFks },
      sources: [ref],
    });
    const reversed = findMigrationUpdateCascadePaths({
      before: { complete: true, foreignKeys: [] },
      after: { complete: true, foreignKeys: [...afterFks].reverse() },
      sources: [ref],
    });

    expect(reversed).toEqual(forward);
    const rootToLeaf = forward.diagnostics.filter(
      (d) =>
        d.source.table === 'root' &&
        d.source.column === 'id' &&
        d.target.table === 'leaf' &&
        d.target.column === 't_id',
    );
    expect(rootToLeaf).toHaveLength(1);
    expect(rootToLeaf[0]!.path).toHaveLength(2);
    expect(rootToLeaf[0]!.path[0]!.to).toEqual({
      schema: 'public',
      table: 'mid_a',
      column: 'r_id',
    });
  });

  it('excludes targets already reachable in before and targets reachable via a direct edge', () => {
    const result = findMigrationUpdateCascadePaths({
      before: {
        complete: true,
        foreignKeys: [
          fk(
            'public',
            'old_mid',
            'fk_old_mid',
            ['r_id'],
            'public',
            'root',
            ['id'],
            'NO ACTION',
            'CASCADE',
          ),
          fk(
            'public',
            'leaf',
            'fk_leaf_old',
            ['t_id'],
            'public',
            'old_mid',
            ['r_id'],
            'NO ACTION',
            'CASCADE',
          ),
        ],
      },
      after: {
        complete: true,
        foreignKeys: [
          fk(
            'public',
            'new_mid',
            'fk_new_mid',
            ['r_id'],
            'public',
            'root',
            ['id'],
            'NO ACTION',
            'CASCADE',
          ),
          fk(
            'public',
            'leaf',
            'fk_leaf_new',
            ['t_id'],
            'public',
            'new_mid',
            ['r_id'],
            'NO ACTION',
            'CASCADE',
          ),
          fk(
            'public',
            'direct_child',
            'fk_direct',
            ['r_id'],
            'public',
            'root',
            ['id'],
            'NO ACTION',
            'CASCADE',
          ),
          fk(
            'public',
            'direct_child',
            'fk_via_mid',
            ['r_id'],
            'public',
            'new_mid',
            ['r_id'],
            'NO ACTION',
            'CASCADE',
          ),
        ],
      },
      sources: [ref],
    });

    expect(result.conclusive).toBe(true);
    expect(result.diagnostics).toEqual([]);
  });

  it('terminates on cycles and excludes self-reachability and direct edges', () => {
    const result = findMigrationUpdateCascadePaths({
      before: { complete: true, foreignKeys: [] },
      after: {
        complete: true,
        foreignKeys: [
          fk(
            'public',
            't2',
            'fk_t2_t1',
            ['ref_id'],
            'public',
            't1',
            ['id'],
            'NO ACTION',
            'CASCADE',
          ),
          fk(
            'public',
            't3',
            'fk_t3_t2',
            ['ref_id'],
            'public',
            't2',
            ['ref_id'],
            'NO ACTION',
            'CASCADE',
          ),
          fk(
            'public',
            't1',
            'fk_t1_t3',
            ['id'],
            'public',
            't3',
            ['ref_id'],
            'NO ACTION',
            'CASCADE',
          ),
        ],
      },
      sources: [ref],
    });

    expect(result.conclusive).toBe(true);
    expect(
      result.diagnostics.map((d) => ({
        from: `${d.source.table}.${d.source.column}`,
        to: `${d.target.table}.${d.target.column}`,
        hops: d.path.length,
      })),
    ).toEqual([
      { from: 't1.id', to: 't3.ref_id', hops: 2 },
      { from: 't2.ref_id', to: 't1.id', hops: 2 },
      { from: 't3.ref_id', to: 't2.ref_id', hops: 2 },
    ]);
  });

  it('stops propagation at a non-cascading break', () => {
    for (const breakingAction of ['NO ACTION', 'RESTRICT', 'SET NULL', 'SET DEFAULT'] as const) {
      const result = findMigrationUpdateCascadePaths({
        before: { complete: true, foreignKeys: [] },
        after: {
          complete: true,
          foreignKeys: [
            fk(
              'public',
              'orders',
              'fk_user',
              ['user_id'],
              'public',
              'users',
              ['id'],
              'NO ACTION',
              'CASCADE',
            ),
            fk(
              'public',
              'items',
              'fk_order',
              ['order_id'],
              'public',
              'orders',
              ['user_id'],
              'NO ACTION',
              breakingAction,
            ),
            fk(
              'public',
              'refunds',
              'fk_item',
              ['item_id'],
              'public',
              'items',
              ['order_id'],
              'NO ACTION',
              'CASCADE',
            ),
          ],
        },
        sources: [ref],
      });

      expect(result.conclusive).toBe(true);
      expect(result.diagnostics).toEqual([]);
    }
  });

  it('ignores delete-only changes', () => {
    const result = findMigrationUpdateCascadePaths({
      before: {
        complete: true,
        foreignKeys: [
          fk(
            'public',
            'orders',
            'fk_user',
            ['user_id'],
            'public',
            'users',
            ['id'],
            'RESTRICT',
            'NO ACTION',
          ),
          fk(
            'public',
            'items',
            'fk_order',
            ['order_id'],
            'public',
            'orders',
            ['user_id'],
            'RESTRICT',
            'RESTRICT',
          ),
        ],
      },
      after: {
        complete: true,
        foreignKeys: [
          fk(
            'public',
            'orders',
            'fk_user',
            ['user_id'],
            'public',
            'users',
            ['id'],
            'CASCADE',
            'NO ACTION',
          ),
          fk(
            'public',
            'items',
            'fk_order',
            ['order_id'],
            'public',
            'orders',
            ['user_id'],
            'CASCADE',
            'RESTRICT',
          ),
        ],
      },
      sources: [ref],
    });

    expect(result.conclusive).toBe(true);
    expect(result.diagnostics).toEqual([]);
  });

  it('suppresses reachability when either inventory is incomplete', () => {
    const cascadeAfter = [
      fk(
        'public',
        'orders',
        'fk_user',
        ['user_id'],
        'public',
        'users',
        ['id'],
        'NO ACTION',
        'CASCADE',
      ),
      fk(
        'public',
        'items',
        'fk_order',
        ['order_id'],
        'public',
        'orders',
        ['user_id'],
        'NO ACTION',
        'CASCADE',
      ),
    ];

    for (const [beforeComplete, afterComplete] of [
      [false, true],
      [true, false],
      [false, false],
    ] as const) {
      expect(
        findMigrationUpdateCascadePaths({
          before: { complete: beforeComplete, foreignKeys: [] },
          after: { complete: afterComplete, foreignKeys: cascadeAfter },
          sources: [ref],
        }),
      ).toEqual({
        conclusive: false,
        provenance: {
          validatorVersion: '1.0.0',
          maxEvidenceLevel: 'static_tool',
        },
        diagnostics: [],
      });
    }
  });

  it('rejects malformed inputs, duplicate identities, invalid actions, and unbounded inventories', () => {
    const valid = {
      before: { complete: true, foreignKeys: [] as ForeignKeyDefinition[] },
      after: { complete: true, foreignKeys: [] as ForeignKeyDefinition[] },
      sources: [ref],
    };

    expect(() =>
      findMigrationUpdateCascadePaths({ ...valid, sources: new Array<MigrationSource>(1) }),
    ).toThrow('invalid source');
    expect(() => findMigrationUpdateCascadePaths({ ...valid, sources: [ref, { ...ref }] })).toThrow(
      'invalid source',
    );
    expect(() =>
      findMigrationUpdateCascadePaths({ ...valid, sources: [{ path: '../010.sql', line: 1 }] }),
    ).toThrow('invalid source');
    expect(() =>
      findMigrationUpdateCascadePaths({
        ...valid,
        sources: Array.from({ length: 101 }, (_, i) => ({
          path: 'migrations/010.sql',
          line: i + 1,
        })),
      }),
    ).toThrow('invalid input');

    const sampleFk = fk('public', 'orders', 'fk_user', ['user_id'], 'public', 'users', ['id']);
    expect(() =>
      findMigrationUpdateCascadePaths({
        ...valid,
        before: { complete: true, foreignKeys: Array(10001).fill(sampleFk) },
      }),
    ).toThrow('invalid inventory');
    expect(() =>
      findMigrationUpdateCascadePaths({
        ...valid,
        after: {
          complete: true,
          foreignKeys: [sampleFk, { ...sampleFk, referencedTable: 'other_users' }],
        },
      }),
    ).toThrow('conflicting identity');
    expect(() =>
      findMigrationUpdateCascadePaths({
        ...valid,
        after: {
          complete: true,
          foreignKeys: [{ ...sampleFk, onUpdate: 'UNKNOWN' as never }],
        },
      }),
    ).toThrow('invalid referential action');
    expect(() =>
      findMigrationUpdateCascadePaths({
        ...valid,
        after: {
          complete: true,
          foreignKeys: [fk('public', 't', 'fk_bad', ['a', 'b'], 'public', 'u', ['id'])],
        },
      }),
    ).toThrow('invalid identity');
    expect(() =>
      findMigrationUpdateCascadePaths({
        ...valid,
        after: {
          complete: true,
          foreignKeys: [fk('public', 't', 'fk_dup', ['a', 'a'], 'public', 'u', ['x', 'y'])],
        },
      }),
    ).toThrow('invalid identity');
    expect(() =>
      findMigrationUpdateCascadePaths({
        ...valid,
        after: {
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
      }),
    ).toThrow('invalid identity');
  });

  it('bounds traversal work and rejects graphs that exceed the output limit', () => {
    // 105 chained tables create 104*103/2 = 5,356 indirect pairs if unbounded,
    // and 150 chained tables create 149*148/2 = 11,026 indirect pairs (> 10,000 diagnostics).
    const chain = Array.from({ length: 150 }, (_, i) =>
      fk(
        'public',
        `t${i + 1}`,
        `fk_${i}`,
        ['id'],
        'public',
        `t${i}`,
        ['id'],
        'NO ACTION',
        'CASCADE',
      ),
    );
    expect(() =>
      findMigrationUpdateCascadePaths({
        before: { complete: true, foreignKeys: [] },
        after: { complete: true, foreignKeys: chain },
        sources: [ref],
      }),
    ).toThrow(/limit exceeded/);
  });
});
