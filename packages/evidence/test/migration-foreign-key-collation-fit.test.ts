import { describe, expect, it } from 'vitest';
import {
  compareMigrationForeignKeyCollationFit,
  type CollationCompatibilityGroupEntry,
  type ForeignKeyCollationDefinition,
  type MigrationSource,
} from '../src/migration-foreign-key-collation-fit.js';

const ref: MigrationSource = { path: 'migrations/007.sql', line: 18 };
const otherRef: MigrationSource = { path: 'migrations/007.sql', line: 42 };

const groups: readonly CollationCompatibilityGroupEntry[] = [
  { collation: 'en_US.utf8', group: 'utf8-en' },
  { collation: 'en-US-x-icu', group: 'utf8-en' },
  { collation: 'C', group: 'binary' },
  { collation: 'POSIX', group: 'binary' },
  { collation: 'fr_FR.utf8', group: 'utf8-fr' },
];

const fk = (
  schema: string,
  table: string,
  constraint: string,
  columns: readonly string[],
  columnCollations: readonly string[],
  referencedSchema: string,
  referencedTable: string,
  referencedColumns: readonly string[],
  referencedColumnCollations: readonly string[],
): ForeignKeyCollationDefinition => ({
  schema,
  table,
  constraint,
  columns,
  columnCollations,
  referencedSchema,
  referencedTable,
  referencedColumns,
  referencedColumnCollations,
});

const base = () => ({
  before: {
    complete: true,
    foreignKeys: [
      fk(
        'a',
        'orders',
        'fk_customer',
        ['customer_code'],
        ['en_US.utf8'],
        'a',
        'customers',
        ['code'],
        ['en_US.utf8'],
      ),
      fk(
        'b',
        'orders',
        'fk_customer',
        ['customer_code'],
        ['en_US.utf8'],
        'b',
        'customers',
        ['code'],
        ['en_US.utf8'],
      ),
      fk(
        'a',
        'items',
        'fk_dropped',
        ['order_code'],
        ['en_US.utf8'],
        'a',
        'orders',
        ['code'],
        ['en_US.utf8'],
      ),
    ],
  },
  after: {
    complete: true,
    foreignKeys: [
      fk(
        'a',
        'orders',
        'fk_customer',
        ['customer_code'],
        ['C'],
        'a',
        'customers',
        ['code'],
        ['en_US.utf8'],
      ),
      fk(
        'b',
        'orders',
        'fk_customer',
        ['customer_code'],
        ['en_US.utf8'],
        'b',
        'customers',
        ['code'],
        ['en_US.utf8'],
      ),
      fk('a', 'items', 'fk_added', ['tag_code'], ['C'], 'a', 'tags', ['code'], ['en_US.utf8']),
    ],
  },
  collationCompatibilityGroups: groups,
  sources: [otherRef, ref],
});

