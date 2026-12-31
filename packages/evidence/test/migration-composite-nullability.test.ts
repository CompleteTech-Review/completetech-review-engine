import { describe, expect, it } from 'vitest';
import {
  compareMigrationCompositeNullability,
  type CompositeForeignKeyDefinition,
} from '../src/migration-composite-nullability.js';

const ref = { path: 'migrations/009.sql', line: 24 };
const fk = (
  overrides: Partial<CompositeForeignKeyDefinition> = {},
): CompositeForeignKeyDefinition => ({
  table: { schema: 'sales', table: 'orders' },
  constraint: 'orders_customer_fk',
  match: 'FULL',
  columns: [
    { name: 'tenant_id', nullability: 'nullable' },
    { name: 'region_id', nullability: 'nullable' },
    { name: 'customer_id', nullability: 'nullable' },
  ],
  ...overrides,
});
const base = () => ({
  before: { complete: true, foreignKeys: [fk()] },
  after: {
    complete: true,
    foreignKeys: [
      fk({
        columns: [
          { name: 'tenant_id', nullability: 'nonnullable' },
          { name: 'region_id', nullability: 'nullable' },
          { name: 'customer_id', nullability: 'nullable' },
        ],
      }),
    ],
  },
  sources: [ref],
});

describe('migration composite foreign key nullability', () => {
  it('identifies remaining nullable columns in a partially tightened MATCH FULL key', () => {
    expect(compareMigrationCompositeNullability(base())).toEqual({
      conclusive: true,
      provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
      diagnostics: [
        {
          code: 'composite-match-full-nullability-tightened',
          table: { schema: 'sales', table: 'orders' },
          constraint: 'orders_customer_fk',
          match: 'FULL',
          columns: ['tenant_id', 'region_id', 'customer_id'],
          tightenedColumns: ['tenant_id'],
          affectedNullableColumns: ['region_id', 'customer_id'],
          sources: [ref],
        },
      ],
    });
  });

  it('produces no diagnostic when all columns in the key are tightened', () => {
    const input = base();
    input.after.foreignKeys = [
      fk({
        columns: [
          { name: 'tenant_id', nullability: 'nonnullable' },
          { name: 'region_id', nullability: 'nonnullable' },
          { name: 'customer_id', nullability: 'nonnullable' },
        ],
      }),
    ];
    expect(compareMigrationCompositeNullability(input)).toEqual({
      conclusive: true,
      provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
      diagnostics: [],
    });
  });

  it('produces no diagnostic for an already mixed key', () => {
    const input = base();
    input.before.foreignKeys = [
      fk({
        columns: [
          { name: 'tenant_id', nullability: 'nonnullable' },
          { name: 'region_id', nullability: 'nullable' },
          { name: 'customer_id', nullability: 'nullable' },
        ],
      }),
    ];
    input.after.foreignKeys = [
      fk({
        columns: [
          { name: 'tenant_id', nullability: 'nonnullable' },
          { name: 'region_id', nullability: 'nonnullable' },
          { name: 'customer_id', nullability: 'nullable' },
        ],
      }),
    ];
    expect(compareMigrationCompositeNullability(input).diagnostics).toEqual([]);
  });

  it('produces no diagnostic for MATCH SIMPLE foreign keys', () => {
    const input = base();
    input.before.foreignKeys = [fk({ match: 'SIMPLE' })];
    input.after.foreignKeys = [
      fk({
        match: 'SIMPLE',
        columns: [
          { name: 'tenant_id', nullability: 'nonnullable' },
          { name: 'region_id', nullability: 'nullable' },
          { name: 'customer_id', nullability: 'nullable' },
        ],
      }),
    ];
    expect(compareMigrationCompositeNullability(input).diagnostics).toEqual([]);
  });

  it('produces no diagnostic for single-column foreign keys', () => {
    const input = base();
    input.before.foreignKeys = [
      fk({ columns: [{ name: 'customer_id', nullability: 'nullable' }] }),
    ];
    input.after.foreignKeys = [
      fk({ columns: [{ name: 'customer_id', nullability: 'nonnullable' }] }),
    ];
    expect(compareMigrationCompositeNullability(input).diagnostics).toEqual([]);
  });

  it('distinguishes duplicate constraint names in separate schemas deterministically', () => {
    const input = base();
    input.before.foreignKeys = [
      fk({ table: { schema: 'sales', table: 'orders' } }),
      fk({ table: { schema: 'archive', table: 'orders' } }),
    ];
    input.after.foreignKeys = [
      fk({
        table: { schema: 'sales', table: 'orders' },
        columns: [
          { name: 'tenant_id', nullability: 'nonnullable' },
          { name: 'region_id', nullability: 'nullable' },
          { name: 'customer_id', nullability: 'nullable' },
        ],
      }),
      fk({
        table: { schema: 'archive', table: 'orders' },
        columns: [
          { name: 'tenant_id', nullability: 'nullable' },
          { name: 'region_id', nullability: 'nonnullable' },
          { name: 'customer_id', nullability: 'nullable' },
        ],
      }),
    ];
    const result = compareMigrationCompositeNullability(input);
    expect(result.conclusive).toBe(true);
    expect(result.diagnostics.map((d) => d.table.schema)).toEqual(['archive', 'sales']);
    expect(result.diagnostics[0]?.affectedNullableColumns).toEqual(['tenant_id', 'customer_id']);
    expect(result.diagnostics[1]?.affectedNullableColumns).toEqual(['region_id', 'customer_id']);
  });

  it('treats unknown nullability on retained composite MATCH FULL keys as inconclusive', () => {
    const input = base();
    input.after.foreignKeys = [
      fk({
        columns: [
          { name: 'tenant_id', nullability: 'nonnullable' },
          { name: 'region_id', nullability: 'unknown' },
          { name: 'customer_id', nullability: 'nullable' },
        ],
      }),
    ];
    expect(compareMigrationCompositeNullability(input)).toEqual({
      conclusive: false,
      provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
      diagnostics: [],
    });

    const beforeUnknown = base();
    beforeUnknown.before.foreignKeys = [
      fk({
        columns: [
          { name: 'tenant_id', nullability: 'unknown' },
          { name: 'region_id', nullability: 'nullable' },
          { name: 'customer_id', nullability: 'nullable' },
        ],
      }),
    ];
    expect(compareMigrationCompositeNullability(beforeUnknown).conclusive).toBe(false);
    expect(compareMigrationCompositeNullability(beforeUnknown).diagnostics).toEqual([]);
  });

  it('skips constraints with changed membership, column order, or match semantics', () => {
    const changedOrder = base();
    changedOrder.after.foreignKeys = [
      fk({
        columns: [
          { name: 'region_id', nullability: 'nullable' },
          { name: 'tenant_id', nullability: 'nonnullable' },
          { name: 'customer_id', nullability: 'nullable' },
        ],
      }),
    ];
    expect(compareMigrationCompositeNullability(changedOrder).diagnostics).toEqual([]);

    const changedMembership = base();
    changedMembership.after.foreignKeys = [
      fk({
        columns: [
          { name: 'tenant_id', nullability: 'nonnullable' },
          { name: 'region_id', nullability: 'nullable' },
        ],
      }),
    ];
    expect(compareMigrationCompositeNullability(changedMembership).diagnostics).toEqual([]);

    const changedMatch = base();
    changedMatch.after.foreignKeys = [
      fk({
        match: 'SIMPLE',
        columns: [
          { name: 'tenant_id', nullability: 'nonnullable' },
          { name: 'region_id', nullability: 'nullable' },
          { name: 'customer_id', nullability: 'nullable' },
        ],
      }),
    ];
    expect(compareMigrationCompositeNullability(changedMatch).diagnostics).toEqual([]);
  });

  it('returns inconclusive with no diagnostics when either inventory is incomplete', () => {
    const input = base();
    input.before.complete = false;
    expect(compareMigrationCompositeNullability(input)).toMatchObject({
      conclusive: false,
      diagnostics: [],
    });
    input.before.complete = true;
    input.after.complete = false;
    expect(compareMigrationCompositeNullability(input)).toMatchObject({
      conclusive: false,
      diagnostics: [],
    });
  });

  it('sorts migration sources deterministically and rejects invalid or duplicate sources', () => {
    const result = compareMigrationCompositeNullability({
      ...base(),
      sources: [
        { path: 'migrations/010.sql', line: 5 },
        { path: 'migrations/009.sql', line: 24 },
      ],
    });
    expect(result.diagnostics[0]?.sources).toEqual([
      { path: 'migrations/009.sql', line: 24 },
      { path: 'migrations/010.sql', line: 5 },
    ]);

    for (const badSources of [
      [],
      new Array(1),
      [ref, ref],
      [{ path: '../bad.sql', line: 1 }],
      [{ path: 'migrations/009.sql', line: 0 }],
      Array.from({ length: 101 }, (_, i) => ({ path: 'migrations/009.sql', line: i + 1 })),
    ]) {
      expect(() =>
        compareMigrationCompositeNullability({ ...base(), sources: badSources }),
      ).toThrow('invalid source');
    }
  });

  it('rejects duplicate constraints, duplicate or empty columns, sparse arrays, and invalid bounds', () => {
    expect(() =>
      compareMigrationCompositeNullability({
        ...base(),
        before: { complete: true, foreignKeys: [fk(), fk()] },
      }),
    ).toThrow('duplicate foreign key constraint');

    expect(() =>
      compareMigrationCompositeNullability({
        ...base(),
        before: { complete: true, foreignKeys: [fk({ columns: [] })] },
      }),
    ).toThrow('invalid foreign key columns');

    expect(() =>
      compareMigrationCompositeNullability({
        ...base(),
        before: {
          complete: true,
          foreignKeys: [
            fk({
              columns: [
                { name: 'tenant_id', nullability: 'nullable' },
                { name: 'tenant_id', nullability: 'nullable' },
              ],
            }),
          ],
        },
      }),
    ).toThrow('duplicate foreign key column');

    const sparseColumns = new Array<CompositeForeignKeyDefinition['columns'][number]>(2);
    sparseColumns[0] = { name: 'tenant_id', nullability: 'nullable' };
    expect(() =>
      compareMigrationCompositeNullability({
        ...base(),
        before: { complete: true, foreignKeys: [fk({ columns: sparseColumns })] },
      }),
    ).toThrow('invalid foreign key');

    expect(() =>
      compareMigrationCompositeNullability({
        ...base(),
        before: { complete: true, foreignKeys: Array(10001).fill(fk()) },
      }),
    ).toThrow('invalid inventory');
  });
});
