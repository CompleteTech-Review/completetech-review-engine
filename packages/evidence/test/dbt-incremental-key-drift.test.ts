import { describe, expect, it } from 'vitest';
import { compareDbtIncrementalKeyDrift } from '../src/dbt-incremental-key-drift.js';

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
  compareDbtIncrementalKeyDrift({ base: base as never, head: head as never });

describe('dbt incremental unique_key drift comparison', () => {
  it('normalizes equivalent scalar and singleton list unique_key forms as unchanged', () => {
    const result = compare(
      manifest([
        model('model.shop.orders', { materialized: 'incremental', unique_key: 'order_id' }),
      ]),
      manifest([
        model('model.shop.orders', { materialized: 'incremental', unique_key: ['order_id'] }),
      ]),
    );
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('treats a reordered composite list with identical membership as unchanged', () => {
    const result = compare(
      manifest([
        model('model.shop.order_items', {
          materialized: 'incremental',
          unique_key: ['tenant_id', 'order_id', 'line_number'],
        }),
      ]),
      manifest([
        model('model.shop.order_items', {
          materialized: 'incremental',
          unique_key: ['line_number', 'tenant_id', 'order_id', 'order_id'],
        }),
      ]),
    );
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('reports changed composite key membership with sorted normalized columns', () => {
    const result = compare(
      manifest([
        model('model.shop.events', {
          materialized: 'incremental',
          unique_key: ['tenant_id', 'event_id'],
        }),
      ]),
      manifest([
        model('model.shop.events', {
          materialized: 'incremental',
          unique_key: ['event_id', 'org_id'],
        }),
      ]),
    );
    expect(result.findings).toEqual([
      {
        code: 'unique-key-changed',
        model_id: 'model.shop.events',
        base_columns: ['event_id', 'tenant_id'],
        head_columns: ['event_id', 'org_id'],
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.diagnostics).toEqual([]);
  });

  it('distinguishes explicit unique_key removal from changed key membership', () => {
    const result = compare(
      manifest([
        model('model.shop.removed_key', {
          materialized: 'incremental',
          unique_key: 'order_id',
        }),
        model('model.shop.changed_key', {
          materialized: 'incremental',
          unique_key: 'order_id',
        }),
      ]),
      manifest([
        model('model.shop.removed_key', {
          materialized: 'incremental',
          unique_key: null,
        }),
        model('model.shop.changed_key', {
          materialized: 'incremental',
          unique_key: ['order_id', 'tenant_id'],
        }),
      ]),
    );
    expect(result.findings).toEqual([
      {
        code: 'unique-key-changed',
        model_id: 'model.shop.changed_key',
        base_columns: ['order_id'],
        head_columns: ['order_id', 'tenant_id'],
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'unique-key-removed',
        model_id: 'model.shop.removed_key',
        base_columns: ['order_id'],
        head_columns: null,
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.diagnostics).toEqual([]);
  });

  it('ignores full-table and other known non-incremental models', () => {
    const result = compare(
      manifest([
        model('model.shop.full_table', { materialized: 'table', unique_key: 'id' }),
        model('model.shop.switched_to_table', { materialized: 'incremental', unique_key: 'id' }),
        model('model.shop.view_model', { materialized: 'view', unique_key: 'id' }),
      ]),
      manifest([
        model('model.shop.full_table', { materialized: 'table', unique_key: null }),
        model('model.shop.switched_to_table', { materialized: 'table', unique_key: null }),
        model('model.shop.view_model', { materialized: 'view', unique_key: 'other_id' }),
      ]),
    );
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('matches qualified model unique_ids across packages independently and ignores non-retained models', () => {
    const result = compare(
      manifest([
        model('model.pkg_a.orders', { materialized: 'incremental', unique_key: 'order_id' }),
        model('model.pkg_b.orders', { materialized: 'incremental', unique_key: 'order_id' }),
        model('model.pkg_a.dropped', { materialized: 'incremental', unique_key: 'order_id' }),
      ]),
      manifest([
        model('model.pkg_a.orders', { materialized: 'incremental', unique_key: 'order_id' }),
        model('model.pkg_b.orders', { materialized: 'incremental', unique_key: null }),
        model('model.pkg_b.added', { materialized: 'incremental', unique_key: null }),
      ]),
    );
    expect(result.findings).toEqual([
      {
        code: 'unique-key-removed',
        model_id: 'model.pkg_b.orders',
        base_columns: ['order_id'],
        head_columns: null,
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.diagnostics).toEqual([]);
  });

  it('does not treat a newly added unique_key on an incremental model without one as drift', () => {
    const result = compare(
      manifest([model('model.shop.events', { materialized: 'incremental', unique_key: null })]),
      manifest([
        model('model.shop.events', { materialized: 'incremental', unique_key: 'event_id' }),
      ]),
    );
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('keeps SQL expressions, unknown inherited config, and unsupported materializations out of definitive comparisons', () => {
    const secretExpr = "concat(tenant_id, '-', lower(secret_token))";
    const result = compare(
      manifest([
        model('model.shop.expr_model', { materialized: 'incremental', unique_key: 'id' }),
        model('model.shop.expr_list_model', { materialized: 'incremental', unique_key: 'id' }),
        model('model.shop.missing_config', { materialized: 'incremental', unique_key: 'id' }),
        model('model.shop.unresolved_config', { materialized: 'incremental', unique_key: 'id' }),
        model('model.shop.missing_mat', { materialized: 'incremental', unique_key: 'id' }),
        model('model.shop.missing_key', { materialized: 'incremental', unique_key: 'id' }),
        model('model.shop.unresolved_key', { materialized: 'incremental', unique_key: 'id' }),
        model('model.shop.custom_mat', { materialized: 'incremental', unique_key: 'id' }),
      ]),
      manifest([
        model('model.shop.expr_model', { materialized: 'incremental', unique_key: secretExpr }),
        model('model.shop.expr_list_model', {
          materialized: 'incremental',
          unique_key: ['tenant_id', secretExpr],
        }),
        model('model.shop.missing_config'),
        model(
          'model.shop.unresolved_config',
          { materialized: 'incremental', unique_key: null },
          {
            config_resolved: false,
          },
        ),
        model('model.shop.missing_mat', { unique_key: null }),
        model('model.shop.missing_key', { materialized: 'incremental' }),
        model('model.shop.unresolved_key', {
          materialized: 'incremental',
          unique_key: null,
          unique_key_resolved: false,
        }),
        model('model.shop.custom_mat', { materialized: 'custom_merge', unique_key: null }),
      ]),
    );
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([
      {
        code: 'unsupported-materialization',
        model_id: 'model.shop.custom_mat',
        side: 'head',
        reason: 'unsupported-materialization',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'unsupported-unique-key-expression',
        model_id: 'model.shop.expr_list_model',
        side: 'head',
        reason: 'sql-expression',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'unsupported-unique-key-expression',
        model_id: 'model.shop.expr_model',
        side: 'head',
        reason: 'sql-expression',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'unavailable-effective-config',
        model_id: 'model.shop.missing_config',
        side: 'head',
        reason: 'missing-effective-config',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'unavailable-effective-config',
        model_id: 'model.shop.missing_key',
        side: 'head',
        reason: 'missing-unique-key',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'unavailable-effective-config',
        model_id: 'model.shop.missing_mat',
        side: 'head',
        reason: 'missing-materialization',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'unavailable-effective-config',
        model_id: 'model.shop.unresolved_config',
        side: 'head',
        reason: 'unresolved-config',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'unavailable-effective-config',
        model_id: 'model.shop.unresolved_key',
        side: 'head',
        reason: 'unresolved-unique-key',
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(JSON.stringify(result)).not.toContain(secretExpr);
  });

  it('suppresses raw expressions, SQL, and unrelated configuration in outputs', () => {
    const secretSql = 'SELECT secret_col FROM sensitive_schema.payments';
    const secretStrategy = 'microbatch_internal_secret';
    const secretExpr = "md5(coalesce(account_id, 'fallback'))";
    const result = compare(
      manifest([
        model(
          'model.shop.payments',
          {
            materialized: 'incremental',
            unique_key: 'payment_id',
            incremental_strategy: secretStrategy,
            database: 'prod_db',
          },
          { raw_code: secretSql, compiled_code: secretSql, meta: { owner: 'secret-team' } },
        ),
        model('model.shop.hashed', { materialized: 'incremental', unique_key: secretExpr }),
      ]),
      manifest([
        model(
          'model.shop.payments',
          {
            materialized: 'incremental',
            unique_key: 'txn_id',
            incremental_strategy: secretStrategy,
            database: 'prod_db',
          },
          { raw_code: secretSql, compiled_code: secretSql, meta: { owner: 'secret-team' } },
        ),
        model('model.shop.hashed', { materialized: 'incremental', unique_key: 'id' }),
      ]),
    );
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain(secretSql);
    expect(serialized).not.toContain(secretStrategy);
    expect(serialized).not.toContain('prod_db');
    expect(serialized).not.toContain('secret-team');
    expect(serialized).not.toContain(secretExpr);
  });

  it('rejects duplicate model IDs, mismatched package names, malformed keys, and excessive counts', () => {
    expect(() =>
      compare(
        manifest([
          model('model.shop.dup', { materialized: 'incremental', unique_key: 'id' }),
          model('model.shop.dup', { materialized: 'incremental', unique_key: 'id' }),
        ]),
        manifest([]),
      ),
    ).toThrow('duplicate dbt model unique_id');

    expect(() =>
      compare(
        manifest([
          model(
            'model.shop.orders',
            { materialized: 'incremental', unique_key: 'id' },
            { package_name: 'other_pkg' },
          ),
        ]),
        manifest([]),
      ),
    ).toThrow('invalid dbt incremental key drift input');

    expect(() =>
      compare(
        manifest([model('model.shop.orders', { materialized: 'incremental', unique_key: [] })]),
        manifest([]),
      ),
    ).toThrow('invalid dbt incremental key drift input');

    expect(() =>
      compare(
        manifest([model('model.shop.orders', { materialized: 'incremental', unique_key: '   ' })]),
        manifest([]),
      ),
    ).toThrow('invalid dbt incremental key drift input');

    const tooManyColumns = Array.from({ length: 101 }, (_, i) => `col_${i}`);
    expect(() =>
      compare(
        manifest([
          model('model.shop.wide', { materialized: 'incremental', unique_key: tooManyColumns }),
        ]),
        manifest([]),
      ),
    ).toThrow('invalid dbt incremental key drift input');

    const tooManyModels = Array.from({ length: 5001 }, (_, i) =>
      model(`model.shop.m_${i}`, { materialized: 'incremental', unique_key: 'id' }),
    );
    expect(() => compare(manifest(tooManyModels), manifest([]))).toThrow(
      'invalid dbt incremental key drift input',
    );
  });
});
