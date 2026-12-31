import { describe, expect, it } from 'vitest';
import {
  compareMigrationPartialIndexPredicates,
  type IndexPredicateState,
  type MigrationPartialIndexPredicateInput,
  type PartialIndexDefinition,
  type PartialIndexInventory,
} from '../src/migration-partial-index-predicate.js';

const source = { path: 'migrations/007_partial_indexes.sql', line: 18 };
const unrestricted: IndexPredicateState = { kind: 'unrestricted' };
const filtered = (predicateId: string): IndexPredicateState => ({ kind: 'filtered', predicateId });
const unknown: IndexPredicateState = { kind: 'unknown' };

const idx = (
  schema: string,
  table: string,
  name: string,
  predicate?: IndexPredicateState,
  unique?: boolean,
): PartialIndexDefinition => ({
  schema,
  table,
  name,
  ...(predicate !== undefined ? { predicate } : {}),
  ...(unique !== undefined ? { unique } : {}),
});

const inv = (
  indexes: readonly PartialIndexDefinition[],
  complete = true,
): PartialIndexInventory => ({ complete, indexes });

const inputOf = (
  before: readonly PartialIndexDefinition[],
  after: readonly PartialIndexDefinition[],
  options: { beforeComplete?: boolean; afterComplete?: boolean } = {},
): MigrationPartialIndexPredicateInput => ({
  before: inv(before, options.beforeComplete ?? true),
  after: inv(after, options.afterComplete ?? true),
  sources: [source],
});

