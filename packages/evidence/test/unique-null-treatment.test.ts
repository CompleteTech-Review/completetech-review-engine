import { describe, expect, it } from 'vitest';
import {
  compareUniqueNullTreatment,
  type UniqueColumnNullability,
  type UniqueNullConstraintDefinition,
  type UniqueNullTreatmentInput,
  type UniqueNullTreatmentInventory,
  type UniqueNullsTreatment,
} from '../src/unique-null-treatment.js';

const source = { path: 'migrations/004_nulls_not_distinct.sql', line: 18 };
const table = (schema: string, name: string) => ({ schema, table: name });
const col = (
  schema: string,
  tableName: string,
  column: string,
  nullable?: boolean,
): UniqueColumnNullability => ({
  schema,
  table: tableName,
  column,
  ...(nullable !== undefined ? { nullable } : {}),
});
const uq = (
  schema: string,
  tableName: string,
  name: string,
  columns: readonly string[],
  nullsTreatment?: UniqueNullsTreatment,
): UniqueNullConstraintDefinition => ({
  schema,
  table: tableName,
  name,
  columns,
  ...(nullsTreatment !== undefined ? { nullsTreatment } : {}),
});
const inv = (
  tables: UniqueNullTreatmentInventory['tables'],
  columns: readonly UniqueColumnNullability[],
  constraints: readonly UniqueNullConstraintDefinition[],
  complete = true,
): UniqueNullTreatmentInventory => ({ complete, tables, columns, constraints });

