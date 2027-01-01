import { describe, expect, it } from 'vitest';
import {
  compareMigrationCascadeReach,
  type ForeignKeyDefinition,
  type MigrationSource,
} from '../src/migration-cascade-reach.js';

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

const identity = (entry: ForeignKeyDefinition) => ({
  schema: entry.schema,
  table: entry.table,
  constraint: entry.constraint,
  columns: entry.columns,
  referencedSchema: entry.referencedSchema,
  referencedTable: entry.referencedTable,
  referencedColumns: entry.referencedColumns,
});

const ref: MigrationSource = { path: 'migrations/003.sql', line: 10 };
const ref2: MigrationSource = { path: 'migrations/003.sql', line: 24 };

describe('migration cascade reach', () => {
  it('reports retained descendants newly reachable through a changed middle constraint', () => {
    const ab = fk('public', 'b', 'fk_ab', ['a_id'], 'public', 'a', ['id'], 'CASCADE');
    const bcBefore = fk('public', 'c', 'fk_bc', ['b_id'], 'public', 'b', ['id'], 'RESTRICT');
    const bcAfter = { ...bcBefore, onDelete: 'CASCADE' as const };
    const cd = fk('public', 'd', 'fk_cd', ['c_id'], 'public', 'c', ['id'], 'CASCADE');

    const input = {
      before: { complete: true, foreignKeys: [ab, bcBefore, cd] },
      after: { complete: true, foreignKeys: [ab, bcAfter, cd] },
      sources: [ref2, ref],
    };
    const copy = structuredClone(input);

    const result = compareMigrationCascadeReach(input);

    expect(result).toEqual({
      provenance: {
        validatorVersion: '1.0.0',
        maxEvidenceLevel: 'static_tool',
      },
      diagnostics: [
        {
          code: 'new-transitive-delete-cascade',
          root: { schema: 'public', table: 'a' },
          descendant: { schema: 'public', table: 'c' },
          path: [identity(ab), identity(bcAfter)],
          sources: [ref, ref2],
        },
        {
          code: 'new-transitive-delete-cascade',
          root: { schema: 'public', table: 'a' },
          descendant: { schema: 'public', table: 'd' },
          path: [identity(ab), identity(bcAfter), identity(cd)],
          sources: [ref, ref2],
        },
        {
          code: 'new-transitive-delete-cascade',
          root: { schema: 'public', table: 'b' },
          descendant: { schema: 'public', table: 'd' },
          path: [identity(bcAfter), identity(cd)],
          sources: [ref, ref2],
        },
      ],
    });
    expect(input).toEqual(copy);

    expect(
      compareMigrationCascadeReach({
        ...input,
        before: { ...input.before, foreignKeys: [...input.before.foreignKeys].reverse() },
        after: { ...input.after, foreignKeys: [...input.after.foreignKeys].reverse() },
      }),
    ).toEqual(result);
  });

  it('excludes direct single-edge cascade reachability', () => {
    const abBefore = fk('public', 'b', 'fk_ab', ['a_id'], 'public', 'a', ['id'], 'RESTRICT');
    const abAfter = { ...abBefore, onDelete: 'CASCADE' as const };

    const result = compareMigrationCascadeReach({
      before: { complete: true, foreignKeys: [abBefore] },
      after: { complete: true, foreignKeys: [abAfter] },
      sources: [ref],
    });

    expect(result.diagnostics).toEqual([]);
  });

  it('selects one deterministic shortest constraint path in diamonds and parallel edges', () => {
    const ab = fk('public', 'b', 'fk_ab', ['a_id'], 'public', 'a', ['id'], 'CASCADE');
    const ac = fk('public', 'c', 'fk_ac', ['a_id'], 'public', 'a', ['id'], 'CASCADE');
    const bd1 = fk('public', 'd', 'fk_bd_1', ['b_id'], 'public', 'b', ['id'], 'RESTRICT');
    const bd2 = fk('public', 'd', 'fk_bd_2', ['b_id'], 'public', 'b', ['id'], 'RESTRICT');
    const cd = fk('public', 'd', 'fk_cd', ['c_id'], 'public', 'c', ['id'], 'RESTRICT');

    const bd1After = { ...bd1, onDelete: 'CASCADE' as const };
    const bd2After = { ...bd2, onDelete: 'CASCADE' as const };
    const cdAfter = { ...cd, onDelete: 'CASCADE' as const };

    const forward = compareMigrationCascadeReach({
      before: { complete: true, foreignKeys: [ab, ac, bd1, bd2, cd] },
      after: { complete: true, foreignKeys: [ab, ac, bd1After, bd2After, cdAfter] },
      sources: [ref],
    });
    const reversed = compareMigrationCascadeReach({
      before: { complete: true, foreignKeys: [cd, bd2, bd1, ac, ab] },
      after: { complete: true, foreignKeys: [cdAfter, bd2After, bd1After, ac, ab] },
      sources: [ref],
    });

    expect(forward).toEqual(reversed);
    expect(forward.diagnostics).toEqual([
      {
        code: 'new-transitive-delete-cascade',
        root: { schema: 'public', table: 'a' },
        descendant: { schema: 'public', table: 'd' },
        path: [identity(ab), identity(bd1After)],
        sources: [ref],
      },
    ]);
  });

  it('handles cycles and self references without infinite loops or self diagnostics', () => {
    const selfLoop = fk('public', 'a', 'fk_self', ['parent_id'], 'public', 'a', ['id'], 'CASCADE');
    const ab = fk('public', 'b', 'fk_ab', ['a_id'], 'public', 'a', ['id'], 'CASCADE');
    const bcBefore = fk('public', 'c', 'fk_bc', ['b_id'], 'public', 'b', ['id'], 'RESTRICT');
    const bcAfter = { ...bcBefore, onDelete: 'CASCADE' as const };
    const ca = fk('public', 'a', 'fk_ca', ['c_id'], 'public', 'c', ['id'], 'CASCADE');

    const result = compareMigrationCascadeReach({
      before: { complete: true, foreignKeys: [selfLoop, ab, bcBefore, ca] },
      after: { complete: true, foreignKeys: [selfLoop, ab, bcAfter, ca] },
      sources: [ref],
    });

    expect(result.diagnostics).toEqual([
      {
        code: 'new-transitive-delete-cascade',
        root: { schema: 'public', table: 'a' },
        descendant: { schema: 'public', table: 'c' },
        path: [identity(ab), identity(bcAfter)],
        sources: [ref],
      },
      {
        code: 'new-transitive-delete-cascade',
        root: { schema: 'public', table: 'b' },
        descendant: { schema: 'public', table: 'a' },
        path: [identity(bcAfter), identity(ca)],
        sources: [ref],
      },
    ]);
  });

  it('keeps equal table and constraint names separate across schemas', () => {
    const a1 = fk('alpha', 'orders', 'fk_user', ['user_id'], 'alpha', 'users', ['id'], 'CASCADE');
    const a2Before = fk(
      'alpha',
      'items',
      'fk_order',
      ['order_id'],
      'alpha',
      'orders',
      ['id'],
      'RESTRICT',
    );
    const a2After = { ...a2Before, onDelete: 'CASCADE' as const };

    const b1 = fk('beta', 'orders', 'fk_user', ['user_id'], 'beta', 'users', ['id'], 'CASCADE');
    const b2 = fk('beta', 'items', 'fk_order', ['order_id'], 'beta', 'orders', ['id'], 'RESTRICT');

    const result = compareMigrationCascadeReach({
      before: { complete: true, foreignKeys: [a1, a2Before, b1, b2] },
      after: { complete: true, foreignKeys: [a1, a2After, b1, b2] },
      sources: [ref],
    });

    expect(result.diagnostics).toEqual([
      {
        code: 'new-transitive-delete-cascade',
        root: { schema: 'alpha', table: 'users' },
        descendant: { schema: 'alpha', table: 'items' },
        path: [identity(a1), identity(a2After)],
        sources: [ref],
      },
    ]);
  });

  it('suppresses diagnostics when an unchanged alternate cascade route already existed', () => {
    const ab = fk('public', 'b', 'fk_ab', ['a_id'], 'public', 'a', ['id'], 'CASCADE');
    const bcBefore = fk('public', 'c', 'fk_bc', ['b_id'], 'public', 'b', ['id'], 'RESTRICT');
    const bcAfter = { ...bcBefore, onDelete: 'CASCADE' as const };
    const alt = fk('public', 'c', 'fk_ac_alt', ['a_id'], 'public', 'a', ['id'], 'CASCADE');

    const result = compareMigrationCascadeReach({
      before: { complete: true, foreignKeys: [ab, bcBefore, alt] },
      after: { complete: true, foreignKeys: [ab, bcAfter, alt] },
      sources: [ref],
    });

    expect(result.diagnostics).toEqual([]);
  });

  it('ignores ON UPDATE CASCADE when ON DELETE is not CASCADE', () => {
    const ab = fk('public', 'b', 'fk_ab', ['a_id'], 'public', 'a', ['id'], 'RESTRICT', 'CASCADE');
    const bcBefore = fk(
      'public',
      'c',
      'fk_bc',
      ['b_id'],
      'public',
      'b',
      ['id'],
      'NO ACTION',
      'NO ACTION',
    );
    const bcAfter = { ...bcBefore, onUpdate: 'CASCADE' as const };

    const result = compareMigrationCascadeReach({
      before: { complete: true, foreignKeys: [ab, bcBefore] },
      after: { complete: true, foreignKeys: [ab, bcAfter] },
      sources: [ref],
    });

    expect(result.diagnostics).toEqual([]);
  });

  it('reports only retained roots and descendants even when bridged by a newly added table', () => {
    const retainedA = fk('public', 'a', 'fk_a_tag', ['tag_id'], 'public', 'tags', ['id']);
    const retainedC = fk('public', 'c', 'fk_c_tag', ['tag_id'], 'public', 'tags', ['id']);
    const droppedD = fk('public', 'd', 'fk_d_a', ['a_id'], 'public', 'a', ['id'], 'RESTRICT');
    const bridge1 = fk('public', 'mid', 'fk_mid_a', ['a_id'], 'public', 'a', ['id'], 'CASCADE');
    const bridge2 = fk('public', 'c', 'fk_c_mid', ['mid_id'], 'public', 'mid', ['id'], 'CASCADE');

    const result = compareMigrationCascadeReach({
      before: { complete: true, foreignKeys: [retainedA, retainedC, droppedD] },
      after: { complete: true, foreignKeys: [retainedA, retainedC, bridge1, bridge2] },
      sources: [ref],
    });

    expect(result.diagnostics).toEqual([
      {
        code: 'new-transitive-delete-cascade',
        root: { schema: 'public', table: 'a' },
        descendant: { schema: 'public', table: 'c' },
        path: [identity(bridge1), identity(bridge2)],
        sources: [ref],
      },
    ]);
  });

  it('rejects incomplete snapshots, conflicting identities and invalid inputs', () => {
    const valid = fk('public', 'b', 'fk_ab', ['a_id'], 'public', 'a', ['id'], 'CASCADE');

    expect(() =>
      compareMigrationCascadeReach({
        before: { complete: false, foreignKeys: [valid] },
        after: { complete: true, foreignKeys: [valid] },
        sources: [ref],
      }),
    ).toThrow('incomplete inventory');

    expect(() =>
      compareMigrationCascadeReach({
        before: { complete: true, foreignKeys: [valid] },
        after: { complete: false, foreignKeys: [valid] },
        sources: [ref],
      }),
    ).toThrow('incomplete inventory');

    expect(() =>
      compareMigrationCascadeReach({
        before: {
          complete: true,
          foreignKeys: [valid, { ...valid, referencedTable: 'other' }],
        },
        after: { complete: true, foreignKeys: [] },
        sources: [ref],
      }),
    ).toThrow('conflicting identity');

    expect(() =>
      compareMigrationCascadeReach({
        before: { complete: true, foreignKeys: [valid] },
        after: { complete: true, foreignKeys: [{ ...valid, referencedTable: 'other' }] },
        sources: [ref],
      }),
    ).toThrow('conflicting identity');

    expect(() =>
      compareMigrationCascadeReach({
        before: { complete: true, foreignKeys: [{ ...valid, onDelete: 'DEFAULT' as never }] },
        after: { complete: true, foreignKeys: [] },
        sources: [ref],
      }),
    ).toThrow('invalid referential action');

    expect(() =>
      compareMigrationCascadeReach({
        before: { complete: true, foreignKeys: [valid] },
        after: { complete: true, foreignKeys: [valid] },
        sources: new Array<MigrationSource>(1),
      }),
    ).toThrow('invalid source');

    expect(() =>
      compareMigrationCascadeReach({
        before: { complete: true, foreignKeys: [valid] },
        after: { complete: true, foreignKeys: [valid] },
        sources: [{ path: '../secret.sql', line: 1 }],
      }),
    ).toThrow('invalid source');

    expect(() =>
      compareMigrationCascadeReach({
        before: { complete: true, foreignKeys: [valid] },
        after: { complete: true, foreignKeys: [valid] },
        sources: [ref, { ...ref }],
      }),
    ).toThrow('invalid source');
  });

  it('bounds traversal depth, traversal steps and diagnostic counts', () => {
    // Chain of 65 edges exceeds MAX_DEPTH (64).
    const chain = Array.from({ length: 65 }, (_, i) =>
      fk('public', `t${i + 1}`, `fk_${i}`, ['p_id'], 'public', `t${i}`, ['id'], 'CASCADE'),
    );
    expect(() =>
      compareMigrationCascadeReach({
        before: { complete: true, foreignKeys: chain },
        after: { complete: true, foreignKeys: chain },
        sources: [ref],
      }),
    ).toThrow('traversal limit exceeded');

    // Star graph where 101 roots reach 101 grandchildren => 10,201 diagnostics > 10,000.
    const roots = 101;
    const leaves = 101;
    const beforeWide: ForeignKeyDefinition[] = [];
    const afterWide: ForeignKeyDefinition[] = [];
    for (let i = 0; i < roots; i++) {
      const edge = fk(
        'public',
        'mid',
        `fk_r_${i}`,
        [`r_${i}`],
        'public',
        `r_${i}`,
        ['id'],
        'CASCADE',
      );
      beforeWide.push(edge);
      afterWide.push(edge);
    }
    for (let j = 0; j < leaves; j++) {
      const edge = fk(
        'public',
        `l_${j}`,
        `fk_l_${j}`,
        ['mid_id'],
        'public',
        'mid',
        ['id'],
        'RESTRICT',
      );
      beforeWide.push(edge);
      afterWide.push({ ...edge, onDelete: 'CASCADE' });
    }
    expect(() =>
      compareMigrationCascadeReach({
        before: { complete: true, foreignKeys: beforeWide },
        after: { complete: true, foreignKeys: afterWide },
        sources: [ref],
      }),
    ).toThrow('output limit exceeded');
  });

  it('bounds inventory size, column count and source count', () => {
    const valid = fk('public', 'b', 'fk_ab', ['a_id'], 'public', 'a', ['id'], 'CASCADE');
    expect(() =>
      compareMigrationCascadeReach({
        before: { complete: true, foreignKeys: Array(10001).fill(valid) },
        after: { complete: true, foreignKeys: [] },
        sources: [ref],
      }),
    ).toThrow('invalid inventory');

    expect(() =>
      compareMigrationCascadeReach({
        before: {
          complete: true,
          foreignKeys: [
            fk(
              'public',
              'b',
              'fk_wide',
              Array.from({ length: 65 }, (_, i) => `c${i}`),
              'public',
              'a',
              Array.from({ length: 65 }, (_, i) => `r${i}`),
            ),
          ],
        },
        after: { complete: true, foreignKeys: [] },
        sources: [ref],
      }),
    ).toThrow('invalid identity');

    expect(() =>
      compareMigrationCascadeReach({
        before: { complete: true, foreignKeys: [valid] },
        after: { complete: true, foreignKeys: [valid] },
        sources: Array.from({ length: 101 }, (_, i) => ({
          path: 'migrations/003.sql',
          line: i + 1,
        })),
      }),
    ).toThrow('invalid input');
  });
});
