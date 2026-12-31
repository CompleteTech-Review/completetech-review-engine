import { describe, expect, it } from 'vitest';
import * as publicApi from '../src/index.js';
import { assessPerfLensJmhSecondaryMetric } from '../src/perflens-jmh-secondary-metrics.js';

const HEAD_SHA = 'a'.repeat(40);
const BASE_SHA = 'b'.repeat(40);
const OTHER_SHA = 'c'.repeat(40);
const scope = { tenantId: 'tenant-1', installationId: 1, repositoryId: 2, headSha: HEAD_SHA };
const finding = { id: 'finding-1', headSha: HEAD_SHA, evidenceLevel: 'static_tool' as const };
const selection = {
  benchmark: 'com.example.ParserBench.parse',
  mode: 'avgt' as const,
  params: { codec: 'json', size: '1024' },
  metricKey: 'gc.alloc.rate',
  units: 'MB/sec',
};
const binding = {
  baselineRevision: BASE_SHA,
  reviewId: 'review-1',
  headSha: HEAD_SHA,
  findingId: finding.id,
  outcome: 'reproduced' as const,
  source: 'test' as const,
  evidenceRef: 'jmh-secondary-1',
  origin: 'action' as const,
  tier: 1 as const,
  metricKey: selection.metricKey,
  units: selection.units,
};
function sample(overrides: Record<string, unknown> = {}) {
  return {
    benchmark: selection.benchmark,
    mode: selection.mode,
    params: { ...selection.params },
    primaryMetric: { score: 10, scoreUnit: 'ms/op' },
    secondaryMetrics: {
      'gc.alloc.rate': { score: 128, scoreUnit: 'MB/sec' },
      'gc.alloc.rate.norm': { score: 0.125, scoreUnit: 'B/op' },
    },
    ...overrides,
  };
}
function makeInput(overrides: Record<string, unknown> = {}) {
  return {
    scope,
    finding,
    reviewId: 'review-1',
    complete: true,
    selection,
    baseline: { revision: BASE_SHA, results: [sample()] },
    current: {
      revision: HEAD_SHA,
      results: [
        sample({
          secondaryMetrics: {
            'gc.alloc.rate': { score: 256, scoreUnit: 'MB/sec' },
            'gc.alloc.rate.norm': { score: 0.25, scoreUnit: 'B/op' },
          },
        }),
      ],
    },
    binding,
    ...overrides,
  };
}

