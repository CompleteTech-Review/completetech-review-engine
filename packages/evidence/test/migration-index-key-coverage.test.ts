import { describe, expect, it } from 'vitest';
import {
  compareMigrationIndexKeyCoverage,
  type MigrationIndexKeyCoverageInput,
  type LookupKey,
  type LookupIndexDefinition,
} from '../src/migration-index-key-coverage.js';

const sources = [{ path: 'migrations/020_lookup_indexes.sql', line: 18 }];
const lookup = (schema: string, table: string, keyColumns: readonly string[]): LookupKey => ({
  schema,
  table,
  keyColumns,
});
const index = (
  schema: string,
  table: string,
  name: string,
  keyColumns: readonly string[],
  extra: Partial<LookupIndexDefinition> = {},
): LookupIndexDefinition => ({
  schema,
  table,
  name,
  method: 'btree',
  keyColumns,
  valid: true,
  ready: true,
  ...extra,
});
const inv = (indexes: readonly LookupIndexDefinition[], complete = true) => ({ complete, indexes });
const input = (
  before: readonly LookupIndexDefinition[],
  after: readonly LookupIndexDefinition[],
  lookups = [lookup('app', 'orders', ['tenant_id', 'created_at'])],
  beforeComplete = true,
  afterComplete = true,
): MigrationIndexKeyCoverageInput => ({
  before: inv(before, beforeComplete),
  after: inv(after, afterComplete),
  lookups,
  sources,
});

describe('migration index lookup-key coverage', () => {
  it('accepts an equivalent replacement under a different name and a wider suffix', () => {
    const result = compareMigrationIndexKeyCoverage(
      input(
        [index('app', 'orders', 'old_name', ['tenant_id', 'created_at'])],
        [index('app', 'orders', 'new_name', ['tenant_id', 'created_at', 'id'])],
      ),
    );
    expect(result.diagnostics).toEqual([]);
  });

  it('reports the former index when no surviving key prefix covers the lookup', () => {
    const result = compareMigrationIndexKeyCoverage(
      input(
        [index('app', 'orders', 'orders_lookup_old', ['tenant_id', 'created_at'])],
        [index('app', 'orders', 'orders_lookup_new', ['status', 'tenant_id', 'created_at'])],
      ),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'lookup-index-prefix-lost',
        schema: 'app',
        table: 'orders',
        lookupKeyColumns: ['tenant_id', 'created_at'],
        formerIndexNames: ['orders_lookup_old'],
        sources,
      },
    ]);
  });

  it('does not count included columns as ordered keys', () => {
    const result = compareMigrationIndexKeyCoverage(
      input(
        [index('app', 'orders', 'before', ['tenant_id', 'created_at'])],
        [index('app', 'orders', 'after', ['tenant_id'], { includedColumns: ['created_at'] })],
      ),
    );
    expect(result.diagnostics[0]).toMatchObject({ code: 'lookup-index-prefix-lost' });
  });

  it('ignores unavailable, non-btree, partial and expression candidates', () => {
    const result = compareMigrationIndexKeyCoverage(
      input(
        [index('app', 'orders', 'before', ['tenant_id', 'created_at'])],
        [
          index('app', 'orders', 'unready', ['tenant_id', 'created_at'], { ready: false }),
          index('app', 'orders', 'invalid', ['tenant_id', 'created_at'], { valid: false }),
          index('app', 'orders', 'hash', ['tenant_id', 'created_at'], { method: 'hash' }),
          index('app', 'orders', 'partial', ['tenant_id', 'created_at'], { partial: true }),
          index('app', 'orders', 'expression', ['tenant_id', 'created_at'], {
            expressions: ['lower(created_at)'],
          }),
        ],
      ),
    );
    expect(result.diagnostics[0]).toMatchObject({ code: 'lookup-index-prefix-lost' });
  });

  it('scopes coverage to schema and table and preserves source coordinates', () => {
    const result = compareMigrationIndexKeyCoverage(
      input(
        [
          index('app', 'orders', 'old_app', ['tenant_id', 'created_at']),
          index('archive', 'orders', 'old_archive', ['tenant_id', 'created_at']),
        ],
        [index('archive', 'orders', 'new_archive', ['tenant_id', 'created_at'])],
        [
          lookup('app', 'orders', ['tenant_id', 'created_at']),
          lookup('archive', 'orders', ['tenant_id', 'created_at']),
        ],
      ),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'lookup-index-prefix-lost',
        schema: 'app',
        table: 'orders',
        lookupKeyColumns: ['tenant_id', 'created_at'],
        formerIndexNames: ['old_app'],
        sources,
      },
    ]);
  });

  it('requires complete inventories and emits no loss finding for incomplete snapshots', () => {
    const result = compareMigrationIndexKeyCoverage(
      input(
        [index('app', 'orders', 'before', ['tenant_id', 'created_at'])],
        [],
        undefined,
        true,
        false,
      ),
    );
    expect(result.diagnostics).toEqual([
      { code: 'lookup-index-inventory-incomplete', side: 'after', sources },
    ]);
  });
});