describe('migration foreign key collation fit', () => {
  it('flags newly incompatible pairs with static_tool provenance and sorted sources without mutating input', () => {
    const input = base();
    const copy = structuredClone(input);
    const result = compareMigrationForeignKeyCollationFit(input);

    expect(result).toEqual({
      conclusive: true,
      provenance: {
        validatorVersion: '1.0.0',
        maxEvidenceLevel: 'static_tool',
      },
      diagnostics: [
        {
          code: 'foreign-key-collation-incompatible',
          foreignKey: {
            schema: 'a',
            table: 'orders',
            constraint: 'fk_customer',
            columns: ['customer_code'],
            referencedSchema: 'a',
            referencedTable: 'customers',
            referencedColumns: ['code'],
          },
          position: 0,
          referencingColumn: 'customer_code',
          referencedColumn: 'code',
          before: {
            referencingCollation: 'en_US.utf8',
            referencedCollation: 'en_US.utf8',
            referencingGroup: 'utf8-en',
            referencedGroup: 'utf8-en',
          },
          after: {
            referencingCollation: 'C',
            referencedCollation: 'en_US.utf8',
            referencingGroup: 'binary',
            referencedGroup: 'utf8-en',
          },
          sources: [ref, otherRef],
        },
      ],
      inconclusive: [],
    });
    expect(input).toEqual(copy);

    expect(
      compareMigrationForeignKeyCollationFit({
        ...input,
        before: { ...input.before, foreignKeys: [...input.before.foreignKeys].reverse() },
        after: { ...input.after, foreignKeys: [...input.after.foreignKeys].reverse() },
        collationCompatibilityGroups: [...input.collationCompatibilityGroups].reverse(),
      }),
    ).toEqual(result);
  });

  it('compares composite keys position by position and reports only the affected position', () => {
    const result = compareMigrationForeignKeyCollationFit({
      before: {
        complete: true,
        foreignKeys: [
          fk(
            'public',
            'order_items',
            'fk_order_tenant',
            ['tenant_code', 'order_code'],
            ['en_US.utf8', 'C'],
            'public',
            'orders',
            ['tenant_code', 'code'],
            ['en-US-x-icu', 'POSIX'],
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
            ['tenant_code', 'order_code'],
            ['en-US-x-icu', 'C'],
            'public',
            'orders',
            ['tenant_code', 'code'],
            ['en_US.utf8', 'fr_FR.utf8'],
          ),
        ],
      },
      collationCompatibilityGroups: groups,
      sources: [ref],
    });

    expect(result.conclusive).toBe(true);
    expect(result.inconclusive).toEqual([]);
    expect(result.diagnostics).toEqual([
      {
        code: 'foreign-key-collation-incompatible',
        foreignKey: {
          schema: 'public',
          table: 'order_items',
          constraint: 'fk_order_tenant',
          columns: ['tenant_code', 'order_code'],
          referencedSchema: 'public',
          referencedTable: 'orders',
          referencedColumns: ['tenant_code', 'code'],
        },
        position: 1,
        referencingColumn: 'order_code',
        referencedColumn: 'code',
        before: {
          referencingCollation: 'C',
          referencedCollation: 'POSIX',
          referencingGroup: 'binary',
          referencedGroup: 'binary',
        },
        after: {
          referencingCollation: 'C',
          referencedCollation: 'fr_FR.utf8',
          referencingGroup: 'binary',
          referencedGroup: 'utf8-fr',
        },
        sources: [ref],
      },
    ]);
  });

  it('treats same names in separate schemas independently', () => {
    const result = compareMigrationForeignKeyCollationFit({
      before: {
        complete: true,
        foreignKeys: [
          fk(
            'tenant_a',
            'orders',
            'fk_customer',
            ['customer_code'],
            ['en_US.utf8'],
            'tenant_a',
            'customers',
            ['code'],
            ['en_US.utf8'],
          ),
          fk(
            'tenant_b',
            'orders',
            'fk_customer',
            ['customer_code'],
            ['en_US.utf8'],
            'tenant_b',
            'customers',
            ['code'],
            ['en_US.utf8'],
          ),
        ],
      },
      after: {
        complete: true,
        foreignKeys: [
          fk(
            'tenant_a',
            'orders',
            'fk_customer',
            ['customer_code'],
            ['en_US.utf8'],
            'tenant_a',
            'customers',
            ['code'],
            ['en_US.utf8'],
          ),
          fk(
            'tenant_b',
            'orders',
            'fk_customer',
            ['customer_code'],
            ['fr_FR.utf8'],
            'tenant_b',
            'customers',
            ['code'],
            ['en_US.utf8'],
          ),
        ],
      },
      collationCompatibilityGroups: groups,
      sources: [ref],
    });

    expect(result.conclusive).toBe(true);
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]?.foreignKey.schema).toBe('tenant_b');
    expect(result.diagnostics[0]?.foreignKey.referencedSchema).toBe('tenant_b');
  });

  it('does not flag equivalent aliases, both sides changing together, pre-existing mismatches or repaired mismatches', () => {
    const result = compareMigrationForeignKeyCollationFit({
      before: {
        complete: true,
        foreignKeys: [
          // Equivalent alias change: en_US.utf8 <-> en-US-x-icu (both utf8-en)
          fk('s', 't1', 'fk_alias', ['c'], ['en_US.utf8'], 's', 'r1', ['id'], ['en-US-x-icu']),
          // Both sides change together to the same compatibility group (binary)
          fk('s', 't2', 'fk_both', ['c'], ['en_US.utf8'], 's', 'r2', ['id'], ['en_US.utf8']),
          // Pre-existing mismatch: utf8-en vs binary before and after
          fk('s', 't3', 'fk_preexisting', ['c'], ['en_US.utf8'], 's', 'r3', ['id'], ['C']),
          // Repaired mismatch: utf8-en vs binary becomes binary vs binary
          fk('s', 't4', 'fk_repaired', ['c'], ['en_US.utf8'], 's', 'r4', ['id'], ['C']),
        ],
      },
      after: {
        complete: true,
        foreignKeys: [
          fk('s', 't1', 'fk_alias', ['c'], ['en-US-x-icu'], 's', 'r1', ['id'], ['en_US.utf8']),
          fk('s', 't2', 'fk_both', ['c'], ['C'], 's', 'r2', ['id'], ['POSIX']),
          fk('s', 't3', 'fk_preexisting', ['c'], ['en_US.utf8'], 's', 'r3', ['id'], ['POSIX']),
          fk('s', 't4', 'fk_repaired', ['c'], ['C'], 's', 'r4', ['id'], ['POSIX']),
        ],
      },
      collationCompatibilityGroups: groups,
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

  it('does not infer incompatibility from distinct collation names when group data is missing', () => {
    const result = compareMigrationForeignKeyCollationFit({
      before: {
        complete: true,
        foreignKeys: [
          fk(
            'public',
            'orders',
            'fk_custom',
            ['code'],
            ['custom_a'],
            'public',
            'meta',
            ['code'],
            ['custom_a'],
          ),
          fk(
            'public',
            'orders',
            'fk_known',
            ['customer_code'],
            ['en_US.utf8'],
            'public',
            'customers',
            ['code'],
            ['en_US.utf8'],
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
            ['code'],
            ['custom_a'],
            'public',
            'meta',
            ['code'],
            ['custom_b'],
          ),
          fk(
            'public',
            'orders',
            'fk_known',
            ['customer_code'],
            ['C'],
            'public',
            'customers',
            ['code'],
            ['en_US.utf8'],
          ),
        ],
      },
      collationCompatibilityGroups: groups,
      sources: [ref],
    });

    expect(result.conclusive).toBe(false);
    expect(result.inconclusive).toEqual([
      {
        code: 'missing-collation-group',
        detail: 'missing collation compatibility group for column pair',
        foreignKey: {
          schema: 'public',
          table: 'orders',
          constraint: 'fk_custom',
          columns: ['code'],
          referencedSchema: 'public',
          referencedTable: 'meta',
          referencedColumns: ['code'],
        },
        position: 0,
        missingCollations: ['custom_a', 'custom_b'],
        sources: [ref],
      },
    ]);
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]?.foreignKey.constraint).toBe('fk_known');
  });

  it('treats conflicting collation group mappings as inconclusive without emitting diagnostics for affected pairs', () => {
    const result = compareMigrationForeignKeyCollationFit({
      before: {
        complete: true,
        foreignKeys: [
          fk(
            'public',
            'orders',
            'fk_conflict',
            ['code'],
            ['en_US.utf8'],
            'public',
            'customers',
            ['code'],
            ['en_US.utf8'],
          ),
          fk(
            'public',
            'orders',
            'fk_clean',
            ['tag_code'],
            ['C'],
            'public',
            'tags',
            ['code'],
            ['POSIX'],
          ),
        ],
      },
      after: {
        complete: true,
        foreignKeys: [
          fk(
            'public',
            'orders',
            'fk_conflict',
            ['code'],
            ['fr_FR.utf8'],
            'public',
            'customers',
            ['code'],
            ['en_US.utf8'],
          ),
          fk(
            'public',
            'orders',
            'fk_clean',
            ['tag_code'],
            ['fr_FR.utf8'],
            'public',
            'tags',
            ['code'],
            ['POSIX'],
          ),
        ],
      },
      collationCompatibilityGroups: [
        ...groups,
        { collation: 'en_US.utf8', group: 'utf8-alt' },
        // Identical duplicate entry is not a conflict
        { collation: 'C', group: 'binary' },
      ],
      sources: [ref],
    });

    expect(result.conclusive).toBe(false);
    expect(result.inconclusive).toEqual([
      {
        code: 'conflicting-collation-group',
        detail: 'conflicting collation compatibility group for column pair',
        foreignKey: {
          schema: 'public',
          table: 'orders',
          constraint: 'fk_conflict',
          columns: ['code'],
          referencedSchema: 'public',
          referencedTable: 'customers',
          referencedColumns: ['code'],
        },
        position: 0,
        conflictingCollations: ['en_US.utf8'],
        sources: [ref],
      },
    ]);
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]?.foreignKey.constraint).toBe('fk_clean');
  });

  it('reports both conflicting and missing group data on the same column pair deterministically', () => {
    const result = compareMigrationForeignKeyCollationFit({
      before: {
        complete: true,
        foreignKeys: [
          fk(
            'public',
            'orders',
            'fk_both_bad',
            ['code'],
            ['en_US.utf8'],
            'public',
            'customers',
            ['code'],
            ['unknown_col'],
          ),
        ],
      },
      after: {
        complete: true,
        foreignKeys: [
          fk(
            'public',
            'orders',
            'fk_both_bad',
            ['code'],
            ['en_US.utf8'],
            'public',
            'customers',
            ['code'],
            ['unknown_col'],
          ),
        ],
      },
      collationCompatibilityGroups: [...groups, { collation: 'en_US.utf8', group: 'utf8-other' }],
      sources: [ref],
    });

    expect(result.conclusive).toBe(false);
    expect(result.diagnostics).toEqual([]);
    expect(result.inconclusive.map((item) => item.code)).toEqual([
      'conflicting-collation-group',
      'missing-collation-group',
    ]);
  });

  it('treats duplicate identities and retargeted constraints as inconclusive', () => {
    const dupBefore = compareMigrationForeignKeyCollationFit({
      before: {
        complete: true,
        foreignKeys: [
          fk(
            'public',
            'orders',
            'fk_dup',
            ['customer_code'],
            ['en_US.utf8'],
            'public',
            'customers',
            ['code'],
            ['en_US.utf8'],
          ),
          fk(
            'public',
            'orders',
            'fk_dup',
            ['customer_code'],
            ['en_US.utf8'],
            'public',
            'accounts',
            ['code'],
            ['en_US.utf8'],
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
            ['customer_code'],
            ['C'],
            'public',
            'customers',
            ['code'],
            ['en_US.utf8'],
          ),
        ],
      },
      collationCompatibilityGroups: groups,
      sources: [ref],
    });
    expect(dupBefore.conclusive).toBe(false);
    expect(dupBefore.diagnostics).toEqual([]);
    expect(dupBefore.inconclusive.some((item) => item.code === 'ambiguous-identity')).toBe(true);

    const retargeted = compareMigrationForeignKeyCollationFit({
      before: {
        complete: true,
        foreignKeys: [
          fk(
            'public',
            'order_items',
            'fk_order',
            ['tenant_code', 'order_code'],
            ['en_US.utf8', 'C'],
            'public',
            'orders',
            ['tenant_code', 'code'],
            ['en_US.utf8', 'C'],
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
            ['order_code', 'tenant_code'],
            ['C', 'en_US.utf8'],
            'public',
            'orders',
            ['code', 'tenant_code'],
            ['fr_FR.utf8', 'en_US.utf8'],
          ),
        ],
      },
      collationCompatibilityGroups: groups,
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
          columns: ['tenant_code', 'order_code'],
          referencedSchema: 'public',
          referencedTable: 'orders',
          referencedColumns: ['tenant_code', 'code'],
        },
        sources: [ref],
      },
    ]);
  });

  it('treats incomplete inventories as inconclusive with no diagnostics', () => {
    const input = base();
    const beforeIncomplete = compareMigrationForeignKeyCollationFit({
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

    const afterIncomplete = compareMigrationForeignKeyCollationFit({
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

    for (const malformed of [
      fk('public', 't', 'fk_bad', ['a', 'b'], ['C', 'C'], 'public', 'u', ['id'], ['C']),
      fk('public', 't', 'fk_bad', ['a'], ['C', 'C'], 'public', 'u', ['id'], ['C']),
      fk('public', 't', 'fk_bad', ['a'], ['C'], 'public', 'u', ['id'], ['C', 'C']),
      fk('public', 't', 'fk_empty', [], [], 'public', 'u', [], []),
      fk(
        'public',
        't',
        'fk_dup_col',
        ['a', 'a'],
        ['C', 'C'],
        'public',
        'u',
        ['x', 'y'],
        ['C', 'C'],
      ),
      fk(
        'public',
        't',
        'fk_wide',
        Array.from({ length: 65 }, (_, i) => `c${i}`),
        Array.from({ length: 65 }, () => 'C'),
        'public',
        'u',
        Array.from({ length: 65 }, (_, i) => `r${i}`),
        Array.from({ length: 65 }, () => 'C'),
      ),
    ]) {
      expect(() =>
        compareMigrationForeignKeyCollationFit({
          before: { complete: true, foreignKeys: [malformed] },
          after: { complete: true, foreignKeys: [] },
          collationCompatibilityGroups: groups,
          sources: [ref],
        }),
      ).toThrow();
    }

    expect(() =>
      compareMigrationForeignKeyCollationFit({
        ...input,
        sources: new Array<MigrationSource>(1),
      }),
    ).toThrow('invalid source');

    expect(() =>
      compareMigrationForeignKeyCollationFit({
        ...input,
        collationCompatibilityGroups: new Array<CollationCompatibilityGroupEntry>(1),
      }),
    ).toThrow('invalid collation compatibility groups');

    expect(() =>
      compareMigrationForeignKeyCollationFit({
        ...input,
        sources: [ref, { ...ref }],
      }),
    ).toThrow('invalid source');

    for (const path of ['.', 'migrations/', 'migrations/.', 'migrations//007.sql', '../007.sql']) {
      expect(() =>
        compareMigrationForeignKeyCollationFit({
          ...input,
          sources: [{ path, line: 1 }],
        }),
      ).toThrow('invalid source');
    }

    expect(() =>
      compareMigrationForeignKeyCollationFit({
        ...input,
        sources: Array.from({ length: 101 }, (_, i) => ({
          path: 'migrations/007.sql',
          line: i + 1,
        })),
      }),
    ).toThrow('invalid input');

    expect(() =>
      compareMigrationForeignKeyCollationFit({
        ...input,
        before: {
          complete: true,
          foreignKeys: Array(10001).fill(input.before.foreignKeys[0]),
        },
      }),
    ).toThrow('invalid inventory');

    const tooManyGroups = Array.from({ length: 10001 }, (_, i) => ({
      collation: `c${i}`,
      group: `g${i}`,
    }));
    expect(() =>
      compareMigrationForeignKeyCollationFit({
        ...input,
        collationCompatibilityGroups: tooManyGroups,
      }),
    ).toThrow('invalid collation compatibility groups');

    const manyBefore = Array.from({ length: 5001 }, (_, i) =>
      fk(
        'public',
        'orders',
        `fk_${i}`,
        ['c1', 'c2'],
        ['en_US.utf8', 'en_US.utf8'],
        'public',
        'customers',
        ['r1', 'r2'],
        ['en_US.utf8', 'en_US.utf8'],
      ),
    );
    const manyAfter = manyBefore.map((entry) => ({
      ...entry,
      columnCollations: ['C', 'C'],
    }));
    expect(() =>
      compareMigrationForeignKeyCollationFit({
        before: { complete: true, foreignKeys: manyBefore },
        after: { complete: true, foreignKeys: manyAfter },
        collationCompatibilityGroups: groups,
        sources: [ref],
      }),
    ).toThrow('output limit exceeded');
  });

  it('rejects padded and control-containing identity parts, collations and groups', () => {
    for (const bad of [
      'fk_customer ',
      ' fk_customer',
      'fk_\u0080customer',
      'fk_\u0085customer',
      'fk_\u009fcustomer',
      'fk_\u007fcustomer',
      'fk_\u001fcustomer',
    ]) {
      const input = base();
      input.after.foreignKeys[0] = { ...input.after.foreignKeys[0]!, constraint: bad };
      expect(() => compareMigrationForeignKeyCollationFit(input)).toThrow('invalid identity');
    }
    for (const bad of [' C', 'C ', 'col\u0080name']) {
      const input = base();
      input.after.foreignKeys[0] = { ...input.after.foreignKeys[0]!, columnCollations: [bad] };
      expect(() => compareMigrationForeignKeyCollationFit(input)).toThrow('invalid arity');
      expect(() =>
        compareMigrationForeignKeyCollationFit({
          ...base(),
          collationCompatibilityGroups: [{ collation: bad, group: 'group' }],
        }),
      ).toThrow('invalid collation compatibility groups');
      expect(() =>
        compareMigrationForeignKeyCollationFit({
          ...base(),
          collationCompatibilityGroups: [{ collation: 'C', group: bad }],
        }),
      ).toThrow('invalid collation compatibility groups');
    }
  });

  it('sorts inconclusive entries across reasons by identity, position and code', () => {
    const a = fk(
      's',
      't',
      'fk_a',
      ['x', 'y'],
      ['unknown', 'en_US.utf8'],
      's',
      'r',
      ['x', 'y'],
      ['en_US.utf8', 'unknown'],
    );
    const z = fk('s', 't', 'fk_z', ['x'], ['C'], 's', 'r', ['x'], ['C']);
    const result = compareMigrationForeignKeyCollationFit({
      before: { complete: true, foreignKeys: [z, a, z] },
      after: { complete: true, foreignKeys: [z, a] },
      collationCompatibilityGroups: [...groups, { collation: 'en_US.utf8', group: 'utf8-dup' }],
      sources: [ref],
    });
    expect(
      result.inconclusive.map((item) => [item.foreignKey?.constraint, item.position, item.code]),
    ).toEqual([
      ['fk_a', 0, 'conflicting-collation-group'],
      ['fk_a', 0, 'missing-collation-group'],
      ['fk_a', 1, 'conflicting-collation-group'],
      ['fk_a', 1, 'missing-collation-group'],
      ['fk_z', undefined, 'ambiguous-identity'],
    ]);
  });

  it('ignores inherited prototype names as missing group data', () => {
    const result = compareMigrationForeignKeyCollationFit({
      before: {
        complete: true,
        foreignKeys: [
          fk('public', 't', 'fk_proto', ['c'], ['toString'], 'public', 'r', ['id'], ['C']),
        ],
      },
      after: {
        complete: true,
        foreignKeys: [
          fk('public', 't', 'fk_proto', ['c'], ['toString'], 'public', 'r', ['id'], ['C']),
        ],
      },
      collationCompatibilityGroups: groups,
      sources: [ref],
    });
    expect(result.conclusive).toBe(false);
    expect(result.diagnostics).toEqual([]);
    expect(result.inconclusive[0]?.missingCollations).toEqual(['toString']);
  });
});
