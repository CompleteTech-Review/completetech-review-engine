import { describe, expect, it } from 'vitest';
import {
  PROMETHEUS_ALERT_TEST_SERIES_GAPS_VERSION,
  comparePrometheusAlertTestSeriesGaps,
  type PrometheusAlertFixtureInventory,
  type PrometheusAlertFixtureSeries,
  type PrometheusSeriesDependencyRequirement,
} from '../src/prometheus-alert-test-series-gaps.js';

const series = (
  overrides: Partial<PrometheusAlertFixtureSeries> = {},
): PrometheusAlertFixtureSeries => ({
  testId: 'alert-test-1',
  metric: 'http_requests_total',
  labels: { env: 'prod', service: 'api' },
  startMs: 0,
  intervalMs: 60_000,
  runs: [{ sample: { kind: 'value', value: 1 }, count: 3 }],
  ...overrides,
});

const requirement = (
  overrides: Partial<PrometheusSeriesDependencyRequirement> = {},
): PrometheusSeriesDependencyRequirement => ({
  id: 'req-1',
  testId: 'alert-test-1',
  metric: 'http_requests_total',
  labels: { env: 'prod', service: 'api' },
  evaluationAtMs: 120_000,
  exactDirectDependency: true,
  ...overrides,
});

const inventory = (
  items: readonly PrometheusAlertFixtureSeries[],
  complete = true,
): PrometheusAlertFixtureInventory => ({ complete, series: items });

