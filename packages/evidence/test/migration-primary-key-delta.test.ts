import { describe, expect, it } from 'vitest';
import {
  compareMigrationPrimaryKeyDelta,
  type MigrationPrimaryKeyDeltaInput,
  type PrimaryKeyDefinition,
  type PrimaryKeyInventory,
} from '../src/migration-primary-key-delta.js';

const source = { path: 'migrations/003.sql', line: 18 };
const table = (schema: string, name: string) => ({ schema, table: name });
const key = (
  schema: string,
  tableName: string,
  name: string,
  columns: readonly string[],
): PrimaryKeyDefinition => ({ schema, table: tableName, name, columns });
const inv = (
  tables: PrimaryKeyInventory['tables'],
  primaryKeys: readonly PrimaryKeyDefinition[],
  complete = true,
): PrimaryKeyInventory => ({ complete, tables, primaryKeys });
const base = (): MigrationPrimaryKeyDeltaInput => ({
  before: inv([table('app', 'accounts')], [key('app', 'accounts', 'accounts_pkey', ['id'])]),
  after: inv([table('app', 'accounts')], [key('app', 'accounts', 'accounts_pkey', ['id'])]),
  sources: [source],
});

describe('migration primary key delta', () => {
  it('ignores constraint renames and column reordering', () => {
    const input = {
      ...base(),
      before: inv([table('app', 'accounts')], [key('app', 'accounts', 'old', ['tenant_id', 'id'])]),
      after: inv([table('app', 'accounts')], [key('app', 'accounts', 'new', ['id', 'tenant_id'])]),
    };
    expect(compareMigrationPrimaryKeyDelta(input).diagnostics).toEqual([]);
  });

  it('compares same-named tables by exact schema and detects composite membership changes', () => {
    const input = {
      ...base(),
      before: inv(
        [table('one', 'items'), table('two', 'items')],
        [key('one', 'items', 'one_pk', ['id']), key('two', 'items', 'two_pk', ['tenant', 'id'])],
      ),
      after: inv(
        [table('one', 'items'), table('two', 'items')],
        [
          key('one', 'items', 'one_pk', ['id']),
          key('two', 'items', 'renamed', ['tenant', 'external_id']),
        ],
      ),
    };
    expect(compareMigrationPrimaryKeyDelta(input).diagnostics).toEqual([
      {
        code: 'primary-key-membership-changed',
        schema: 'two',
        table: 'items',
        beforeColumns: ['id', 'tenant'],
        afterColumns: ['external_id', 'tenant'],
        sources: [source],
      },
    ]);
  });

  it('reports a removed key on a retained table and ignores a removed table', () => {
    const input = {
      ...base(),
      before: inv(
        [table('app', 'accounts'), table('app', 'old')],
        [key('app', 'accounts', 'pk', ['id']), key('app', 'old', 'pk_old', ['id'])],
      ),
      after: inv([table('app', 'accounts')], []),
    };
    expect(compareMigrationPrimaryKeyDelta(input).diagnostics).toEqual([
      {
        code: 'primary-key-removed',
        schema: 'app',
        table: 'accounts',
        columns: ['id'],
        sources: [source],
      },
    ]);
  });

  it('does not conclude membership changes when a key has an unresolved table identity', () => {
    const input = {
      ...base(),
      after: inv([table('app', 'accounts')], [key('app', 'acounts', 'accounts_pkey', ['id'])]),
    };
    expect(compareMigrationPrimaryKeyDelta(input).diagnostics).toEqual([
      {
        code: 'primary-key-inconclusive',
        side: 'after',
        reason: 'unresolved-identity',
        schema: 'app',
        table: 'acounts',
        sources: [source],
      },
    ]);
  });

  it('keeps incomplete inventories inconclusive and does not compare them', () => {
    const input = {
      ...base(),
      before: inv([table('app', 'accounts')], [key('app', 'accounts', 'pk', ['id'])], false),
      after: inv([table('app', 'accounts')], []),
    };
    expect(compareMigrationPrimaryKeyDelta(input).diagnostics).toEqual([
      { code: 'primary-key-inventory-incomplete', side: 'before', sources: [source] },
    ]);
  });

  it('marks unsupported expressions and conflicting declarations inconclusive', () => {
    const input = {
      ...base(),
      before: inv([table('app', 'accounts'), table('app', 'conflicted')], []),
      after: inv(
        [table('app', 'accounts'), table('app', 'conflicted')],
        [
          { ...key('app', 'accounts', 'expression_pk', ['id']), expressions: ['unsupported'] },
          key('app', 'conflicted', 'pk_a', ['a']),
          key('app', 'conflicted', 'pk_b', ['b']),
        ],
      ),
    };
    expect(
      compareMigrationPrimaryKeyDelta(input).diagnostics.map((diagnostic) =>
        diagnostic.code === 'primary-key-inconclusive'
          ? [diagnostic.code, diagnostic.reason, diagnostic.table]
          : [diagnostic.code],
      ),
    ).toEqual([
      ['primary-key-inconclusive', 'unsupported-expression', 'accounts'],
      ['primary-key-inconclusive', 'conflicting-declarations', 'conflicted'],
    ]);
  });

  it('rejects malformed sources and returns deterministic ordering and static_tool provenance', () => {
    expect(() =>
      compareMigrationPrimaryKeyDelta({ ...base(), sources: [{ path: '../secret', line: 0 }] }),
    ).toThrow('invalid source');
    const input = {
      ...base(),
      before: inv(
        [table('z', 't'), table('a', 't')],
        [key('z', 't', 'z_pk', ['id']), key('a', 't', 'a_pk', ['id'])],
      ),
      after: inv([table('z', 't'), table('a', 't')], []),
    };
    const result = compareMigrationPrimaryKeyDelta(input);
    expect(result.provenance).toEqual({
      validatorVersion: '1.0.0',
      maxEvidenceLevel: 'static_tool',
    });
    expect(
      result.diagnostics.map((item) => (item.code === 'primary-key-removed' ? item.schema : '')),
    ).toEqual(['a', 'z']);
    expect(compareMigrationPrimaryKeyDelta(input)).toEqual(result);
  });
});
