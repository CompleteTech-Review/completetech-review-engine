import { describe, expect, it } from 'vitest';
import {
  compareMigrationIndexSortDirection,
  type IndexSortDefinition,
  type IndexSortInventory,
  type IndexSortKeyColumn,
  type MigrationIndexSortDirectionInput,
} from '../src/migration-index-sort-direction.js';

const source = { path: 'migrations/011_index_sort.sql', line: 18 };

const key = (
  column: string,
  direction?: 'asc' | 'desc',
  nulls?: 'first' | 'last',
  extra: Partial<IndexSortKeyColumn> = {},
): IndexSortKeyColumn => ({
  column,
  ...(direction !== undefined ? { direction } : {}),
  ...(nulls !== undefined ? { nulls } : {}),
  ...extra,
});

const idx = (
  schema: string,
  table: string,
  name: string,
  keyColumns: readonly IndexSortKeyColumn[],
  extra: Partial<IndexSortDefinition> = {},
): IndexSortDefinition => ({
  schema,
  table,
  name,
  keyColumns,
  ...extra,
});

const inv = (indexes: readonly IndexSortDefinition[], complete = true): IndexSortInventory => ({
  complete,
  indexes,
});

const base = (
  overrides: Partial<MigrationIndexSortDirectionInput> = {},
): MigrationIndexSortDirectionInput => ({
  before: inv([
    idx('app', 'orders', 'idx_orders_tenant_created', [
      key('tenant_id', 'asc', 'last'),
      key('created_at', 'desc', 'last'),
    ]),
  ]),
  after: inv([
    idx('app', 'orders', 'idx_orders_tenant_created', [
      key('tenant_id', 'asc', 'last'),
      key('created_at', 'desc', 'last'),
    ]),
  ]),
  sources: [source],
  ...overrides,
});

