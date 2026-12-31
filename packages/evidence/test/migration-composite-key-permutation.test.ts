import { describe, expect, it } from 'vitest';
import {
  compareMigrationCompositeKeyPermutation as compare,
  type CompositePrimaryKey,
  type MigrationCompositeKeyPermutationInput,
} from '../src/migration-composite-key-permutation.js';

const identity = { schema: 'sales', table: 'orders', constraint: 'orders_pk' };
const beforeSource = { path: 'schema/orders.sql', line: 12 };
const afterSource = { path: 'migrations/012_orders.sql', line: 7 };
const columns = (...names: string[]) => names.map((name, i) => ({ name, ordinal: i + 1 }));
const previous = { ...identity, source: beforeSource, columns: columns('tenant', 'id') };
const current = { ...identity, source: afterSource, columns: columns('id', 'tenant') };

function input(
  before: readonly CompositePrimaryKey[] = [previous],
  after: readonly CompositePrimaryKey[] = [current],
): MigrationCompositeKeyPermutationInput {
  return {
    before: { complete: true, primaryKeys: before },
    after: { complete: true, primaryKeys: after },
  };
}

describe('migration composite primary key permutation', () => {
  it('reports a leading swap with both locations and an empty common prefix', () => {
    expect(compare(input())).toEqual({
      conclusive: true,
      provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
      diagnostics: [
        {
          code: 'primary-key-permuted',
          ...identity,
          beforeColumns: ['tenant', 'id'],
          afterColumns: ['id', 'tenant'],
          firstDivergentOrdinal: 1,
          unchangedPrefix: [],
          beforeSource,
          afterSource,
        },
      ],
    });
  });

  it('stops the prefix at the first divergence even if later columns agree', () => {
    const before = ['tenant', 'region', 'year', 'id', 'seq', 'kind'];
    const after = ['tenant', 'region', 'seq', 'year', 'id', 'kind'];
    const result = compare(
      input(
        [{ ...previous, columns: columns(...before).reverse() }],
        [{ ...current, columns: columns(...after) }],
      ),
    );
    expect(result.diagnostics).toMatchObject([
      {
        code: 'primary-key-permuted',
        beforeColumns: before,
        afterColumns: after,
        firstDivergentOrdinal: 3,
        unchangedPrefix: ['tenant', 'region'],
      },
    ]);
  });

  it('orders independent keys by qualified identity regardless of input order', () => {
    const archive = { schema: 'archive', table: 'orders' };
    const other = { schema: 'sales', table: 'items' };
    const before = [previous, { ...previous, ...archive }, { ...previous, ...other }];
    const after = [
      { ...current, ...other },
      { ...current, ...archive, source: { ...afterSource, line: 33 } },
      current,
    ];
    const original = structuredClone({ before, after });
    const result = compare(input(before, after));
    expect(result.diagnostics).toMatchObject([
      { ...archive, afterSource: { ...afterSource, line: 33 } },
      { ...other, afterSource },
      { ...identity, afterSource },
    ]);
    const shuffle = (keys: typeof before) =>
      keys.toReversed().map((key) => ({ ...key, columns: key.columns.toReversed() }));
    expect(compare(input(shuffle(before), shuffle(after)))).toEqual(result);
    expect({ before, after }).toEqual(original);
  });

  it.each([
    ['unchanged order', previous.columns.toReversed()],
    ['replacement', columns('id', 'region')],
    ['addition', columns('id', 'tenant', 'region')],
    ['removal', columns('id')],
    ['different case', columns('id', 'Tenant')],
  ] as const)('ignores %s', (_, observed) => {
    expect(compare(input([previous], [{ ...current, columns: observed }]))).toMatchObject({
      conclusive: true,
      diagnostics: [],
    });
  });

  it('ignores single-column keys and keys present on only one side', () => {
    const single = { ...previous, columns: columns('id') };
    for (const data of [input([single], [single]), input([], [current]), input([previous], [])]) {
      expect(compare(data)).toMatchObject({ conclusive: true, diagnostics: [] });
    }
  });

  it.each([{ schema: 'Sales' }, { table: 'items' }, { constraint: 'new_pk' }])(
    'does not pair a changed identity %o',
    (change) => {
      expect(compare(input([previous], [{ ...current, ...change }])).diagnostics).toEqual([]);
    },
  );

  it('keeps dotted identity components distinct', () => {
    const before = { ...previous, schema: 'a.b', table: 'c' };
    const after = { ...current, schema: 'a', table: 'b.c' };
    expect(compare(input([before], [after])).diagnostics).toEqual([]);
  });

  it.each([
    ['missing ordinal', [{ name: 'id' }, { name: 'tenant', ordinal: 2 }]],
    [
      'null ordinal',
      [
        { name: 'id', ordinal: 1 },
        { name: 'tenant', ordinal: null },
      ],
    ],
    [
      'duplicate ordinal',
      [
        { name: 'id', ordinal: 1 },
        { name: 'tenant', ordinal: 1 },
      ],
    ],
    [
      'gap',
      [
        { name: 'id', ordinal: 1 },
        { name: 'tenant', ordinal: 3 },
      ],
    ],
    ['duplicate column', columns('id', 'tenant', 'id')],
    ['repeated observation', [...current.columns, current.columns[0]!]],
  ] as const)('treats %s as unknown without hiding other permutations', (_, observed) => {
    const other = { ...previous, schema: 'warehouse' };
    const data = input(
      [other, previous],
      [
        { ...current, schema: 'warehouse' },
        { ...current, columns: observed },
      ],
    );
    const result = compare(data);
    expect(result.conclusive).toBe(false);
    expect(result.diagnostics).toMatchObject([
      { code: 'primary-key-order-unknown', ...identity, side: 'after', beforeSource, afterSource },
      { code: 'primary-key-permuted', schema: 'warehouse' },
    ]);
    expect(
      compare(input([previous], [{ ...current, columns: observed.toReversed() }])).diagnostics,
    ).toEqual([result.diagnostics[0]]);
  });

  it('distinguishes unknown before order from uncertainty on both sides', () => {
    const unknown = { ...previous, columns: [{ name: 'id' }, { name: 'tenant' }] };
    expect(compare(input([unknown])).diagnostics).toMatchObject([
      { code: 'primary-key-order-unknown', side: 'before' },
    ]);
    expect(compare(input([unknown], [unknown])).diagnostics).toMatchObject([
      { code: 'primary-key-order-unknown', side: 'both' },
    ]);
  });

  it('leaves known membership changes to the membership check even without ordinals', () => {
    const changed = { ...current, columns: [{ name: 'id' }, { name: 'region' }] };
    expect(compare(input([previous], [changed]))).toMatchObject({
      conclusive: true,
      diagnostics: [],
    });
  });

  it.each(['before', 'after', 'both'])(
    'suppresses findings for incomplete inventories on %s',
    (side) => {
      const data = input();
      expect(
        compare({
          before: { ...data.before, complete: side === 'after' },
          after: { ...data.after, complete: side === 'before' },
        }),
      ).toMatchObject({ conclusive: false, diagnostics: [] });
    },
  );
});

