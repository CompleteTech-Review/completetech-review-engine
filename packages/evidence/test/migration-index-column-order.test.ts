import { describe, expect, it } from 'vitest';
import {
  compareMigrationIndexColumnOrder,
  type IndexOrderDefinition,
  type IndexOrderInventory,
  type MigrationIndexColumnOrderInput,
} from '../src/migration-index-column-order.js';

const source = { path: 'migrations/010_indexes.sql', line: 12 };

const idx = (
  schema: string,
  table: string,
  name: string,
  keyColumns: readonly string[],
  extra: Partial<IndexOrderDefinition> = {},
): IndexOrderDefinition => ({
  schema,
  table,
  name,
  keyColumns,
  ...extra,
});

const inv = (indexes: readonly IndexOrderDefinition[], complete = true): IndexOrderInventory => ({
  complete,
  indexes,
});

const base = (
  overrides: Partial<MigrationIndexColumnOrderInput> = {},
): MigrationIndexColumnOrderInput => ({
  before: inv([idx('app', 'orders', 'idx_orders_tenant_created', ['tenant_id', 'created_at'])]),
  after: inv([idx('app', 'orders', 'idx_orders_tenant_created', ['tenant_id', 'created_at'])]),
  sources: [source],
  ...overrides,
});

describe('migration index column order comparison', () => {
  it('returns no findings for unchanged keys and returns static_tool provenance', () => {
    const result = compareMigrationIndexColumnOrder(base());
    expect(result).toEqual({
      provenance: {
        validatorVersion: '1.0.0',
        maxEvidenceLevel: 'static_tool',
      },
      diagnostics: [],
    });
  });

  it('detects composite key reversal and records both ordered key lists and sources', () => {
    const result = compareMigrationIndexColumnOrder(
      base({
        after: inv([
          idx('app', 'orders', 'idx_orders_tenant_created', ['created_at', 'tenant_id']),
        ]),
      }),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'index-leading-prefix-lost',
        schema: 'app',
        table: 'orders',
        name: 'idx_orders_tenant_created',
        change: 'reordered',
        beforeKeyColumns: ['tenant_id', 'created_at'],
        afterKeyColumns: ['created_at', 'tenant_id'],
        sources: [source],
      },
    ]);
  });

  it('detects replacement and shortening of a previously leading key prefix', () => {
    const replaced = compareMigrationIndexColumnOrder(
      base({
        after: inv([idx('app', 'orders', 'idx_orders_tenant_created', ['tenant_id', 'status'])]),
      }),
    );
    expect(replaced.diagnostics).toEqual([
      {
        code: 'index-leading-prefix-lost',
        schema: 'app',
        table: 'orders',
        name: 'idx_orders_tenant_created',
        change: 'replaced',
        beforeKeyColumns: ['tenant_id', 'created_at'],
        afterKeyColumns: ['tenant_id', 'status'],
        sources: [source],
      },
    ]);

    const shortened = compareMigrationIndexColumnOrder(
      base({
        after: inv([idx('app', 'orders', 'idx_orders_tenant_created', ['tenant_id'])]),
      }),
    );
    expect(shortened.diagnostics).toEqual([
      {
        code: 'index-leading-prefix-lost',
        schema: 'app',
        table: 'orders',
        name: 'idx_orders_tenant_created',
        change: 'shortened',
        beforeKeyColumns: ['tenant_id', 'created_at'],
        afterKeyColumns: ['tenant_id'],
        sources: [source],
      },
    ]);
  });

  it('allows suffix extension (appended trailing keys) and changes limited to included columns', () => {
    const extended = compareMigrationIndexColumnOrder(
      base({
        after: inv([
          idx('app', 'orders', 'idx_orders_tenant_created', ['tenant_id', 'created_at', 'id']),
        ]),
      }),
    );
    expect(extended.diagnostics).toEqual([]);

    const includeOnly = compareMigrationIndexColumnOrder(
      base({
        before: inv([
          idx('app', 'orders', 'idx_orders_tenant_created', ['tenant_id', 'created_at'], {
            includedColumns: ['status'],
          }),
        ]),
        after: inv([
          idx('app', 'orders', 'idx_orders_tenant_created', ['tenant_id', 'created_at'], {
            includedColumns: ['status', 'total_cents'],
          }),
        ]),
      }),
    );
    expect(includeOnly.diagnostics).toEqual([]);
  });

  it('distinguishes identical index names in separate schemas', () => {
    const result = compareMigrationIndexColumnOrder(
      base({
        before: inv([
          idx('schema_a', 'orders', 'idx_lookup', ['tenant_id', 'created_at']),
          idx('schema_b', 'orders', 'idx_lookup', ['tenant_id', 'created_at']),
        ]),
        after: inv([
          idx('schema_a', 'orders', 'idx_lookup', ['tenant_id', 'created_at']),
          idx('schema_b', 'orders', 'idx_lookup', ['created_at', 'tenant_id']),
        ]),
      }),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'index-leading-prefix-lost',
        schema: 'schema_b',
        table: 'orders',
        name: 'idx_lookup',
        change: 'reordered',
        beforeKeyColumns: ['tenant_id', 'created_at'],
        afterKeyColumns: ['created_at', 'tenant_id'],
        sources: [source],
      },
    ]);
  });

  it('ignores removed and newly added indexes (index removals are handled elsewhere)', () => {
    const result = compareMigrationIndexColumnOrder(
      base({
        before: inv([
          idx('app', 'orders', 'idx_removed', ['tenant_id', 'status']),
          idx('app', 'orders', 'idx_kept', ['tenant_id', 'created_at']),
        ]),
        after: inv([
          idx('app', 'orders', 'idx_kept', ['tenant_id', 'created_at']),
          idx('app', 'orders', 'idx_added', ['customer_id']),
        ]),
      }),
    );
    expect(result.diagnostics).toEqual([]);
  });

  it('matches unambiguous renames and flags ambiguous renames as inconclusive', () => {
    const renamed = compareMigrationIndexColumnOrder(
      base({
        after: inv([idx('app', 'orders', 'idx_orders_new_name', ['created_at', 'tenant_id'])]),
        renames: [
          {
            schema: 'app',
            table: 'orders',
            from: 'idx_orders_tenant_created',
            to: 'idx_orders_new_name',
          },
        ],
      }),
    );
    expect(renamed.diagnostics).toEqual([
      {
        code: 'index-leading-prefix-lost',
        schema: 'app',
        table: 'orders',
        name: 'idx_orders_tenant_created',
        afterName: 'idx_orders_new_name',
        change: 'reordered',
        beforeKeyColumns: ['tenant_id', 'created_at'],
        afterKeyColumns: ['created_at', 'tenant_id'],
        sources: [source],
      },
    ]);

    const ambiguous = compareMigrationIndexColumnOrder(
      base({
        before: inv([
          idx('app', 'orders', 'idx_a', ['tenant_id', 'created_at']),
          idx('app', 'orders', 'idx_b', ['tenant_id', 'status']),
        ]),
        after: inv([idx('app', 'orders', 'idx_target', ['created_at', 'tenant_id'])]),
        renames: [
          { schema: 'app', table: 'orders', from: 'idx_a', to: 'idx_target' },
          { schema: 'app', table: 'orders', from: 'idx_b', to: 'idx_target' },
        ],
      }),
    );
    expect(ambiguous.diagnostics).toEqual([
      {
        code: 'index-order-inconclusive',
        side: 'both',
        reason: 'ambiguous-rename',
        schema: 'app',
        table: 'orders',
        name: 'idx_a',
        sources: [source],
      },
      {
        code: 'index-order-inconclusive',
        side: 'both',
        reason: 'ambiguous-rename',
        schema: 'app',
        table: 'orders',
        name: 'idx_b',
        sources: [source],
      },
      {
        code: 'index-order-inconclusive',
        side: 'both',
        reason: 'ambiguous-rename',
        schema: 'app',
        table: 'orders',
        name: 'idx_target',
        sources: [source],
      },
    ]);
  });

  it('reports unsupported expressions, missing metadata and incomplete inventories as inconclusive', () => {
    const incomplete = compareMigrationIndexColumnOrder(
      base({
        before: inv([], false),
      }),
    );
    expect(incomplete.diagnostics).toEqual([
      {
        code: 'index-order-inventory-incomplete',
        side: 'before',
        sources: [source],
      },
    ]);

    const inconclusive = compareMigrationIndexColumnOrder(
      base({
        before: inv([
          idx('app', 'orders', 'idx_expr', ['email'], { expressions: ['lower(email)'] }),
          { schema: 'app', table: 'orders', name: 'idx_missing_keys' },
          { table: 'orders', name: 'idx_missing_schema', keyColumns: ['id'] },
        ]),
        after: inv([
          idx('app', 'orders', 'idx_expr', ['tenant_id']),
          idx('app', 'orders', 'idx_missing_keys', ['tenant_id']),
          idx('app', 'orders', 'idx_missing_schema', ['id']),
        ]),
      }),
    );
    expect(inconclusive.diagnostics).toEqual([
      {
        code: 'index-order-inconclusive',
        side: 'before',
        reason: 'missing-metadata',
        table: 'orders',
        name: 'idx_missing_schema',
        sources: [source],
      },
      {
        code: 'index-order-inconclusive',
        side: 'before',
        reason: 'expression-key',
        schema: 'app',
        table: 'orders',
        name: 'idx_expr',
        sources: [source],
      },
      {
        code: 'index-order-inconclusive',
        side: 'before',
        reason: 'missing-metadata',
        schema: 'app',
        table: 'orders',
        name: 'idx_missing_keys',
        sources: [source],
      },
    ]);
  });

  it('rejects malformed sources and inventories', () => {
    expect(() =>
      compareMigrationIndexColumnOrder({
        ...base(),
        sources: [{ path: '../escape.sql', line: 1 }],
      }),
    ).toThrow('invalid source');

    expect(() =>
      compareMigrationIndexColumnOrder({
        ...base(),
        sources: [],
      }),
    ).toThrow('invalid sources');
  });
});
