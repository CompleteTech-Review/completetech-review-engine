import { describe, expect, it } from 'vitest';
import { assessSignalComparisonSeriesForTenant } from '../src/signal-comparison-series.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const tenantId = 'tenant-1';
const finding = { id: 'finding-1', headSha: scope.headSha, evidenceLevel: 'static_tool' };
const series = { metricName: 'http_requests_total', labels: { method: 'GET', route: '/orders' } };
const comparison = {
  comparisonId: 'comparison-1',
  tenantId,
  ...scope,
  tool: 'grafana-comparison',
  status: 'verified',
  series: [series],
};
const association = {
  comparisonId: 'comparison-1',
  tenantId,
  ...scope,
  series,
  findingId: finding.id,
  origin: 'check-run',
  source: 'runtime',
  outcome: 'reproduced',
  evidenceRef: 'comparison-ref-1',
};
const input = {
  tenantId,
  scope,
  finding,
  complete: true,
  comparisons: [comparison],
  associations: [association],
};

describe('SignalWatch comparison series evidence reference binding', () => {
  it('treats reordered label entries as the same exact series', () => {
    expect(
      assessSignalComparisonSeriesForTenant({
        ...input,
        associations: [
          {
            ...association,
            series: {
              metricName: series.metricName,
              labels: { route: '/orders', method: 'GET' },
            },
          },
        ],
      }).evidenceLevel,
    ).toBe('runtime_verified');
  });

  it('uses locale independent exact label ordering and preserves canonically equivalent spellings', () => {
    const composed = '\u00e9';
    const decomposed = 'e\u0301';
    const labels = { [composed]: 'one', [decomposed]: 'two' };
    const reversedLabels = { [decomposed]: 'two', [composed]: 'one' };
    const exactSeries = { metricName: 'requests', labels };
    const exactComparison = { ...comparison, series: [exactSeries] };
    const exactAssociation = {
      ...association,
      series: { metricName: 'requests', labels: reversedLabels },
    };

    expect(
      assessSignalComparisonSeriesForTenant({
        ...input,
        comparisons: [exactComparison],
        associations: [exactAssociation],
      }).evidenceLevel,
    ).toBe('runtime_verified');
    expect(
      assessSignalComparisonSeriesForTenant({
        ...input,
        comparisons: [
          {
            ...exactComparison,
            series: [{ metricName: 'requests', labels: { [composed]: 'one' } }],
          },
        ],
        associations: [exactAssociation],
      }).evidenceLevel,
    ).toBe('static_tool');
    expect(
      assessSignalComparisonSeriesForTenant({
        ...input,
        comparisons: [
          {
            ...exactComparison,
            series: [{ metricName: 'requests', labels: { [composed]: 'one' } }],
          },
        ],
        associations: [
          {
            ...exactAssociation,
            series: { metricName: 'requests', labels: { [decomposed]: 'one' } },
          },
        ],
      }).evidenceLevel,
    ).toBe('static_tool');
  });

  it('collapses identical deliveries while retaining the reference once', () => {
    expect(
      assessSignalComparisonSeriesForTenant({
        ...input,
        associations: [
          association,
          { ...association, series: { ...series, labels: { ...series.labels } } },
        ],
      }),
    ).toMatchObject({ evidenceLevel: 'runtime_verified', evidenceRefs: ['comparison-ref-1'] });
  });

  it('rejects reused references with conflicting binding fields before filtering unrelated records', () => {
    const changed = [
      { comparisonId: 'comparison-2' },
      { series: { metricName: series.metricName, labels: { method: 'POST', route: '/orders' } } },
      { findingId: 'another-unrelated-finding' },
      { origin: 'alert' },
      { source: 'test' },
      { outcome: 'passed' },
    ];
    for (const change of changed) {
      expect(() =>
        assessSignalComparisonSeriesForTenant({
          ...input,
          associations: [
            { ...association, findingId: 'unrelated-finding' },
            { ...association, ...change },
          ],
        }),
      ).toThrow(/conflicting evidence reference/);
    }
  });

  it('rejects competing test and runtime claims even when one comparison is unverified', () => {
    expect(() =>
      assessSignalComparisonSeriesForTenant({
        ...input,
        comparisons: [
          comparison,
          { ...comparison, comparisonId: 'comparison-2', status: 'inconclusive' },
        ],
        associations: [
          association,
          { ...association, comparisonId: 'comparison-2', source: 'test' },
        ],
      }),
    ).toThrow(/conflicting evidence reference/);
  });
});
