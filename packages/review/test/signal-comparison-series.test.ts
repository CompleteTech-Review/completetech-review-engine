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

describe('SignalWatch comparison series adapter', () => {
  it('promotes only an independently associated exact series and preserves its reference', () => {
    expect(assessSignalComparisonSeriesForTenant(input)).toMatchObject({
      evidenceLevel: 'runtime_verified',
      evidenceRefs: ['comparison-ref-1'],
      card: 'Matching CI evidence supports this finding.',
      summary: 'Matching CI evidence supports this finding.',
    });
  });

  it('does not let a same metric on another series promote the finding', () => {
    const otherSeries = {
      metricName: series.metricName,
      labels: { method: 'POST', route: '/orders' },
    };
    expect(
      assessSignalComparisonSeriesForTenant({
        ...input,
        comparisons: [{ ...comparison, series: [otherSeries] }],
      }),
    ).toMatchObject({ evidenceLevel: 'static_tool', evidenceRefs: [] });
  });

  it('compares an own __proto__ label as part of the exact series identity', () => {
    const comparisonSeries = JSON.parse(
      '{"metricName":"http_requests_total","labels":{"method":"POST","route":"/orders","__proto__":"x"}}',
    ) as typeof series;
    const associatedSeries = {
      metricName: 'http_requests_total',
      labels: { method: 'POST', route: '/orders' },
    };

    expect(
      assessSignalComparisonSeriesForTenant({
        ...input,
        comparisons: [{ ...comparison, series: [comparisonSeries] }],
        associations: [{ ...association, series: associatedSeries }],
      }),
    ).toMatchObject({ evidenceLevel: 'static_tool', evidenceRefs: [] });
  });

  it('requires a comparison ID, exact series, and finding association', () => {
    for (const change of [
      { comparisonId: 'other' },
      { series: { metricName: series.metricName, labels: { method: 'GET', route: '/other' } } },
      { findingId: 'other-finding' },
    ]) {
      expect(
        assessSignalComparisonSeriesForTenant({
          ...input,
          associations: [{ ...association, ...change }],
        }),
      ).toMatchObject({ evidenceLevel: 'static_tool', evidenceRefs: [] });
    }
  });

  it('rejects mixed tenant, repository, and head records', () => {
    for (const change of [
      { tenantId: 'tenant-2' },
      { repositoryId: 3 },
      { headSha: 'b'.repeat(40) },
    ]) {
      expect(() =>
        assessSignalComparisonSeriesForTenant({
          ...input,
          associations: [{ ...association, ...change }],
        }),
      ).toThrow();
    }
  });

  it('does not promote an inconclusive comparison or association outcome', () => {
    expect(
      assessSignalComparisonSeriesForTenant({
        ...input,
        comparisons: [{ ...comparison, status: 'inconclusive' }],
      }).evidenceLevel,
    ).toBe('static_tool');
    expect(
      assessSignalComparisonSeriesForTenant({
        ...input,
        associations: [{ ...association, outcome: 'inconclusive' }],
      }).evidenceLevel,
    ).toBe('static_tool');
  });

  it('rejects duplicate comparison IDs regardless of record order', () => {
    for (const comparisons of [
      [comparison, { ...comparison, status: 'inconclusive' }],
      [{ ...comparison, status: 'inconclusive' }, comparison],
    ]) {
      expect(() => assessSignalComparisonSeriesForTenant({ ...input, comparisons })).toThrow(
        'Duplicate comparison ID',
      );
    }
  });

  it('rejects more associations than the evidence assessor can accept', () => {
    expect(() =>
      assessSignalComparisonSeriesForTenant({
        ...input,
        associations: Array.from({ length: 1001 }, () => association),
      }),
    ).toThrow();
  });

  it('handles no observations and keeps both availability messages', () => {
    const result = assessSignalComparisonSeriesForTenant({
      ...input,
      comparisons: [],
      associations: [],
    });
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.card).toBe('No CI evidence is available for this review.');
    expect(result.summary).toBe(result.card);
    expect(result).not.toHaveProperty('samples');
  });

  it('does not return normalized series labels or metric samples', () => {
    const result = assessSignalComparisonSeriesForTenant(input);
    expect(JSON.stringify(result)).not.toContain('http_requests_total');
    expect(JSON.stringify(result)).not.toContain('/orders');
  });
});
