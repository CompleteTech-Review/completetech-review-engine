import { describe, expect, it } from 'vitest';
import { assessHpaPodsMetricTargets } from '../src/hpa-pods-metric-targets.js';

const headSha = 'a'.repeat(40);
const hpa = (metrics: unknown, apiVersion = 'autoscaling/v2') => ({
  apiVersion,
  kind: 'HorizontalPodAutoscaler',
  spec: { metrics },
});
const pods = (averageValue: unknown, type = 'AverageValue', name = 'requests_per_second') => ({
  type: 'Pods',
  pods: {
    metric: { name },
    target: { type, ...(averageValue === undefined ? {} : { averageValue }) },
  },
});
const assess = (manifest: unknown) =>
  assessHpaPodsMetricTargets({
    headSha,
    changes: [{ file: 'deploy/hpa.yaml', line: 14, manifest }],
  }).observations;

describe('offline HPA Pods metric targets', () => {
  it.each(['1', '1.25', '250m', '0.5m'])('accepts supported positive quantity %s', (value) => {
    expect(assess(hpa([pods(value)]))).toEqual([
      expect.objectContaining({
        code: 'valid-average-value',
        metricIndex: 0,
        metricName: 'requests_per_second',
        averageValue: value,
        file: 'deploy/hpa.yaml',
        line: 14,
        headSha,
        evidenceLevel: 'model_inferred',
      }),
    ]);
  });

  it('checks multiple Pods metrics among other metric kinds and retains indices', () => {
    const result = assess(
      hpa([
        { type: 'Resource', resource: {} },
        pods('2'),
        { type: 'External', external: {} },
        pods('0'),
      ]),
    );
    expect(result.map(({ code, metricIndex }) => ({ code, metricIndex }))).toEqual([
      { code: 'valid-average-value', metricIndex: 1 },
      { code: 'nonpositive-average-value', metricIndex: 3 },
    ]);
  });

  it('distinguishes invalid identity, wrong target type, missing and nonpositive values', () => {
    const result = assess(
      hpa([
        pods('2', 'Value'),
        pods(undefined),
        pods('0'),
        pods('-1'),
        pods('0m'),
        pods('nonsense'),
        pods('2', 'AverageValue', ''),
      ]),
    );
    expect(result.map((item) => item.code)).toEqual([
      'wrong-target-type',
      'missing-average-value',
      'nonpositive-average-value',
      'nonpositive-average-value',
      'nonpositive-average-value',
      'unsupported-average-value',
      'invalid-metric-identity',
    ]);
  });

  it('marks quantities outside the supported subset uncertain', () => {
    expect(assess(hpa([pods('1Gi'), pods('1e3'), pods(2)])).map((item) => item.code)).toEqual([
      'unsupported-average-value',
      'unsupported-average-value',
      'unsupported-average-value',
    ]);
  });

  it('handles partial manifests and ignores other API versions and metric kinds', () => {
    expect(assess(hpa([{}, { type: 'Pods' }])).map((item) => item.code)).toEqual([
      'invalid-metric-identity',
    ]);
    expect(
      assess(hpa([{ type: 'Pods', pods: { metric: { name: 'queue_depth' } } }])).map(
        (item) => item.code,
      ),
    ).toEqual(['wrong-target-type']);
    expect(assess(hpa([pods('1')], 'autoscaling/v2beta2'))).toEqual([]);
    expect(assess({ apiVersion: 'autoscaling/v2', kind: 'HorizontalPodAutoscaler' })).toEqual([]);
  });
});
