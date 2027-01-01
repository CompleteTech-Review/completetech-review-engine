import { describe, expect, it } from 'vitest';
import {
  compareMigrationIndexLookupPrefixLoss,
  type EqualityLookupPattern,
  type IndexLookupDefinition,
  type MigrationIndexLookupPrefixLossInput,
} from '../src/migration-index-lookup-prefix-loss.js';

const source = { path: 'migrations/020_orders_lookup_indexes.sql', line: 18 };

const lookup = (overrides: Partial<EqualityLookupPattern> = {}): EqualityLookupPattern => ({
  id: 'orders_by_tenant_customer',
  schema: 'sales',
  table: 'orders',
  columns: ['tenant_id', 'customer_id'],
  ...overrides,
});

const idx = (overrides: Partial<IndexLookupDefinition> = {}): IndexLookupDefinition => ({
  schema: 'sales',
  table: 'orders',
  name: 'orders_tenant_customer_idx',
  method: 'btree',
  keyColumns: ['tenant_id', 'customer_id'],
  ...overrides,
});

const base = (): MigrationIndexLookupPrefixLossInput => ({
  before: {
    complete: true,
    lookups: [lookup()],
    indexes: [idx()],
  },
  after: {
    complete: true,
    lookups: [lookup()],
    indexes: [],
  },
  sources: [source],
});