describe('composite key input validation', () => {
  it.each([
    { schema: ' ' },
    { table: 'bad\nname' },
    { constraint: 'a'.repeat(257) },
    { columns: columns('id', '\u007f') },
    { columns: [] },
    { columns: Array(2) },
    { columns: columns(...Array.from({ length: 65 }, (_, i) => String(i))) },
    { source: { path: '../schema.sql', line: 1 } },
    { source: { path: '/schema.sql', line: 1 } },
    { source: { path: 'x'.repeat(513), line: 1 } },
    { source: { ...afterSource, line: 0 } },
    { source: { ...afterSource, line: Number.MAX_SAFE_INTEGER + 1 } },
  ])('rejects malformed key metadata %#', (change) => {
    expect(() => compare(input([previous], [{ ...current, ...change }]))).toThrow();
  });

  it.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, NaN])(
    'rejects invalid ordinal %s',
    (ordinal) => {
      const bad = { ...previous, columns: [{ name: 'id', ordinal }] };
      expect(() => compare(input([bad], []))).toThrow('invalid ordinal');
    },
  );

  it('rejects conflicting primary key declarations on one table', () => {
    expect(() => compare(input([previous, previous]))).toThrow('duplicate primary key');
    expect(() => compare(input([previous, { ...previous, constraint: 'another' }]))).toThrow(
      'duplicate primary key',
    );
  });

  it('rejects sparse, oversized or malformed inventories even on incomplete input', () => {
    const after = { ...input().after, complete: false };
    for (const before of [
      null,
      { complete: 1, primaryKeys: [] },
      { complete: true, primaryKeys: Array(1) },
      { complete: true, primaryKeys: Array(10_001).fill(previous) },
    ]) {
      expect(() => compare({ before, after } as MigrationCompositeKeyPermutationInput)).toThrow();
    }
  });
});
