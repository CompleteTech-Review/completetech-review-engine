import { describe, expect, it } from 'vitest';
import {
  compareDbtSourceRelationDrift,
  DBT_SOURCE_RELATION_DRIFT_VERSION,
} from '../src/dbt-source-relation-drift.js';

const source = (unique_id: string, extra: Record<string, unknown> = {}) => ({
  unique_id,
  ...extra,
});
const inventory = (sources: unknown[], extra: Record<string, unknown> = {}) => ({
  sources,
  ...extra,
});
const compare = (base: unknown, head: unknown) =>
  compareDbtSourceRelationDrift({ base: base as never, head: head as never });

describe('dbt source relation drift comparison', () => {
  it('detects a physical table switch behind an unchanged logical source ID without graph edits', () => {
    const result = compare(
      inventory([
        source('source.shop.raw.orders', {
          database: 'analytics_prod',
          schema: 'raw_shop',
          identifier: 'orders_v1',
        }),
      ]),
      inventory([
        source('source.shop.raw.orders', {
          database: 'analytics_prod',
          schema: 'raw_shop',
          identifier: 'orders_v2_shadow',
        }),
      ]),
    );

    expect(result).toEqual({
      validatorVersion: DBT_SOURCE_RELATION_DRIFT_VERSION,
      evidenceLevel: 'model_inferred',
      findings: [
        {
          code: 'relation-component-changed',
          source_id: 'source.shop.raw.orders',
          component: 'identifier',
          evidenceLevel: 'model_inferred',
        },
      ],
      diagnostics: [],
    });

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('analytics_prod');
    expect(serialized).not.toContain('raw_shop');
    expect(serialized).not.toContain('orders_v1');
    expect(serialized).not.toContain('orders_v2_shadow');
  });

  it('ignores a logical source rename when neither logical ID is retained', () => {
    const result = compare(
      inventory([
        source('source.shop.raw.orders', {
          database: 'analytics_prod',
          schema: 'raw_shop',
          identifier: 'orders',
        }),
      ]),
      inventory([
        source('source.shop.raw.orders_renamed', {
          database: 'analytics_prod',
          schema: 'raw_shop',
          identifier: 'orders',
        }),
      ]),
    );

    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('evaluates matching table names in different packages independently', () => {
    const result = compare(
      inventory([
        source('source.pkg_a.raw.orders', {
          package_name: 'pkg_a',
          database: 'shared_db',
          schema: 'raw',
          identifier: 'orders',
        }),
        source('source.pkg_b.raw.orders', {
          package_name: 'pkg_b',
          database: 'shared_db',
          schema: 'raw',
          identifier: 'orders',
        }),
      ]),
      inventory([
        source('source.pkg_a.raw.orders', {
          package_name: 'pkg_a',
          database: 'shared_db',
          schema: 'raw',
          identifier: 'orders',
        }),
        source('source.pkg_b.raw.orders', {
          package_name: 'pkg_b',
          database: 'shared_db',
          schema: 'raw',
          identifier: 'orders_backfill',
        }),
      ]),
    );

    expect(result.findings).toEqual([
      {
        code: 'relation-component-changed',
        source_id: 'source.pkg_b.raw.orders',
        component: 'identifier',
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.diagnostics).toEqual([]);
  });

  it('reports each changed relation component independently for the same source', () => {
    const result = compare(
      inventory([
        source('source.shop.raw.payments', {
          database: 'prod_a',
          schema: 'raw_v1',
          identifier: 'payments_old',
        }),
      ]),
      inventory([
        source('source.shop.raw.payments', {
          database: 'prod_b',
          schema: 'raw_v2',
          identifier: 'payments_new',
        }),
      ]),
    );

    expect(result.findings).toEqual([
      {
        code: 'relation-component-changed',
        source_id: 'source.shop.raw.payments',
        component: 'database',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'relation-component-changed',
        source_id: 'source.shop.raw.payments',
        component: 'identifier',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'relation-component-changed',
        source_id: 'source.shop.raw.payments',
        component: 'schema',
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.diagnostics).toEqual([]);
  });

  it('produces identical output regardless of input record ordering', () => {
    const baseSources = [
      source('source.pkg_a.raw.alpha', { database: 'd1', schema: 's1', identifier: 't1' }),
      source('source.pkg_b.raw.beta', { database: 'd1', schema: 's1', identifier: 't2' }),
      source('source.pkg_a.raw.gamma', { database: 'd1', schema: 's1', identifier: 't3' }),
    ];
    const headSources = [
      source('source.pkg_a.raw.alpha', { database: 'd2', schema: 's1', identifier: 't1' }),
      source('source.pkg_b.raw.beta', { database: 'd1', schema: 's2', identifier: 't2' }),
      source('source.pkg_a.raw.gamma', { database: 'd1', schema: 's1', identifier: 't4' }),
    ];

    const forward = compare(inventory(baseSources), inventory(headSources));
    const reversed = compare(
      inventory([...baseSources].reverse()),
      inventory([...headSources].reverse()),
    );

    expect(reversed).toEqual(forward);
  });

  it('treats unresolved environment substitutions and missing components as unknown without leaking values', () => {
    const result = compare(
      inventory([
        source('source.shop.raw.events', {
          database: '{{ env_var("EVENTS_DB") }}',
          schema: 'raw_events',
          identifier: 'events_v1',
        }),
        source('source.shop.raw.users', {
          database: 'prod_db',
          schema: 'raw_users',
          identifier: 'users_v1',
        }),
        source('source.shop.raw.audit', {
          database: 'prod_db',
          schema: 'raw_audit',
          identifier: 'audit_v1',
        }),
      ]),
      inventory([
        source('source.shop.raw.events', {
          database: 'prod_db',
          schema: '${EVENTS_SCHEMA}',
          identifier: 'events_v2',
        }),
        source('source.shop.raw.users', {
          database: 'prod_db',
          schema: null,
          identifier: 'users_v2',
        }),
        source('source.shop.raw.audit', {
          database: 'other_db',
          schema: 'other_schema',
          identifier: 'other_audit',
          relation_resolved: false,
        }),
      ]),
    );

    expect(result.findings).toEqual([
      {
        code: 'relation-component-changed',
        source_id: 'source.shop.raw.events',
        component: 'identifier',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'relation-component-changed',
        source_id: 'source.shop.raw.users',
        component: 'identifier',
        evidenceLevel: 'model_inferred',
      },
    ]);

    expect(result.diagnostics).toEqual([
      {
        code: 'unknown-source-relation',
        side: 'head',
        source_id: 'source.shop.raw.audit',
        reason: 'unresolved-relation',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'unknown-source-relation',
        side: 'base',
        source_id: 'source.shop.raw.events',
        component: 'database',
        reason: 'unresolved-env-substitution',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'unknown-source-relation',
        side: 'head',
        source_id: 'source.shop.raw.events',
        component: 'schema',
        reason: 'unresolved-env-substitution',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'unknown-source-relation',
        side: 'head',
        source_id: 'source.shop.raw.users',
        component: 'schema',
        reason: 'missing-relation-component',
        evidenceLevel: 'model_inferred',
      },
    ]);

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('EVENTS_DB');
    expect(serialized).not.toContain('EVENTS_SCHEMA');
    expect(serialized).not.toContain('env_var');
    expect(serialized).not.toContain('prod_db');
    expect(serialized).not.toContain('other_db');
  });

  it('treats partial catalogs as unknown and suppresses drift findings', () => {
    const result = compare(
      inventory(
        [
          source('source.shop.raw.orders', {
            database: 'prod_db',
            schema: 'raw',
            identifier: 'orders_v1',
          }),
        ],
        { complete: false },
      ),
      inventory([
        source('source.shop.raw.orders', {
          database: 'other_db',
          schema: 'other_schema',
          identifier: 'orders_v2',
        }),
      ]),
    );

    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([
      {
        code: 'unknown-source-relation',
        side: 'base',
        reason: 'partial-catalog',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('never leaks connection details, SQL, or extra metadata in outputs', () => {
    const secretSql = 'SELECT secret_col FROM sensitive_schema.payments';
    const secretConn = 'postgres://user:password@db.internal:5432/prod';
    const result = compare(
      inventory([
        source('source.shop.raw.payments', {
          database: 'sensitive_db_a',
          schema: 'sensitive_schema_a',
          identifier: 'sensitive_table_a',
          connection: secretConn,
          raw_code: secretSql,
        }),
      ]),
      inventory([
        source('source.shop.raw.payments', {
          database: 'sensitive_db_b',
          schema: 'sensitive_schema_b',
          identifier: 'sensitive_table_b',
          connection: secretConn,
          raw_code: secretSql,
        }),
      ]),
    );

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain(secretSql);
    expect(serialized).not.toContain(secretConn);
    expect(serialized).not.toContain('sensitive_db_a');
    expect(serialized).not.toContain('sensitive_db_b');
    expect(serialized).not.toContain('sensitive_schema_a');
    expect(serialized).not.toContain('sensitive_schema_b');
    expect(serialized).not.toContain('sensitive_table_a');
    expect(serialized).not.toContain('sensitive_table_b');
  });

  it('rejects duplicate source IDs, mismatched package names, invalid resource types, and excessive counts', () => {
    expect(() =>
      compare(
        inventory([
          source('source.shop.raw.dup', { database: 'd', schema: 's', identifier: 't1' }),
          source('source.shop.raw.dup', { database: 'd', schema: 's', identifier: 't2' }),
        ]),
        inventory([]),
      ),
    ).toThrow('duplicate dbt source unique_id');

    expect(() =>
      compare(
        inventory([]),
        inventory([
          source('source.shop.raw.dup', { database: 'd', schema: 's', identifier: 't1' }),
          source('source.shop.raw.dup', { database: 'd', schema: 's', identifier: 't2' }),
        ]),
      ),
    ).toThrow('duplicate dbt source unique_id');

    expect(() =>
      compare(
        inventory([
          source('source.shop.raw.orders', {
            package_name: 'other_pkg',
            database: 'd',
            schema: 's',
            identifier: 't',
          }),
        ]),
        inventory([]),
      ),
    ).toThrow('invalid dbt source relation drift input');

    expect(() =>
      compare(
        inventory([
          source('source.shop.raw.orders', {
            resource_type: 'model',
            database: 'd',
            schema: 's',
            identifier: 't',
          }),
        ]),
        inventory([]),
      ),
    ).toThrow('invalid dbt source relation drift input');

    const tooMany = Array.from({ length: 5001 }, (_, i) =>
      source(`source.shop.raw.t${i}`, { database: 'd', schema: 's', identifier: `t${i}` }),
    );
    expect(() => compare(inventory(tooMany), inventory([]))).toThrow(
      'invalid dbt source relation drift input',
    );
  });

  it('rejects malformed relation component values and invalid flags', () => {
    expect(() =>
      compare(
        inventory([
          source('source.shop.raw.orders', {
            database: '   ',
            schema: 's',
            identifier: 't',
          }),
        ]),
        inventory([]),
      ),
    ).toThrow('invalid dbt source relation drift input');

    expect(() =>
      compare(
        inventory([
          source('source.shop.raw.orders', {
            database: 123,
            schema: 's',
            identifier: 't',
          }),
        ]),
        inventory([]),
      ),
    ).toThrow('invalid dbt source relation drift input');

    expect(() => compare(inventory([], { complete: 'yes' }), inventory([]))).toThrow(
      'invalid dbt source relation drift input',
    );

    expect(() =>
      compare(
        inventory([
          source('source.shop.raw.orders', {
            relation_resolved: 'no',
          }),
        ]),
        inventory([]),
      ),
    ).toThrow('invalid dbt source relation drift input');
  });
});