describe('migration index lookup prefix loss', () => {
  it('reports loss of the last matching leading prefix with source attribution', () => {
    const result = compareMigrationIndexLookupPrefixLoss(base());

    expect(result).toEqual({
      provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
      diagnostics: [
        {
          code: 'index-lookup-prefix-lost',
          lookup: lookup(),
          beforeSupportingIndexes: ['orders_tenant_customer_idx'],
          afterSupportingIndexes: [],
          sources: [source],
        },
      ],
    });
  });

  it('allows replacement by an equivalent renamed index', () => {
    const input = base();
    const result = compareMigrationIndexLookupPrefixLoss({
      ...input,
      after: {
        ...input.after,
        indexes: [idx({ name: 'idx_orders_tenant_customer_v2' })],
      },
    });

    expect(result).toEqual({
      provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
      diagnostics: [],
    });
  });

  it('allows reordering within the leading prefix and trailing extra key columns', () => {
    const input = base();
    const result = compareMigrationIndexLookupPrefixLoss({
      ...input,
      after: {
        ...input.after,
        indexes: [
          idx({
            name: 'orders_customer_tenant_created_idx',
            keyColumns: ['customer_id', 'tenant_id', 'created_at'],
          }),
        ],
      },
    });

    expect(result.diagnostics).toEqual([]);
  });

  it('treats duplicate equality columns in a lookup as a distinct column set', () => {
    const result = compareMigrationIndexLookupPrefixLoss({
      before: {
        complete: true,
        lookups: [lookup({ columns: ['tenant_id', 'customer_id', 'tenant_id'] })],
        indexes: [idx()],
      },
      after: {
        complete: true,
        lookups: [lookup({ columns: ['customer_id', 'tenant_id'] })],
        indexes: [idx({ name: 'orders_reordered_idx', keyColumns: ['customer_id', 'tenant_id'] })],
      },
      sources: [source],
    });

    expect(result.diagnostics).toEqual([]);
  });

  it('reports loss when a new unconstrained leading key breaks the prefix', () => {
    const input = base();
    const result = compareMigrationIndexLookupPrefixLoss({
      ...input,
      after: {
        ...input.after,
        indexes: [
          idx({
            name: 'orders_region_prefix_idx',
            keyColumns: ['region', 'tenant_id', 'customer_id'],
          }),
        ],
      },
    });

    expect(result.diagnostics).toEqual([
      {
        code: 'index-lookup-prefix-lost',
        lookup: lookup(),
        beforeSupportingIndexes: ['orders_tenant_customer_idx'],
        afterSupportingIndexes: [],
        sources: [source],
      },
    ]);
  });

  it('excludes included columns from leading prefix matching', () => {
    const input = base();
    const result = compareMigrationIndexLookupPrefixLoss({
      ...input,
      after: {
        ...input.after,
        indexes: [
          idx({
            name: 'orders_covering_include_idx',
            keyColumns: ['tenant_id'],
            includedColumns: ['customer_id'],
          }),
        ],
      },
    });

    expect(result.diagnostics).toEqual([
      {
        code: 'index-lookup-prefix-lost',
        lookup: lookup(),
        beforeSupportingIndexes: ['orders_tenant_customer_idx'],
        afterSupportingIndexes: [],
        sources: [source],
      },
    ]);
  });

  it('keeps coverage while another alternative index still matches and reports all before indexes when the last is lost', () => {
    const retained = compareMigrationIndexLookupPrefixLoss({
      before: {
        complete: true,
        lookups: [lookup()],
        indexes: [
          idx({ name: 'orders_idx_b', keyColumns: ['customer_id', 'tenant_id'] }),
          idx({ name: 'orders_idx_a', keyColumns: ['tenant_id', 'customer_id'] }),
        ],
      },
      after: {
        complete: true,
        lookups: [lookup()],
        indexes: [idx({ name: 'orders_idx_b', keyColumns: ['customer_id', 'tenant_id'] })],
      },
      sources: [source],
    });
    expect(retained.diagnostics).toEqual([]);

    const lost = compareMigrationIndexLookupPrefixLoss({
      before: {
        complete: true,
        lookups: [lookup()],
        indexes: [
          idx({ name: 'orders_idx_b', keyColumns: ['customer_id', 'tenant_id'] }),
          idx({ name: 'orders_idx_a', keyColumns: ['tenant_id', 'customer_id'] }),
        ],
      },
      after: {
        complete: true,
        lookups: [lookup()],
        indexes: [],
      },
      sources: [source],
    });
    expect(lost.diagnostics).toEqual([
      {
        code: 'index-lookup-prefix-lost',
        lookup: lookup(),
        beforeSupportingIndexes: ['orders_idx_a', 'orders_idx_b'],
        afterSupportingIndexes: [],
        sources: [source],
      },
    ]);
  });

  it('treats duplicate key columns inside a leading prefix as insufficient coverage', () => {
    const input = base();
    const result = compareMigrationIndexLookupPrefixLoss({
      ...input,
      after: {
        ...input.after,
        indexes: [
          idx({
            name: 'orders_dup_key_idx',
            keyColumns: ['tenant_id', 'tenant_id', 'customer_id'],
          }),
        ],
      },
    });

    expect(result.diagnostics[0]?.code).toBe('index-lookup-prefix-lost');
  });

  it('ignores non-btree indexes as ineligible', () => {
    const input = base();
    const result = compareMigrationIndexLookupPrefixLoss({
      ...input,
      after: {
        ...input.after,
        indexes: [
          idx({
            name: 'orders_hash_idx',
            method: 'hash',
            keyColumns: ['tenant_id', 'customer_id'],
          }),
          idx({
            name: 'orders_gin_idx',
            method: 'GIN',
            expressions: ['to_tsvector(notes)'],
          }),
        ],
      },
    });

    expect(result.diagnostics).toEqual([
      {
        code: 'index-lookup-prefix-lost',
        lookup: lookup(),
        beforeSupportingIndexes: ['orders_tenant_customer_idx'],
        afterSupportingIndexes: [],
        sources: [source],
      },
    ]);
  });

  it('treats method omitted as ordinary btree and matches case-insensitively', () => {
    const result = compareMigrationIndexLookupPrefixLoss({
      before: {
        complete: true,
        lookups: [lookup()],
        indexes: [
          {
            schema: 'sales',
            table: 'orders',
            name: 'orders_tenant_customer_idx',
            keyColumns: ['tenant_id', 'customer_id'],
          },
        ],
      },
      after: {
        complete: true,
        lookups: [lookup()],
        indexes: [idx({ name: 'orders_btree_upper', method: 'BTREE' })],
      },
      sources: [source],
    });

    expect(result.diagnostics).toEqual([]);
  });

  it('treats partial predicates, partial flags, expression indexes and unverified indexes as unknown', () => {
    const partialPredicate = compareMigrationIndexLookupPrefixLoss({
      ...base(),
      after: {
        complete: true,
        lookups: [lookup()],
        indexes: [idx({ name: 'orders_partial_idx', predicate: "status = 'open'" })],
      },
    });
    expect(partialPredicate.diagnostics).toEqual([
      {
        code: 'index-lookup-prefix-unknown',
        lookup: lookup(),
        side: 'after',
        reasons: ['partial-index'],
        indexes: ['orders_partial_idx'],
        sources: [source],
      },
    ]);

    const expression = compareMigrationIndexLookupPrefixLoss({
      ...base(),
      after: {
        complete: true,
        lookups: [lookup()],
        indexes: [
          {
            schema: 'sales',
            table: 'orders',
            name: 'orders_expr_idx',
            method: 'btree',
            expressions: ['lower(email)'],
          },
        ],
      },
    });
    expect(expression.diagnostics).toEqual([
      {
        code: 'index-lookup-prefix-unknown',
        lookup: lookup(),
        side: 'after',
        reasons: ['expression-index'],
        indexes: ['orders_expr_idx'],
        sources: [source],
      },
    ]);

    const unverified = compareMigrationIndexLookupPrefixLoss({
      ...base(),
      after: {
        complete: true,
        lookups: [lookup()],
        indexes: [idx({ name: 'orders_unverified_idx', verified: false })],
      },
    });
    expect(unverified.diagnostics).toEqual([
      {
        code: 'index-lookup-prefix-unknown',
        lookup: lookup(),
        side: 'after',
        reasons: ['unverified-index'],
        indexes: ['orders_unverified_idx'],
        sources: [source],
      },
    ]);

    const partialAndNonMatching = compareMigrationIndexLookupPrefixLoss({
      ...base(),
      after: {
        complete: true,
        lookups: [lookup()],
        indexes: [
          idx({
            name: 'orders_unrelated_partial_idx',
            partial: true,
            keyColumns: ['region', 'tenant_id'],
          }),
        ],
      },
    });
    expect(partialAndNonMatching.diagnostics[0]?.code).toBe('index-lookup-prefix-lost');
  });

  it('ignores dropped and newly added lookups and scopes identities by schema and table', () => {
    const result = compareMigrationIndexLookupPrefixLoss({
      before: {
        complete: true,
        lookups: [
          lookup({ id: 'dropped_lookup' }),
          lookup({ id: 'shared_id', schema: 'sales' }),
          lookup({ id: 'shared_id', schema: 'billing' }),
        ],
        indexes: [
          idx({ schema: 'sales', name: 'orders_sales_idx' }),
          idx({ schema: 'billing', name: 'orders_billing_idx' }),
        ],
      },
      after: {
        complete: true,
        lookups: [
          lookup({ id: 'added_lookup', columns: ['account_id'] }),
          lookup({ id: 'shared_id', schema: 'sales' }),
          lookup({ id: 'shared_id', schema: 'billing' }),
        ],
        indexes: [idx({ schema: 'sales', name: 'orders_sales_idx' })],
      },
      sources: [source],
    });

    expect(result.diagnostics).toEqual([
      {
        code: 'index-lookup-prefix-lost',
        lookup: lookup({ id: 'shared_id', schema: 'billing' }),
        beforeSupportingIndexes: ['orders_billing_idx'],
        afterSupportingIndexes: [],
        sources: [source],
      },
    ]);
  });

  it('reports incomplete inventories without emitting loss or unknown diagnostics', () => {
    const both = compareMigrationIndexLookupPrefixLoss({
      before: { complete: false, lookups: [lookup()], indexes: [idx()] },
      after: { complete: false, lookups: [lookup()], indexes: [] },
      sources: [source],
    });
    expect(both.diagnostics).toEqual([
      { code: 'index-lookup-inventory-incomplete', side: 'both', sources: [source] },
    ]);

    const afterOnly = compareMigrationIndexLookupPrefixLoss({
      before: { complete: true, lookups: [lookup()], indexes: [idx()] },
      after: { complete: false, lookups: [lookup()], indexes: [] },
      sources: [source],
    });
    expect(afterOnly.diagnostics).toEqual([
      { code: 'index-lookup-inventory-incomplete', side: 'after', sources: [source] },
    ]);
  });

  it('sorts sources and diagnostics deterministically without mutating inputs', () => {
    const input: MigrationIndexLookupPrefixLossInput = {
      before: {
        complete: true,
        lookups: [
          lookup({ id: 'lookup_b', columns: ['customer_id'] }),
          lookup({ id: 'lookup_a', columns: ['tenant_id'] }),
        ],
        indexes: [
          idx({ name: 'idx_b', keyColumns: ['customer_id'] }),
          idx({ name: 'idx_a', keyColumns: ['tenant_id'] }),
        ],
      },
      after: {
        complete: true,
        lookups: [
          lookup({ id: 'lookup_b', columns: ['customer_id'] }),
          lookup({ id: 'lookup_a', columns: ['tenant_id'] }),
        ],
        indexes: [],
      },
      sources: [
        { path: 'migrations/021_b.sql', line: 5 },
        { path: 'migrations/020_a.sql', line: 2 },
      ],
    };
    const snapshot = structuredClone(input);

    const result = compareMigrationIndexLookupPrefixLoss(input);

    expect(input).toEqual(snapshot);
    expect(
      result.diagnostics.map((d) => (d.code === 'index-lookup-prefix-lost' ? d.lookup.id : '')),
    ).toEqual(['lookup_a', 'lookup_b']);
    expect(result.diagnostics[0]?.sources).toEqual([
      { path: 'migrations/020_a.sql', line: 2 },
      { path: 'migrations/021_b.sql', line: 5 },
    ]);
  });

  it('rejects malformed, duplicate, conflicting, traversal and over-limit inputs', () => {
    expect(() =>
      compareMigrationIndexLookupPrefixLoss({
        ...base(),
        sources: [{ path: '../secret.sql', line: 1 }],
      }),
    ).toThrow('invalid source');

    expect(() =>
      compareMigrationIndexLookupPrefixLoss({
        ...base(),
        sources: [source, source],
      }),
    ).toThrow('invalid source');

    expect(() =>
      compareMigrationIndexLookupPrefixLoss({
        ...base(),
        before: { complete: true, lookups: [lookup(), lookup()], indexes: [idx()] },
      }),
    ).toThrow('duplicate lookup pattern');

    expect(() =>
      compareMigrationIndexLookupPrefixLoss({
        ...base(),
        before: { complete: true, lookups: [lookup()], indexes: [idx(), idx()] },
      }),
    ).toThrow('duplicate index');

    expect(() =>
      compareMigrationIndexLookupPrefixLoss({
        ...base(),
        after: {
          complete: true,
          lookups: [lookup({ columns: ['tenant_id'] })],
          indexes: [],
        },
      }),
    ).toThrow('conflicting lookup pattern');

    const sparse = new Array<IndexLookupDefinition>(1);
    expect(() =>
      compareMigrationIndexLookupPrefixLoss({
        ...base(),
        before: { complete: true, lookups: [lookup()], indexes: sparse },
      }),
    ).toThrow('invalid index');

    const tooMany = Array.from({ length: 10001 }, (_, i) => idx({ name: `idx_${i}` }));
    expect(() =>
      compareMigrationIndexLookupPrefixLoss({
        ...base(),
        before: { complete: true, lookups: [lookup()], indexes: tooMany },
      }),
    ).toThrow('invalid inventory');
  });
});