describe('unique key NULLS DISTINCT treatment comparison', () => {
  it('reports tightened treatment when a nullable member changes from nulls-distinct to nulls-not-distinct', () => {
    const input: UniqueNullTreatmentInput = {
      before: inv(
        [table('app', 'accounts')],
        [col('app', 'accounts', 'tenant_id', false), col('app', 'accounts', 'email', true)],
        [uq('app', 'accounts', 'uq_accounts_old', ['tenant_id', 'email'], 'nulls-distinct')],
      ),
      after: inv(
        [table('app', 'accounts')],
        [col('app', 'accounts', 'tenant_id', false), col('app', 'accounts', 'email', true)],
        [uq('app', 'accounts', 'uq_accounts_new', ['email', 'tenant_id'], 'nulls-not-distinct')],
      ),
      sources: [source],
    };

    const result = compareUniqueNullTreatment(input);
    expect(result.provenance).toEqual({
      validatorVersion: '1.0.0',
      maxEvidenceLevel: 'static_tool',
    });
    expect(result.diagnostics).toEqual([
      {
        code: 'unique-null-treatment-tightened',
        schema: 'app',
        table: 'accounts',
        columns: ['email', 'tenant_id'],
        nullableColumns: ['email'],
        from: 'nulls-distinct',
        to: 'nulls-not-distinct',
        sources: [source],
      },
    ]);
  });

  it('reports relaxed treatment separately when a nullable member changes from nulls-not-distinct to nulls-distinct', () => {
    const input: UniqueNullTreatmentInput = {
      before: inv(
        [table('app', 'invites')],
        [col('app', 'invites', 'org_id', false), col('app', 'invites', 'code', true)],
        [uq('app', 'invites', 'uq_invites_v1', ['org_id', 'code'], 'nulls-not-distinct')],
      ),
      after: inv(
        [table('app', 'invites')],
        [col('app', 'invites', 'org_id', false), col('app', 'invites', 'code', true)],
        [uq('app', 'invites', 'uq_invites_v2', ['code', 'org_id'], 'nulls-distinct')],
      ),
      sources: [source],
    };

    expect(compareUniqueNullTreatment(input).diagnostics).toEqual([
      {
        code: 'unique-null-treatment-relaxed',
        schema: 'app',
        table: 'invites',
        columns: ['code', 'org_id'],
        nullableColumns: ['code'],
        from: 'nulls-not-distinct',
        to: 'nulls-distinct',
        sources: [source],
      },
    ]);
  });

  it('ignores reordered composite keys when treatment is unchanged', () => {
    const input: UniqueNullTreatmentInput = {
      before: inv(
        [table('app', 'memberships')],
        [col('app', 'memberships', 'org_id', false), col('app', 'memberships', 'nick', true)],
        [uq('app', 'memberships', 'old_name', ['org_id', 'nick'], 'nulls-not-distinct')],
      ),
      after: inv(
        [table('app', 'memberships')],
        [col('app', 'memberships', 'org_id', false), col('app', 'memberships', 'nick', true)],
        [uq('app', 'memberships', 'renamed', ['nick', 'org_id'], 'nulls-not-distinct')],
      ),
      sources: [source],
    };

    expect(compareUniqueNullTreatment(input).diagnostics).toEqual([]);
  });

  it('does not report treatment changes when every column in the key is explicitly non-nullable', () => {
    const input: UniqueNullTreatmentInput = {
      before: inv(
        [table('app', 'accounts')],
        [col('app', 'accounts', 'tenant_id', false), col('app', 'accounts', 'user_id', false)],
        [uq('app', 'accounts', 'uq_before', ['tenant_id', 'user_id'], 'nulls-distinct')],
      ),
      after: inv(
        [table('app', 'accounts')],
        [col('app', 'accounts', 'tenant_id', false), col('app', 'accounts', 'user_id', false)],
        [uq('app', 'accounts', 'uq_after', ['user_id', 'tenant_id'], 'nulls-not-distinct')],
      ),
      sources: [source],
    };

    expect(compareUniqueNullTreatment(input).diagnostics).toEqual([]);
  });

  it('keeps identically named tables in separate schemas isolated', () => {
    const input: UniqueNullTreatmentInput = {
      before: inv(
        [table('billing', 'records'), table('audit', 'records')],
        [col('billing', 'records', 'ref', true), col('audit', 'records', 'ref', true)],
        [
          uq('billing', 'records', 'uq_ref', ['ref'], 'nulls-distinct'),
          uq('audit', 'records', 'uq_ref', ['ref'], 'nulls-distinct'),
        ],
      ),
      after: inv(
        [table('billing', 'records'), table('audit', 'records')],
        [col('billing', 'records', 'ref', true), col('audit', 'records', 'ref', true)],
        [
          uq('billing', 'records', 'uq_ref', ['ref'], 'nulls-not-distinct'),
          uq('audit', 'records', 'uq_ref', ['ref'], 'nulls-distinct'),
        ],
      ),
      sources: [source],
    };

    expect(compareUniqueNullTreatment(input).diagnostics).toEqual([
      {
        code: 'unique-null-treatment-tightened',
        schema: 'billing',
        table: 'records',
        columns: ['ref'],
        nullableColumns: ['ref'],
        from: 'nulls-distinct',
        to: 'nulls-not-distinct',
        sources: [source],
      },
    ]);
  });

  it('ignores an unrelated changed key whose column membership changed', () => {
    const input: UniqueNullTreatmentInput = {
      before: inv(
        [table('app', 'accounts')],
        [
          col('app', 'accounts', 'tenant_id', false),
          col('app', 'accounts', 'email', true),
          col('app', 'accounts', 'external_id', true),
        ],
        [uq('app', 'accounts', 'uq_old', ['tenant_id', 'email'], 'nulls-distinct')],
      ),
      after: inv(
        [table('app', 'accounts')],
        [
          col('app', 'accounts', 'tenant_id', false),
          col('app', 'accounts', 'email', true),
          col('app', 'accounts', 'external_id', true),
        ],
        [uq('app', 'accounts', 'uq_new', ['tenant_id', 'external_id'], 'nulls-not-distinct')],
      ),
      sources: [source],
    };

    expect(compareUniqueNullTreatment(input).diagnostics).toEqual([]);
  });

  it('emits uncertainty for missing nullsTreatment and missing nullability metadata', () => {
    const input: UniqueNullTreatmentInput = {
      before: inv(
        [table('app', 'accounts')],
        [col('app', 'accounts', 'email', true)],
        [
          uq('app', 'accounts', 'uq_email', ['email']),
          uq('app', 'accounts', 'uq_phone', ['phone'], 'nulls-distinct'),
        ],
      ),
      after: inv(
        [table('app', 'accounts')],
        [col('app', 'accounts', 'email', true)],
        [
          uq('app', 'accounts', 'uq_email', ['email'], 'nulls-not-distinct'),
          uq('app', 'accounts', 'uq_phone', ['phone'], 'nulls-not-distinct'),
        ],
      ),
      sources: [source],
    };

    expect(compareUniqueNullTreatment(input).diagnostics).toEqual([
      {
        code: 'unique-null-treatment-uncertain',
        reason: 'missing-nulls-treatment',
        side: 'before',
        schema: 'app',
        table: 'accounts',
        columns: ['email'],
        sources: [source],
      },
      {
        code: 'unique-null-treatment-uncertain',
        reason: 'missing-nullability',
        schema: 'app',
        table: 'accounts',
        columns: ['phone'],
        sources: [source],
      },
    ]);
  });

  it('keeps missing nullsTreatment uncertain regardless of duplicate declaration order', () => {
    const missing = uq('app', 'accounts', 'uq_email_missing', ['email']);
    const explicit = uq('app', 'accounts', 'uq_email_explicit', ['email'], 'nulls-distinct');

    for (const constraints of [
      [explicit, missing],
      [missing, explicit],
    ]) {
      const input: UniqueNullTreatmentInput = {
        before: inv(
          [table('app', 'accounts')],
          [col('app', 'accounts', 'email', true)],
          constraints,
        ),
        after: inv(
          [table('app', 'accounts')],
          [col('app', 'accounts', 'email', true)],
          [uq('app', 'accounts', 'uq_email_after', ['email'], 'nulls-not-distinct')],
        ),
        sources: [source],
      };

      expect(compareUniqueNullTreatment(input).diagnostics).toEqual([
        {
          code: 'unique-null-treatment-uncertain',
          reason: 'missing-nulls-treatment',
          side: 'before',
          schema: 'app',
          table: 'accounts',
          columns: ['email'],
          sources: [source],
        },
      ]);
    }
  });

  it('emits uncertainty for conflicting nullsTreatment and conflicting nullability declarations', () => {
    const input: UniqueNullTreatmentInput = {
      before: inv(
        [table('app', 'accounts')],
        [
          col('app', 'accounts', 'email', true),
          col('app', 'accounts', 'email', false),
          col('app', 'accounts', 'code', true),
        ],
        [
          uq('app', 'accounts', 'uq_email', ['email'], 'nulls-distinct'),
          uq('app', 'accounts', 'uq_code_a', ['code'], 'nulls-distinct'),
          uq('app', 'accounts', 'uq_code_b', ['code'], 'nulls-not-distinct'),
        ],
      ),
      after: inv(
        [table('app', 'accounts')],
        [col('app', 'accounts', 'email', true), col('app', 'accounts', 'code', true)],
        [
          uq('app', 'accounts', 'uq_email', ['email'], 'nulls-not-distinct'),
          uq('app', 'accounts', 'uq_code', ['code'], 'nulls-not-distinct'),
        ],
      ),
      sources: [source],
    };

    expect(compareUniqueNullTreatment(input).diagnostics).toEqual([
      {
        code: 'unique-null-treatment-uncertain',
        reason: 'conflicting-nulls-treatment',
        side: 'before',
        schema: 'app',
        table: 'accounts',
        columns: ['code'],
        sources: [source],
      },
      {
        code: 'unique-null-treatment-uncertain',
        reason: 'conflicting-nullability',
        schema: 'app',
        table: 'accounts',
        columns: ['email'],
        sources: [source],
      },
    ]);
  });

  it('emits uncertainty when column nullability changes alongside treatment', () => {
    const input: UniqueNullTreatmentInput = {
      before: inv(
        [table('app', 'accounts')],
        [col('app', 'accounts', 'email', true)],
        [uq('app', 'accounts', 'uq_email', ['email'], 'nulls-distinct')],
      ),
      after: inv(
        [table('app', 'accounts')],
        [col('app', 'accounts', 'email', false)],
        [uq('app', 'accounts', 'uq_email', ['email'], 'nulls-not-distinct')],
      ),
      sources: [source],
    };

    expect(compareUniqueNullTreatment(input).diagnostics).toEqual([
      {
        code: 'unique-null-treatment-uncertain',
        reason: 'nullability-changed',
        schema: 'app',
        table: 'accounts',
        columns: ['email'],
        sources: [source],
      },
    ]);
  });

  it('suppresses confirmed findings when either inventory is incomplete', () => {
    const input: UniqueNullTreatmentInput = {
      before: inv(
        [table('app', 'accounts')],
        [col('app', 'accounts', 'email', true)],
        [uq('app', 'accounts', 'uq_email', ['email'], 'nulls-distinct')],
        false,
      ),
      after: inv(
        [table('app', 'accounts')],
        [col('app', 'accounts', 'email', true)],
        [uq('app', 'accounts', 'uq_email', ['email'], 'nulls-not-distinct')],
        true,
      ),
      sources: [source],
    };

    expect(compareUniqueNullTreatment(input).diagnostics).toEqual([
      {
        code: 'unique-null-treatment-inventory-incomplete',
        side: 'before',
        sources: [source],
      },
    ]);
  });

  it('marks partial, expression, duplicate-column, and unresolved constraints unsupported and suppresses conservatively', () => {
    const input: UniqueNullTreatmentInput = {
      before: inv(
        [table('app', 'accounts'), table('app', 'orders')],
        [col('app', 'accounts', 'email', true), col('app', 'orders', 'code', true)],
        [
          uq('app', 'accounts', 'uq_email', ['email'], 'nulls-distinct'),
          uq('app', 'orders', 'uq_code', ['code'], 'nulls-distinct'),
        ],
      ),
      after: inv(
        [table('app', 'accounts'), table('app', 'orders')],
        [col('app', 'accounts', 'email', true), col('app', 'orders', 'code', true)],
        [
          uq('app', 'accounts', 'uq_email', ['email'], 'nulls-not-distinct'),
          {
            ...uq('app', 'accounts', 'uq_partial', ['email'], 'nulls-not-distinct'),
            partial: true,
          },
          {
            ...uq('app', 'accounts', 'uq_expr', ['email'], 'nulls-not-distinct'),
            expressions: ['lower(email)'],
          },
          uq('app', 'accounts', 'uq_dup', ['email', 'email'], 'nulls-not-distinct'),
          uq('app', 'orders', 'uq_code', ['code'], 'nulls-not-distinct'),
        ],
      ),
      sources: [source],
    };

    expect(compareUniqueNullTreatment(input).diagnostics).toEqual([
      {
        code: 'unique-null-treatment-unsupported',
        side: 'after',
        reason: 'duplicate-column',
        schema: 'app',
        table: 'accounts',
        sources: [source],
      },
      {
        code: 'unique-null-treatment-unsupported',
        side: 'after',
        reason: 'expression-key',
        schema: 'app',
        table: 'accounts',
        sources: [source],
      },
      {
        code: 'unique-null-treatment-unsupported',
        side: 'after',
        reason: 'partial-index',
        schema: 'app',
        table: 'accounts',
        sources: [source],
      },
      {
        code: 'unique-null-treatment-tightened',
        schema: 'app',
        table: 'orders',
        columns: ['code'],
        nullableColumns: ['code'],
        from: 'nulls-distinct',
        to: 'nulls-not-distinct',
        sources: [source],
      },
    ]);
  });

  it('produces deterministic ordering and preserves canonically sorted migration coordinates', () => {
    const sources = [
      { path: 'migrations/010_second.sql', line: 5 },
      { path: 'migrations/002_first.sql', line: 20 },
      { path: 'migrations/002_first.sql', line: 3 },
    ];
    const input: UniqueNullTreatmentInput = {
      before: inv(
        [table('z', 'items'), table('a', 'widgets'), table('m', 'events')],
        [
          col('z', 'items', 'k', true),
          col('a', 'widgets', 'k', true),
          col('m', 'events', 'k', true),
        ],
        [
          uq('z', 'items', 'uq_z', ['k'], 'nulls-not-distinct'),
          uq('a', 'widgets', 'uq_a', ['k'], 'nulls-distinct'),
          uq('m', 'events', 'uq_m', ['k']),
        ],
      ),
      after: inv(
        [table('z', 'items'), table('a', 'widgets'), table('m', 'events')],
        [
          col('z', 'items', 'k', true),
          col('a', 'widgets', 'k', true),
          col('m', 'events', 'k', true),
        ],
        [
          uq('z', 'items', 'uq_z', ['k'], 'nulls-distinct'),
          uq('a', 'widgets', 'uq_a', ['k'], 'nulls-not-distinct'),
          uq('m', 'events', 'uq_m', ['k'], 'nulls-not-distinct'),
        ],
      ),
      sources,
    };

    const result = compareUniqueNullTreatment(input);
    const expectedSources = [
      { path: 'migrations/002_first.sql', line: 3 },
      { path: 'migrations/002_first.sql', line: 20 },
      { path: 'migrations/010_second.sql', line: 5 },
    ];
    expect(result.diagnostics.map((d) => [d.code, 'schema' in d ? d.schema : ''])).toEqual([
      ['unique-null-treatment-uncertain', 'm'],
      ['unique-null-treatment-tightened', 'a'],
      ['unique-null-treatment-relaxed', 'z'],
    ]);
    for (const diagnostic of result.diagnostics) {
      expect(diagnostic.sources).toEqual(expectedSources);
    }
    expect(compareUniqueNullTreatment(input)).toEqual(result);
  });

  it('validates identities, bounds, and source coordinates', () => {
    const valid = (): UniqueNullTreatmentInput => ({
      before: inv([table('app', 't')], [col('app', 't', 'a', true)], []),
      after: inv([table('app', 't')], [col('app', 't', 'a', true)], []),
      sources: [source],
    });

    expect(() => compareUniqueNullTreatment({ ...valid(), sources: [] })).toThrow();
    expect(() =>
      compareUniqueNullTreatment({
        ...valid(),
        sources: [{ path: '../escape.sql', line: 1 }],
      }),
    ).toThrow();
    expect(() =>
      compareUniqueNullTreatment({
        ...valid(),
        sources: [{ path: 'migrations/001.sql', line: 0 }],
      }),
    ).toThrow();
    expect(() =>
      compareUniqueNullTreatment({
        ...valid(),
        before: inv([table('app', 'bad\nname')], [], []),
      }),
    ).toThrow();
    expect(() =>
      compareUniqueNullTreatment({
        ...valid(),
        before: inv([table('app', 't'), table('app', 't')], [], []),
      }),
    ).toThrow();
    expect(() =>
      compareUniqueNullTreatment({
        ...valid(),
        before: inv(
          [table('app', 't')],
          [col('app', 't', 'a', true)],
          [
            {
              schema: 'app',
              table: 't',
              name: 'uq',
              columns: ['a'],
              nullsTreatment: 'invalid' as UniqueNullsTreatment,
            },
          ],
        ),
      }),
    ).toThrow();
    expect(() =>
      compareUniqueNullTreatment({
        ...valid(),
        before: inv(
          [table('app', 't')],
          [{ schema: 'app', table: 't', column: 'a', nullable: 'yes' as unknown as boolean }],
          [],
        ),
      }),
    ).toThrow();
  });
});
