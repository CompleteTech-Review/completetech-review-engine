import { describe, expect, it } from 'vitest';
import { compareDbtIncrementalUpdateColumnLoss } from '../src/dbt-incremental-update-column-loss.js';

const model = (
  unique_id: string,
  config?: Record<string, unknown> | null,
  extra: Record<string, unknown> = {},
) => ({
  unique_id,
  ...(config === undefined ? {} : { config }),
  ...extra,
});

const manifest = (models: unknown[]) => ({ models });
const compare = (base: unknown, head: unknown) =>
  compareDbtIncrementalUpdateColumnLoss({ base: base as never, head: head as never });

const baseIncrementalConfig = (overrides: Record<string, unknown> = {}) => ({
  materialized: 'incremental',
  incremental_strategy: 'merge',
  unique_key: 'order_id',
  ...overrides,
});

describe('dbt incremental update column loss comparison', () => {
  it('detects narrowing an allowlist that drops a classified non-key column and reports model_inferred source refs', () => {
    const result = compare(
      manifest([
        model(
          'model.shop.orders',
          baseIncrementalConfig({
            merge_update_columns: ['order_id', 'email', 'phone', 'updated_at'],
          }),
          {
            output_columns: ['order_id', 'email', 'phone', 'updated_at'],
            classified_columns: ['email', 'phone'],
            source_ref: 'models/marts/orders.sql',
          },
        ),
      ]),
      manifest([
        model(
          'model.shop.orders',
          baseIncrementalConfig({
            merge_update_columns: ['order_id', 'email', 'updated_at'],
          }),
          {
            output_columns: ['order_id', 'email', 'phone', 'updated_at'],
            classified_columns: ['email', 'phone'],
            source_ref: 'models/marts/orders.sql',
          },
        ),
      ]),
    );

    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.findings).toEqual([
      {
        code: 'classified-column-update-lost',
        model_id: 'model.shop.orders',
        column: 'phone',
        base_mode: 'include',
        head_mode: 'include',
        evidenceLevel: 'model_inferred',
        source_refs: [
          { side: 'base', path: 'models/marts/orders.sql', evidenceLevel: 'model_inferred' },
          { side: 'head', path: 'models/marts/orders.sql', evidenceLevel: 'model_inferred' },
        ],
      },
    ]);
    expect(result.diagnostics).toEqual([]);
  });

  it('detects introducing an exclusion that stops updating a classified non-key column', () => {
    const result = compare(
      manifest([
        model('model.shop.customers', baseIncrementalConfig(), {
          output_columns: ['order_id', 'email', 'status'],
          classified_columns: ['email'],
          source_ref: 'models/marts/customers.sql',
        }),
      ]),
      manifest([
        model(
          'model.shop.customers',
          baseIncrementalConfig({
            merge_exclude_columns: ['email', 'status'],
          }),
          {
            output_columns: ['order_id', 'email', 'status'],
            classified_columns: ['email'],
            source_ref: 'models/marts/customers_v2.sql',
          },
        ),
      ]),
    );

    expect(result.findings).toEqual([
      {
        code: 'classified-column-update-lost',
        model_id: 'model.shop.customers',
        column: 'email',
        base_mode: 'all',
        head_mode: 'exclude',
        evidenceLevel: 'model_inferred',
        source_refs: [
          { side: 'base', path: 'models/marts/customers.sql', evidenceLevel: 'model_inferred' },
          { side: 'head', path: 'models/marts/customers_v2.sql', evidenceLevel: 'model_inferred' },
        ],
      },
    ]);
    expect(result.diagnostics).toEqual([]);
  });

  it('treats equivalent include and exclude forms and reordered lists as unchanged', () => {
    const result = compare(
      manifest([
        model(
          'model.shop.orders',
          baseIncrementalConfig({
            unique_key: ['tenant_id', 'order_id'],
            merge_update_columns: ['email', 'phone', 'order_id', 'tenant_id', 'email'],
          }),
          {
            output_columns: ['tenant_id', 'order_id', 'email', 'phone', 'created_at'],
            classified_columns: ['email', 'phone'],
          },
        ),
      ]),
      manifest([
        model(
          'model.shop.orders',
          baseIncrementalConfig({
            unique_key: ['order_id', 'tenant_id'],
            merge_exclude_columns: ['created_at'],
          }),
          {
            output_columns: ['created_at', 'phone', 'email', 'order_id', 'tenant_id'],
            classified_columns: ['phone', 'email'],
          },
        ),
      ]),
    );

    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('ignores renamed or removed classified columns that no longer exist in head output', () => {
    const result = compare(
      manifest([
        model(
          'model.shop.orders',
          baseIncrementalConfig({
            merge_update_columns: ['order_id', 'email', 'phone'],
          }),
          {
            output_columns: ['order_id', 'email', 'phone'],
            classified_columns: ['email', 'phone'],
          },
        ),
      ]),
      manifest([
        model(
          'model.shop.orders',
          baseIncrementalConfig({
            merge_update_columns: ['order_id', 'contact_email'],
          }),
          {
            output_columns: ['order_id', 'contact_email'],
            classified_columns: ['contact_email'],
          },
        ),
      ]),
    );

    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('ignores key-only changes and non-classified column omissions', () => {
    const result = compare(
      manifest([
        model(
          'model.shop.orders',
          baseIncrementalConfig({
            unique_key: 'order_id',
            merge_update_columns: ['order_id', 'email', 'notes'],
          }),
          {
            output_columns: ['order_id', 'email', 'notes'],
            classified_columns: ['order_id', 'email'],
          },
        ),
      ]),
      manifest([
        model(
          'model.shop.orders',
          baseIncrementalConfig({
            unique_key: ['order_id'],
            merge_exclude_columns: ['order_id', 'notes'],
          }),
          {
            output_columns: ['order_id', 'email', 'notes'],
            classified_columns: ['order_id', 'email'],
          },
        ),
      ]),
    );

    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('matches identically named models in different packages independently and ignores non-retained models', () => {
    const result = compare(
      manifest([
        model('model.pkg_a.orders', baseIncrementalConfig(), {
          output_columns: ['order_id', 'email'],
          classified_columns: ['email'],
        }),
        model('model.pkg_b.orders', baseIncrementalConfig(), {
          output_columns: ['order_id', 'email'],
          classified_columns: ['email'],
        }),
        model('model.pkg_a.dropped', baseIncrementalConfig(), {
          output_columns: ['order_id', 'email'],
          classified_columns: ['email'],
        }),
      ]),
      manifest([
        model('model.pkg_a.orders', baseIncrementalConfig(), {
          output_columns: ['order_id', 'email'],
          classified_columns: ['email'],
        }),
        model('model.pkg_b.orders', baseIncrementalConfig({ merge_exclude_columns: ['email'] }), {
          output_columns: ['order_id', 'email'],
          classified_columns: ['email'],
        }),
        model('model.pkg_b.added', baseIncrementalConfig({ merge_exclude_columns: ['email'] }), {
          output_columns: ['order_id', 'email'],
          classified_columns: ['email'],
        }),
      ]),
    );

    expect(result.findings).toEqual([
      {
        code: 'classified-column-update-lost',
        model_id: 'model.pkg_b.orders',
        column: 'email',
        base_mode: 'all',
        head_mode: 'exclude',
        evidenceLevel: 'model_inferred',
        source_refs: [],
      },
    ]);
    expect(result.diagnostics).toEqual([]);
  });

  it('ignores known non-incremental materializations', () => {
    const result = compare(
      manifest([
        model('model.shop.full_table', baseIncrementalConfig({ materialized: 'table' }), {
          output_columns: ['order_id', 'email'],
          classified_columns: ['email'],
        }),
        model('model.shop.switched', baseIncrementalConfig(), {
          output_columns: ['order_id', 'email'],
          classified_columns: ['email'],
        }),
      ]),
      manifest([
        model(
          'model.shop.full_table',
          baseIncrementalConfig({ materialized: 'table', merge_exclude_columns: ['email'] }),
          {
            output_columns: ['order_id', 'email'],
            classified_columns: ['email'],
          },
        ),
        model(
          'model.shop.switched',
          baseIncrementalConfig({ materialized: 'view', merge_exclude_columns: ['email'] }),
          {
            output_columns: ['order_id', 'email'],
            classified_columns: ['email'],
          },
        ),
      ]),
    );

    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('treats unresolved adapter behavior, conflicting list forms, unknown inheritance, unstable keys, and unsupported strategies as inconclusive', () => {
    const secretExpr = 'lower(trim(secret_email))';
    const result = compare(
      manifest([
        model('model.shop.adapter_unknown', baseIncrementalConfig(), {
          output_columns: ['order_id', 'email'],
          classified_columns: ['email'],
        }),
        model('model.shop.conflicting_lists', baseIncrementalConfig(), {
          output_columns: ['order_id', 'email'],
          classified_columns: ['email'],
        }),
        model('model.shop.unresolved_config', baseIncrementalConfig(), {
          output_columns: ['order_id', 'email'],
          classified_columns: ['email'],
        }),
        model('model.shop.unresolved_include', baseIncrementalConfig(), {
          output_columns: ['order_id', 'email'],
          classified_columns: ['email'],
        }),
        model('model.shop.unresolved_exclude', baseIncrementalConfig(), {
          output_columns: ['order_id', 'email'],
          classified_columns: ['email'],
        }),
        model('model.shop.unresolved_strategy', baseIncrementalConfig(), {
          output_columns: ['order_id', 'email'],
          classified_columns: ['email'],
        }),
        model('model.shop.unsupported_strategy', baseIncrementalConfig(), {
          output_columns: ['order_id', 'email'],
          classified_columns: ['email'],
        }),
        model('model.shop.unsupported_mat', baseIncrementalConfig(), {
          output_columns: ['order_id', 'email'],
          classified_columns: ['email'],
        }),
        model('model.shop.missing_outputs', baseIncrementalConfig(), {
          output_columns: ['order_id', 'email'],
          classified_columns: ['email'],
        }),
        model('model.shop.missing_classified', baseIncrementalConfig(), {
          output_columns: ['order_id', 'email'],
          classified_columns: ['email'],
        }),
        model('model.shop.key_changed', baseIncrementalConfig({ unique_key: 'order_id' }), {
          output_columns: ['order_id', 'tenant_id', 'email'],
          classified_columns: ['email'],
        }),
        model('model.shop.key_removed', baseIncrementalConfig({ unique_key: 'order_id' }), {
          output_columns: ['order_id', 'email'],
          classified_columns: ['email'],
        }),
        model('model.shop.sql_expr', baseIncrementalConfig(), {
          output_columns: ['order_id', 'email'],
          classified_columns: ['email'],
        }),
      ]),
      manifest([
        model(
          'model.shop.adapter_unknown',
          baseIncrementalConfig({ adapter_behavior_resolved: false }),
          {
            output_columns: ['order_id', 'email'],
            classified_columns: ['email'],
          },
        ),
        model(
          'model.shop.conflicting_lists',
          baseIncrementalConfig({
            merge_update_columns: ['order_id'],
            merge_exclude_columns: ['email'],
          }),
          {
            output_columns: ['order_id', 'email'],
            classified_columns: ['email'],
          },
        ),
        model('model.shop.unresolved_config', baseIncrementalConfig(), {
          config_resolved: false,
          output_columns: ['order_id', 'email'],
          classified_columns: ['email'],
        }),
        model(
          'model.shop.unresolved_include',
          baseIncrementalConfig({ merge_update_columns_resolved: false }),
          {
            output_columns: ['order_id', 'email'],
            classified_columns: ['email'],
          },
        ),
        model(
          'model.shop.unresolved_exclude',
          baseIncrementalConfig({ merge_exclude_columns_resolved: false }),
          {
            output_columns: ['order_id', 'email'],
            classified_columns: ['email'],
          },
        ),
        model(
          'model.shop.unresolved_strategy',
          baseIncrementalConfig({ incremental_strategy_resolved: false }),
          {
            output_columns: ['order_id', 'email'],
            classified_columns: ['email'],
          },
        ),
        model(
          'model.shop.unsupported_strategy',
          baseIncrementalConfig({ incremental_strategy: 'delete+insert' }),
          {
            output_columns: ['order_id', 'email'],
            classified_columns: ['email'],
          },
        ),
        model(
          'model.shop.unsupported_mat',
          baseIncrementalConfig({ materialized: 'custom_merge' }),
          {
            output_columns: ['order_id', 'email'],
            classified_columns: ['email'],
          },
        ),
        model('model.shop.missing_outputs', baseIncrementalConfig(), {
          classified_columns: ['email'],
        }),
        model('model.shop.missing_classified', baseIncrementalConfig(), {
          output_columns: ['order_id', 'email'],
        }),
        model(
          'model.shop.key_changed',
          baseIncrementalConfig({
            unique_key: 'tenant_id',
            merge_exclude_columns: ['email'],
          }),
          {
            output_columns: ['order_id', 'tenant_id', 'email'],
            classified_columns: ['email'],
          },
        ),
        model(
          'model.shop.key_removed',
          baseIncrementalConfig({
            unique_key: null,
            merge_exclude_columns: ['email'],
          }),
          {
            output_columns: ['order_id', 'email'],
            classified_columns: ['email'],
          },
        ),
        model(
          'model.shop.sql_expr',
          baseIncrementalConfig({ merge_exclude_columns: [secretExpr] }),
          {
            output_columns: ['order_id', 'email'],
            classified_columns: ['email'],
          },
        ),
      ]),
    );

    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([
      {
        code: 'unavailable-effective-config',
        model_id: 'model.shop.adapter_unknown',
        side: 'head',
        reason: 'unresolved-adapter-behavior',
        evidenceLevel: 'model_inferred',
        source_refs: [],
      },
      {
        code: 'conflicting-merge-column-lists',
        model_id: 'model.shop.conflicting_lists',
        side: 'head',
        reason: 'both-include-and-exclude-present',
        evidenceLevel: 'model_inferred',
        source_refs: [],
      },
      {
        code: 'unstable-unique-key',
        model_id: 'model.shop.key_changed',
        side: 'head',
        reason: 'unique-key-changed',
        evidenceLevel: 'model_inferred',
        source_refs: [],
      },
      {
        code: 'unstable-unique-key',
        model_id: 'model.shop.key_removed',
        side: 'head',
        reason: 'missing-unique-key',
        evidenceLevel: 'model_inferred',
        source_refs: [],
      },
      {
        code: 'unavailable-effective-config',
        model_id: 'model.shop.missing_classified',
        side: 'head',
        reason: 'missing-classified-columns',
        evidenceLevel: 'model_inferred',
        source_refs: [],
      },
      {
        code: 'unavailable-effective-config',
        model_id: 'model.shop.missing_outputs',
        side: 'head',
        reason: 'missing-output-columns',
        evidenceLevel: 'model_inferred',
        source_refs: [],
      },
      {
        code: 'unsupported-column-expression',
        model_id: 'model.shop.sql_expr',
        side: 'head',
        reason: 'sql-expression',
        evidenceLevel: 'model_inferred',
        source_refs: [],
      },
      {
        code: 'unavailable-effective-config',
        model_id: 'model.shop.unresolved_config',
        side: 'head',
        reason: 'unresolved-config',
        evidenceLevel: 'model_inferred',
        source_refs: [],
      },
      {
        code: 'unavailable-effective-config',
        model_id: 'model.shop.unresolved_exclude',
        side: 'head',
        reason: 'unresolved-merge-exclude-columns',
        evidenceLevel: 'model_inferred',
        source_refs: [],
      },
      {
        code: 'unavailable-effective-config',
        model_id: 'model.shop.unresolved_include',
        side: 'head',
        reason: 'unresolved-merge-update-columns',
        evidenceLevel: 'model_inferred',
        source_refs: [],
      },
      {
        code: 'unavailable-effective-config',
        model_id: 'model.shop.unresolved_strategy',
        side: 'head',
        reason: 'unresolved-incremental-strategy',
        evidenceLevel: 'model_inferred',
        source_refs: [],
      },
      {
        code: 'unsupported-materialization',
        model_id: 'model.shop.unsupported_mat',
        side: 'head',
        reason: 'unsupported-materialization',
        evidenceLevel: 'model_inferred',
        source_refs: [],
      },
      {
        code: 'unsupported-incremental-strategy',
        model_id: 'model.shop.unsupported_strategy',
        side: 'head',
        reason: 'unsupported-incremental-strategy',
        evidenceLevel: 'model_inferred',
        source_refs: [],
      },
    ]);
    expect(JSON.stringify(result)).not.toContain(secretExpr);
  });

  it('suppresses raw SQL, expressions, and unrelated metadata in outputs', () => {
    const secretSql = 'SELECT secret_ssn FROM sensitive.customers';
    const result = compare(
      manifest([
        model(
          'model.shop.customers',
          baseIncrementalConfig({ database: 'prod_db', schema: 'secret_schema' }),
          {
            output_columns: ['order_id', 'email'],
            classified_columns: ['email'],
            raw_code: secretSql,
            compiled_code: secretSql,
            meta: { owner: 'secret-team' },
          },
        ),
      ]),
      manifest([
        model(
          'model.shop.customers',
          baseIncrementalConfig({
            merge_exclude_columns: ['email'],
            database: 'prod_db',
            schema: 'secret_schema',
          }),
          {
            output_columns: ['order_id', 'email'],
            classified_columns: ['email'],
            raw_code: secretSql,
            compiled_code: secretSql,
            meta: { owner: 'secret-team' },
          },
        ),
      ]),
    );
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain(secretSql);
    expect(serialized).not.toContain('prod_db');
    expect(serialized).not.toContain('secret_schema');
    expect(serialized).not.toContain('secret-team');
  });

  it('rejects duplicate model IDs, mismatched package names, invalid source refs, malformed lists, and excessive counts', () => {
    expect(() =>
      compare(
        manifest([
          model('model.shop.dup', baseIncrementalConfig(), {
            output_columns: ['order_id'],
            classified_columns: [],
          }),
          model('model.shop.dup', baseIncrementalConfig(), {
            output_columns: ['order_id'],
            classified_columns: [],
          }),
        ]),
        manifest([]),
      ),
    ).toThrow('duplicate dbt model unique_id');

    expect(() =>
      compare(
        manifest([
          model('model.shop.orders', baseIncrementalConfig(), {
            package_name: 'other_pkg',
            output_columns: ['order_id'],
            classified_columns: [],
          }),
        ]),
        manifest([]),
      ),
    ).toThrow('invalid dbt incremental update column loss input');

    expect(() =>
      compare(
        manifest([
          model('model.shop.orders', baseIncrementalConfig(), {
            source_ref: '../secret/orders.sql',
            output_columns: ['order_id'],
            classified_columns: [],
          }),
        ]),
        manifest([]),
      ),
    ).toThrow('invalid dbt incremental update column loss input');

    expect(() =>
      compare(
        manifest([
          model('model.shop.orders', baseIncrementalConfig(), {
            source_ref: '/etc/passwd',
            output_columns: ['order_id'],
            classified_columns: [],
          }),
        ]),
        manifest([]),
      ),
    ).toThrow('invalid dbt incremental update column loss input');

    expect(() =>
      compare(
        manifest([
          model('model.shop.orders', baseIncrementalConfig({ merge_update_columns: [] }), {
            output_columns: ['order_id'],
            classified_columns: [],
          }),
        ]),
        manifest([]),
      ),
    ).toThrow('invalid dbt incremental update column loss input');

    expect(() =>
      compare(
        manifest([
          model('model.shop.orders', baseIncrementalConfig({ unique_key: '   ' }), {
            output_columns: ['order_id'],
            classified_columns: [],
          }),
        ]),
        manifest([]),
      ),
    ).toThrow('invalid dbt incremental update column loss input');

    const tooManyKeys = Array.from({ length: 101 }, (_, i) => `col_${i}`);
    expect(() =>
      compare(
        manifest([
          model('model.shop.wide', baseIncrementalConfig({ unique_key: tooManyKeys }), {
            output_columns: ['col_0'],
            classified_columns: [],
          }),
        ]),
        manifest([]),
      ),
    ).toThrow('invalid dbt incremental update column loss input');

    const tooManyCols = Array.from({ length: 1001 }, (_, i) => `col_${i}`);
    expect(() =>
      compare(
        manifest([
          model('model.shop.wide', baseIncrementalConfig(), {
            output_columns: tooManyCols,
            classified_columns: [],
          }),
        ]),
        manifest([]),
      ),
    ).toThrow('invalid dbt incremental update column loss input');

    const tooManyModels = Array.from({ length: 5001 }, (_, i) =>
      model(`model.shop.m_${i}`, baseIncrementalConfig(), {
        output_columns: ['order_id'],
        classified_columns: [],
      }),
    );
    expect(() => compare(manifest(tooManyModels), manifest([]))).toThrow(
      'invalid dbt incremental update column loss input',
    );
  });
});