describe('PerfLens JMH secondary metric adapter', () => {
  it('is private and delegates an attested exact secondary metric finding', () => {
    expect('assessPerfLensJmhSecondaryMetric' in publicApi).toBe(false);
    expect(assessPerfLensJmhSecondaryMetric(makeInput())).toMatchObject({
      evidenceLevel: 'test_reproduced',
      evidenceRefs: ['jmh-secondary-1'],
    });
  });

  it('selects the exact requested metric among multiple secondary scores', () => {
    const output = assessPerfLensJmhSecondaryMetric(
      makeInput({
        selection: { ...selection, metricKey: 'gc.alloc.rate.norm', units: 'B/op' },
        binding: { ...binding, metricKey: 'gc.alloc.rate.norm', units: 'B/op' },
      }),
    );
    expect(output.evidenceLevel).toBe('test_reproduced');
  });

  it('keeps long metric keys within the comparison id limit', () => {
    const longMetricKey = 'm'.repeat(256);
    const output = assessPerfLensJmhSecondaryMetric(
      makeInput({
        selection: { ...selection, metricKey: longMetricKey },
        binding: { ...binding, metricKey: longMetricKey },
        baseline: {
          revision: BASE_SHA,
          results: [
            sample({ secondaryMetrics: { [longMetricKey]: { score: 1, scoreUnit: 'MB/sec' } } }),
          ],
        },
        current: {
          revision: HEAD_SHA,
          results: [
            sample({ secondaryMetrics: { [longMetricKey]: { score: 2, scoreUnit: 'MB/sec' } } }),
          ],
        },
      }),
    );
    expect(output.evidenceLevel).toBe('test_reproduced');
  });

  it('treats inherited metric names as missing and rejects prototype keys', () => {
    for (const metricKey of ['toString', 'hasOwnProperty']) {
      expect(
        assessPerfLensJmhSecondaryMetric(
          makeInput({
            selection: { ...selection, metricKey },
            binding: { ...binding, metricKey },
            baseline: { revision: BASE_SHA, results: [sample({ secondaryMetrics: {} })] },
            current: { revision: HEAD_SHA, results: [sample({ secondaryMetrics: {} })] },
          }),
        ).evidenceLevel,
      ).toBe('static_tool');
    }

    for (const metricKey of ['__proto__', 'constructor', 'prototype']) {
      expect(() =>
        assessPerfLensJmhSecondaryMetric(
          makeInput({
            selection: { ...selection, metricKey },
            binding: { ...binding, metricKey },
          }),
        ),
      ).toThrow();
    }
  });

  it('ignores JMH metadata on selected and unselected secondary metrics', () => {
    const metadata = {
      scoreError: 0.1,
      scoreConfidence: [1, 2],
      scorePercentiles: { '0.0': 1, '50.0': 2, '100.0': 3 },
      rawData: [[1, 2, 3]],
    };
    const input = makeInput({
      baseline: {
        revision: BASE_SHA,
        results: [
          sample({
            secondaryMetrics: {
              'gc.alloc.rate': { score: 128, scoreUnit: 'MB/sec', ...metadata },
              'gc.alloc.rate.norm': { score: 0.125, scoreUnit: 'B/op', ...metadata },
            },
          }),
        ],
      },
      current: {
        revision: HEAD_SHA,
        results: [
          sample({
            secondaryMetrics: {
              'gc.alloc.rate': { score: 256, scoreUnit: 'MB/sec', ...metadata },
              'gc.alloc.rate.norm': { score: 0.25, scoreUnit: 'B/op', ...metadata },
            },
          }),
        ],
      },
    });
    expect(assessPerfLensJmhSecondaryMetric(input).evidenceLevel).toBe('test_reproduced');
  });

  it('canonicalizes parameter order', () => {
    expect(
      assessPerfLensJmhSecondaryMetric(
        makeInput({
          selection: { ...selection, params: { size: '1024', codec: 'json' } },
        }),
      ).evidenceLevel,
    ).toBe('test_reproduced');
  });

  it('returns inconclusive for absent benchmark rows or missing exact keys on either side', () => {
    for (const override of [
      { current: { revision: HEAD_SHA, results: [] } },
      { baseline: { revision: BASE_SHA, results: [sample({ secondaryMetrics: {} })] } },
      { current: { revision: HEAD_SHA, results: [sample({ secondaryMetrics: {} })] } },
    ]) {
      expect(assessPerfLensJmhSecondaryMetric(makeInput(override)).evidenceLevel).toBe(
        'static_tool',
      );
    }
  });

  it('rejects duplicate rows, changed units, nonfinite scores, and a different bound metric', () => {
    const duplicate = makeInput({ current: { revision: HEAD_SHA, results: [sample(), sample()] } });
    expect(() => assessPerfLensJmhSecondaryMetric(duplicate)).toThrow(/duplicate/i);
    for (const score of [NaN, Infinity, -Infinity]) {
      expect(() =>
        assessPerfLensJmhSecondaryMetric(
          makeInput({
            current: {
              revision: HEAD_SHA,
              results: [
                sample({
                  secondaryMetrics: {
                    'gc.alloc.rate': { score, scoreUnit: 'MB/sec' },
                  },
                }),
              ],
            },
          }),
        ),
      ).toThrow();
    }
    expect(() =>
      assessPerfLensJmhSecondaryMetric(
        makeInput({
          current: {
            revision: HEAD_SHA,
            results: [
              sample({
                secondaryMetrics: {
                  'gc.alloc.rate': { score: 1, scoreUnit: 'B/op' },
                },
              }),
            ],
          },
        }),
      ),
    ).toThrow(/unit mismatch/i);
    expect(() =>
      assessPerfLensJmhSecondaryMetric(
        makeInput({
          binding: { ...binding, metricKey: 'gc.alloc.rate.norm' },
        }),
      ),
    ).toThrow(/metric mismatch/i);
  });

  it('delegates a baseline revision mismatch as inconclusive', () => {
    expect(
      assessPerfLensJmhSecondaryMetric(
        makeInput({
          baseline: { revision: OTHER_SHA, results: [sample()] },
        }),
      ).evidenceLevel,
    ).toBe('static_tool');
  });
});
