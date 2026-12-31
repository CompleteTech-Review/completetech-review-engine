import { describe, expect, it } from 'vitest';
import {
  compareMigrationForeignKeyTypeFit,
  type ForeignKeyTypeDefinition,
  type MigrationSource,
} from '../src/migration-foreign-key-type-fit.js';

const ref: MigrationSource = { path: 'migrations/005.sql', line: 18 };
const otherRef: MigrationSource = { path: 'migrations/005.sql', line: 42 };

const groups: Readonly<Record<string, string>> = {
  int4: 'integer-32',
  integer: 'integer-32',
  int8: 'integer-64',
  bigint: 'integer-64',
  text: 'text',
  varchar: 'text',
  uuid: 'uuid',
};

const fk = (
  schema: string,
  table: string,
  constraint: string,
  columns: readonly string[],
  columnTypes: readonly string[],
  referencedSchema: string,
  referencedTable: string,
  referencedColumns: readonly string[],
  referencedColumnTypes: readonly string[],
): ForeignKeyTypeDefinition => ({
  schema,
  table,
  constraint,
  columns,
  columnTypes,
  referencedSchema,
  referencedTable,
  referencedColumns,
  referencedColumnTypes,
});

const base = () => ({
  before: {
    complete: true,
    foreignKeys: [
      fk('a', 'orders', 'fk_user', ['user_id'], ['int4'], 'a', 'users', ['id'], ['int4']),
      fk('b', 'orders', 'fk_user', ['user_id'], ['int4'], 'b', 'users', ['id'], ['int4']),
      fk('a', 'items', 'fk_dropped', ['order_id'], ['int4'], 'a', 'orders', ['id'], ['int4']),
    ],
  },
  after: {
    complete: true,
    foreignKeys: [
      fk('a', 'orders', 'fk_user', ['user_id'], ['int8'], 'a', 'users', ['id'], ['int4']),
      fk('b', 'orders', 'fk_user', ['user_id'], ['int4'], 'b', 'users', ['id'], ['int4']),
      fk('a', 'items', 'fk_added', ['tag_id'], ['text'], 'a', 'tags', ['id'], ['int4']),
    ],
  },
  typeCompatibilityGroups: groups,
  sources: [otherRef, ref],
});

