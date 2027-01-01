import { describe, expect, it } from 'vitest';
import {
  findMigrationDeleteCascadeCycles,
  type ForeignKeyDefinition,
  type MigrationSource,
} from '../src/migration-delete-cascade-cycles.js';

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

const ref: MigrationSource = { path: 'migrations/020.sql', line: 12 };
const otherRef: MigrationSource = { path: 'migrations/020.sql', line: 34 };

describe('migration ON DELETE CASCADE cycles', () => {
  it('identifies a newly cyclic table group formed by an ON DELETE action edit without mutating input', () => {
    const input = {
      before: {
        complete: true,
        foreignKeys: [
          fk(
            'public',
            'orders',
            'fk_orders_user',
            ['user_id'],
            'public',
            'users',
            ['id'],
            'CASCADE',
          ),
          fk(
            'public',
            'users',
            'fk_users_last_order',
            ['last_order_id'],
            'public',
            'orders',
            ['id'],
            'NO ACTION',
          ),
        ],
      },
      after: {
        complete: true,
        foreignKeys: [
          fk(
            'public',
            'orders',
            'fk_orders_user',
            ['user_id'],
            'public',
            'users',
            ['id'],
            'CASCADE',
          ),
          fk(
            'public',
            'users',
            'fk_users_last_order',
            ['last_order_id'],
            'public',
            'orders',
            ['id'],
            'CASCADE',
          ),
        ],
      },
      sources: [otherRef, ref],
    };
    const snapshot = structuredClone(input);

    const result = findMigrationDeleteCascadeCycles(input);

    expect(result).toEqual({
      conclusive: true,
      provenance: {
        validatorVersion: '1.0.0',
        maxEvidenceLevel: 'static_tool',
      },
      diagnostics: [
        {
          code: 'new-delete-cascade-cycle',
          tables: [
            { schema: 'public', table: 'orders' },
            { schema: 'public', table: 'users' },
          ],
          witness: [
            {
              from: { schema: 'public', table: 'orders' },
              to: { schema: 'public', table: 'users' },
              constraint: {
                schema: 'public',
                table: 'users',
                constraint: 'fk_users_last_order',
                columns: ['last_order_id'],
                referencedSchema: 'public',
                referencedTable: 'orders',
                referencedColumns: ['id'],
              },
            },
            {
              from: { schema: 'public', table: 'users' },
              to: { schema: 'public', table: 'orders' },
              constraint: {
                schema: 'public',
                table: 'orders',
                constraint: 'fk_orders_user',
                columns: ['user_id'],
                referencedSchema: 'public',
                referencedTable: 'users',
                referencedColumns: ['id'],
              },
            },
          ],
          sources: [ref, otherRef],
        },
      ],
    });
    expect(input).toEqual(snapshot);
  });

  it('detects newly added self-referencing ON DELETE CASCADE cycles', () => {
    const result = findMigrationDeleteCascadeCycles({
      before: {
        complete: true,
        foreignKeys: [
          fk('public', 'nodes', 'fk_parent', ['parent_id'], 'public', 'nodes', ['id'], 'SET NULL'),
        ],
      },
      after: {
        complete: true,
        foreignKeys: [
          fk('public', 'nodes', 'fk_parent', ['parent_id'], 'public', 'nodes', ['id'], 'CASCADE'),
        ],
      },
      sources: [ref],
    });

    expect(result.conclusive).toBe(true);
    expect(result.diagnostics).toEqual([
      {
        code: 'new-delete-cascade-cycle',
        tables: [{ schema: 'public', table: 'nodes' }],
        witness: [
          {
            from: { schema: 'public', table: 'nodes' },
            to: { schema: 'public', table: 'nodes' },
            constraint: {
              schema: 'public',
              table: 'nodes',
              constraint: 'fk_parent',
              columns: ['parent_id'],
              referencedSchema: 'public',
              referencedTable: 'nodes',
              referencedColumns: ['id'],
            },
          },
        ],
        sources: [ref],
      },
    ]);
  });

  it('ignores ON UPDATE CASCADE and non-propagating ON DELETE actions', () => {
    const nonPropagating: readonly ForeignKeyDefinition['onDelete'][] = [
      'NO ACTION',
      'RESTRICT',
      'SET NULL',
      'SET DEFAULT',
    ];
    for (const action of nonPropagating) {
      const result = findMigrationDeleteCascadeCycles({
        before: { complete: true, foreignKeys: [] },
        after: {
          complete: true,
          foreignKeys: [
            fk('s', 'b', 'fk_ba', ['a_id'], 's', 'a', ['id'], 'CASCADE', 'CASCADE'),
            fk('s', 'a', 'fk_ab', ['b_id'], 's', 'b', ['id'], action, 'CASCADE'),
          ],
        },
        sources: [ref],
      });
      expect(result.conclusive).toBe(true);
      expect(result.diagnostics).toEqual([]);
    }
  });

  it('handles disconnected schemas independently and sorts diagnostics deterministically', () => {
    const result = findMigrationDeleteCascadeCycles({
      before: {
        complete: true,
        foreignKeys: [
          fk('schema_a', 'child', 'fk_ac', ['p_id'], 'schema_a', 'parent', ['id'], 'CASCADE'),
          fk('schema_b', 'child', 'fk_bc', ['p_id'], 'schema_b', 'parent', ['id'], 'CASCADE'),
        ],
      },
      after: {
        complete: true,
        foreignKeys: [
          fk('schema_b', 'parent', 'fk_bp', ['c_id'], 'schema_b', 'child', ['id'], 'CASCADE'),
          fk('schema_b', 'child', 'fk_bc', ['p_id'], 'schema_b', 'parent', ['id'], 'CASCADE'),
          fk('schema_a', 'child', 'fk_ac', ['p_id'], 'schema_a', 'parent', ['id'], 'CASCADE'),
          fk('schema_a', 'parent', 'fk_ap', ['c_id'], 'schema_a', 'child', ['id'], 'CASCADE'),
        ],
      },
      sources: [ref],
    });

    expect(result.conclusive).toBe(true);
    expect(result.diagnostics.map((d) => d.tables)).toEqual([
      [
        { schema: 'schema_a', table: 'child' },
        { schema: 'schema_a', table: 'parent' },
      ],
      [
        { schema: 'schema_b', table: 'child' },
        { schema: 'schema_b', table: 'parent' },
      ],
    ]);
  });

  it('does not report an unchanged cycle when edges are reordered', () => {
    const e1 = fk('s', 'b', 'fk_ba', ['a_id'], 's', 'a', ['id'], 'CASCADE');
    const e2 = fk('s', 'c', 'fk_cb', ['b_id'], 's', 'b', ['id'], 'CASCADE');
    const e3 = fk('s', 'a', 'fk_ac', ['c_id'], 's', 'c', ['id'], 'CASCADE');

    const result = findMigrationDeleteCascadeCycles({
      before: { complete: true, foreignKeys: [e1, e2, e3] },
      after: { complete: true, foreignKeys: [e3, e1, e2] },
      sources: [ref],
    });

    expect(result.conclusive).toBe(true);
    expect(result.diagnostics).toEqual([]);
  });

  it('handles parallel keys deterministically in witness selection and unchanged cycles', () => {
    const ab1 = fk('s', 'b', 'fk_ba_z', ['a1'], 's', 'a', ['id'], 'CASCADE');
    const ab2 = fk('s', 'b', 'fk_ba_a', ['a2'], 's', 'a', ['id'], 'CASCADE');
    const ba = fk('s', 'a', 'fk_ab', ['b1'], 's', 'b', ['id'], 'CASCADE');

    const newlyCyclic = findMigrationDeleteCascadeCycles({
      before: { complete: true, foreignKeys: [ab1, ab2] },
      after: { complete: true, foreignKeys: [ab1, ba, ab2] },
      sources: [ref],
    });
    expect(newlyCyclic.conclusive).toBe(true);
    expect(newlyCyclic.diagnostics).toHaveLength(1);
    expect(newlyCyclic.diagnostics[0]!.witness.map((e) => e.constraint.constraint)).toEqual([
      'fk_ba_a',
      'fk_ab',
    ]);

    const alreadyCyclic = findMigrationDeleteCascadeCycles({
      before: { complete: true, foreignKeys: [ab1, ba] },
      after: { complete: true, foreignKeys: [ab2, ab1, ba] },
      sources: [ref],
    });
    expect(alreadyCyclic.conclusive).toBe(true);
    expect(alreadyCyclic.diagnostics).toEqual([]);
  });

  it('reports an expanded cycle group when a new table joins an existing cycle', () => {
    const ab = fk('s', 'b', 'fk_ba', ['a_id'], 's', 'a', ['id'], 'CASCADE');
    const ba = fk('s', 'a', 'fk_ab', ['b_id'], 's', 'b', ['id'], 'CASCADE');
    const bc = fk('s', 'c', 'fk_cb', ['b_id'], 's', 'b', ['id'], 'CASCADE');
    const ca = fk('s', 'a', 'fk_ac', ['c_id'], 's', 'c', ['id'], 'CASCADE');

    const result = findMigrationDeleteCascadeCycles({
      before: { complete: true, foreignKeys: [ab, ba] },
      after: { complete: true, foreignKeys: [ab, ba, bc, ca] },
      sources: [ref],
    });

    expect(result.conclusive).toBe(true);
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]!.tables).toEqual([
      { schema: 's', table: 'a' },
      { schema: 's', table: 'b' },
      { schema: 's', table: 'c' },
    ]);
  });

  it('returns inconclusive with empty diagnostics when either inventory is incomplete', () => {
    const cycle = [
      fk('s', 'b', 'fk_ba', ['a_id'], 's', 'a', ['id'], 'CASCADE'),
      fk('s', 'a', 'fk_ab', ['b_id'], 's', 'b', ['id'], 'CASCADE'),
    ];

    const beforeIncomplete = findMigrationDeleteCascadeCycles({
      before: { complete: false, foreignKeys: [] },
      after: { complete: true, foreignKeys: cycle },
      sources: [ref],
    });
    expect(beforeIncomplete).toEqual({
      conclusive: false,
      provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
      diagnostics: [],
    });

    const afterIncomplete = findMigrationDeleteCascadeCycles({
      before: { complete: true, foreignKeys: [] },
      after: { complete: false, foreignKeys: cycle },
      sources: [ref],
    });
    expect(afterIncomplete).toEqual({
      conclusive: false,
      provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
      diagnostics: [],
    });
  });

  it('handles a dense cyclic graph without enumerating every path', () => {
    const foreignKeys: ForeignKeyDefinition[] = [];
    const nodeCount = 25;
    for (let i = 0; i < nodeCount; i++) {
      const next = (i + 1) % nodeCount;
      const skip = (i + 2) % nodeCount;
      foreignKeys.push(
        fk('s', `t${next}`, `fk_${i}_${next}`, ['p'], 's', `t${i}`, ['id'], 'CASCADE'),
        fk('s', `t${skip}`, `fk_${i}_${skip}`, ['p'], 's', `t${i}`, ['id'], 'CASCADE'),
      );
    }

    const result = findMigrationDeleteCascadeCycles({
      before: { complete: true, foreignKeys: [] },
      after: { complete: true, foreignKeys },
      sources: [ref],
    });

    expect(result.conclusive).toBe(true);
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]!.tables).toHaveLength(nodeCount);
    expect(result.diagnostics[0]!.witness.length).toBeGreaterThanOrEqual(2);
    expect(result.diagnostics[0]!.witness.length).toBeLessThanOrEqual(nodeCount);
  });

  it('rejects invalid input, duplicate constraint identities, and invalid source references', () => {
    expect(() =>
      findMigrationDeleteCascadeCycles({
        before: { complete: true, foreignKeys: [] },
        after: { complete: true, foreignKeys: [] },
        sources: [],
      }),
    ).toThrow('invalid input');

    expect(() =>
      findMigrationDeleteCascadeCycles({
        before: { complete: true, foreignKeys: [] },
        after: { complete: true, foreignKeys: [] },
        sources: [{ path: '../escape.sql', line: 1 }],
      }),
    ).toThrow('invalid source');

    expect(() =>
      findMigrationDeleteCascadeCycles({
        before: { complete: true, foreignKeys: [] },
        after: { complete: true, foreignKeys: [] },
        sources: [ref, ref],
      }),
    ).toThrow('invalid source');

    expect(() =>
      findMigrationDeleteCascadeCycles({
        before: { complete: true, foreignKeys: [] },
        after: {
          complete: true,
          foreignKeys: [
            fk('s', 'b', 'dup', ['a_id'], 's', 'a', ['id'], 'CASCADE'),
            fk('s', 'b', 'dup', ['c_id'], 's', 'c', ['id'], 'CASCADE'),
          ],
        },
        sources: [ref],
      }),
    ).toThrow('conflicting identity');
  });

  it('enforces inventory and traversal bounds rather than truncating results', () => {
    const tooMany: ForeignKeyDefinition[] = Array.from({ length: 10001 }, (_, i) =>
      fk('s', `t${i}`, `fk_${i}`, ['p'], 's', 'root', ['id'], 'CASCADE'),
    );
    expect(() =>
      findMigrationDeleteCascadeCycles({
        before: { complete: true, foreignKeys: [] },
        after: { complete: true, foreignKeys: tooMany },
        sources: [ref],
      }),
    ).toThrow('invalid inventory');
  });
});
