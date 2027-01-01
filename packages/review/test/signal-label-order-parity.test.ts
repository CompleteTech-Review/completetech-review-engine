import { describe, expect, it } from 'vitest';
import { assessSignalComparisonSeriesForTenant } from '../src/signal-comparison-series.js';

const composed = '\u00e9';
const decomposed = 'e\u0301';

const scope = { installationId: 11, repositoryId: 22, headSha: 'c'.repeat(40) };
const tenantId = 'tenant-alpha';
const finding = {
  id: 'finding-unicode-1',
  headSha: scope.headSha,
  evidenceLevel: 'static_tool' as const,
};

function labels(entries: ReadonlyArray<readonly [string, string]>): Record<string, string> {
  return Object.fromEntries(entries);
}

const composedFirst = labels([
  [composed, 'composed-value'],
  [decomposed, 'decomposed-value'],
]);
const decomposedFirst = labels([
  [decomposed, 'decomposed-value'],
  [composed, 'composed-value'],
]);

const metricName = 'http_requests_unicode_total';

function makeInput(overrides: {
  comparisons?: unknown[];
  associations?: unknown[];
  complete?: boolean;
}) {
  const baseComparison = {
    comparisonId: 'cmp-unicode-1',
    tenantId,
    ...scope,
    tool: 'grafana-comparison' as const,
    status: 'verified' as const,
    series: [{ metricName, labels: composedFirst }],
  };
  const baseAssociation = {
    comparisonId: 'cmp-unicode-1',
    tenantId,
    ...scope,
    series: { metricName, labels: decomposedFirst },
    findingId: finding.id,
    origin: 'check-run' as const,
    source: 'runtime' as const,
    outcome: 'reproduced' as const,
    evidenceRef: 'cmp-ref-unicode-1',
  };
  return {
    tenantId,
    scope,
    finding,
    complete: overrides.complete ?? true,
    comparisons: overrides.comparisons ?? [baseComparison],
    associations: overrides.associations ?? [baseAssociation],
  };
}

