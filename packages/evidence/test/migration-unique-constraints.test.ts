import { describe, expect, it } from 'vitest';
import {
  compareMigrationUniqueConstraints,
  type MigrationUniqueConstraintsInput,
  type UniqueConstraintDefinition,
  type UniqueConstraintInventory,
} from '../src/migration-unique-constraints.js';

const source = { path: 'migrations/002.sql', line: 12 };
const table = (schema: string, name: string) => ({ schema, table: name });
const unique = (
  schema: string,
  tableName: string,
  name: string,
  columns: readonly string[],
): UniqueConstraintDefinition => ({ schema, table: tableName, name, columns });
const inv = (
  tables: UniqueConstraintInventory['tables'],
  constraints: readonly UniqueConstraintDefinition[],
  complete = true,
): UniqueConstraintInventory => ({ complete, tables, constraints });
const base = (): MigrationUniqueConstraintsInput => ({
  before: inv(
    [table('app', 'accounts')],
    [unique('app', 'accounts', 'accounts_email_uq', ['email'])],
  ),
  after: inv([table('app', 'accounts')], [unique('app', 'accounts', 'uq_email_v2', ['email'])]),
  sources: [source],
});

describe('migration unique constraint comparison', () => {
  it('ignores constraint renames and column ordering while preserving source coordinates', () => {
    const input: MigrationUniqueConstraintsInput = {
      ...base(),
      before: inv(
        [table('app', 'accounts')],
        [unique('app', 'accounts', 'old_name', ['tenant_id', 'email'])],
      ),
      after: inv(
        [table('app', 'accounts')],
        [unique('app', 'accounts', 'renamed', ['email', 'tenant_id'])],
      ),
    };
    expect(compareMigrationUniqueConstraints(input).diagnostics).toEqual([]);
  });

  it('reports a changed composite key as newly imposed uniqueness', () => {
    const input: MigrationUniqueConstraintsInput = {
      ...base(),
      before: inv(
        [table('app', 'accounts')],
        [unique('app', 'accounts', 'old_key', ['tenant_id', 'email'])],
      ),
      after: inv(
        [table('app', 'accounts')],
        [unique('app', 'accounts', 'new_key', ['tenant_id', 'external_id'])],
      ),
    };
    expect(compareMigrationUniqueConstraints(input).diagnostics).toEqual([
      {
        code: 'unique-constraint-added',
        schema: 'app',
        table: 'accounts',
        columns: ['external_id', 'tenant_id'],
        sources: [source],
      },
    ]);
  });

  it('qualifies table identity by schema and does not report constraints on new tables', () => {
    const input: MigrationUniqueConstraintsInput = {
      ...base(),
      before: inv([table('one', 'accounts')], []),
      after: inv(
        [table('one', 'accounts'), table('two', 'accounts'), table('app', 'new_accounts')],
        [
          unique('two', 'accounts', 'uq_email', ['email']),
          unique('app', 'new_accounts', 'uq_id', ['id']),
        ],
      ),
    };
    expect(compareMigrationUniqueConstraints(input).diagnostics).toEqual([]);
  });

  it('does not confirm additions when either inventory is incomplete', () => {
    const input: MigrationUniqueConstraintsInput = {
      ...base(),
      before: inv([table('app', 'accounts')], [], false),
    };
    expect(compareMigrationUniqueConstraints(input).diagnostics).toEqual([
      { code: 'unique-constraint-inventory-incomplete', side: 'before', sources: [source] },
    ]);
  });

  it('marks partial indexes, expression keys, unresolved identities and duplicate columns unsupported', () => {
    const input: MigrationUniqueConstraintsInput = {
      ...base(),
      before: inv([table('app', 'accounts')], []),
      after: inv(
        [table('app', 'accounts')],
        [
          { ...unique('app', 'accounts', 'partial', ['email']), partial: true },
          { ...unique('app', 'accounts', 'expression', ['email']), expressions: ['lower(email)'] },
          { name: 'unknown', columns: ['email'] },
          unique('app', 'accounts', 'duplicate', ['email', 'email']),
        ],
      ),
    };
    expect(compareMigrationUniqueConstraints(input).diagnostics).toEqual([
      {
        code: 'unique-constraint-unsupported',
        side: 'after',
        reason: 'unresolved-identity',
        sources: [source],
      },
      {
        code: 'unique-constraint-unsupported',
        side: 'after',
        reason: 'duplicate-column',
        schema: 'app',
        table: 'accounts',
        sources: [source],
      },
      {
        code: 'unique-constraint-unsupported',
        side: 'after',
        reason: 'expression-key',
        schema: 'app',
        table: 'accounts',
        sources: [source],
      },
      {
        code: 'unique-constraint-unsupported',
        side: 'after',
        reason: 'partial-index',
        schema: 'app',
        table: 'accounts',
        sources: [source],
      },
    ]);
  });

  it('returns stable static_tool provenance and stable diagnostic ordering', () => {
    const input: MigrationUniqueConstraintsInput = {
      ...base(),
      before: inv([table('z', 'items'), table('app', 'accounts')], []),
      after: inv(
        [table('z', 'items'), table('app', 'accounts')],
        [unique('z', 'items', 'uq_b', ['b']), unique('app', 'accounts', 'uq_a', ['a'])],
      ),
    };
    const result = compareMigrationUniqueConstraints(input);
    expect(result.provenance).toEqual({
      validatorVersion: '1.0.0',
      maxEvidenceLevel: 'static_tool',
    });
    expect(
      result.diagnostics.map((item) => item.code === 'unique-constraint-added' && item.table),
    ).toEqual(['accounts', 'items']);
    expect(compareMigrationUniqueConstraints(input)).toEqual(result);
  });
});
