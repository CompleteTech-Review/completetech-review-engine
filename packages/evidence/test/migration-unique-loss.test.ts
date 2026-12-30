import { describe, expect, it } from 'vitest';
import { compareMigrationUniqueLoss } from '../src/migration-unique-loss.js';
import type {
  MigrationUniqueConstraintsInput,
  UniqueConstraintDefinition,
  UniqueConstraintInventory,
} from '../src/migration-unique-constraints.js';

const source = { path: 'migrations/003.sql', line: 18 };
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

describe('migration unique constraint loss detection', () => {
  it('treats reordered columns and changed constraint names as preserved', () => {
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
    expect(compareMigrationUniqueLoss(input).diagnostics).toEqual([]);
  });

  it('reports a dropped unique key on a retained table with source locations', () => {
    const input: MigrationUniqueConstraintsInput = {
      ...base(),
      after: inv([table('app', 'accounts')], []),
    };
    expect(compareMigrationUniqueLoss(input).diagnostics).toEqual([
      {
        code: 'unique-constraint-weakened',
        schema: 'app',
        table: 'accounts',
        columns: ['email'],
        sources: [source],
      },
    ]);
  });

  it('treats narrowing as protecting the old combination', () => {
    const input: MigrationUniqueConstraintsInput = {
      ...base(),
      before: inv(
        [table('app', 'accounts')],
        [unique('app', 'accounts', 'uq_tenant_email', ['tenant_id', 'email'])],
      ),
      after: inv([table('app', 'accounts')], [unique('app', 'accounts', 'uq_email', ['email'])]),
    };
    expect(compareMigrationUniqueLoss(input).diagnostics).toEqual([]);
  });

  it('reports widening as weakened because a wider key alone does not protect the old set', () => {
    const input: MigrationUniqueConstraintsInput = {
      ...base(),
      before: inv([table('app', 'accounts')], [unique('app', 'accounts', 'uq_email', ['email'])]),
      after: inv(
        [table('app', 'accounts')],
        [unique('app', 'accounts', 'uq_tenant_email', ['tenant_id', 'email'])],
      ),
    };
    expect(compareMigrationUniqueLoss(input).diagnostics).toEqual([
      {
        code: 'unique-constraint-weakened',
        schema: 'app',
        table: 'accounts',
        columns: ['email'],
        sources: [source],
      },
    ]);
  });

  it('handles multiple candidate replacements conservatively', () => {
    const protectedInput: MigrationUniqueConstraintsInput = {
      ...base(),
      before: inv(
        [table('app', 'memberships')],
        [unique('app', 'memberships', 'uq_abc', ['a', 'b', 'c'])],
      ),
      after: inv(
        [table('app', 'memberships')],
        [
          unique('app', 'memberships', 'uq_wider', ['a', 'b', 'c', 'd']),
          unique('app', 'memberships', 'uq_overlap', ['a', 'd']),
          unique('app', 'memberships', 'uq_subset', ['c', 'a']),
        ],
      ),
    };
    expect(compareMigrationUniqueLoss(protectedInput).diagnostics).toEqual([]);

    const weakenedInput: MigrationUniqueConstraintsInput = {
      ...base(),
      before: inv(
        [table('app', 'memberships')],
        [
          unique('app', 'memberships', 'uq_ab_1', ['a', 'b']),
          unique('app', 'memberships', 'uq_ab_2', ['b', 'a']),
        ],
      ),
      after: inv(
        [table('app', 'memberships')],
        [
          unique('app', 'memberships', 'uq_abc', ['a', 'b', 'c']),
          unique('app', 'memberships', 'uq_abd', ['a', 'b', 'd']),
          unique('app', 'memberships', 'uq_bc', ['b', 'c']),
        ],
      ),
    };
    expect(compareMigrationUniqueLoss(weakenedInput).diagnostics).toEqual([
      {
        code: 'unique-constraint-weakened',
        schema: 'app',
        table: 'memberships',
        columns: ['a', 'b'],
        sources: [source],
      },
    ]);
  });

  it('ignores removed tables', () => {
    const input: MigrationUniqueConstraintsInput = {
      ...base(),
      before: inv(
        [table('app', 'accounts'), table('app', 'legacy')],
        [
          unique('app', 'accounts', 'uq_email', ['email']),
          unique('app', 'legacy', 'uq_code', ['code']),
        ],
      ),
      after: inv([table('app', 'accounts')], [unique('app', 'accounts', 'uq_email', ['email'])]),
    };
    expect(compareMigrationUniqueLoss(input).diagnostics).toEqual([]);
  });

  it('keeps identical table names in separate schemas distinct', () => {
    const input: MigrationUniqueConstraintsInput = {
      ...base(),
      before: inv(
        [table('one', 'accounts'), table('two', 'accounts')],
        [
          unique('one', 'accounts', 'uq_email_one', ['email']),
          unique('two', 'accounts', 'uq_email_two', ['email']),
        ],
      ),
      after: inv(
        [table('one', 'accounts'), table('two', 'accounts')],
        [unique('two', 'accounts', 'uq_email_two', ['email'])],
      ),
    };
    expect(compareMigrationUniqueLoss(input).diagnostics).toEqual([
      {
        code: 'unique-constraint-weakened',
        schema: 'one',
        table: 'accounts',
        columns: ['email'],
        sources: [source],
      },
    ]);
  });

  it('suppresses confirmed weakening when either inventory is incomplete', () => {
    const beforeIncomplete: MigrationUniqueConstraintsInput = {
      ...base(),
      before: inv(
        [table('app', 'accounts')],
        [unique('app', 'accounts', 'uq_email', ['email'])],
        false,
      ),
      after: inv([table('app', 'accounts')], []),
    };
    expect(compareMigrationUniqueLoss(beforeIncomplete).diagnostics).toEqual([
      { code: 'unique-constraint-inventory-incomplete', side: 'before', sources: [source] },
    ]);

    const bothIncomplete: MigrationUniqueConstraintsInput = {
      ...base(),
      before: inv([table('app', 'accounts')], [], false),
      after: inv([table('app', 'accounts')], [], false),
    };
    expect(compareMigrationUniqueLoss(bothIncomplete).diagnostics).toEqual([
      { code: 'unique-constraint-inventory-incomplete', side: 'both', sources: [source] },
    ]);
  });

  it('handles partial indexes, expression keys, duplicate columns and unresolved identities conservatively', () => {
    const tableScoped: MigrationUniqueConstraintsInput = {
      ...base(),
      before: inv(
        [table('app', 'accounts'), table('app', 'orders')],
        [
          unique('app', 'accounts', 'uq_email', ['email']),
          unique('app', 'orders', 'uq_code', ['code']),
        ],
      ),
      after: inv(
        [table('app', 'accounts'), table('app', 'orders')],
        [
          { ...unique('app', 'accounts', 'partial', ['email']), partial: true },
          { ...unique('app', 'accounts', 'expr', ['email']), expressions: ['lower(email)'] },
          unique('app', 'accounts', 'dup', ['email', 'email']),
        ],
      ),
    };
    expect(compareMigrationUniqueLoss(tableScoped).diagnostics).toEqual([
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
      {
        code: 'unique-constraint-weakened',
        schema: 'app',
        table: 'orders',
        columns: ['code'],
        sources: [source],
      },
    ]);

    const unresolved: MigrationUniqueConstraintsInput = {
      ...base(),
      before: inv([table('app', 'accounts')], [unique('app', 'accounts', 'uq_email', ['email'])]),
      after: inv([table('app', 'accounts')], [{ name: 'mystery', columns: ['email'] }]),
    };
    expect(compareMigrationUniqueLoss(unresolved).diagnostics).toEqual([
      {
        code: 'unique-constraint-unsupported',
        side: 'after',
        reason: 'unresolved-identity',
        sources: [source],
      },
    ]);
  });

  it('bounds pairwise subset comparison work and emits a limit diagnostic instead of partial results', () => {
    const beforeConstraints = Array.from({ length: 250 }, (_, i) =>
      unique('app', 'wide', `b_${i}`, [`a_${i}`, `b_${i}`]),
    );
    const afterConstraints = Array.from({ length: 250 }, (_, i) =>
      unique('app', 'wide', `a_${i}`, [`c_${i}`]),
    );
    const input: MigrationUniqueConstraintsInput = {
      before: inv([table('app', 'wide')], beforeConstraints),
      after: inv([table('app', 'wide')], afterConstraints),
      sources: [source],
    };
    expect(compareMigrationUniqueLoss(input).diagnostics).toEqual([
      {
        code: 'unique-constraint-comparison-limit-exceeded',
        schema: 'app',
        table: 'wide',
        limit: 50_000,
        sources: [source],
      },
    ]);
  });

  it('returns stable static_tool provenance and deterministic ordering', () => {
    const input: MigrationUniqueConstraintsInput = {
      before: inv(
        [table('z', 'items'), table('app', 'accounts')],
        [unique('z', 'items', 'uq_b', ['b']), unique('app', 'accounts', 'uq_a', ['a'])],
      ),
      after: inv([table('z', 'items'), table('app', 'accounts')], []),
      sources: [
        { path: 'migrations/004.sql', line: 2 },
        { path: 'migrations/003.sql', line: 10 },
      ],
    };
    const result = compareMigrationUniqueLoss(input);
    expect(result.provenance).toEqual({
      validatorVersion: '1.0.0',
      maxEvidenceLevel: 'static_tool',
    });
    expect(
      result.diagnostics.map((item) => item.code === 'unique-constraint-weakened' && item.table),
    ).toEqual(['accounts', 'items']);
    expect(
      result.diagnostics.every(
        (item) =>
          item.sources[0]?.path === 'migrations/003.sql' &&
          item.sources[1]?.path === 'migrations/004.sql',
      ),
    ).toBe(true);
    expect(compareMigrationUniqueLoss(input)).toEqual(result);
  });

  it('rejects malformed inventories and sources', () => {
    expect(() =>
      compareMigrationUniqueLoss({
        ...base(),
        sources: [source, source],
      }),
    ).toThrow('invalid source');
    expect(() =>
      compareMigrationUniqueLoss({
        ...base(),
        before: inv([table('app', 'accounts'), table('app', 'accounts')], []),
      }),
    ).toThrow('invalid inventory');
    expect(() =>
      compareMigrationUniqueLoss({
        ...base(),
        sources: [],
      }),
    ).toThrow('invalid sources');
  });
});