describe('migration partial index predicate comparison', () => {
  it('reports added, replaced, and removed filters distinctly with uniqueness and sources', () => {
    const result = compareMigrationPartialIndexPredicates(
      inputOf(
        [
          idx('app', 'accounts', 'idx_email_added', unrestricted, true),
          idx('app', 'orders', 'idx_open_replaced', filtered('status-open'), false),
          idx('app', 'sessions', 'idx_active_removed', filtered('deleted-at-is-null'), true),
        ],
        [
          idx('app', 'accounts', 'idx_email_added', filtered('deleted-at-is-null'), true),
          idx('app', 'orders', 'idx_open_replaced', filtered('status-open-and-active'), true),
          idx('app', 'sessions', 'idx_active_removed', unrestricted, false),
        ],
      ),
    );

    expect(result.diagnostics).toEqual([
      {
        code: 'index-filter-added',
        schema: 'app',
        table: 'accounts',
        name: 'idx_email_added',
        beforeUnique: true,
        afterUnique: true,
        afterPredicateId: 'deleted-at-is-null',
        sources: [source],
      },
      {
        code: 'index-filter-replaced',
        schema: 'app',
        table: 'orders',
        name: 'idx_open_replaced',
        beforeUnique: false,
        afterUnique: true,
        beforePredicateId: 'status-open',
        afterPredicateId: 'status-open-and-active',
        sources: [source],
      },
      {
        code: 'index-filter-removed',
        schema: 'app',
        table: 'sessions',
        name: 'idx_active_removed',
        beforeUnique: true,
        afterUnique: false,
        beforePredicateId: 'deleted-at-is-null',
        sources: [source],
      },
    ]);
  });

  it('treats equivalent predicate identities, unrestricted retained indexes, and non-retained indexes as silent', () => {
    const result = compareMigrationPartialIndexPredicates(
      inputOf(
        [
          idx('app', 'accounts', 'idx_same_filter', filtered('deleted-at-is-null'), true),
          idx('app', 'accounts', 'idx_same_unrestricted', unrestricted, false),
          idx('app', 'accounts', 'idx_removed', filtered('status-active'), true),
        ],
        [
          idx('app', 'accounts', 'idx_same_filter', filtered('deleted-at-is-null'), true),
          idx('app', 'accounts', 'idx_same_unrestricted', unrestricted, false),
          idx('app', 'accounts', 'idx_added', filtered('status-active'), true),
        ],
      ),
    );

    expect(result.diagnostics).toEqual([]);
  });

  it('reports unknown and missing predicate metadata as inconclusive without blocking unrelated indexes', () => {
    const result = compareMigrationPartialIndexPredicates(
      inputOf(
        [
          idx('app', 'accounts', 'idx_unknown_before', unknown, true),
          idx('app', 'accounts', 'idx_missing_before', undefined, false),
          idx('app', 'accounts', 'idx_unknown_after', unrestricted, true),
          idx('app', 'accounts', 'idx_bad_filtered', filtered('   '), true),
          idx('app', 'accounts', 'idx_healthy', unrestricted, true),
        ],
        [
          idx('app', 'accounts', 'idx_unknown_before', filtered('active-only'), true),
          idx('app', 'accounts', 'idx_missing_before', unrestricted, false),
          idx('app', 'accounts', 'idx_unknown_after', unknown, true),
          idx('app', 'accounts', 'idx_bad_filtered', unrestricted, true),
          idx('app', 'accounts', 'idx_healthy', filtered('active-only'), true),
        ],
      ),
    );

    expect(result.diagnostics).toEqual([
      {
        code: 'partial-index-inconclusive',
        side: 'before',
        reason: 'missing-predicate-metadata',
        schema: 'app',
        table: 'accounts',
        name: 'idx_bad_filtered',
        sources: [source],
      },
      {
        code: 'partial-index-inconclusive',
        side: 'before',
        reason: 'missing-predicate-metadata',
        schema: 'app',
        table: 'accounts',
        name: 'idx_missing_before',
        sources: [source],
      },
      {
        code: 'partial-index-inconclusive',
        side: 'after',
        reason: 'missing-predicate-metadata',
        schema: 'app',
        table: 'accounts',
        name: 'idx_unknown_after',
        sources: [source],
      },
      {
        code: 'partial-index-inconclusive',
        side: 'before',
        reason: 'missing-predicate-metadata',
        schema: 'app',
        table: 'accounts',
        name: 'idx_unknown_before',
        sources: [source],
      },
      {
        code: 'index-filter-added',
        schema: 'app',
        table: 'accounts',
        name: 'idx_healthy',
        beforeUnique: true,
        afterUnique: true,
        afterPredicateId: 'active-only',
        sources: [source],
      },
    ]);
  });

  it('collapses identical duplicates and suppresses conflicting duplicate predicate or uniqueness entries', () => {
    const result = compareMigrationPartialIndexPredicates(
      inputOf(
        [
          idx('app', 'accounts', 'dup_identical', unrestricted, true),
          idx('app', 'accounts', 'dup_identical', unrestricted, true),
          idx('app', 'accounts', 'dup_pred_conflict', unrestricted, true),
          idx('app', 'accounts', 'dup_pred_conflict', filtered('active-only'), true),
          idx('app', 'accounts', 'dup_unique_conflict', unrestricted, true),
          idx('app', 'accounts', 'dup_unique_conflict', unrestricted, false),
          idx('app', 'accounts', 'clean_change', filtered('active-only'), false),
        ],
        [
          idx('app', 'accounts', 'dup_identical', filtered('active-only'), true),
          idx('app', 'accounts', 'dup_pred_conflict', filtered('other'), true),
          idx('app', 'accounts', 'dup_unique_conflict', filtered('active-only'), true),
          idx('app', 'accounts', 'clean_change', unrestricted, false),
        ],
      ),
    );

    expect(result.diagnostics).toEqual([
      {
        code: 'partial-index-inconclusive',
        side: 'before',
        reason: 'ambiguous-duplicate',
        schema: 'app',
        table: 'accounts',
        name: 'dup_pred_conflict',
        sources: [source],
      },
      {
        code: 'partial-index-inconclusive',
        side: 'before',
        reason: 'ambiguous-duplicate',
        schema: 'app',
        table: 'accounts',
        name: 'dup_unique_conflict',
        sources: [source],
      },
      {
        code: 'index-filter-removed',
        schema: 'app',
        table: 'accounts',
        name: 'clean_change',
        beforeUnique: false,
        afterUnique: false,
        beforePredicateId: 'active-only',
        sources: [source],
      },
      {
        code: 'index-filter-added',
        schema: 'app',
        table: 'accounts',
        name: 'dup_identical',
        beforeUnique: true,
        afterUnique: true,
        afterPredicateId: 'active-only',
        sources: [source],
      },
    ]);
  });

  it('isolates reused index names across tables and schemas and scopes unresolved identity suppression', () => {
    const result = compareMigrationPartialIndexPredicates(
      inputOf(
        [
          idx('app', 'orders', 'idx_active', unrestricted, true),
          idx('app', 'invoices', 'idx_active', unrestricted, false),
          idx('billing', 'orders', 'idx_active', filtered('status-open'), true),
        ],
        [
          idx('app', 'orders', 'idx_active', filtered('status-open'), true),
          idx('app', 'invoices', 'idx_active', unrestricted, false),
          idx('billing', 'orders', 'idx_active', filtered('status-closed'), true),
          { schema: 'app', table: 'invoices', predicate: unrestricted },
        ],
      ),
    );

    expect(result.diagnostics).toEqual([
      {
        code: 'partial-index-inconclusive',
        side: 'after',
        reason: 'unresolved-identity',
        schema: 'app',
        table: 'invoices',
        sources: [source],
      },
      {
        code: 'index-filter-added',
        schema: 'app',
        table: 'orders',
        name: 'idx_active',
        beforeUnique: true,
        afterUnique: true,
        afterPredicateId: 'status-open',
        sources: [source],
      },
      {
        code: 'index-filter-replaced',
        schema: 'billing',
        table: 'orders',
        name: 'idx_active',
        beforeUnique: true,
        afterUnique: true,
        beforePredicateId: 'status-open',
        afterPredicateId: 'status-closed',
        sources: [source],
      },
    ]);
  });

  it('handles incomplete inventories for before, after, and both sides', () => {
    const beforeIncomplete = compareMigrationPartialIndexPredicates(
      inputOf(
        [idx('app', 'accounts', 'idx_email', unrestricted, true)],
        [idx('app', 'accounts', 'idx_email', filtered('active-only'), true)],
        { beforeComplete: false },
      ),
    );
    expect(beforeIncomplete.diagnostics).toEqual([
      { code: 'partial-index-inventory-incomplete', side: 'before', sources: [source] },
    ]);

    const afterIncomplete = compareMigrationPartialIndexPredicates(
      inputOf(
        [idx('app', 'accounts', 'idx_email', unrestricted, true)],
        [idx('app', 'accounts', 'idx_email', filtered('active-only'), true)],
        { afterComplete: false },
      ),
    );
    expect(afterIncomplete.diagnostics).toEqual([
      { code: 'partial-index-inventory-incomplete', side: 'after', sources: [source] },
    ]);

    const bothIncomplete = compareMigrationPartialIndexPredicates(
      inputOf(
        [idx('app', 'accounts', 'idx_email', unrestricted, true)],
        [idx('app', 'accounts', 'idx_email', filtered('active-only'), true)],
        { beforeComplete: false, afterComplete: false },
      ),
    );
    expect(bothIncomplete.diagnostics).toEqual([
      { code: 'partial-index-inventory-incomplete', side: 'both', sources: [source] },
    ]);
  });

  it('produces identical output for reordered inputs and sources', () => {
    const first = compareMigrationPartialIndexPredicates({
      before: inv([
        idx('app', 'sessions', 'idx_s', filtered('live'), true),
        idx('app', 'accounts', 'idx_a', unrestricted, false),
        idx('app', 'orders', 'idx_o', filtered('open'), true),
      ]),
      after: inv([
        idx('app', 'orders', 'idx_o', filtered('pending'), true),
        idx('app', 'sessions', 'idx_s', unrestricted, true),
        idx('app', 'accounts', 'idx_a', filtered('active'), false),
      ]),
      sources: [
        { path: 'migrations/007_partial_indexes.sql', line: 30 },
        { path: 'migrations/003_init.sql', line: 4 },
      ],
    });

    const reordered = compareMigrationPartialIndexPredicates({
      before: inv([
        idx('app', 'orders', 'idx_o', filtered('open'), true),
        idx('app', 'sessions', 'idx_s', filtered('live'), true),
        idx('app', 'accounts', 'idx_a', unrestricted, false),
      ]),
      after: inv([
        idx('app', 'accounts', 'idx_a', filtered('active'), false),
        idx('app', 'orders', 'idx_o', filtered('pending'), true),
        idx('app', 'sessions', 'idx_s', unrestricted, true),
      ]),
      sources: [
        { path: 'migrations/003_init.sql', line: 4 },
        { path: 'migrations/007_partial_indexes.sql', line: 30 },
      ],
    });

    expect(reordered).toEqual(first);
  });

  it('returns static_tool provenance, omits SQL text, and enforces input bounds', () => {
    const extraInput = {
      before: inv([
        {
          ...idx('app', 'accounts', 'idx_email', unrestricted, true),
          sql: 'CREATE UNIQUE INDEX idx_email ON app.accounts (email)',
        } as PartialIndexDefinition,
      ]),
      after: inv([
        {
          ...idx('app', 'accounts', 'idx_email', filtered('active-only'), true),
          sql: 'CREATE UNIQUE INDEX idx_email ON app.accounts (email) WHERE active = true',
        } as PartialIndexDefinition,
      ]),
      sources: [source],
    };

    const result = compareMigrationPartialIndexPredicates(extraInput);
    expect(result.provenance).toEqual({
      validatorVersion: '1.0.0',
      maxEvidenceLevel: 'static_tool',
    });
    expect(JSON.stringify(result)).not.toMatch(/\b(CREATE|DROP|ALTER|SELECT|WHERE)\b/i);

    const oversized = Array.from({ length: 10001 }, (_, i) =>
      idx('app', 'accounts', `idx_${i}`, unrestricted, true),
    );
    expect(() => compareMigrationPartialIndexPredicates(inputOf(oversized, []))).toThrow(
      'invalid inventory',
    );
    expect(() =>
      compareMigrationPartialIndexPredicates({
        before: inv([]),
        after: inv([]),
        sources: [{ path: '../secret.sql', line: 1 }],
      }),
    ).toThrow('invalid source');
    expect(() =>
      compareMigrationPartialIndexPredicates({
        before: inv([]),
        after: inv([]),
        sources: [source, source],
      }),
    ).toThrow('invalid source');
  });
});
