import { describe, expect, it } from 'vitest';
import { compareDbtSourceFreshness } from '../src/dbt-source-freshness.js';

const threshold = (count: number, period: 'minute' | 'hour' | 'day') => ({ count, period });
const source = (
  unique_id: string,
  freshness?: Record<string, unknown> | null,
  extra: Record<string, unknown> = {},
) => ({
  unique_id,
  ...(freshness === undefined ? {} : { freshness }),
  ...extra,
});
const manifest = (sources: unknown[]) => ({ sources });
const compare = (base: unknown, head: unknown) =>
  compareDbtSourceFreshness({ base: base as never, head: head as never });

describe('dbt source freshness comparison', () => {
  it('treats equivalent hour, minute, and day thresholds as unchanged', () => {
    const result = compare(
      manifest([
        source('source.shop.raw.orders', {
          warn_after: threshold(1, 'hour'),
          error_after: threshold(1, 'day'),
        }),
      ]),
      manifest([
        source('source.shop.raw.orders', {
          warn_after: threshold(60, 'minute'),
          error_after: threshold(24, 'hour'),
        }),
      ]),
    );
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('reports increased error_after tolerance independently of unchanged warn_after', () => {
    const result = compare(
      manifest([
        source('source.shop.raw.orders', {
          warn_after: threshold(1, 'hour'),
          error_after: threshold(2, 'hour'),
        }),
      ]),
      manifest([
        source('source.shop.raw.orders', {
          warn_after: threshold(60, 'minute'),
          error_after: threshold(180, 'minute'),
        }),
      ]),
    );
    expect(result.findings).toEqual([
      {
        code: 'tolerance-increased',
        source_id: 'source.shop.raw.orders',
        field: 'error_after',
        base_minutes: 120,
        head_minutes: 180,
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.diagnostics).toEqual([]);
  });

  it('distinguishes removed warn_after from increased error_after on the same source', () => {
    const result = compare(
      manifest([
        source('source.shop.raw.events', {
          warn_after: threshold(30, 'minute'),
          error_after: threshold(2, 'hour'),
        }),
      ]),
      manifest([
        source('source.shop.raw.events', {
          warn_after: null,
          error_after: threshold(4, 'hour'),
        }),
      ]),
    );
    expect(result.findings).toEqual([
      {
        code: 'tolerance-increased',
        source_id: 'source.shop.raw.events',
        field: 'error_after',
        base_minutes: 120,
        head_minutes: 240,
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'threshold-removed',
        source_id: 'source.shop.raw.events',
        field: 'warn_after',
        base_minutes: 30,
        head_minutes: null,
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.diagnostics).toEqual([]);
  });

  it('reports removed thresholds when resolved freshness is explicitly cleared to null', () => {
    const result = compare(
      manifest([
        source('source.shop.raw.users', {
          warn_after: threshold(1, 'hour'),
          error_after: threshold(6, 'hour'),
        }),
      ]),
      manifest([source('source.shop.raw.users', null)]),
    );
    expect(result.findings).toEqual([
      {
        code: 'threshold-removed',
        source_id: 'source.shop.raw.users',
        field: 'error_after',
        base_minutes: 360,
        head_minutes: null,
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'threshold-removed',
        source_id: 'source.shop.raw.users',
        field: 'warn_after',
        base_minutes: 60,
        head_minutes: null,
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.diagnostics).toEqual([]);
  });

  it('does not treat tightened thresholds or newly added thresholds as weakened', () => {
    const result = compare(
      manifest([
        source('source.shop.raw.orders', {
          warn_after: null,
          error_after: threshold(4, 'hour'),
        }),
      ]),
      manifest([
        source('source.shop.raw.orders', {
          warn_after: threshold(30, 'minute'),
          error_after: threshold(2, 'hour'),
        }),
      ]),
    );
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('surfaces unavailable inherited/effective metadata instead of reporting removal', () => {
    const result = compare(
      manifest([
        source('source.shop.raw.missing_all', {
          warn_after: threshold(1, 'hour'),
          error_after: threshold(2, 'hour'),
        }),
        source('source.shop.raw.unresolved', {
          warn_after: threshold(1, 'hour'),
          error_after: threshold(2, 'hour'),
        }),
        source('source.shop.raw.partial', {
          warn_after: threshold(1, 'hour'),
          error_after: threshold(2, 'hour'),
        }),
      ]),
      manifest([
        source('source.shop.raw.missing_all'),
        source(
          'source.shop.raw.unresolved',
          { warn_after: null, error_after: null },
          { freshness_resolved: false },
        ),
        source('source.shop.raw.partial', {
          error_after: threshold(3, 'hour'),
        }),
      ]),
    );
    expect(result.findings).toEqual([
      {
        code: 'tolerance-increased',
        source_id: 'source.shop.raw.partial',
        field: 'error_after',
        base_minutes: 120,
        head_minutes: 180,
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.diagnostics).toEqual([
      {
        code: 'unavailable-effective-freshness',
        source_id: 'source.shop.raw.missing_all',
        side: 'head',
        reason: 'missing-effective-metadata',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'unavailable-effective-freshness',
        source_id: 'source.shop.raw.partial',
        side: 'head',
        field: 'warn_after',
        reason: 'missing-effective-threshold',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'unavailable-effective-freshness',
        source_id: 'source.shop.raw.unresolved',
        side: 'head',
        reason: 'unresolved-freshness',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('matches qualified source IDs across different packages independently and ignores non-retained sources', () => {
    const result = compare(
      manifest([
        source('source.pkg_a.raw.orders', {
          warn_after: threshold(1, 'hour'),
          error_after: threshold(2, 'hour'),
        }),
        source('source.pkg_b.raw.orders', {
          warn_after: threshold(1, 'hour'),
          error_after: threshold(2, 'hour'),
        }),
        source('source.pkg_a.raw.removed', {
          warn_after: threshold(1, 'hour'),
          error_after: threshold(2, 'hour'),
        }),
      ]),
      manifest([
        source('source.pkg_a.raw.orders', {
          warn_after: threshold(1, 'hour'),
          error_after: threshold(2, 'hour'),
        }),
        source('source.pkg_b.raw.orders', {
          warn_after: threshold(2, 'hour'),
          error_after: threshold(2, 'hour'),
        }),
        source('source.pkg_b.raw.added', {
          warn_after: null,
          error_after: null,
        }),
      ]),
    );
    expect(result.findings).toEqual([
      {
        code: 'tolerance-increased',
        source_id: 'source.pkg_b.raw.orders',
        field: 'warn_after',
        base_minutes: 60,
        head_minutes: 120,
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.diagnostics).toEqual([]);
  });

  it('never leaks SQL, connection details, or extra metadata in outputs', () => {
    const secretSql = 'SELECT secret_col FROM sensitive_schema.payments';
    const secretConn = 'postgres://user:password@db.internal:5432/prod';
    const result = compare(
      manifest([
        source(
          'source.shop.raw.payments',
          {
            warn_after: threshold(1, 'hour'),
            error_after: threshold(2, 'hour'),
          },
          { raw_code: secretSql, connection: secretConn, database: 'prod_db' },
        ),
      ]),
      manifest([
        source(
          'source.shop.raw.payments',
          {
            warn_after: null,
            error_after: threshold(3, 'hour'),
          },
          { raw_code: secretSql, connection: secretConn, database: 'prod_db' },
        ),
      ]),
    );
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain(secretSql);
    expect(serialized).not.toContain(secretConn);
    expect(serialized).not.toContain('prod_db');
  });

  it('rejects duplicate source IDs, invalid package names, and excessive source counts', () => {
    expect(() =>
      compare(
        manifest([
          source('source.shop.raw.dup', { warn_after: threshold(1, 'hour'), error_after: null }),
          source('source.shop.raw.dup', { warn_after: threshold(2, 'hour'), error_after: null }),
        ]),
        manifest([]),
      ),
    ).toThrow('duplicate dbt source unique_id');

    expect(() =>
      compare(
        manifest([
          source(
            'source.shop.raw.orders',
            { warn_after: threshold(1, 'hour'), error_after: null },
            { package_name: 'other_pkg' },
          ),
        ]),
        manifest([]),
      ),
    ).toThrow('invalid dbt source freshness input');

    const tooMany = Array.from({ length: 5001 }, (_, i) =>
      source(`source.shop.raw.t${i}`, { warn_after: null, error_after: null }),
    );
    expect(() => compare(manifest(tooMany), manifest([]))).toThrow(
      'invalid dbt source freshness input',
    );
  });

  it('rejects unsupported periods, invalid counts, and arithmetic overflow', () => {
    expect(() =>
      compare(
        manifest([
          source('source.shop.raw.orders', {
            warn_after: { count: 1, period: 'week' },
            error_after: null,
          }),
        ]),
        manifest([]),
      ),
    ).toThrow('invalid dbt source freshness input');

    expect(() =>
      compare(
        manifest([
          source('source.shop.raw.orders', {
            warn_after: { count: 0, period: 'minute' },
            error_after: null,
          }),
        ]),
        manifest([]),
      ),
    ).toThrow('invalid dbt source freshness input');

    expect(() =>
      compare(
        manifest([
          source('source.shop.raw.orders', {
            warn_after: { count: Number.MAX_SAFE_INTEGER, period: 'day' },
            error_after: null,
          }),
        ]),
        manifest([]),
      ),
    ).toThrow('threshold duration overflow');
  });
});
