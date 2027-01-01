import { describe, expect, it } from 'vitest';
import {
  compareMigrationIndexIncludes,
  type MigrationIndexDefinition,
  type MigrationIndexInventory,
  type MigrationIndexIncludesInput,
} from '../src/migration-index-includes.js';

const source = { path: 'migrations/004.sql', line: 22 };
const table = (schema: string, name: string) => ({ schema, table: name });
const index = (
  schema: string,
  tableName: string,
  name: string,
  columns: readonly string[],
  includedColumns: readonly string[] = [],
  method = 'btree',
): MigrationIndexDefinition => ({
  schema,
  table: tableName,
  name,
  columns,
  includedColumns,
  method,
});
const inv = (
  tables: MigrationIndexInventory['tables'],
  indexes: readonly MigrationIndexDefinition[],
  complete = true,
): MigrationIndexInventory => ({ complete, tables, indexes });
const base = (): MigrationIndexIncludesInput => ({
  before: inv(
    [table('app', 'accounts')],
    [index('app', 'accounts', 'old_name', ['tenant_id', 'email'], ['display_name'])],
  ),
  after: inv(
    [table('app', 'accounts')],
    [index('app', 'accounts', 'renamed', ['tenant_id', 'email'], ['display_name'])],
  ),
  sources: [source],
});

describe('migration included index coverage', () => {
  it('ignores a pure rename and reordered INCLUDE lists', () => {
    expect(compareMigrationIndexIncludes(base()).diagnostics).toEqual([]);
    const input = {
      ...base(),
      before: inv(
        [table('app', 'accounts')],
        [index('app', 'accounts', 'old', ['tenant_id'], ['name', 'email'])],
      ),
      after: inv(
        [table('app', 'accounts')],
        [index('app', 'accounts', 'new', ['tenant_id'], ['email', 'name'])],
      ),
    };
    expect(compareMigrationIndexIncludes(input).diagnostics).toEqual([]);
  });

  it('reports an included column no longer covered by an equivalent index', () => {
    const input = {
      ...base(),
      after: inv(
        [table('app', 'accounts')],
        [index('app', 'accounts', 'new', ['tenant_id', 'email'])],
      ),
    };
    expect(compareMigrationIndexIncludes(input).diagnostics).toEqual([
      {
        code: 'included-column-no-longer-covered',
        schema: 'app',
        table: 'accounts',
        method: 'btree',
        columns: ['tenant_id', 'email'],
        includedColumn: 'display_name',
        sources: [source],
      },
    ]);
  });

  it('retains coverage when any of multiple equivalent replacements includes the column', () => {
    const input = {
      ...base(),
      after: inv(
        [table('app', 'accounts')],
        [
          index('app', 'accounts', 'new_one', ['tenant_id', 'email']),
          index('app', 'accounts', 'new_two', ['tenant_id', 'email'], ['display_name']),
          index('app', 'accounts', 'duplicate', ['tenant_id', 'email'], ['display_name']),
        ],
      ),
    };
    expect(compareMigrationIndexIncludes(input).diagnostics).toEqual([]);
  });

  it('compares schema-qualified tables and preserves key order', () => {
    const input: MigrationIndexIncludesInput = {
      ...base(),
      before: inv(
        [table('one', 'accounts'), table('two', 'accounts')],
        [
          index('one', 'accounts', 'idx', ['tenant_id'], ['display_name']),
          index('two', 'accounts', 'idx', ['tenant_id'], ['display_name']),
        ],
      ),
      after: inv(
        [table('one', 'accounts'), table('two', 'accounts')],
        [index('one', 'accounts', 'idx', ['tenant_id'], ['display_name'])],
      ),
    };
    expect(compareMigrationIndexIncludes(input).diagnostics).toMatchObject([
      { code: 'included-column-no-longer-covered', schema: 'two', table: 'accounts' },
    ]);
    const changedOrder = {
      ...base(),
      after: inv(
        [table('app', 'accounts')],
        [index('app', 'accounts', 'new', ['email', 'tenant_id'], ['display_name'])],
      ),
    };
    expect(compareMigrationIndexIncludes(changedOrder).diagnostics).toMatchObject([
      { code: 'included-column-no-longer-covered', columns: ['tenant_id', 'email'] },
    ]);
  });

  it('keeps incomplete and unsupported inventories inconclusive', () => {
    const incomplete = {
      ...base(),
      after: inv([table('app', 'accounts')], [], false),
    };
    expect(compareMigrationIndexIncludes(incomplete).diagnostics).toEqual([
      { code: 'index-inventory-incomplete', side: 'after', sources: [source] },
    ]);
    const unsupported = {
      ...base(),
      after: inv(
        [table('app', 'accounts')],
        [
          {
            ...index('app', 'accounts', 'partial', ['tenant_id'], ['display_name']),
            partial: true,
          },
          {
            ...index('app', 'accounts', 'expression', ['tenant_id'], ['display_name']),
            expressions: ['lower(tenant_id)'],
          },
        ],
      ),
    };
    expect(compareMigrationIndexIncludes(unsupported).diagnostics).toHaveLength(2);
    expect(compareMigrationIndexIncludes(unsupported).diagnostics).not.toContainEqual(
      expect.objectContaining({ code: 'included-column-no-longer-covered' }),
    );
  });
});