describe('SignalWatch label-order parity', () => {
  it('matches identical label maps with composed and decomposed names in opposite orders', () => {
    expect(composed).not.toBe(decomposed);
    expect(composed.localeCompare(decomposed)).toBe(0);

    const forward = assessSignalComparisonSeriesForTenant(makeInput({}));
    expect(forward).toEqual({
      evidenceLevel: 'runtime_verified',
      evidenceRefs: ['cmp-ref-unicode-1'],
      card: 'Matching CI evidence supports this finding.',
      summary: 'Matching CI evidence supports this finding.',
    });

    const reverse = assessSignalComparisonSeriesForTenant(
      makeInput({
        comparisons: [
          {
            comparisonId: 'cmp-unicode-1',
            tenantId,
            ...scope,
            tool: 'prometheus-comparison',
            status: 'verified',
            series: [{ metricName, labels: decomposedFirst }],
          },
        ],
        associations: [
          {
            comparisonId: 'cmp-unicode-1',
            tenantId,
            ...scope,
            series: { metricName, labels: composedFirst },
            findingId: finding.id,
            origin: 'alert',
            source: 'test',
            outcome: 'reproduced',
            evidenceRef: 'cmp-ref-unicode-rev',
          },
        ],
      }),
    );
    expect(reverse).toEqual({
      evidenceLevel: 'test_reproduced',
      evidenceRefs: ['cmp-ref-unicode-rev'],
      card: 'Matching CI evidence supports this finding.',
      summary: 'Matching CI evidence supports this finding.',
    });
  });

  it('preserves distinct composed and decomposed names and their values', () => {
    const swappedValues = labels([
      [composed, 'decomposed-value'],
      [decomposed, 'composed-value'],
    ]);
    const changedValue = labels([
      [decomposed, 'different-value'],
      [composed, 'composed-value'],
    ]);
    const omittedComposed = labels([[decomposed, 'decomposed-value']]);
    const omittedDecomposed = labels([[composed, 'composed-value']]);

    for (const candidateLabels of [
      swappedValues,
      changedValue,
      omittedComposed,
      omittedDecomposed,
    ]) {
      const result = assessSignalComparisonSeriesForTenant(
        makeInput({
          associations: [
            {
              comparisonId: 'cmp-unicode-1',
              tenantId,
              ...scope,
              series: { metricName, labels: candidateLabels },
              findingId: finding.id,
              origin: 'check-run',
              source: 'runtime',
              outcome: 'reproduced',
              evidenceRef: 'cmp-ref-mismatch',
            },
          ],
        }),
      );
      expect(result).toEqual({
        evidenceLevel: 'static_tool',
        evidenceRefs: [],
        card: 'No CI evidence is available for this review.',
        summary: 'No CI evidence is available for this review.',
      });
    }
  });

  it('does not treat a single composed label as equal to a single decomposed label', () => {
    const result = assessSignalComparisonSeriesForTenant(
      makeInput({
        comparisons: [
          {
            comparisonId: 'cmp-unicode-1',
            tenantId,
            ...scope,
            tool: 'grafana-comparison',
            status: 'verified',
            series: [{ metricName, labels: labels([[composed, 'same']]) }],
          },
        ],
        associations: [
          {
            comparisonId: 'cmp-unicode-1',
            tenantId,
            ...scope,
            series: { metricName, labels: labels([[decomposed, 'same']]) },
            findingId: finding.id,
            origin: 'check-run',
            source: 'runtime',
            outcome: 'reproduced',
            evidenceRef: 'cmp-ref-unicode-only-one',
          },
        ],
      }),
    );
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.evidenceRefs).toEqual([]);
  });

  it('does not promote inconclusive comparisons even with matching opposite-order labels', () => {
    const result = assessSignalComparisonSeriesForTenant(
      makeInput({
        comparisons: [
          {
            comparisonId: 'cmp-unicode-1',
            tenantId,
            ...scope,
            tool: 'grafana-comparison',
            status: 'inconclusive',
            series: [{ metricName, labels: composedFirst }],
          },
        ],
        complete: false,
      }),
    );
    expect(result).toEqual({
      evidenceLevel: 'static_tool',
      evidenceRefs: [],
      card: 'CI evidence availability is unknown. The snapshot is incomplete.',
      summary: 'CI evidence availability is unknown. The snapshot is incomplete.',
    });
  });

  it('rejects cross-tenant comparisons and associations', () => {
    expect(() =>
      assessSignalComparisonSeriesForTenant(
        makeInput({
          comparisons: [
            {
              comparisonId: 'cmp-unicode-1',
              tenantId: 'tenant-beta',
              ...scope,
              tool: 'grafana-comparison',
              status: 'verified',
              series: [{ metricName, labels: composedFirst }],
            },
          ],
        }),
      ),
    ).toThrow('SignalWatch comparison evidence scope mismatch');

    expect(() =>
      assessSignalComparisonSeriesForTenant(
        makeInput({
          associations: [
            {
              comparisonId: 'cmp-unicode-1',
              tenantId: 'tenant-beta',
              ...scope,
              series: { metricName, labels: decomposedFirst },
              findingId: finding.id,
              origin: 'check-run',
              source: 'runtime',
              outcome: 'reproduced',
              evidenceRef: 'cmp-ref-cross-tenant',
            },
          ],
        }),
      ),
    ).toThrow('SignalWatch comparison evidence scope mismatch');
  });

  it('indexes verified series for many repeated associations without leaking labels', () => {
    const fillerSeries = Array.from({ length: 1500 }, (_, index) => ({
      metricName: `filler_metric_${index}`,
      labels: { env: 'ci', shard: String(index % 16), service: 'orders' },
    }));
    const associations = Array.from({ length: 1000 }, (_, index) => ({
      comparisonId: 'cmp-unicode-1',
      tenantId,
      ...scope,
      series: { metricName, labels: index % 2 === 0 ? decomposedFirst : composedFirst },
      findingId: finding.id,
      origin: 'check-run' as const,
      source: 'runtime' as const,
      outcome: 'reproduced' as const,
      evidenceRef: `cmp-ref-${String(index % 5).padStart(2, '0')}`,
    }));

    const result = assessSignalComparisonSeriesForTenant(
      makeInput({
        comparisons: [
          {
            comparisonId: 'cmp-unicode-1',
            tenantId,
            ...scope,
            tool: 'grafana-comparison',
            status: 'verified',
            series: [...fillerSeries, { metricName, labels: composedFirst }],
          },
        ],
        associations,
      }),
    );

    expect(result).toEqual({
      evidenceLevel: 'runtime_verified',
      evidenceRefs: ['cmp-ref-00', 'cmp-ref-01', 'cmp-ref-02', 'cmp-ref-03', 'cmp-ref-04'],
      card: 'Matching CI evidence supports this finding.',
      summary: 'Matching CI evidence supports this finding.',
    });

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain(metricName);
    expect(serialized).not.toContain(composed);
    expect(serialized).not.toContain(decomposed);
    expect(serialized).not.toContain('composed-value');
    expect(serialized).not.toContain('decomposed-value');
    expect(serialized).not.toContain('filler_metric_');
  });

  it('keeps existing card and summary messages for empty and unmatched complete snapshots', () => {
    const empty = assessSignalComparisonSeriesForTenant(
      makeInput({ comparisons: [], associations: [], complete: true }),
    );
    expect(empty).toEqual({
      evidenceLevel: 'static_tool',
      evidenceRefs: [],
      card: 'No CI evidence is available for this review.',
      summary: 'No CI evidence is available for this review.',
    });

    const unmatched = assessSignalComparisonSeriesForTenant(
      makeInput({
        associations: [
          {
            comparisonId: 'cmp-unicode-1',
            tenantId,
            ...scope,
            series: { metricName, labels: decomposedFirst },
            findingId: finding.id,
            origin: 'check-run',
            source: 'runtime',
            outcome: 'passed',
            evidenceRef: 'cmp-ref-passed',
          },
        ],
        complete: true,
      }),
    );
    expect(unmatched).toEqual({
      evidenceLevel: 'static_tool',
      evidenceRefs: [],
      card: 'CI evidence is available, but none reproduces this finding.',
      summary: 'CI evidence is available, but none reproduces this finding.',
    });
  });
});