describe('migration foreign key type fit', () => {
  it('flags newly incompatible pairs with static_tool provenance and sorted sources without mutating input', () => {
    const input = base();
    const copy = structuredClone(input);
    const result = compareMigrationForeignKeyTypeFit(input);

    expect(result).toEqual({
      conclusive: true,
      provenance: {
        validatorVersion: '1.0.0',
        maxEvidenceLevel: 'static_tool',
      },
      diagnostics: [
        {
          code: 'foreign-key-type-incompatible',
          foreignKey: {
            schema: 'a',
            table: 'orders',
            constraint: 'fk_user',
            columns: ['user_id'],
            referencedSchema: 'a',
            referencedTable: 'users',
            referencedColumns: ['id'],
          },
          position: 0,
          referencingColumn: 'user_id',
          referencedColumn: 'id',
          before: {
            referencingType: 'int4',
            referencedType: 'int4',
            referencingGroup: 'integer-32',
            referencedGroup: 'integer-32',
          },
          after: {
            referencingType: 'int8',
            referencedType: 'int4',
            referencingGroup: 'integer-64',
            referencedGroup: 'integer-32',
          },
          sources: [ref, otherRef],
        },
      ],
      inconclusive: [],
    });
    expect(input).toEqual(copy);

    expect(
      compareMigrationForeignKeyTypeFit({
        ...input,
        before: { ...input.before, foreignKeys: [...input.before.foreignKeys].reverse() },
        after: { ...input.after, foreignKeys: [...input.after.foreignKeys].reverse() },
      }),
    ).toEqual(result);
  });

  it('compares composite keys position by position and preserves each incompatible column pair and position', () => {
    const result = compareMigrationForeignKeyTypeFit({
      before: {
        complete: true,
        foreignKeys: [
          fk(
            'public',
            'order_items',
            'fk_order_tenant',
            ['tenant_id', 'order_id'],
            ['uuid', 'int4'],
            'public',
            'orders',
            ['tenant_id', 'id'],
            ['uuid', 'integer'],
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
            ['tenant_id', 'order_id'],
            ['uuid', 'int4'],
            'public',
            'orders',
            ['tenant_id', 'id'],
            ['text', 'int8'],
          ),
        ],
      },
      typeCompatibilityGroups: groups,
      sources: [ref],
    });

    expect(result.conclusive).toBe(true);
    expect(result.inconclusive).toEqual([]);
    expect(
      result.diagnostics.map((d) => [d.position, d.referencingColumn, d.referencedColumn]),
    ).toEqual([
      [0, 'tenant_id', 'tenant_id'],
      [1, 'order_id', 'id'],
    ]);
  });

  it('treats same names in separate schemas independently', () => {
    const result = compareMigrationForeignKeyTypeFit({
      before: {
        complete: true,
        foreignKeys: [
          fk(
            'tenant_a',
            'orders',
            'fk_user',
            ['user_id'],
            ['int4'],
            'tenant_a',
            'users',
            ['id'],
            ['int4'],
          ),
          fk(
            'tenant_b',
            'orders',
            'fk_user',
            ['user_id'],
            ['int4'],
            'tenant_b',
            'users',
            ['id'],
            ['int4'],
          ),
        ],
      },
      after: {
        complete: true,
        foreignKeys: [
          fk(
            'tenant_a',
            'orders',
            'fk_user',
            ['user_id'],
            ['int4'],
            'tenant_a',
            'users',
            ['id'],
            ['int4'],
          ),
          fk(
            'tenant_b',
            'orders',
            'fk_user',
            ['user_id'],
            ['text'],
            'tenant_b',
            'users',
            ['id'],
            ['int4'],
          ),
        ],
      },
      typeCompatibilityGroups: groups,
      sources: [ref],
    });

    expect(result.conclusive).toBe(true);
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]?.foreignKey.schema).toBe('tenant_b');
    expect(result.diagnostics[0]?.foreignKey.referencedSchema).toBe('tenant_b');
  });

  it('does not flag compatible aliases, unrelated type changes, pre-existing mismatches or repaired mismatches', () => {
    const result = compareMigrationForeignKeyTypeFit({
      before: {
        complete: true,
        foreignKeys: [
          // Compatible alias change: integer -> int4 (both integer-32)
          fk('s', 't1', 'fk_alias', ['c'], ['integer'], 's', 'r1', ['id'], ['int4']),
          // Unrelated type change: both sides change together to integer-64
          fk('s', 't2', 'fk_both', ['c'], ['int4'], 's', 'r2', ['id'], ['int4']),
          // Pre-existing mismatch: int4 vs text in both before and after
          fk('s', 't3', 'fk_preexisting', ['c'], ['int4'], 's', 'r3', ['id'], ['text']),
          // Repaired mismatch: int4 vs text becomes text vs text
          fk('s', 't4', 'fk_repaired', ['c'], ['int4'], 's', 'r4', ['id'], ['text']),
        ],
      },
      after: {
        complete: true,
        foreignKeys: [
          fk('s', 't1', 'fk_alias', ['c'], ['int4'], 's', 'r1', ['id'], ['integer']),
          fk('s', 't2', 'fk_both', ['c'], ['int8'], 's', 'r2', ['id'], ['bigint']),
          fk('s', 't3', 'fk_preexisting', ['c'], ['int4'], 's', 'r3', ['id'], ['varchar']),
          fk('s', 't4', 'fk_repaired', ['c'], ['text'], 's', 'r4', ['id'], ['varchar']),
        ],
      },
      typeCompatibilityGroups: groups,
      sources: [ref],
    });

    expect(result).toEqual({
      conclusive: true,
      provenance: {
        validatorVersion: '1.0.0',
        maxEvidenceLevel: 'static_tool',
      },
      diagnostics: [],
      inconclusive: [],
    });
  });

  it('treats missing group data as inconclusive without inferring casts or self-equality', () => {
    const result = compareMigrationForeignKeyTypeFit({
      before: {
        complete: true,
        foreignKeys: [
          fk(
            'public',
            'orders',
            'fk_custom',
            ['meta_id'],
            ['custom_id'],
            'public',
            'meta',
            ['id'],
            ['custom_id'],
          ),
          fk(
            'public',
            'orders',
            'fk_known',
            ['user_id'],
            ['int4'],
            'public',
            'users',
            ['id'],
            ['int4'],
          ),
        ],
      },
      after: {
        complete: true,
        foreignKeys: [
          fk(
            'public',
            'orders',
            'fk_custom',
            ['meta_id'],
            ['custom_id'],
            'public',
            'meta',
            ['id'],
            ['other_custom'],
          ),
          fk(
            'public',
            'orders',
            'fk_known',
            ['user_id'],
            ['int8'],
            'public',
            'users',
            ['id'],
            ['int4'],
          ),
        ],
      },
      typeCompatibilityGroups: groups,
      sources: [ref],
    });

    expect(result.conclusive).toBe(false);
    expect(result.inconclusive).toEqual([
      {
        code: 'missing-type-group',
        detail: 'missing type compatibility group for column pair',
        foreignKey: {
          schema: 'public',
          table: 'orders',
          constraint: 'fk_custom',
          columns: ['meta_id'],
          referencedSchema: 'public',
          referencedTable: 'meta',
          referencedColumns: ['id'],
        },
        position: 0,
        missingTypes: ['custom_id', 'other_custom'],
        sources: [ref],
      },
    ]);
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]?.foreignKey.constraint).toBe('fk_known');
  });

  it('treats duplicate identities and retargeted constraints as inconclusive', () => {
    const dupBefore = compareMigrationForeignKeyTypeFit({
      before: {
        complete: true,
        foreignKeys: [
          fk(
            'public',
            'orders',
            'fk_dup',
            ['user_id'],
            ['int4'],
            'public',
            'users',
            ['id'],
            ['int4'],
          ),
          fk(
            'public',
            'orders',
            'fk_dup',
            ['user_id'],
            ['int4'],
            'public',
            'accounts',
            ['id'],
            ['int4'],
          ),
        ],
      },
      after: {
        complete: true,
        foreignKeys: [
          fk(
            'public',
            'orders',
            'fk_dup',
            ['user_id'],
            ['int8'],
            'public',
            'users',
            ['id'],
            ['int4'],
          ),
        ],
      },
      typeCompatibilityGroups: groups,
      sources: [ref],
    });
    expect(dupBefore.conclusive).toBe(false);
    expect(dupBefore.diagnostics).toEqual([]);
    expect(dupBefore.inconclusive.some((item) => item.code === 'ambiguous-identity')).toBe(true);

    const retargeted = compareMigrationForeignKeyTypeFit({
      before: {
        complete: true,
        foreignKeys: [
          fk(
            'public',
            'order_items',
            'fk_order',
            ['tenant_id', 'order_id'],
            ['uuid', 'int4'],
            'public',
            'orders',
            ['tenant_id', 'id'],
            ['uuid', 'int4'],
          ),
        ],
      },
      after: {
        complete: true,
        foreignKeys: [
          fk(
            'public',
            'order_items',
            'fk_order',
            ['order_id', 'tenant_id'],
            ['int8', 'uuid'],
            'public',
            'orders',
            ['id', 'tenant_id'],
            ['int4', 'uuid'],
          ),
        ],
      },
      typeCompatibilityGroups: groups,
      sources: [ref],
    });
    expect(retargeted.conclusive).toBe(false);
    expect(retargeted.diagnostics).toEqual([]);
    expect(retargeted.inconclusive).toEqual([
      {
        code: 'ambiguous-identity',
        detail: 'foreign key definition changed between revisions',
        foreignKey: {
          schema: 'public',
          table: 'order_items',
          constraint: 'fk_order',
          columns: ['tenant_id', 'order_id'],
          referencedSchema: 'public',
          referencedTable: 'orders',
          referencedColumns: ['tenant_id', 'id'],
        },
        sources: [ref],
      },
    ]);
  });

  it('treats incomplete inventories as inconclusive with no diagnostics', () => {
    const input = base();
    const beforeIncomplete = compareMigrationForeignKeyTypeFit({
      ...input,
      before: { ...input.before, complete: false },
    });
    expect(beforeIncomplete).toEqual({
      conclusive: false,
      provenance: {
        validatorVersion: '1.0.0',
        maxEvidenceLevel: 'static_tool',
      },
      diagnostics: [],
      inconclusive: [
        {
          code: 'incomplete-inventory',
          detail: 'before inventory is incomplete',
          sources: [ref, otherRef],
        },
      ],
    });

    const afterIncomplete = compareMigrationForeignKeyTypeFit({
      ...input,
      after: { ...input.after, complete: false },
    });
    expect(afterIncomplete.conclusive).toBe(false);
    expect(afterIncomplete.diagnostics).toEqual([]);
    expect(afterIncomplete.inconclusive).toEqual([
      {
        code: 'incomplete-inventory',
        detail: 'after inventory is incomplete',
        sources: [ref, otherRef],
      },
    ]);
  });

  it('rejects malformed arity, duplicate referencing columns, sparse arrays and unbounded inputs', () => {
    const input = base();

    // Malformed arity
    for (const malformed of [
      fk('public', 't', 'fk_bad', ['a', 'b'], ['int4', 'int4'], 'public', 'u', ['id'], ['int4']),
      fk('public', 't', 'fk_bad', ['a'], ['int4', 'int4'], 'public', 'u', ['id'], ['int4']),
      fk('public', 't', 'fk_bad', ['a'], ['int4'], 'public', 'u', ['id'], ['int4', 'int4']),
      fk('public', 't', 'fk_empty', [], [], 'public', 'u', [], []),
      fk(
        'public',
        't',
        'fk_dup_col',
        ['a', 'a'],
        ['int4', 'int4'],
        'public',
        'u',
        ['x', 'y'],
        ['int4', 'int4'],
      ),
      fk(
        'public',
        't',
        'fk_wide',
        Array.from({ length: 65 }, (_, i) => `c${i}`),
        Array.from({ length: 65 }, () => 'int4'),
        'public',
        'u',
        Array.from({ length: 65 }, (_, i) => `r${i}`),
        Array.from({ length: 65 }, () => 'int4'),
      ),
    ]) {
      expect(() =>
        compareMigrationForeignKeyTypeFit({
          before: { complete: true, foreignKeys: [malformed] },
          after: { complete: true, foreignKeys: [] },
          typeCompatibilityGroups: groups,
          sources: [ref],
        }),
      ).toThrow();
    }

    // Sparse arrays
    expect(() =>
      compareMigrationForeignKeyTypeFit({
        ...input,
        sources: new Array<MigrationSource>(1),
      }),
    ).toThrow('invalid source');

    // Duplicate sources
    expect(() =>
      compareMigrationForeignKeyTypeFit({
        ...input,
        sources: [ref, { ...ref }],
      }),
    ).toThrow('invalid source');

    // Invalid source path
    for (const path of ['.', 'migrations/', 'migrations/.', 'migrations//005.sql', '../005.sql']) {
      expect(() =>
        compareMigrationForeignKeyTypeFit({
          ...input,
          sources: [{ path, line: 1 }],
        }),
      ).toThrow('invalid source');
    }

    // Too many sources
    expect(() =>
      compareMigrationForeignKeyTypeFit({
        ...input,
        sources: Array.from({ length: 101 }, (_, i) => ({
          path: 'migrations/005.sql',
          line: i + 1,
        })),
      }),
    ).toThrow('invalid input');

    // Too many foreign keys (bounded join)
    expect(() =>
      compareMigrationForeignKeyTypeFit({
        ...input,
        before: {
          complete: true,
          foreignKeys: Array(10001).fill(input.before.foreignKeys[0]),
        },
      }),
    ).toThrow('invalid inventory');

    // Too many type mappings
    const tooManyGroups: Record<string, string> = {};
    for (let i = 0; i < 10001; i++) tooManyGroups[`t${i}`] = `g${i}`;
    expect(() =>
      compareMigrationForeignKeyTypeFit({
        ...input,
        typeCompatibilityGroups: tooManyGroups,
      }),
    ).toThrow('invalid type compatibility groups');

    // Output limit exceeded
    const manyBefore = Array.from({ length: 5001 }, (_, i) =>
      fk(
        'public',
        'orders',
        `fk_${i}`,
        ['c1', 'c2'],
        ['int4', 'int4'],
        'public',
        'users',
        ['r1', 'r2'],
        ['int4', 'int4'],
      ),
    );
    const manyAfter = manyBefore.map((entry) => ({
      ...entry,
      columnTypes: ['int8', 'int8'],
    }));
    expect(() =>
      compareMigrationForeignKeyTypeFit({
        before: { complete: true, foreignKeys: manyBefore },
        after: { complete: true, foreignKeys: manyAfter },
        typeCompatibilityGroups: groups,
        sources: [ref],
      }),
    ).toThrow('output limit exceeded');
  });

  it('rejects padded and control-containing identity parts, types and groups', () => {
    for (const bad of [
      'fk_user ',
      ' fk_user',
      'fk_\u0080user',
      'fk_\u0085user',
      'fk_\u009fuser',
      'fk_\u007fuser',
      'fk_\u001fuser',
    ]) {
      const input = base();
      input.after.foreignKeys[0] = { ...input.after.foreignKeys[0]!, constraint: bad };
      expect(() => compareMigrationForeignKeyTypeFit(input)).toThrow('invalid identity');
    }
    for (const bad of [' int4', 'int4 ', 'int\u0080type']) {
      const input = base();
      input.after.foreignKeys[0] = { ...input.after.foreignKeys[0]!, columnTypes: [bad] };
      expect(() => compareMigrationForeignKeyTypeFit(input)).toThrow('invalid arity');
      expect(() =>
        compareMigrationForeignKeyTypeFit({
          ...base(),
          typeCompatibilityGroups: { [bad]: 'group' },
        }),
      ).toThrow('invalid type compatibility groups');
      expect(() =>
        compareMigrationForeignKeyTypeFit({ ...base(), typeCompatibilityGroups: { int4: bad } }),
      ).toThrow('invalid type compatibility groups');
    }
  });

  it('sorts inconclusive entries across reasons by identity and position', () => {
    const a = fk(
      's',
      't',
      'fk_a',
      ['x', 'y'],
      ['unknown', 'unknown'],
      's',
      'r',
      ['x', 'y'],
      ['int4', 'int4'],
    );
    const z = fk('s', 't', 'fk_z', ['x'], ['int4'], 's', 'r', ['x'], ['int4']);
    const result = compareMigrationForeignKeyTypeFit({
      before: { complete: true, foreignKeys: [z, a, z] },
      after: { complete: true, foreignKeys: [z, a] },
      typeCompatibilityGroups: groups,
      sources: [ref],
    });
    expect(
      result.inconclusive.map((item) => [item.foreignKey?.constraint, item.position, item.code]),
    ).toEqual([
      ['fk_a', 0, 'missing-type-group'],
      ['fk_a', 1, 'missing-type-group'],
      ['fk_z', undefined, 'ambiguous-identity'],
    ]);
  });

  it('rejects a sparse source array even when its prototype supplies the missing index', () => {
    const sources = new Array<MigrationSource>(1);
    const prototype = Object.create(Array.prototype) as MigrationSource[];
    prototype[0] = ref;
    Object.setPrototypeOf(sources, prototype);
    expect(() => compareMigrationForeignKeyTypeFit({ ...base(), sources })).toThrow(
      'invalid source',
    );
  });

  it('rejects prototype-polluted or malformed type group entries', () => {
    expect(() =>
      compareMigrationForeignKeyTypeFit({
        ...base(),
        typeCompatibilityGroups: { int4: '' },
      }),
    ).toThrow('invalid type compatibility groups');

    expect(() =>
      compareMigrationForeignKeyTypeFit({
        ...base(),
        typeCompatibilityGroups: { ' ': 'integer' },
      }),
    ).toThrow('invalid type compatibility groups');

    // Inherited Object.prototype keys like "toString" are ignored as missing group data
    const result = compareMigrationForeignKeyTypeFit({
      before: {
        complete: true,
        foreignKeys: [
          fk('public', 't', 'fk_proto', ['c'], ['toString'], 'public', 'r', ['id'], ['int4']),
        ],
      },
      after: {
        complete: true,
        foreignKeys: [
          fk('public', 't', 'fk_proto', ['c'], ['toString'], 'public', 'r', ['id'], ['int4']),
        ],
      },
      typeCompatibilityGroups: groups,
      sources: [ref],
    });
    expect(result.conclusive).toBe(false);
    expect(result.diagnostics).toEqual([]);
    expect(result.inconclusive[0]?.missingTypes).toEqual(['toString']);
  });
});
