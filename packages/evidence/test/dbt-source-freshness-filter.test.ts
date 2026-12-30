import { describe, expect, it } from 'vitest';
import { compareDbtSourceFreshnessFilters } from '../src/dbt-source-freshness-filter.js';

const threshold = { count: 1, period: 'hour' } as const;
const source = (unique_id: string, filter: unknown = { state: 'absent' }, extra = {}) => ({
  unique_id,
  freshness: { warn_after: threshold, error_after: null },
  filter,
  ...extra,
});
const manifest = (sources: unknown[]) => ({ sources });
const compare = (base: unknown, head: unknown) =>
  compareDbtSourceFreshnessFilters({ base: base as never, head: head as never });

describe('dbt source freshness effective filters', () => {
  it('does not report equal caller-normalized filter identities or inherited effective settings', () => {
    const result = compare(
      manifest([source('source.pkg_a.raw.orders', { state: 'resolved', identity: 'norm:abc' })]),
      manifest([source('source.pkg_a.raw.orders', { state: 'resolved', identity: 'norm:abc' })]),
    );
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([]);
    expect(result.evidenceLevel).toBe('model_inferred');
  });

  it('reports introduced, removed, and changed resolved filters without exposing identities', () => {
    const result = compare(
      manifest([
        source('source.pkg.raw.introduced'),
        source('source.pkg.raw.removed', { state: 'resolved', identity: 'opaque-a' }),
        source('source.pkg.raw.changed', { state: 'resolved', identity: 'opaque-a' }),
      ]),
      manifest([
        source('source.pkg.raw.introduced', { state: 'resolved', identity: 'opaque-b' }),
        source('source.pkg.raw.removed'),
        source('source.pkg.raw.changed', { state: 'resolved', identity: 'opaque-b' }),
      ]),
    );
    expect(result.findings).toEqual([
      {
        code: 'filter-changed',
        source_id: 'source.pkg.raw.changed',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'filter-introduced',
        source_id: 'source.pkg.raw.introduced',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'filter-removed',
        source_id: 'source.pkg.raw.removed',
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(JSON.stringify(result)).not.toContain('opaque-');
  });

  it('does not compare unknown macro filters or disabled and inactive checks', () => {
    const result = compare(
      manifest([
        source('source.pkg.raw.macro', { state: 'resolved', identity: 'opaque' }),
        source('source.pkg.raw.disabled', { state: 'absent' }),
        source('source.pkg.raw.no-threshold', { state: 'absent' }),
      ]),
      manifest([
        source('source.pkg.raw.macro', { state: 'unknown' }, { freshness_resolved: false }),
        source(
          'source.pkg.raw.disabled',
          { state: 'resolved', identity: 'opaque' },
          { freshness: null },
        ),
        source(
          'source.pkg.raw.no-threshold',
          { state: 'resolved', identity: 'opaque' },
          { freshness: { warn_after: null, error_after: null } },
        ),
      ]),
    );
    expect(result.findings).toEqual([]);
    expect(
      result.diagnostics.map(({ source_id, side, reason }) => [source_id, side, reason]),
    ).toEqual([
      ['source.pkg.raw.disabled', 'head', 'disabled-check'],
      ['source.pkg.raw.macro', 'head', 'unresolved-freshness'],
      ['source.pkg.raw.no-threshold', 'head', 'no-active-thresholds'],
    ]);
  });

  it('keeps package-qualified source IDs distinct and rejects duplicate IDs', () => {
    const result = compare(
      manifest([source('source.alpha.raw.orders'), source('source.beta.raw.orders')]),
      manifest([
        source('source.alpha.raw.orders'),
        source('source.beta.raw.orders', { state: 'resolved', identity: 'opaque' }),
      ]),
    );
    expect(result.findings).toEqual([
      {
        code: 'filter-introduced',
        source_id: 'source.beta.raw.orders',
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(() =>
      compare(
        manifest([source('source.alpha.raw.orders'), source('source.alpha.raw.orders')]),
        manifest([]),
      ),
    ).toThrow('duplicate dbt source unique_id');
  });

  it('requires known active thresholds and diagnoses unknown filter state on each side', () => {
    const result = compare(
      manifest([source('source.pkg.raw.orders', { state: 'unknown' })]),
      manifest([source('source.pkg.raw.orders', { state: 'absent' })]),
    );
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([
      {
        code: 'unavailable-effective-filter',
        source_id: 'source.pkg.raw.orders',
        side: 'base',
        reason: 'unknown-filter',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });
});