describe('migration index sort direction comparison', () => {
  it('returns no findings and static_tool provenance when ordering is unchanged', () => {
    const result = compareMigrationIndexSortDirection(base());
    expect(result).toEqual({
      provenance: {
        validatorVersion: '1.0.0',
        maxEvidenceLevel: 'static_tool',
      },
      diagnostics: [],
    });
  });

  it('detects mixed direction changes in compound keys with exact 1-based positions', () => {
    const result = compareMigrationIndexSortDirection(
      base({
        after: inv([
          idx('app', 'orders', 'idx_orders_tenant_created', [
            key('tenant_id', 'desc', 'last'),
            key('created_at', 'asc', 'last'),
          ]),
        ]),
      }),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'index-sort-direction-changed',
        schema: 'app',
        table: 'orders',
        name: 'idx_orders_tenant_created',
        position: 1,
        column: 'tenant_id',
        before: { direction: 'asc', nulls: 'last' },
        after: { direction: 'desc', nulls: 'last' },
        sources: [source],
      },
      {
        code: 'index-sort-direction-changed',
        schema: 'app',
        table: 'orders',
        name: 'idx_orders_tenant_created',
        position: 2,
        column: 'created_at',
        before: { direction: 'desc', nulls: 'last' },
        after: { direction: 'asc', nulls: 'last' },
        sources: [source],
      },
    ]);
  });

  it('detects changed null placement even when sort direction stays the same', () => {
    const result = compareMigrationIndexSortDirection(
      base({
        after: inv([
          idx('app', 'orders', 'idx_orders_tenant_created', [
            key('tenant_id', 'asc', 'last'),
            key('created_at', 'desc', 'first'),
          ]),
        ]),
      }),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'index-sort-direction-changed',
        schema: 'app',
        table: 'orders',
        name: 'idx_orders_tenant_created',
        position: 2,
        column: 'created_at',
        before: { direction: 'desc', nulls: 'last' },
        after: { direction: 'desc', nulls: 'first' },
        sources: [source],
      },
    ]);
  });

  it('skips comparison when key sequences do not match (reordered, replaced, shortened, extended)', () => {
    const reordered = compareMigrationIndexSortDirection(
      base({
        after: inv([
          idx('app', 'orders', 'idx_orders_tenant_created', [
            key('created_at', 'asc', 'first'),
            key('tenant_id', 'desc', 'first'),
          ]),
        ]),
      }),
    );
    expect(reordered.diagnostics).toEqual([]);

    const extended = compareMigrationIndexSortDirection(
      base({
        after: inv([
          idx('app', 'orders', 'idx_orders_tenant_created', [
            key('tenant_id', 'desc', 'first'),
            key('created_at', 'asc', 'first'),
            key('id', 'asc', 'last'),
          ]),
        ]),
      }),
    );
    expect(extended.diagnostics).toEqual([]);

    const shortened = compareMigrationIndexSortDirection(
      base({
        after: inv([
          idx('app', 'orders', 'idx_orders_tenant_created', [key('tenant_id', 'desc', 'first')]),
        ]),
      }),
    );
    expect(shortened.diagnostics).toEqual([]);
  });

  it('excludes included columns from sort direction comparison', () => {
    const result = compareMigrationIndexSortDirection(
      base({
        before: inv([
          idx(
            'app',
            'orders',
            'idx_orders_tenant_created',
            [key('tenant_id', 'asc', 'last'), key('created_at', 'desc', 'last')],
            { includedColumns: ['status'] },
          ),
        ]),
        after: inv([
          idx(
            'app',
            'orders',
            'idx_orders_tenant_created',
            [key('tenant_id', 'asc', 'last'), key('created_at', 'desc', 'last')],
            { includedColumns: ['status', 'total_cents'] },
          ),
        ]),
      }),
    );
    expect(result.diagnostics).toEqual([]);
  });

  it('distinguishes identical index names across schemas', () => {
    const result = compareMigrationIndexSortDirection(
      base({
        before: inv([
          idx('schema_a', 'orders', 'idx_lookup', [key('tenant_id', 'asc', 'last')]),
          idx('schema_b', 'orders', 'idx_lookup', [key('tenant_id', 'asc', 'last')]),
        ]),
        after: inv([
          idx('schema_a', 'orders', 'idx_lookup', [key('tenant_id', 'asc', 'last')]),
          idx('schema_b', 'orders', 'idx_lookup', [key('tenant_id', 'desc', 'first')]),
        ]),
      }),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'index-sort-direction-changed',
        schema: 'schema_b',
        table: 'orders',
        name: 'idx_lookup',
        position: 1,
        column: 'tenant_id',
        before: { direction: 'asc', nulls: 'last' },
        after: { direction: 'desc', nulls: 'first' },
        sources: [source],
      },
    ]);
  });

  it('ignores removed and added indexes', () => {
    const result = compareMigrationIndexSortDirection(
      base({
        before: inv([
          idx('app', 'orders', 'idx_removed', [key('status', 'asc', 'last')]),
          idx('app', 'orders', 'idx_kept', [key('tenant_id', 'asc', 'last')]),
        ]),
        after: inv([
          idx('app', 'orders', 'idx_kept', [key('tenant_id', 'asc', 'last')]),
          idx('app', 'orders', 'idx_added', [key('customer_id', 'desc', 'first')]),
        ]),
      }),
    );
    expect(result.diagnostics).toEqual([]);
  });

  it('matches unambiguous renames and flags ambiguous renames as inconclusive', () => {
    const renamed = compareMigrationIndexSortDirection(
      base({
        after: inv([
          idx('app', 'orders', 'idx_orders_renamed', [
            key('tenant_id', 'asc', 'last'),
            key('created_at', 'asc', 'first'),
          ]),
        ]),
        renames: [
          {
            schema: 'app',
            table: 'orders',
            from: 'idx_orders_tenant_created',
            to: 'idx_orders_renamed',
          },
        ],
      }),
    );
    expect(renamed.diagnostics).toEqual([
      {
        code: 'index-sort-direction-changed',
        schema: 'app',
        table: 'orders',
        name: 'idx_orders_tenant_created',
        afterName: 'idx_orders_renamed',
        position: 2,
        column: 'created_at',
        before: { direction: 'desc', nulls: 'last' },
        after: { direction: 'asc', nulls: 'first' },
        sources: [source],
      },
    ]);

    const ambiguous = compareMigrationIndexSortDirection(
      base({
        before: inv([
          idx('app', 'orders', 'idx_a', [key('tenant_id', 'asc', 'last')]),
          idx('app', 'orders', 'idx_b', [key('tenant_id', 'asc', 'last')]),
        ]),
        after: inv([idx('app', 'orders', 'idx_target', [key('tenant_id', 'desc', 'first')])]),
        renames: [
          { schema: 'app', table: 'orders', from: 'idx_a', to: 'idx_target' },
          { schema: 'app', table: 'orders', from: 'idx_b', to: 'idx_target' },
        ],
      }),
    );
    expect(ambiguous.diagnostics).toEqual([
      {
        code: 'index-sort-inconclusive',
        side: 'both',
        reason: 'ambiguous-rename',
        schema: 'app',
        table: 'orders',
        name: 'idx_a',
        sources: [source],
      },
      {
        code: 'index-sort-inconclusive',
        side: 'both',
        reason: 'ambiguous-rename',
        schema: 'app',
        table: 'orders',
        name: 'idx_b',
        sources: [source],
      },
      {
        code: 'index-sort-inconclusive',
        side: 'both',
        reason: 'ambiguous-rename',
        schema: 'app',
        table: 'orders',
        name: 'idx_target',
        sources: [source],
      },
    ]);
  });

  it('treats unresolved ordering attributes as uncertain without inferring dialect defaults', () => {
    const result = compareMigrationIndexSortDirection(
      base({
        before: inv([
          idx('app', 'orders', 'idx_orders_tenant_created', [
            key('tenant_id', 'asc', 'last'),
            key('created_at', 'desc'),
          ]),
        ]),
        after: inv([
          idx('app', 'orders', 'idx_orders_tenant_created', [
            key('tenant_id', 'desc', 'first'),
            key('created_at', undefined, 'first'),
          ]),
        ]),
      }),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'index-sort-inconclusive',
        side: 'after',
        reason: 'unresolved-ordering',
        schema: 'app',
        table: 'orders',
        name: 'idx_orders_tenant_created',
        position: 2,
        column: 'created_at',
        sources: [source],
      },
      {
        code: 'index-sort-inconclusive',
        side: 'before',
        reason: 'unresolved-ordering',
        schema: 'app',
        table: 'orders',
        name: 'idx_orders_tenant_created',
        position: 2,
        column: 'created_at',
        sources: [source],
      },
      {
        code: 'index-sort-direction-changed',
        schema: 'app',
        table: 'orders',
        name: 'idx_orders_tenant_created',
        position: 1,
        column: 'tenant_id',
        before: { direction: 'asc', nulls: 'last' },
        after: { direction: 'desc', nulls: 'first' },
        sources: [source],
      },
    ]);
  });

  it('treats expression keys (index-level and column-level) as uncertain', () => {
    const result = compareMigrationIndexSortDirection(
      base({
        before: inv([
          idx('app', 'users', 'idx_users_email', [key('email', 'asc', 'last')], {
            expressions: ['lower(email)'],
          }),
          idx('app', 'orders', 'idx_orders_expr_col', [
            { expression: true, direction: 'asc', nulls: 'last' },
          ]),
        ]),
        after: inv([
          idx('app', 'users', 'idx_users_email', [key('email', 'desc', 'first')]),
          idx('app', 'orders', 'idx_orders_expr_col', [
            { expression: true, direction: 'desc', nulls: 'first' },
          ]),
        ]),
      }),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'index-sort-inconclusive',
        side: 'after',
        reason: 'expression-key',
        schema: 'app',
        table: 'orders',
        name: 'idx_orders_expr_col',
        position: 1,
        sources: [source],
      },
      {
        code: 'index-sort-inconclusive',
        side: 'before',
        reason: 'expression-key',
        schema: 'app',
        table: 'orders',
        name: 'idx_orders_expr_col',
        position: 1,
        sources: [source],
      },
      {
        code: 'index-sort-inconclusive',
        side: 'before',
        reason: 'expression-key',
        schema: 'app',
        table: 'users',
        name: 'idx_users_email',
        sources: [source],
      },
    ]);
  });

  it('reports duplicate index records as ambiguous-identity and suppresses comparison', () => {
    const result = compareMigrationIndexSortDirection(
      base({
        before: inv([
          idx('app', 'orders', 'idx_dup', [key('tenant_id', 'asc', 'last')]),
          idx('app', 'orders', 'idx_dup', [key('tenant_id', 'desc', 'first')]),
        ]),
        after: inv([idx('app', 'orders', 'idx_dup', [key('tenant_id', 'desc', 'last')])]),
      }),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'index-sort-inconclusive',
        side: 'before',
        reason: 'ambiguous-identity',
        schema: 'app',
        table: 'orders',
        name: 'idx_dup',
        sources: [source],
      },
    ]);
  });

  it('reports incomplete inventories and suppresses direction-change findings', () => {
    const result = compareMigrationIndexSortDirection(
      base({
        before: inv(
          [idx('app', 'orders', 'idx_orders_tenant_created', [key('tenant_id', 'asc', 'last')])],
          false,
        ),
        after: inv([
          idx('app', 'orders', 'idx_orders_tenant_created', [key('tenant_id', 'desc', 'first')]),
        ]),
      }),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'index-sort-inventory-incomplete',
        side: 'before',
        sources: [source],
      },
    ]);

    const both = compareMigrationIndexSortDirection(
      base({
        before: inv([], false),
        after: inv([], false),
      }),
    );
    expect(both.diagnostics).toEqual([
      {
        code: 'index-sort-inventory-incomplete',
        side: 'both',
        sources: [source],
      },
    ]);
  });

  it('reports missing metadata on malformed index definitions as inconclusive', () => {
    const result = compareMigrationIndexSortDirection(
      base({
        before: inv([
          { table: 'orders', name: 'idx_missing_schema', keyColumns: [key('id', 'asc', 'last')] },
          { schema: 'app', table: 'orders', name: 'idx_missing_keys' },
        ]),
        after: inv([]),
      }),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'index-sort-inconclusive',
        side: 'before',
        reason: 'missing-metadata',
        table: 'orders',
        name: 'idx_missing_schema',
        sources: [source],
      },
      {
        code: 'index-sort-inconclusive',
        side: 'before',
        reason: 'missing-metadata',
        schema: 'app',
        table: 'orders',
        name: 'idx_missing_keys',
        sources: [source],
      },
    ]);
  });

  it('rejects malformed sources, inventories and renames', () => {
    expect(() =>
      compareMigrationIndexSortDirection({
        ...base(),
        sources: [{ path: '../escape.sql', line: 1 }],
      }),
    ).toThrow('invalid source');

    expect(() =>
      compareMigrationIndexSortDirection({
        ...base(),
        sources: [],
      }),
    ).toThrow('invalid sources');

    expect(() =>
      compareMigrationIndexSortDirection({
        ...base(),
        before: { complete: true, indexes: Array(10001).fill({}) },
      }),
    ).toThrow('invalid inventory');
  });
});