describe('Prometheus alert test series gaps', () => {
  it('distinguishes valid zero from explicit missing slots, stale markers, and shortened series', () => {
    const report = comparePrometheusAlertTestSeriesGaps({
      requirements: [
        requirement({ id: 'zero', metric: 'm_zero', evaluationAtMs: 60_000 }),
        requirement({ id: 'missing', metric: 'm_missing', evaluationAtMs: 60_000 }),
        requirement({ id: 'stale', metric: 'm_stale', evaluationAtMs: 60_000 }),
        requirement({ id: 'shortened', metric: 'm_short', evaluationAtMs: 120_000 }),
      ],
      before: inventory([
        series({ metric: 'm_zero' }),
        series({ metric: 'm_missing' }),
        series({ metric: 'm_stale' }),
        series({ metric: 'm_short' }),
      ]),
      after: inventory([
        series({
          metric: 'm_zero',
          runs: [
            { sample: { kind: 'value', value: 1 }, count: 1 },
            { sample: { kind: 'value', value: 0 }, count: 1 },
            { sample: { kind: 'value', value: 2 }, count: 1 },
          ],
        }),
        series({
          metric: 'm_missing',
          runs: [
            { sample: { kind: 'value', value: 1 }, count: 1 },
            { sample: { kind: 'missing' }, count: 1 },
            { sample: { kind: 'value', value: 2 }, count: 1 },
          ],
        }),
        series({
          metric: 'm_stale',
          runs: [
            { sample: { kind: 'value', value: 1 }, count: 1 },
            { sample: { kind: 'stale' }, count: 1 },
            { sample: { kind: 'value', value: 2 }, count: 1 },
          ],
        }),
        series({
          metric: 'm_short',
          runs: [{ sample: { kind: 'value', value: 1 }, count: 2 }],
        }),
      ]),
    });

    expect(report.validatorVersion).toBe(PROMETHEUS_ALERT_TEST_SERIES_GAPS_VERSION);
    expect(report.evidenceCeiling).toBe('static_tool');
    expect(report.promtoolExecuted).toBe(false);
    expect(report.status).toBe('complete');

    const byId = new Map(report.results.map((r) => [r.id, r]));
    expect(byId.get('zero')).toMatchObject({
      beforeStatus: 'present',
      afterStatus: 'present',
      afterValue: 0,
      outcome: 'retained',
      reason: null,
    });
    expect(byId.get('missing')).toMatchObject({
      beforeStatus: 'present',
      afterStatus: 'missing',
      afterValue: null,
      outcome: 'lost',
      reason: 'explicit_missing',
    });
    expect(byId.get('stale')).toMatchObject({
      beforeStatus: 'present',
      afterStatus: 'stale',
      afterValue: null,
      outcome: 'lost',
      reason: 'stale_marker',
    });
    expect(byId.get('shortened')).toMatchObject({
      beforeStatus: 'present',
      afterStatus: 'after_end',
      afterValue: null,
      outcome: 'lost',
      reason: 'shortened_series',
    });
  });

  it('normalizes -0 to 0 as a valid present sample', () => {
    const report = comparePrometheusAlertTestSeriesGaps({
      requirements: [requirement({ evaluationAtMs: 0 })],
      before: inventory([series()]),
      after: inventory([series({ runs: [{ sample: { kind: 'value', value: -0 }, count: 1 }] })]),
    });
    expect(report.results[0]).toMatchObject({
      outcome: 'retained',
      afterStatus: 'present',
      afterValue: 0,
    });
    expect(Object.is(report.results[0]?.afterValue, 0)).toBe(true);
  });

  it('detects misaligned sample interval changes and preserves aligned lookups', () => {
    const report = comparePrometheusAlertTestSeriesGaps({
      requirements: [
        requirement({ id: 'misaligned', evaluationAtMs: 120_000 }),
        requirement({ id: 'aligned', evaluationAtMs: 180_000 }),
      ],
      before: inventory([
        series({
          intervalMs: 60_000,
          runs: [{ sample: { kind: 'value', value: 5 }, count: 4 }],
        }),
      ]),
      after: inventory([
        series({
          intervalMs: 45_000,
          runs: [
            { sample: { kind: 'value', value: 1 }, count: 4 },
            { sample: { kind: 'value', value: 9 }, count: 1 },
          ],
        }),
      ]),
    });

    const byId = new Map(report.results.map((r) => [r.id, r]));
    expect(byId.get('misaligned')).toMatchObject({
      beforeStatus: 'present',
      afterStatus: 'misaligned',
      outcome: 'lost',
      reason: 'interval_misaligned',
    });
    expect(byId.get('aligned')).toMatchObject({
      beforeStatus: 'present',
      afterStatus: 'present',
      beforeValue: 5,
      afterValue: 9,
      outcome: 'retained',
      reason: null,
    });
  });

  it('matches reordered labels canonically across requirement and snapshots', () => {
    const report = comparePrometheusAlertTestSeriesGaps({
      requirements: [requirement({ labels: { zone: 'us-east', service: 'api', env: 'prod' } })],
      before: inventory([series({ labels: { env: 'prod', zone: 'us-east', service: 'api' } })]),
      after: inventory([series({ labels: { service: 'api', env: 'prod', zone: 'us-east' } })]),
    });

    expect(report.results[0]).toMatchObject({
      outcome: 'retained',
      labels: { env: 'prod', service: 'api', zone: 'us-east' },
    });
    expect(Object.keys(report.results[0]?.labels ?? {})).toEqual(['env', 'service', 'zone']);
  });

  it('reports overlapping series identities as ambiguous_identity', () => {
    const overlap = comparePrometheusAlertTestSeriesGaps({
      requirements: [requirement({ labels: { a: '1', b: '2' } })],
      before: inventory([
        series({ labels: { a: '1', b: '2' } }),
        series({ labels: { b: '2', a: '1' } }),
      ]),
      after: inventory([series({ labels: { a: '1', b: '2' } })]),
    });

    expect(overlap.status).toBe('inconclusive');
    expect(overlap.results[0]).toMatchObject({
      beforeStatus: 'ambiguous',
      afterStatus: 'present',
      outcome: 'ambiguous_identity',
      reason: null,
    });
  });

  it('handles final boundary sample inclusively and rejects one tick past end', () => {
    const report = comparePrometheusAlertTestSeriesGaps({
      requirements: [
        requirement({ id: 'last-slot', evaluationAtMs: 120_000 }),
        requirement({ id: 'past-end', evaluationAtMs: 180_000 }),
      ],
      before: inventory([
        series({
          startMs: 0,
          intervalMs: 60_000,
          runs: [{ sample: { kind: 'value', value: 7 }, count: 4 }],
        }),
      ]),
      after: inventory([
        series({
          startMs: 0,
          intervalMs: 60_000,
          runs: [{ sample: { kind: 'value', value: 7 }, count: 3 }],
        }),
      ]),
    });

    const byId = new Map(report.results.map((r) => [r.id, r]));
    expect(byId.get('last-slot')).toMatchObject({
      afterStatus: 'present',
      afterValue: 7,
      outcome: 'retained',
    });
    expect(byId.get('past-end')).toMatchObject({
      afterStatus: 'after_end',
      outcome: 'lost',
      reason: 'shortened_series',
    });
  });

  it('leaves unsupported expressions unevaluated without inferring PromQL lookback', () => {
    const report = comparePrometheusAlertTestSeriesGaps({
      requirements: [requirement({ exactDirectDependency: false })],
      before: inventory([series()]),
      after: inventory([]),
    });

    expect(report.status).toBe('inconclusive');
    expect(report.results[0]).toMatchObject({
      beforeStatus: 'not_evaluated',
      afterStatus: 'not_evaluated',
      outcome: 'unsupported_expression',
      reason: null,
    });
  });

  it('marks absent series in partial inventories as inconclusive_partial_inventory', () => {
    const report = comparePrometheusAlertTestSeriesGaps({
      requirements: [
        requirement({ id: 'absent-partial', metric: 'm_absent' }),
        requirement({ id: 'present-partial', metric: 'm_present' }),
      ],
      before: inventory([series({ metric: 'm_absent' }), series({ metric: 'm_present' })]),
      after: inventory([series({ metric: 'm_present' })], false),
    });

    expect(report.status).toBe('inconclusive');
    const byId = new Map(report.results.map((r) => [r.id, r]));
    expect(byId.get('absent-partial')).toMatchObject({
      beforeStatus: 'present',
      afterStatus: 'unknown',
      outcome: 'inconclusive_partial_inventory',
      reason: null,
    });
    expect(byId.get('present-partial')).toMatchObject({
      beforeStatus: 'present',
      afterStatus: 'present',
      outcome: 'retained',
    });
  });

  it('compares huge repeated sample runs without expanding them', () => {
    const hugeCount = 1_000_000_000_000;
    const evalAtMs = (hugeCount - 1) * 1_000;
    const report = comparePrometheusAlertTestSeriesGaps({
      requirements: [requirement({ evaluationAtMs: evalAtMs })],
      before: inventory([
        series({
          startMs: 0,
          intervalMs: 1_000,
          runs: [{ sample: { kind: 'value', value: 42 }, count: hugeCount }],
        }),
      ]),
      after: inventory([
        series({
          startMs: 0,
          intervalMs: 1_000,
          runs: [
            { sample: { kind: 'value', value: 42 }, count: hugeCount - 1 },
            { sample: { kind: 'missing' }, count: 1 },
          ],
        }),
      ]),
    });

    expect(report.results[0]).toMatchObject({
      beforeStatus: 'present',
      beforeValue: 42,
      afterStatus: 'missing',
      outcome: 'lost',
      reason: 'explicit_missing',
    });
  });

  it('is deterministic under input reordering and rejects invalid inputs', () => {
    const r1 = requirement({ id: 'r1', metric: 'm1' });
    const r2 = requirement({ id: 'r2', metric: 'm2' });
    const s1 = series({ metric: 'm1' });
    const s2 = series({ metric: 'm2' });

    expect(
      comparePrometheusAlertTestSeriesGaps({
        requirements: [r1, r2],
        before: inventory([s1, s2]),
        after: inventory([s1, s2]),
      }),
    ).toEqual(
      comparePrometheusAlertTestSeriesGaps({
        requirements: [r2, r1],
        before: inventory([s2, s1]),
        after: inventory([s2, s1]),
      }),
    );

    expect(() =>
      comparePrometheusAlertTestSeriesGaps({
        requirements: [r1, r1],
        before: inventory([]),
        after: inventory([]),
      }),
    ).toThrow();
    expect(() =>
      comparePrometheusAlertTestSeriesGaps({
        requirements: [r1],
        before: inventory([series({ intervalMs: 0 })]),
        after: inventory([]),
      }),
    ).toThrow();
    expect(() =>
      comparePrometheusAlertTestSeriesGaps({
        requirements: [r1],
        before: inventory([
          series({ runs: [{ sample: { kind: 'value', value: NaN }, count: 1 }] }),
        ]),
        after: inventory([]),
      }),
    ).toThrow();
    expect(() =>
      comparePrometheusAlertTestSeriesGaps({
        requirements: [r1],
        before: inventory([series({ runs: [{ sample: { kind: 'missing' }, count: 0 }] })]),
        after: inventory([]),
      }),
    ).toThrow();
  });
});
