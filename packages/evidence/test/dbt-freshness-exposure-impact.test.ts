import { describe, expect, it } from 'vitest';
import { projectDbtFreshnessExposureImpact } from '../src/dbt-freshness-exposure-impact.js';

const threshold = (count: number, period: 'minute' | 'hour' | 'day') => ({ count, period });
const source = (unique_id: string, freshness: Record<string, unknown> | null) => ({
  unique_id,
  freshness,
});
const model = (unique_id: string, nodes: string[] | undefined) => ({
  unique_id,
  resource_type: 'model',
  ...(nodes === undefined ? {} : { depends_on: { nodes } }),
});
const exposure = (exposureId: string, modelIds: string[]) => ({
  inventoryId: 'head',
  exposureId,
  modelIds,
});
const project = (
  baseSources: unknown[],
  headSources: unknown[],
  nodes: unknown[],
  exposures: unknown[],
) =>
  projectDbtFreshnessExposureImpact({
    inventoryId: 'head',
    base: { sources: baseSources as never },
    head: { sources: headSources as never },
    nodes: nodes as never,
    exposures: exposures as never,
  });

describe('dbt freshness exposure impact', () => {
  it('combines weakened thresholds with head lineage and caller exposure dependencies', () => {
    const result = project(
      [
        source('source.pkg.raw.orders', {
          warn_after: threshold(1, 'hour'),
          error_after: threshold(1, 'day'),
        }),
      ],
      [
        source('source.pkg.raw.orders', { warn_after: threshold(60, 'minute'), error_after: null }),
        source('source.pkg.raw.unrelated', null),
      ],
      [
        model('model.pkg.top', ['model.pkg.left', 'model.pkg.right']),
        model('model.pkg.left', ['model.pkg.join']),
        model('model.pkg.right', ['model.pkg.join']),
        model('model.pkg.join', ['source.pkg.raw.orders']),
        model('model.pkg.other', ['source.pkg.raw.unrelated']),
      ],
      [
        exposure('exposure.pkg.dashboard', ['model.pkg.top']),
        exposure('exposure.pkg.other', ['model.pkg.other']),
      ],
    );
    expect(result.impacts).toEqual([
      {
        exposure_id: 'exposure.pkg.dashboard',
        source_id: 'source.pkg.raw.orders',
        field: 'error_after',
        code: 'threshold-removed',
        base_minutes: 1440,
        head_minutes: null,
        node_ids: [
          'exposure.pkg.dashboard',
          'model.pkg.top',
          'model.pkg.left',
          'model.pkg.join',
          'source.pkg.raw.orders',
        ],
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.diagnostics).toEqual([]);
  });

  it('keeps packages distinct and selects a deterministic witness across diamond paths', () => {
    const result = project(
      [
        source('source.a.raw.orders', { warn_after: threshold(1, 'hour'), error_after: null }),
        source('source.b.raw.orders', { warn_after: threshold(1, 'hour'), error_after: null }),
      ],
      [
        source('source.a.raw.orders', { warn_after: threshold(2, 'hour'), error_after: null }),
        source('source.b.raw.orders', { warn_after: threshold(2, 'hour'), error_after: null }),
      ],
      [
        model('model.pkg.top', ['model.pkg.z', 'model.pkg.a']),
        model('model.pkg.z', ['source.a.raw.orders']),
        model('model.pkg.a', ['source.a.raw.orders', 'source.b.raw.orders']),
      ],
      [exposure('exposure.pkg.e', ['model.pkg.top'])],
    );
    expect(result.impacts.map(({ source_id, node_ids }) => [source_id, node_ids])).toEqual([
      [
        'source.a.raw.orders',
        ['exposure.pkg.e', 'model.pkg.top', 'model.pkg.a', 'source.a.raw.orders'],
      ],
      [
        'source.b.raw.orders',
        ['exposure.pkg.e', 'model.pkg.top', 'model.pkg.a', 'source.b.raw.orders'],
      ],
    ]);
  });

  it('passes lineage and unavailable freshness diagnostics without inventing impacts', () => {
    const result = project(
      [
        source('source.pkg.raw.s', { warn_after: threshold(1, 'hour'), error_after: null }),
        { unique_id: 'source.pkg.raw.u' },
      ],
      [source('source.pkg.raw.s', null), source('source.pkg.raw.u', null)],
      [
        model('model.pkg.incomplete', undefined),
        model('model.pkg.cycle', ['model.pkg.cycle', 'missing.pkg.node', 'source.pkg.raw.u']),
      ],
      [
        exposure('exposure.pkg.incomplete', ['model.pkg.incomplete']),
        exposure('exposure.pkg.cycle', ['model.pkg.cycle']),
      ],
    );
    expect(result.impacts).toEqual([]);
    expect(result.diagnostics.map((d) => [d.exposure_id, d.code])).toEqual([
      ['exposure.pkg.cycle', 'cycle'],
      ['exposure.pkg.cycle', 'unavailable-effective-freshness'],
      ['exposure.pkg.cycle', 'unresolved-node'],
      ['exposure.pkg.incomplete', 'incomplete-input'],
    ]);
    expect(result.diagnostics.every((d) => d.evidenceLevel === 'model_inferred')).toBe(true);
  });

  it('ignores a weakened source no longer reachable at head', () => {
    const result = project(
      [source('source.pkg.raw.s', { warn_after: threshold(1, 'hour'), error_after: null })],
      [
        source('source.pkg.raw.s', { warn_after: null, error_after: null }),
        source('source.pkg.raw.other', null),
      ],
      [model('model.pkg.m', ['source.pkg.raw.other'])],
      [exposure('exposure.pkg.e', ['model.pkg.m'])],
    );
    expect(result.impacts).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });
});
