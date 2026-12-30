import { describe, expect, it } from 'vitest';
import {
  compareMigrationIndexRemovals,
  type MigrationIndexDefinition,
  type MigrationIndexInventory,
  type MigrationIndexRemovalsInput,
} from '../src/migration-index-removals.js';

const source = { path: 'migrations/003.sql', line: 18 };
const table = (schema: string, name: string) => ({ schema, table: name });
const index = (
  schema: string,
  tableName: string,
  name: string,
  columns: readonly string[],
  method = 'btree',
): MigrationIndexDefinition => ({ schema, table: tableName, name, columns, method });
const inv = (
  tables: MigrationIndexInventory['tables'],
  indexes: readonly MigrationIndexDefinition[],
  complete = true,
): MigrationIndexInventory => ({ complete, tables, indexes });
const base = (): MigrationIndexRemovalsInput => ({
  before: inv([table('app', 'accounts')], [index('app', 'accounts', 'old_name', ['email'])]),
  after: inv([table('app', 'accounts')], [index('app', 'accounts', 'renamed', ['email'])]),
  sources: [source],
});

describe('migration ordinary index removals', () => {
  it('ignores pure renames and preserves column key order in identity', () => {
    expect(compareMigrationIndexRemovals(base()).diagnostics).toEqual([]);
    const input: MigrationIndexRemovalsInput = {
      ...base(),
      before: inv(
        [table('app', 'accounts')],
        [index('app', 'accounts', 'old', ['tenant_id', 'email'])],
      ),
      after: inv(
        [table('app', 'accounts')],
        [index('app', 'accounts', 'new', ['email', 'tenant_id'])],
      ),
    };
    expect(compareMigrationIndexRemovals(input).diagnostics).toEqual([
      {
        code: 'ordinary-index-removed',
        schema: 'app',
        table: 'accounts',
        method: 'btree',
        columns: ['tenant_id', 'email'],
        sources: [source],
      },
    ]);
  });

  it('reports only loss of the last duplicate coverage and detects method changes', () => {
    let input: MigrationIndexRemovalsInput = {
      ...base(),
      before: inv(
        [table('app', 'accounts')],
        [index('app', 'accounts', 'one', ['email']), index('app', 'accounts', 'two', ['email'])],
      ),
      after: inv([table('app', 'accounts')], [index('app', 'accounts', 'renamed', ['email'])]),
    };
    expect(compareMigrationIndexRemovals(input).diagnostics).toEqual([]);
    input = {
      ...input,
      after: inv(
        [table('app', 'accounts')],
        [index('app', 'accounts', 'renamed', ['email'], 'hash')],
      ),
    };
    expect(compareMigrationIndexRemovals(input).diagnostics).toMatchObject([
      { code: 'ordinary-index-removed', method: 'btree', columns: ['email'] },
    ]);
  });

  it('ignores removed tables and distinguishes same table names in schemas', () => {
    const input: MigrationIndexRemovalsInput = {
      ...base(),
      before: inv(
        [table('one', 'accounts'), table('two', 'accounts'), table('old', 'gone')],
        [
          index('one', 'accounts', 'one_email', ['email']),
          index('two', 'accounts', 'two_email', ['email']),
          index('old', 'gone', 'gone_id', ['id']),
        ],
      ),
      after: inv(
        [table('one', 'accounts'), table('two', 'accounts')],
        [index('two', 'accounts', 'two_email', ['email'])],
      ),
    };
    expect(compareMigrationIndexRemovals(input).diagnostics).toEqual([
      {
        code: 'ordinary-index-removed',
        schema: 'one',
        table: 'accounts',
        method: 'btree',
        columns: ['email'],
        sources: [source],
      },
    ]);
  });

  it('excludes unique and primary indexes', () => {
    const input: MigrationIndexRemovalsInput = {
      ...base(),
      before: inv(
        [table('app', 'accounts')],
        [
          { ...index('app', 'accounts', 'uq', ['email']), unique: true },
          { ...index('app', 'accounts', 'pk', ['id']), primary: true },
        ],
      ),
      after: inv([table('app', 'accounts')], []),
    };
    expect(compareMigrationIndexRemovals(input).diagnostics).toEqual([]);
  });

  it('counts unique and primary indexes as retaining after-side coverage', () => {
    for (const retainedIndex of [
      { ...index('app', 'accounts', 'uq_email', ['email']), unique: true },
      { ...index('app', 'accounts', 'pk_email', ['email']), primary: true },
    ]) {
      const input: MigrationIndexRemovalsInput = {
        ...base(),
        after: inv([table('app', 'accounts')], [retainedIndex]),
      };
      expect(compareMigrationIndexRemovals(input).diagnostics).toEqual([]);
    }
  });

  it('returns inconclusive diagnostics for incomplete inventories and unsupported index shapes', () => {
    let input: MigrationIndexRemovalsInput = {
      ...base(),
      before: inv([table('app', 'accounts')], [], false),
    };
    expect(compareMigrationIndexRemovals(input).diagnostics).toEqual([
      { code: 'index-inventory-incomplete', side: 'before', sources: [source] },
    ]);
    input = {
      ...input,
      before: inv([table('app', 'accounts')], [index('app', 'accounts', 'old', ['email'])]),
      after: inv(
        [table('app', 'accounts')],
        [
          { ...index('app', 'accounts', 'partial', ['email']), partial: true },
          { ...index('app', 'accounts', 'expression', ['email']), expressions: ['lower(email)'] },
          {
            schema: 'app',
            table: 'accounts',
            name: 'unknown',
            method: 'btree',
            columns: [null as never],
          },
        ],
      ),
    };
    expect(compareMigrationIndexRemovals(input).diagnostics).toEqual([
      {
        code: 'index-comparison-inconclusive',
        side: 'after',
        reason: 'expression-key',
        schema: 'app',
        table: 'accounts',
        sources: [source],
      },
      {
        code: 'index-comparison-inconclusive',
        side: 'after',
        reason: 'partial-index',
        schema: 'app',
        table: 'accounts',
        sources: [source],
      },
      {
        code: 'index-comparison-inconclusive',
        side: 'after',
        reason: 'unresolved-identity',
        schema: 'app',
        table: 'accounts',
        sources: [source],
      },
    ]);
    expect(compareMigrationIndexRemovals(input).diagnostics).not.toContainEqual(
      expect.objectContaining({ code: 'ordinary-index-removed' }),
    );
  });

  it('returns stable static_tool provenance', () => {
    expect(compareMigrationIndexRemovals(base()).provenance).toEqual({
      validatorVersion: '1.0.0',
      maxEvidenceLevel: 'static_tool',
    });
  });
});
