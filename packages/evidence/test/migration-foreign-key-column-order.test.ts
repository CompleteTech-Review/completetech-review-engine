import { describe, expect, it } from 'vitest';
import {
  compareMigrationForeignKeyColumnOrder,
  type ForeignKeyColumnOrderDefinition,
  type MigrationForeignKeyColumnOrderInput,
} from '../src/migration-foreign-key-column-order.js';

const sources = [
  { path: 'migrations/010_fk.sql', line: 8 },
  { path: 'migrations/011_fk.sql', line: 21 },
];
const fk = (
  schema: string,
  table: string,
  constraint: string,
  columns: readonly string[],
  referencedSchema: string,
  referencedTable: string,
  referencedColumns: readonly string[],
): ForeignKeyColumnOrderDefinition => ({
  schema,
  table,
  constraint,
  columns,
  referencedSchema,
  referencedTable,
  referencedColumns,
});
const input = (
  overrides: Partial<MigrationForeignKeyColumnOrderInput> = {},
): MigrationForeignKeyColumnOrderInput => ({
  before: {
    complete: true,
    foreignKeys: [
      fk('sales', 'orders', 'fk_order_customer', ['tenant_id', 'customer_id'], 'crm', 'customers', [
        'tenant_id',
        'id',
      ]),
    ],
  },
  after: {
    complete: true,
    foreignKeys: [
      fk('sales', 'orders', 'fk_order_customer', ['tenant_id', 'customer_id'], 'crm', 'customers', [
        'tenant_id',
        'id',
      ]),
    ],
  },
  sources,
  ...overrides,
});

describe('migration foreign key column order comparison', () => {
  it('keeps mappings unchanged when both ordered lists are reordered together', () => {
    const result = compareMigrationForeignKeyColumnOrder(
      input({
        after: {
          complete: true,
          foreignKeys: [
            fk(
              'sales',
              'orders',
              'fk_order_customer',
              ['customer_id', 'tenant_id'],
              'crm',
              'customers',
              ['id', 'tenant_id'],
            ),
          ],
        },
      }),
    );
    expect(result).toMatchObject({
      conclusive: true,
      provenance: { maxEvidenceLevel: 'static_tool' },
      diagnostics: [],
    });
  });

  it('reports actual changed pairings with ordered lists and migration sources', () => {
    const result = compareMigrationForeignKeyColumnOrder(
      input({
        after: {
          complete: true,
          foreignKeys: [
            fk(
              'sales',
              'orders',
              'fk_order_customer',
              ['tenant_id', 'customer_id'],
              'crm',
              'customers',
              ['id', 'tenant_id'],
            ),
          ],
        },
      }),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'changed-foreign-key-column-pairing',
        foreignKey: { schema: 'sales', table: 'orders', constraint: 'fk_order_customer' },
        before: [
          { column: 'tenant_id', referencedColumn: 'tenant_id' },
          { column: 'customer_id', referencedColumn: 'id' },
        ],
        after: [
          { column: 'tenant_id', referencedColumn: 'id' },
          { column: 'customer_id', referencedColumn: 'tenant_id' },
        ],
        sources,
      },
    ]);
  });

  it('uses qualified constraint identities when column names are shared across schemas', () => {
    const result = compareMigrationForeignKeyColumnOrder(
      input({
        before: {
          complete: true,
          foreignKeys: [
            fk('sales', 'orders', 'fk_customer', ['id', 'tenant'], 'crm', 'customers', [
              'id',
              'tenant',
            ]),
            fk('archive', 'orders', 'fk_customer', ['id', 'tenant'], 'legacy', 'customers', [
              'id',
              'tenant',
            ]),
          ],
        },
        after: {
          complete: true,
          foreignKeys: [
            fk('sales', 'orders', 'fk_customer', ['id', 'tenant'], 'crm', 'customers', [
              'tenant',
              'id',
            ]),
            fk('archive', 'orders', 'fk_customer', ['id', 'tenant'], 'legacy', 'customers', [
              'id',
              'tenant',
            ]),
          ],
        },
      }),
    );
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toMatchObject({
      foreignKey: { schema: 'sales', table: 'orders', constraint: 'fk_customer' },
    });
  });

  it('rejects unequal lists and marks ambiguous identities inconclusive', () => {
    expect(() =>
      compareMigrationForeignKeyColumnOrder(
        input({
          before: {
            complete: true,
            foreignKeys: [
              fk(
                'sales',
                'orders',
                'fk_order_customer',
                ['tenant_id', 'customer_id'],
                'crm',
                'customers',
                ['tenant_id'],
              ),
            ],
          },
        }),
      ),
    ).toThrow('invalid foreign key columns');

    const ambiguous = fk(
      'sales',
      'orders',
      'fk_order_customer',
      ['tenant_id', 'customer_id'],
      'crm',
      'customers',
      ['tenant_id', 'id'],
    );
    const result = compareMigrationForeignKeyColumnOrder(
      input({
        before: { complete: true, foreignKeys: [ambiguous, ambiguous] },
      }),
    );
    expect(result.conclusive).toBe(false);
    expect(result.diagnostics).toContainEqual({
      code: 'foreign-key-column-order-inconclusive',
      side: 'before',
      reason: 'ambiguous-identity',
      foreignKey: { schema: 'sales', table: 'orders', constraint: 'fk_order_customer' },
      sources,
    });
  });

  it.each(['before', 'after', 'both'] as const)(
    'marks duplicates on %s inconclusive while comparing other constraints',
    (side) => {
      const duplicate = input().before.foreignKeys[0]!;
      const other = fk('sales', 'orders', 'other_fk', ['a', 'b'], 'crm', 'customers', ['x', 'y']);
      const changed = { ...other, referencedColumns: ['y', 'x'] };
      const result = compareMigrationForeignKeyColumnOrder(
        input({
          before: {
            complete: true,
            foreignKeys: [duplicate, ...(side !== 'after' ? [duplicate] : []), other],
          },
          after: {
            complete: true,
            foreignKeys: [duplicate, ...(side !== 'before' ? [duplicate] : []), changed],
          },
        }),
      );
      expect(result.conclusive).toBe(false);
      expect(result.diagnostics[0]).toMatchObject({
        code: 'foreign-key-column-order-inconclusive',
        side,
      });
      expect(result.diagnostics.map((diagnostic) => diagnostic.code)).toEqual([
        'foreign-key-column-order-inconclusive',
        'changed-foreign-key-column-pairing',
      ]);
    },
  );

  it('distinguishes incomplete inventories from clean comparisons', () => {
    const result = compareMigrationForeignKeyColumnOrder(
      input({ after: { complete: false, foreignKeys: [] } }),
    );
    expect(result).toMatchObject({
      conclusive: false,
      provenance: { maxEvidenceLevel: 'static_tool' },
    });
    expect(result.diagnostics).toEqual([
      { code: 'foreign-key-column-order-inventory-incomplete', side: 'after', sources },
    ]);
  });

  it('leaves target table changes to the existing target table check', () => {
    const result = compareMigrationForeignKeyColumnOrder(
      input({
        after: {
          complete: true,
          foreignKeys: [
            fk(
              'sales',
              'orders',
              'fk_order_customer',
              ['tenant_id', 'customer_id'],
              'crm',
              'accounts',
              ['tenant_id', 'id'],
            ),
          ],
        },
      }),
    );
    expect(result.diagnostics).toEqual([]);
  });
});
